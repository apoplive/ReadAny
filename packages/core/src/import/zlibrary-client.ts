import { type FetchOptions, getPlatformService } from "../services/platform";
import type {
  BookSourceAdapter,
  BookSourceBook,
  BookSourceDownload,
  BookSourcePage,
} from "./book-source";
import { BookSourceError } from "./book-source";
import type { BookFormat, DownloadedBook } from "./opds-client";

export const ZLIBRARY_DEFAULT_URL = "https://z-lib.gd";
export const ZLIBRARY_MIRRORS = [
  "https://z-lib.gd",
  "https://z-lib.fo",
  "https://librella.fi",
  "https://z-lib.gl",
  "https://1lib.sk",
  "https://z-library.sk",
  "https://z-library.im",
  "https://z-library.website",
  "https://z-lib.fm",
  "https://z-lib.bz",
  "https://z-library.la",
] as const;

const ZLIBRARY_PROBE_PATH = "/eapi/book/most-popular";

const MAX_DOWNLOAD_BYTES = 300 * 1024 * 1024;
const PAGE_LIMIT = 30;
const USER_AGENT =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const LOGIN_PATHS = ["/rpc.php", "/eapi/user/login"] as const;

type Fetcher = (url: string, options?: FetchOptions) => Promise<Response>;

export type ZLibraryErrorReason =
  | "url"
  | "credentials"
  | "permission"
  | "quota"
  | "blocked"
  | "feed"
  | "link"
  | "download"
  | "size"
  | "http";

export interface ZLibrarySession {
  userId: string;
  userKey: string;
}

export interface ZLibraryCredentials extends Partial<ZLibrarySession> {
  baseUrl?: string;
  email?: string;
  password?: string;
  onSession?: (session: ZLibrarySession) => void;
}

export interface ZLibrarySearchOptions {
  language?: string;
  extension?: string;
  order?: string;
  onSession?: (session: ZLibrarySession) => void;
}

export interface ZLibraryBook {
  id: string;
  hash: string;
  title: string;
  author: string;
  description?: string;
  language?: string;
  extension?: string;
  filesize?: number;
  cover?: string;
}

export interface ZLibraryBooklist {
  id: number;
  title: string;
  count?: number;
}

interface ZLibraryPage<T> {
  items: T[];
  hasMore: boolean;
}

interface JsonRecord {
  [key: string]: unknown;
}

export class ZLibraryError extends Error {
  constructor(readonly reason: ZLibraryErrorReason) {
    super(reason);
    this.name = "ZLibraryError";
  }
}

function asRecord(value: unknown): JsonRecord | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as JsonRecord) : null;
}

function asString(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number") return String(value);
  return "";
}

function asNumber(value: unknown): number | undefined {
  const number = typeof value === "number" ? value : Number(value);
  return Number.isFinite(number) ? number : undefined;
}

function normalizeBaseUrl(value: string | undefined): URL {
  try {
    const url = new URL(value?.trim() || ZLIBRARY_DEFAULT_URL);
    if (!/^https?:$/.test(url.protocol) || url.username || url.password) throw new Error();
    url.pathname = url.pathname.replace(/\/+$/, "");
    url.search = "";
    url.hash = "";
    return url;
  } catch {
    throw new ZLibraryError("url");
  }
}

function looksLikeBlockedPage(text: string): boolean {
  const head = text.slice(0, 4096);
  if (/^\s*[\[{]/.test(head)) return false;
  return [
    "Just a moment",
    "Verifying your browser",
    "Checking your browser",
    "DiamWall",
    "__cf_chl",
  ].some((marker) => head.includes(marker));
}

function errorReason(
  status: number,
  body: string,
  fallback: ZLibraryErrorReason,
): ZLibraryErrorReason {
  if (looksLikeBlockedPage(body)) return "blocked";
  if (status === 401 || status === 403) return "credentials";
  const lower = body.toLowerCase();
  if (lower.includes("access denied") || lower.includes("please login")) return "credentials";
  if (lower.includes("download limit") || lower.includes("limit reached")) return "quota";
  return fallback;
}

function parseJson(text: string): JsonRecord {
  try {
    const value = JSON.parse(text);
    return asRecord(value) ?? {};
  } catch {
    throw new ZLibraryError("feed");
  }
}

function extractError(data: JsonRecord): string {
  const error = data.error;
  if (typeof error === "string") return error;
  const errorRecord = asRecord(error);
  if (errorRecord) return asString(errorRecord.message);
  const errors = Array.isArray(data.errors) ? data.errors : [];
  for (const item of errors) {
    if (typeof item === "string") return item;
    const record = asRecord(item);
    if (record && asString(record.message)) return asString(record.message);
  }
  const session = asRecord(data.response) ?? asRecord(data.user);
  return asString(session?.message) || asString(data.message);
}

function stripHtml(value: string): string | undefined {
  const text = value
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/\s+/g, " ")
    .trim();
  return text || undefined;
}

function normalizeExtension(value: unknown): string | undefined {
  const extension = asString(value).replace(/^\./, "").toLowerCase();
  if (!extension) return undefined;
  return extension === "azw" ? "azw" : extension;
}

function parseBook(value: unknown): ZLibraryBook | null {
  const record = asRecord(value);
  if (!record) return null;
  const id = asString(record.id);
  const title = asString(record.title);
  if (!id || !title) return null;
  return {
    id,
    hash: asString(record.hash),
    title,
    author: asString(record.author),
    description: stripHtml(asString(record.description)),
    language: asString(record.language) || undefined,
    extension: normalizeExtension(record.extension),
    filesize: asNumber(record.filesize),
    cover: asString(record.cover) || undefined,
  };
}

function parseBooks(value: unknown): ZLibraryBook[] {
  if (!Array.isArray(value)) return [];
  return value.map(parseBook).filter((book): book is ZLibraryBook => Boolean(book));
}

function inferSupportedFormat(extension: string | undefined): BookFormat | undefined {
  if (!extension) return undefined;
  if (extension === "azw") return "azw";
  if (
    extension === "epub" ||
    extension === "pdf" ||
    extension === "mobi" ||
    extension === "azw3" ||
    extension === "fb2" ||
    extension === "fbz" ||
    extension === "txt" ||
    extension === "cbz"
  ) {
    return extension;
  }
  return undefined;
}

function mediaTypeFor(format: BookFormat): string {
  const types: Record<BookFormat, string> = {
    epub: "application/epub+zip",
    pdf: "application/pdf",
    mobi: "application/x-mobipocket-ebook",
    azw: "application/vnd.amazon.ebook",
    azw3: "application/vnd.amazon.ebook",
    fb2: "application/x-fictionbook+xml",
    fbz: "application/x-zip-compressed",
    txt: "text/plain",
    cbz: "application/vnd.comicbook+zip",
  };
  return types[format];
}

function safeFilename(title: string, format: string): string {
  const extension = format.replace(/[^a-z0-9]/gi, "").toLowerCase() || "epub";
  const clean = title.replace(/[\\/:*?"<>|%\p{Cc}]/gu, "_").trim() || "book";
  return `${Array.from(clean).slice(0, 100).join("")}.${extension}`;
}

function filenameFromDisposition(value: string | null, fallback: string): string {
  if (!value) return fallback;
  const utf8 = value.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
  if (utf8) {
    try {
      return decodeURIComponent(utf8.replace(/^"|"$/g, ""));
    } catch {
      // Use the plain filename below.
    }
  }
  const plain = value.match(/filename="?([^";]+)"?/i)?.[1];
  return plain?.trim() || fallback;
}

function pageFromBookPayload(
  payload: JsonRecord,
  key: "books" | "list" = "books",
): ZLibraryPage<unknown> {
  let raw = payload[key];
  if (key === "books" && !Array.isArray(raw)) {
    const exact = asRecord(payload.exactMatch);
    raw = exact?.books;
  }
  const items = Array.isArray(raw) ? raw : [];
  const pagination = asRecord(payload.pagination);
  const current = asNumber(pagination?.current);
  const totalPages = asNumber(pagination?.total_pages);
  const totalItems = asNumber(pagination?.total_items ?? payload.exactBooksCount);
  const currentPage = current ?? 1;
  const hasMore =
    current && totalPages
      ? current < totalPages
      : totalItems !== undefined
        ? currentPage * PAGE_LIMIT < totalItems
        : items.length >= PAGE_LIMIT;
  return { items, hasMore };
}

async function isUsableZLibraryBaseUrl(baseUrl: string, fetcher: Fetcher): Promise<boolean> {
  try {
    const base = normalizeBaseUrl(baseUrl);
    const endpoint = `${base.href.replace(/\/$/, "")}${ZLIBRARY_PROBE_PATH}`;
    const response = await fetcher(endpoint, {
      method: "GET",
      headers: { Accept: "application/json", "User-Agent": USER_AGENT },
      timeoutMs: 7000,
    });
    if (!response.ok) return false;
    const text = await response.text();
    if (looksLikeBlockedPage(text)) return false;
    const data = JSON.parse(text) as unknown;
    if (!data || typeof data !== "object" || Array.isArray(data)) return false;
    const record = data as JsonRecord;
    return asNumber(record.success) === 1 && Array.isArray(record.books);
  } catch {
    return false;
  }
}

export async function resolveZLibraryBaseUrl(
  preferred?: string,
  fetcher: Fetcher = defaultFetcher,
): Promise<string> {
  const candidates: string[] = [];
  const seen = new Set<string>();
  const addCandidate = (value: string | undefined) => {
    try {
      const base = normalizeBaseUrl(value);
      const href = base.href.replace(/\/$/, "");
      if (!seen.has(href)) {
        seen.add(href);
        candidates.push(href);
      }
    } catch {
      // Ignore invalid custom input and continue with known mirrors.
    }
  };
  addCandidate(preferred);
  for (const mirror of ZLIBRARY_MIRRORS) addCandidate(mirror);

  for (const candidate of candidates) {
    if (await isUsableZLibraryBaseUrl(candidate, fetcher)) return candidate;
  }
  throw new ZLibraryError("http");
}

export async function discoverZLibraryBaseUrl(fetcher: Fetcher = defaultFetcher): Promise<string> {
  return resolveZLibraryBaseUrl(undefined, fetcher);
}

function defaultFetcher(url: string, options?: FetchOptions): Promise<Response> {
  return getPlatformService().fetch(url, options);
}

export class ZLibraryClient {
  readonly base: URL;
  private readonly fetcher: Fetcher;
  private readonly email?: string;
  private readonly password?: string;
  private readonly onSession?: (session: ZLibrarySession) => void;
  private session?: ZLibrarySession;

  constructor(credentials: ZLibraryCredentials = {}, fetcher: Fetcher = defaultFetcher) {
    this.base = normalizeBaseUrl(credentials.baseUrl);
    this.email = credentials.email?.trim() || undefined;
    this.password = credentials.password || undefined;
    this.fetcher = fetcher;
    this.onSession = credentials.onSession;
    if (credentials.userId && credentials.userKey) {
      this.session = { userId: credentials.userId, userKey: credentials.userKey };
    }
  }

  get currentSession(): ZLibrarySession | undefined {
    return this.session ? { ...this.session } : undefined;
  }

  private endpoint(pathname: string): string {
    const basePath = this.base.pathname.replace(/\/+$/, "");
    return `${this.base.origin}${basePath}${pathname.startsWith("/") ? pathname : `/${pathname}`}`;
  }

  private async request(url: string, init: FetchOptions = {}): Promise<Response> {
    try {
      return await this.fetcher(url, {
        ...init,
        headers: {
          "User-Agent": USER_AGENT,
          ...init.headers,
        },
        timeoutMs: init.timeoutMs ?? 20000,
      });
    } catch {
      throw new ZLibraryError("http");
    }
  }

  private async loginAt(pathname: string): Promise<ZLibrarySession | null> {
    if (!this.email || !this.password) return null;
    const body =
      pathname === "/rpc.php"
        ? new URLSearchParams({
            isModal: "true",
            email: this.email,
            password: this.password,
            site_mode: "books",
            action: "login",
            gg_json_mode: "1",
            redirectUrl: `${this.base.origin}/`,
          })
        : new URLSearchParams({ email: this.email, password: this.password });
    let response: Response;
    try {
      response = await this.request(this.endpoint(pathname), {
        method: "POST",
        headers: {
          Accept: "application/json, text/javascript, */*; q=0.01",
          "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
          "X-Requested-With": "XMLHttpRequest",
          Origin: this.base.origin,
          Referer: `${this.base.origin}/`,
        },
        body: body.toString(),
        timeoutMs: 15000,
      });
    } catch (cause) {
      if (cause instanceof ZLibraryError) return null;
      throw cause;
    }
    const text = await response.text();
    if (looksLikeBlockedPage(text)) throw new ZLibraryError("blocked");
    if (!response.ok) return null;
    let data: JsonRecord;
    try {
      data = parseJson(text);
    } catch {
      return null;
    }
    const sessionRecord = asRecord(data.response) ?? asRecord(data.user) ?? data;
    const userId = asString(
      sessionRecord.id ?? sessionRecord.user_id ?? sessionRecord.remix_userid,
    );
    const userKey = asString(
      sessionRecord.remix_userkey ?? sessionRecord.user_key ?? sessionRecord.remix_user_key,
    );
    if (!userId || !userKey) return null;
    return { userId, userKey };
  }

  async login(force = false): Promise<ZLibrarySession> {
    if (this.session && !force) return this.session;
    if (!this.email || !this.password) throw new ZLibraryError("credentials");
    for (const pathname of LOGIN_PATHS) {
      const session = await this.loginAt(pathname);
      if (session) {
        this.session = session;
        this.onSession?.(session);
        return session;
      }
    }
    throw new ZLibraryError("credentials");
  }

  private async ensureSession(): Promise<ZLibrarySession> {
    return this.session ?? this.login();
  }

  private authHeaders(session: ZLibrarySession, contentType = false): Record<string, string> {
    return {
      Accept: "application/json, text/javascript, */*; q=0.01",
      ...(contentType
        ? { "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8" }
        : {}),
      Cookie: `remix_userid=${session.userId}; remix_userkey=${session.userKey}`,
      source: "readany",
    };
  }

  private async apiJson(
    pathname: string,
    init: FetchOptions = {},
    allowLoginRetry = true,
  ): Promise<JsonRecord> {
    const session = await this.ensureSession();
    const response = await this.request(this.endpoint(pathname), {
      ...init,
      headers: {
        ...this.authHeaders(session, Boolean(init.body)),
        ...init.headers,
      },
    });
    const text = await response.text();
    if (looksLikeBlockedPage(text)) throw new ZLibraryError("blocked");
    let data: JsonRecord;
    try {
      data = parseJson(text);
    } catch (cause) {
      if (!response.ok) throw new ZLibraryError(errorReason(response.status, text, "http"));
      throw cause;
    }
    const message = extractError(data);
    const wantsLogin = /please login|access denied|invalid.*(session|user)/i.test(message);
    if ((!response.ok || wantsLogin) && allowLoginRetry && this.email && this.password) {
      await this.login(true);
      return this.apiJson(pathname, init, false);
    }
    if (!response.ok) throw new ZLibraryError(errorReason(response.status, text, "http"));
    if (wantsLogin || /^incorrect email or password$/i.test(message)) {
      throw new ZLibraryError("credentials");
    }
    if (asNumber(data.success) === 0 || (message && !Array.isArray(data.books) && !data.list)) {
      const reason = /limit|quota/i.test(message)
        ? "quota"
        : errorReason(response.status, message, "feed");
      throw new ZLibraryError(reason);
    }
    return data;
  }

  private bookPage(
    payload: JsonRecord,
    page: number,
    href: (page: number) => string,
  ): BookSourcePage {
    const parsed = pageFromBookPayload(payload);
    const books = parseBooks(parsed.items).map((book) => this.mapBook(book));
    return {
      title: "Z-Library",
      navigation: [],
      books,
      next: parsed.hasMore ? href(page + 1) : undefined,
    };
  }

  private mapBook(book: ZLibraryBook): BookSourceBook {
    const format = inferSupportedFormat(book.extension);
    const downloads: BookSourceDownload[] = format
      ? [
          {
            id: `${book.id}:${format}`,
            href: `zlibrary://download/${encodeURIComponent(book.id)}/${encodeURIComponent(book.hash)}`,
            type: mediaTypeFor(format),
            format,
            title: format.toUpperCase(),
          },
        ]
      : [];
    return {
      id: `${book.id}:${book.hash}`,
      title: book.title,
      author: book.author,
      summary: book.description,
      language: book.language,
      downloads,
    };
  }

  async rootPage(): Promise<BookSourcePage> {
    await this.ensureSession();
    return {
      title: "Z-Library",
      navigation: [
        { title: "推荐书籍", href: "zlibrary://recommended" },
        { title: "最受欢迎", href: "zlibrary://popular" },
        { title: "我的收藏", href: "zlibrary://saved/1" },
        { title: "下载记录", href: "zlibrary://downloaded/1" },
        { title: "我的书单", href: "zlibrary://booklists" },
      ],
      books: [],
    };
  }

  async search(
    query: string,
    page = 1,
    options: ZLibrarySearchOptions = {},
  ): Promise<BookSourcePage> {
    const body = new URLSearchParams();
    body.set("message", query.trim());
    body.set("page", String(page));
    body.set("limit", String(PAGE_LIMIT));
    if (options.language) body.append("languages[0]", options.language);
    if (options.extension) body.append("extensions[0]", options.extension);
    body.set("order", options.order ?? (query.trim() ? "bestmatch" : "popular"));
    const data = await this.apiJson("/eapi/book/search", {
      method: "POST",
      headers: { Origin: this.base.origin, Referer: `${this.base.origin}/` },
      body: body.toString(),
    });
    const pageUrl = (nextPage: number) => {
      const params = new URLSearchParams({ q: query.trim(), page: String(nextPage) });
      if (options.language) params.set("language", options.language);
      if (options.extension) params.set("extension", options.extension);
      return `zlibrary://search?${params.toString()}`;
    };
    return this.bookPage(data, page, pageUrl);
  }

  async mostPopular(): Promise<BookSourcePage> {
    try {
      const data = await this.apiJson("/eapi/book/most-popular");
      return this.bookPage(data, 1, () => "");
    } catch (cause) {
      if (cause instanceof ZLibraryError && (cause.reason === "http" || cause.reason === "feed")) {
        return this.search("", 1, { order: "popular" });
      }
      throw cause;
    }
  }

  async recommended(): Promise<BookSourcePage> {
    const data = await this.apiJson("/eapi/user/book/recommended");
    return this.bookPage(data, 1, () => "");
  }

  async accountBooks(kind: "saved" | "downloaded", page: number): Promise<BookSourcePage> {
    const order = kind === "saved" ? "saved_date" : "date";
    const pathname = `/eapi/user/book/${kind}?page=${page}&limit=${PAGE_LIMIT}&order=${order}`;
    const data = await this.apiJson(pathname);
    return this.bookPage(data, page, (nextPage) => `zlibrary://${kind}/${nextPage}`);
  }

  async booklists(): Promise<BookSourcePage> {
    const data = await this.apiJson("/papi/booklist/current-user/0");
    const list = Array.isArray(data.list) ? data.list : [];
    const navigation = list
      .map((item) => asRecord(item))
      .filter((item): item is JsonRecord => Boolean(item && asNumber(item.id)))
      .map((item) => {
        const id = asNumber(item.id) ?? 0;
        const title = asString(item.title) || "未命名书单";
        const count = asNumber(item.books_count);
        return {
          title: count === undefined ? title : `${title} (${count})`,
          href: `zlibrary://booklist/${id}/1`,
        };
      });
    return { title: "我的书单", navigation, books: [] };
  }

  async booklist(id: string, page: number): Promise<BookSourcePage> {
    const numericId = Number.parseInt(id, 10);
    if (!Number.isFinite(numericId)) throw new ZLibraryError("url");
    const data = await this.apiJson(`/papi/booklist/${numericId}/get-books/${page}`, {
      method: "POST",
      headers: { "Content-Length": "0", Origin: this.base.origin, Referer: `${this.base.origin}/` },
    });
    const rawBooks = Array.isArray(data.books)
      ? data.books
          .map((entry) => asRecord(asRecord(entry)?.book))
          .filter((entry): entry is JsonRecord => Boolean(entry))
      : [];
    return this.bookPage(
      { ...data, books: rawBooks },
      page,
      (nextPage) => `zlibrary://booklist/${numericId}/${nextPage}`,
    );
  }

  async resolveDownloadLink(book: ZLibraryBook): Promise<string> {
    if (!book.id || !book.hash) throw new ZLibraryError("link");
    const data = await this.apiJson(
      `/eapi/book/${encodeURIComponent(book.id)}/${encodeURIComponent(book.hash)}/file`,
    );
    const file = asRecord(data.file);
    const link = asString(file?.downloadLink);
    if (!link) {
      if (file?.allowDownload === false) throw new ZLibraryError("quota");
      throw new ZLibraryError("link");
    }
    try {
      const url = new URL(link, this.base);
      if (!/^https?:$/.test(url.protocol)) throw new Error();
      return url.href;
    } catch {
      throw new ZLibraryError("link");
    }
  }

  async download(book: ZLibraryBook, format: string): Promise<DownloadedBook> {
    const link = await this.resolveDownloadLink(book);
    const response = await this.request(link, {
      method: "GET",
      headers: { Referer: `${this.base.origin}/` },
      timeoutMs: 120000,
      responseType: "arraybuffer",
    });
    if (!response.ok) {
      throw new ZLibraryError(errorReason(response.status, "", "download"));
    }
    const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
    if (contentType.includes("text/html")) throw new ZLibraryError("quota");
    const contentLength = Number(response.headers.get("content-length") ?? 0);
    if (contentLength > MAX_DOWNLOAD_BYTES) throw new ZLibraryError("size");
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (!bytes.length) throw new ZLibraryError("download");
    if (bytes.length > MAX_DOWNLOAD_BYTES) throw new ZLibraryError("size");
    const supported = inferSupportedFormat(format) ?? "epub";
    const fallback = safeFilename(book.title, supported);
    const filename = filenameFromDisposition(response.headers.get("content-disposition"), fallback);
    return { bytes, format: supported, filename };
  }
}

export function createZLibrarySourceAdapter(
  credentials: ZLibraryCredentials,
  options: ZLibrarySearchOptions = {},
): BookSourceAdapter {
  const client = new ZLibraryClient(credentials);
  const wrap = async <T>(work: () => Promise<T>): Promise<T> => {
    try {
      return await work();
    } catch (cause) {
      if (cause instanceof ZLibraryError) throw new BookSourceError(cause.reason);
      throw new BookSourceError("http");
    }
  };

  return {
    kind: "zlibrary",
    sourceUrl: client.base.href,
    defaultHref: "zlibrary://root",
    page: (href, signal) =>
      wrap(async () => {
        if (signal?.aborted) throw new BookSourceError("http");
        const url = new URL(href);
        if (url.protocol !== "zlibrary:") throw new BookSourceError("url");
        if (url.hostname === "root") return client.rootPage();
        if (url.hostname === "popular") return client.mostPopular();
        if (url.hostname === "recommended") return client.recommended();
        if (url.hostname === "booklists") return client.booklists();
        if (url.hostname === "saved" || url.hostname === "downloaded") {
          const page = Math.max(1, Number.parseInt(url.pathname.slice(1), 10) || 1);
          return client.accountBooks(url.hostname, page);
        }
        if (url.hostname === "booklist") {
          const [id, pageText] = url.pathname.slice(1).split("/");
          return client.booklist(id ?? "", Math.max(1, Number.parseInt(pageText ?? "1", 10) || 1));
        }
        if (url.hostname === "search") {
          const query = url.searchParams.get("q") ?? "";
          const page = Math.max(1, Number.parseInt(url.searchParams.get("page") ?? "1", 10) || 1);
          return client.search(query, page, {
            ...options,
            language: url.searchParams.get("language") ?? options.language,
            extension: url.searchParams.get("extension") ?? options.extension,
          });
        }
        throw new BookSourceError("url");
      }),
    search: (query, signal) =>
      wrap(async () => {
        if (signal?.aborted) throw new BookSourceError("http");
        return client.search(query, 1, options);
      }),
    download: (book, item, signal) =>
      wrap(async () => {
        if (signal?.aborted) throw new BookSourceError("http");
        const downloadParts = item.href.split("/");
        const rawId = downloadParts[downloadParts.length - 2];
        const rawHash = downloadParts[downloadParts.length - 1];
        const rawBook: ZLibraryBook = {
          id: rawId ? decodeURIComponent(rawId) : (book.id.split(":")[0] ?? ""),
          hash: rawHash ? decodeURIComponent(rawHash) : (book.id.split(":")[1] ?? ""),
          title: book.title,
          author: book.author,
        };
        return client.download(rawBook, item.format);
      }),
  };
}

export async function downloadZLibraryBook(
  credentials: ZLibraryCredentials,
  book: ZLibraryBook,
  format: string,
): Promise<DownloadedBook> {
  return new ZLibraryClient(credentials).download(book, format);
}
