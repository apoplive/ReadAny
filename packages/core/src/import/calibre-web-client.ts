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

export class CalibreWebError extends Error {
  constructor(
    readonly reason: "url" | "credentials" | "permission" | "feed" | "link" | "download" | "http",
  ) {
    super(reason);
  }
}

export class CalibreWebClient {
  readonly base: URL;
  private readonly headers: Record<string, string>;

  constructor(
    address: string,
    username: string,
    password: string,
    private readonly fetcher = (url: string, options: FetchOptions) =>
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
