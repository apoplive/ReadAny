import { type FetchOptions, getPlatformService } from "../services/platform";
import type {
  BookSourceAdapter,
  BookSourceDownload,
  BookSourceLink,
  BookSourcePage,
} from "./book-source";
import { toBookSourceError } from "./book-source";
import { type BookFormat, type DownloadedBook, OpdsError } from "./opds-client";
import { WENKU8_SOURCE_URL, createWenku8SourceAdapter } from "./wenku8-source";

export { WENKU8_SOURCE_URL };

const MAX_DOWNLOAD_BYTES = 300 * 1024 * 1024;

interface LightNovelFeed {
  version?: number;
  title?: string;
  searchTemplate?: string;
  navigation?: Array<{ title?: unknown; href?: unknown; type?: unknown }>;
  books?: Array<{
    id?: unknown;
    title?: unknown;
    author?: unknown;
    summary?: unknown;
    language?: unknown;
    downloads?: Array<{
      title?: unknown;
      href?: unknown;
      type?: unknown;
      format?: unknown;
    }>;
  }>;
  next?: string;
}

type Fetcher = (url: string, options?: FetchOptions) => Promise<Response>;

function normalizeHttpUrl(value: string, base?: URL): URL {
  try {
    const url = new URL(value.trim(), base);
    if (!/^https?:$/.test(url.protocol) || url.username || url.password) throw new Error();
    return url;
  } catch {
    throw new OpdsError("url");
  }
}

function text(value: unknown): string | undefined {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim() || undefined : undefined;
}

function link(value: unknown, base: URL): string | undefined {
  if (typeof value !== "string" || !value.trim()) return undefined;
  try {
    return normalizeHttpUrl(value, base).href;
  } catch {
    return undefined;
  }
}

function normalizeFormat(value: unknown, href: string, type: unknown): BookFormat | undefined {
  const explicit = typeof value === "string" ? value.toLowerCase() : "";
  if (explicit === "epub" || explicit === "pdf") return explicit;
  const mediaType = typeof type === "string" ? type.split(";")[0]?.trim().toLowerCase() : "";
  if (mediaType === "application/epub+zip" || mediaType === "application/epub") return "epub";
  if (mediaType === "application/pdf") return "pdf";
  try {
    const pathname = new URL(href).pathname.toLowerCase();
    if (pathname.endsWith(".epub")) return "epub";
    if (pathname.endsWith(".pdf")) return "pdf";
  } catch {
    return undefined;
  }
  return undefined;
}

function parsePage(payload: unknown, base: URL): BookSourcePage {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new OpdsError("feed");
  }
  const raw = payload as LightNovelFeed;
  if (raw.navigation !== undefined && !Array.isArray(raw.navigation)) throw new OpdsError("feed");
  if (raw.books !== undefined && !Array.isArray(raw.books)) throw new OpdsError("feed");

  const navigation: BookSourceLink[] = [];
  for (const item of raw.navigation ?? []) {
    const title = text(item?.title);
    const href = link(item?.href, base);
    if (!title || !href) continue;
    navigation.push({ title, href, type: text(item?.type) });
  }

  const books = [];
  for (const item of raw.books ?? []) {
    const title = text(item?.title);
    if (!title) continue;
    const downloads: BookSourceDownload[] = [];
    for (const [index, rawDownload] of (item.downloads ?? []).entries()) {
      const href = link(rawDownload?.href, base);
      if (!href) continue;
      const format = normalizeFormat(rawDownload?.format, href, rawDownload?.type);
      if (!format) continue;
      downloads.push({
        id: `${text(item.id) ?? title}:${index}:${href}`,
        href,
        format,
        type:
          format === "epub"
            ? "application/epub+zip"
            : (text(rawDownload?.type) ?? "application/pdf"),
        title: text(rawDownload?.title),
      });
    }
    if (downloads.length === 0) continue;
    books.push({
      id: text(item.id) ?? `${title}:${downloads[0].href}`,
      title,
      author: text(item.author) ?? "",
      summary: text(item.summary),
      language: text(item.language),
      downloads,
    });
  }

  return {
    title: text(raw.title),
    navigation,
    books,
    next: link(raw.next, base),
    searchHref: text(raw.searchTemplate) ? link(raw.searchTemplate, base) : undefined,
  };
}

function inferFormat(bytes: Uint8Array): BookFormat | undefined {
  if (
    bytes.length >= 4 &&
    bytes[0] === 0x25 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x44 &&
    bytes[3] === 0x46
  ) {
    return "pdf";
  }
  if (
    bytes.length >= 4 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    bytes[2] === 3 &&
    bytes[3] === 4
  ) {
    return "epub";
  }
  return undefined;
}

function safeFilename(title: string, format: BookFormat): string {
  const value = title.replace(/[\\/:*?"<>|%\p{Cc}]/gu, "_").trim() || "book";
  return `${Array.from(value).slice(0, 80).join("")}.${format}`;
}

export class LightNovelClient {
  readonly base: URL;
  private readonly authorization?: string;
  private searchTemplate?: string;

  constructor(
    address: string,
    username = "",
    password = "",
    private readonly fetcher: Fetcher = (url, options) => getPlatformService().fetch(url, options),
  ) {
    if (password && !username) throw new OpdsError("url");
    this.base = normalizeHttpUrl(address);
    if (username) {
      const value = `${username}:${password}`;
      this.authorization = `Basic ${btoa(
        Array.from(new TextEncoder().encode(value), (byte) => String.fromCharCode(byte)).join(""),
      )}`;
    }
  }

  private headersFor(url: URL): Record<string, string> {
    const headers: Record<string, string> = { Accept: "application/json" };
    if (this.authorization && url.origin === this.base.origin) {
      headers.Authorization = this.authorization;
    }
    return headers;
  }

  async page(href: string, signal?: AbortSignal): Promise<BookSourcePage> {
    const url = normalizeHttpUrl(href, this.base);
    let response: Response;
    try {
      response = await this.fetcher(url.href, {
        headers: this.headersFor(url),
        redirect: "follow",
        signal,
        timeoutMs: 30_000,
      });
    } catch {
      throw new OpdsError("http");
    }
    if (response.status === 401) throw new OpdsError("credentials");
    if (response.status === 403) throw new OpdsError("permission");
    if (!response.ok) throw new OpdsError("http");
    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      throw new OpdsError("feed");
    }
    const page = parsePage(payload, url);
    this.searchTemplate = page.searchHref;
    return page;
  }

  search(query: string, signal?: AbortSignal): Promise<BookSourcePage> {
    const normalized = query.trim();
    if (!normalized) return this.page(this.base.href, signal);
    if (this.searchTemplate) {
      const encoded = encodeURIComponent(normalized);
      const template = this.searchTemplate;
      const target = /\{query\}/i.test(template)
        ? template.replace(/\{query\}/gi, encoded)
        : (() => {
            const url = new URL(template);
            url.searchParams.set("query", normalized);
            return url.href;
          })();
      return this.page(target, signal);
    }
    const url = new URL(this.base.href);
    url.searchParams.set("query", normalized);
    return this.page(url.href, signal);
  }

  async download(
    book: { title: string },
    download: Pick<BookSourceDownload, "href" | "format">,
    signal?: AbortSignal,
  ): Promise<DownloadedBook> {
    const url = normalizeHttpUrl(download.href, this.base);
    let response: Response;
    try {
      response = await this.fetcher(url.href, {
        headers: {
          Accept: "application/epub+zip,application/pdf,*/*",
          ...(this.authorization && url.origin === this.base.origin
            ? { Authorization: this.authorization }
            : {}),
        },
        redirect: "follow",
        signal,
        timeoutMs: 120_000,
      });
    } catch {
      throw new OpdsError("http");
    }
    if (response.status === 401) throw new OpdsError("credentials");
    if (response.status === 403) throw new OpdsError("permission");
    if (!response.ok) throw new OpdsError("http");
    const declaredLength = Number(response.headers.get("content-length") || 0);
    if (declaredLength > MAX_DOWNLOAD_BYTES) throw new OpdsError("size");
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength > MAX_DOWNLOAD_BYTES) throw new OpdsError("size");
    const format = inferFormat(bytes);
    if (!format || format !== download.format) throw new OpdsError("download");
    return { bytes, format, filename: safeFilename(book.title, format) };
  }
}

export function createLightNovelSourceAdapter(
  address: string,
  username = "",
  password = "",
): BookSourceAdapter {
  if (address.trim() === WENKU8_SOURCE_URL) {
    return createWenku8SourceAdapter(username, password);
  }
  const client = new LightNovelClient(address, username, password);
  const wrap = async <T>(work: () => Promise<T>): Promise<T> => {
    try {
      return await work();
    } catch (cause) {
      throw toBookSourceError(cause);
    }
  };
  return {
    kind: "light-novel",
    sourceUrl: client.base.href,
    defaultHref: client.base.href,
    page: (href, signal) => wrap(() => client.page(href, signal)),
    search: (query, signal) => wrap(() => client.search(query, signal)),
    download: (book, download, signal) => wrap(() => client.download(book, download, signal)),
  };
}
