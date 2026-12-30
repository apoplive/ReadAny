import { DOMParser } from "@xmldom/xmldom";
import { type FetchOptions, getPlatformService } from "../services/platform";

const ATOM = "http://www.w3.org/2005/Atom";
const EPUB = "application/epub+zip";
const ACQUISITION = "http://opds-spec.org/acquisition";

export interface CalibreBook {
  id: string;
  title: string;
  author: string;
  downloadUrl: string;
}

export interface CalibrePage {
  books: CalibreBook[];
  next?: string;
}

export interface CalibreUploadResult {
  location?: string;
}

export class CalibreWebError extends Error {
  constructor(
    readonly reason:
      | "url"
      | "credentials"
      | "permission"
      | "feed"
      | "link"
      | "download"
      | "upload"
      | "http",
  ) {
    super(reason);
    this.name = "CalibreWebError";
  }
}

type Fetcher = (url: string, options: FetchOptions) => Promise<Response>;

function parseSetCookieHeaders(response: Response): string[] {
  const headers = response.headers as Headers & { getSetCookie?: () => string[] };
  const values = headers.getSetCookie?.() ?? [];
  const combined = response.headers.get("set-cookie");
  if (combined) values.push(combined);
  const cookies: string[] = [];
  for (const value of values) {
    for (const part of value.split(/,(?=\s*[^;,=\s]+=)/)) {
      const pair = part.split(";", 1)[0]?.trim();
      if (pair?.includes("=")) cookies.push(pair);
    }
  }
  return cookies;
}

function extractCsrfToken(html: string): string | undefined {
  for (const match of html.matchAll(/<input\b[^>]*>/gi)) {
    const tag = match[0];
    if (!/\bname\s*=\s*["']csrf_token["']/i.test(tag)) continue;
    return tag.match(/\bvalue\s*=\s*["']([^"']*)["']/i)?.[1];
  }
  return undefined;
}

function asciiUploadFilename(filename: string, extension: string): string {
  const stem = filename
    .replace(/\.[^.]+$/, "")
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
  return `${stem || `readany-${Date.now()}`}.${extension.replace(/[^a-z0-9]/gi, "").toLowerCase()}`;
}

export class CalibreWebClient {
  readonly base: URL;
  private readonly headers: Record<string, string>;
  private sessionCookies = new Map<string, string>();
  private csrfToken?: string;
  private signedIn = false;

  constructor(
    address: string,
    username: string,
    password: string,
    private readonly fetcher: Fetcher = (url: string, options: FetchOptions) =>
      getPlatformService().fetch(url, options),
  ) {
    try {
      const value = address.trim();
      this.base = new URL(value.includes("://") ? value : `https://${value}`);
      if (
        !/^https?:$/.test(this.base.protocol) ||
        this.base.username ||
        this.base.password ||
        this.base.search ||
        this.base.hash
      ) {
        throw new Error();
      }
      this.base.pathname = `${this.base.pathname.replace(/\/+$/, "").replace(/\/opds$/, "")}/`;
    } catch {
      throw new CalibreWebError("url");
    }
    this.headers =
      username || password
        ? {
            Authorization: `Basic ${btoa(Array.from(new TextEncoder().encode(`${username}:${password}`), (byte) => String.fromCharCode(byte)).join(""))}`,
          }
        : {};
  }

  private resolve(href: string, from: URL): URL {
    const url = new URL(href, from);
    if (url.origin !== this.base.origin || url.username || url.password) {
      throw new CalibreWebError("link");
    }
    if (this.base.pathname !== "/" && /^\/opds(?:\/|$)/.test(url.pathname)) {
      url.pathname = `${this.base.pathname}${url.pathname.slice(1)}`;
    }
    return url;
  }

  private async request(url: URL, signal?: AbortSignal, download = false): Promise<Response> {
    this.resolve(url.href, this.base);
    const response = await this.fetcher(url.href, {
      headers: this.headers,
      redirect: "error",
      signal,
    });
    if (response.status === 401 || response.status === 403) {
      throw new CalibreWebError(download ? "permission" : "credentials");
    }
    if (!response.ok) throw new CalibreWebError("http");
    return response;
  }

  private updateSession(response: Response): void {
    for (const pair of parseSetCookieHeaders(response)) {
      const separator = pair.indexOf("=");
      if (separator <= 0) continue;
      const name = pair.slice(0, separator).trim();
      const value = pair.slice(separator + 1).trim();
      if (name && value) this.sessionCookies.set(name, value);
    }
  }

  private cookieHeader(): string {
    return Array.from(this.sessionCookies, ([name, value]) => `${name}=${value}`).join("; ");
  }

  private async signIn(signal?: AbortSignal): Promise<void> {
    if (!this.headers.Authorization) throw new CalibreWebError("credentials");
    const loginUrl = new URL("login", this.base);

    let pageResponse: Response;
    try {
      pageResponse = await this.fetcher(loginUrl.href, {
        headers: { Accept: "text/html,application/xhtml+xml" },
        redirect: "manual",
        signal,
        timeoutMs: 30_000,
      });
    } catch {
      throw new CalibreWebError("http");
    }
    if (pageResponse.status === 401 || pageResponse.status === 403) {
      throw new CalibreWebError("credentials");
    }
    if (pageResponse.status >= 400) throw new CalibreWebError("http");
    this.updateSession(pageResponse);
    this.csrfToken = extractCsrfToken(await pageResponse.text());

    const form = new URLSearchParams({
      username: this.decodeCredentials().username,
      password: this.decodeCredentials().password,
    });
    if (this.csrfToken) form.set("csrf_token", this.csrfToken);
    const cookiesBeforeLogin = this.cookieHeader();
    const loginResponse = await this.fetcher(loginUrl.href, {
      method: "POST",
      headers: {
        Accept: "application/json,text/html",
        "Content-Type": "application/x-www-form-urlencoded",
        ...(this.cookieHeader() ? { Cookie: this.cookieHeader() } : {}),
      },
      body: form.toString(),
      redirect: "manual",
      signal,
      timeoutMs: 30_000,
    });
    if (loginResponse.status === 401 || loginResponse.status === 403) {
      throw new CalibreWebError("credentials");
    }
    if (loginResponse.status >= 400) throw new CalibreWebError("http");
    this.updateSession(loginResponse);
    if (
      loginResponse.status >= 200 &&
      loginResponse.status < 300 &&
      this.cookieHeader() === cookiesBeforeLogin
    ) {
      // Native XHRs follow redirects internally and keep cookies in their own jar. Clear the
      // pre-login cookie so the upload request does not override that authenticated jar.
      this.sessionCookies.clear();
    }
    this.signedIn = true;
  }

  private decodeCredentials(): { username: string; password: string } {
    const authorization = this.headers.Authorization?.replace(/^Basic\s+/i, "") ?? "";
    const binary = atob(authorization);
    const value = new TextDecoder().decode(
      Uint8Array.from(binary, (character) => character.charCodeAt(0)),
    );
    const separator = value.indexOf(":");
    return {
      username: separator >= 0 ? value.slice(0, separator) : value,
      password: separator >= 0 ? value.slice(separator + 1) : "",
    };
  }

  async upload(
    bytes: Uint8Array,
    filename: string,
    format: string,
    contentType: string,
    signal?: AbortSignal,
  ): Promise<CalibreUploadResult> {
    if (!this.headers.Authorization) throw new CalibreWebError("credentials");
    if (!this.signedIn) await this.signIn(signal);

    const extension = format.trim().toLowerCase() || filename.split(".").pop() || "epub";
    const form = new FormData();
    if (this.csrfToken) form.append("csrf_token", this.csrfToken);
    form.append(
      "btn-upload",
      new Blob([Uint8Array.from(bytes).buffer], { type: contentType }),
      asciiUploadFilename(filename, extension),
    );

    const response = await this.fetcher(new URL("upload", this.base).href, {
      method: "POST",
      headers: {
        Accept: "application/json",
        ...(this.cookieHeader() ? { Cookie: this.cookieHeader() } : {}),
      },
      body: form,
      redirect: "follow",
      signal,
      timeoutMs: 300_000,
    });
    if (response.status === 401) throw new CalibreWebError("credentials");
    if (response.status === 403) throw new CalibreWebError("permission");
    if (response.status === 413) throw new CalibreWebError("upload");
    if (!response.ok) throw new CalibreWebError("upload");
    try {
      const payload = (await response.json()) as { location?: unknown };
      return { location: typeof payload.location === "string" ? payload.location : undefined };
    } catch {
      throw new CalibreWebError("upload");
    }
  }

  async connect(signal?: AbortSignal): Promise<CalibrePage> {
    await this.page(new URL("opds", this.base).href, signal);
    return this.page(new URL("opds/books/letter/00", this.base).href, signal);
  }

  search(query: string, signal?: AbortSignal): Promise<CalibrePage> {
    const url = new URL(query.trim() ? "opds/search" : "opds/books/letter/00", this.base);
    if (query.trim()) url.searchParams.set("query", query.trim());
    return this.page(url.href, signal);
  }

  async page(href: string, signal?: AbortSignal): Promise<CalibrePage> {
    const url = this.resolve(href, this.base);
    const body = await (await this.request(url, signal)).text();
    if (/<!DOCTYPE/i.test(body)) throw new CalibreWebError("feed");
    let malformed = false;
    const root = new DOMParser({
      errorHandler: {
        warning: () => {},
        error: () => {
          malformed = true;
        },
        fatalError: () => {
          malformed = true;
        },
      },
    }).parseFromString(body, "application/xml").documentElement;
    if (malformed || root?.localName !== "feed" || root.namespaceURI !== ATOM) {
      throw new CalibreWebError("feed");
    }
    const children = (parent: Element, tag: string) =>
      Array.from(parent.getElementsByTagNameNS(ATOM, tag)).filter(
        (node) => node.parentNode === parent,
      );
    const linkUrl = (link: Element) => {
      const value = link.getAttribute("href");
      if (!value) return undefined;
      try {
        return this.resolve(value, url).href;
      } catch {
        return undefined;
      }
    };
    const books = children(root, "entry").flatMap((entry) => {
      const title = children(entry, "title")[0]?.textContent?.trim();
      const id = children(entry, "id")[0]
        ?.textContent?.trim()
        .replace(/^urn:uuid:/, "");
      const author = children(entry, "author")
        .map((node) => children(node, "name")[0]?.textContent?.trim())
        .filter(Boolean)
        .join(", ");
      const downloadUrl = children(entry, "link")
        .filter((link) => {
          const rel = link.getAttribute("rel") || "";
          return (
            (rel === ACQUISITION || rel.startsWith(`${ACQUISITION}/`)) &&
            link.getAttribute("type") === EPUB
          );
        })
        .map(linkUrl)
        .find(Boolean);
      return id && title && downloadUrl ? [{ id, title, author, downloadUrl }] : [];
    });
    const nextLink = children(root, "link").find((link) => link.getAttribute("rel") === "next");
    return { books, next: nextLink ? linkUrl(nextLink) : undefined };
  }

  async download(book: CalibreBook, signal?: AbortSignal): Promise<Uint8Array> {
    const response = await this.request(this.resolve(book.downloadUrl, this.base), signal, true);
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes[0] !== 0x50 || bytes[1] !== 0x4b || bytes[2] !== 3 || bytes[3] !== 4) {
      throw new CalibreWebError("download");
    }
    return bytes;
  }
}
