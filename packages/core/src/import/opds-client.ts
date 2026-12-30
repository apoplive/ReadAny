import { DOMParser } from "@xmldom/xmldom";
import { type FetchOptions, getPlatformService } from "../services/platform";

const ATOM = "http://www.w3.org/2005/Atom";
const ATOM_ENTRY = "entry";
const ACQUISITION_REL = "http://opds-spec.org/acquisition";
const MAX_DOWNLOAD_BYTES = 300 * 1024 * 1024;

export type BookFormat = "epub" | "pdf" | "mobi" | "azw" | "azw3" | "fb2" | "fbz" | "txt" | "cbz";
export type OpdsErrorReason =
  | "url"
  | "credentials"
  | "permission"
  | "feed"
  | "link"
  | "download"
  | "size"
  | "http";

type Fetcher = (url: string, options?: FetchOptions) => Promise<Response>;

export interface OpdsPreset {
  id: string;
  title: string;
  description: string;
  url: string;
  searchTemplate?: string;
  authRequired?: boolean;
  usernameOnly?: boolean;
}

export interface OpdsNavigationLink {
  title: string;
  href: string;
  type?: string;
}

export interface OpdsAcquisition {
  href: string;
  type: string;
  format: BookFormat;
  title?: string;
}

export interface OpdsBook {
  id: string;
  title: string;
  author: string;
  summary?: string;
  language?: string;
  acquisitions: OpdsAcquisition[];
}

export interface OpdsPage {
  title?: string;
  navigation: OpdsNavigationLink[];
  books: OpdsBook[];
  next?: string;
  searchHref?: string;
  searchType?: string;
}

export interface DownloadedBook {
  bytes: Uint8Array;
  format: BookFormat;
  filename: string;
}

export const OPDS_PRESETS: readonly OpdsPreset[] = [
  {
    id: "project-gutenberg",
    title: "Project Gutenberg",
    description: "Over 70,000 public-domain eBooks, including a growing Chinese collection.",
    url: "https://www.gutenberg.org/ebooks/search.opds/",
    searchTemplate: "https://www.gutenberg.org/ebooks/search.opds/?query={query}",
  },
  {
    id: "standard-ebooks",
    title: "Standard Ebooks",
    description:
      "Professionally edited public-domain classics. Full feeds require Patrons Circle membership.",
    url: "https://standardebooks.org/feeds/opds",
    authRequired: true,
    usernameOnly: true,
  },
  {
    id: "open-library",
    title: "Open Library",
    description:
      "Internet Archive's catalog of books. Some titles require an Open Library account to borrow.",
    url: "https://openlibrary.org/opds/",
    searchTemplate: "https://openlibrary.org/opds/search?query={query}",
  },
  {
    id: "cbeta",
    title: "CBETA 汉文大藏经",
    description: "公开的汉文佛教典籍数字图书馆，可直接下载 EPUB。",
    url: "https://www.cbeta.org/opds",
  },
  {
    id: "chinese-anarchist-library",
    title: "中文无治主义图书馆",
    description: "提供公开访问的中文电子书 OPDS 目录。",
    url: "https://zh.anarchistlibraries.net/opds",
  },
] as const;

export class OpdsError extends Error {
  constructor(readonly reason: OpdsErrorReason) {
    super(reason);
    this.name = "OpdsError";
  }
}

function defaultFetcher(url: string, options?: FetchOptions): Promise<Response> {
  return getPlatformService().fetch(url, options);
}

function makeBasicAuth(username: string, password: string): string {
  const value = `${username}:${password}`;
  if (typeof btoa === "function") {
    return `Basic ${btoa(
      Array.from(new TextEncoder().encode(value), (byte) => String.fromCharCode(byte)).join(""),
    )}`;
  }
  throw new OpdsError("credentials");
}

function normalizeUrl(value: string, base?: URL): URL {
  const trimmed = value.trim();
  if (!trimmed) throw new OpdsError("url");
  try {
    const url = base ? new URL(trimmed, base) : new URL(trimmed);
    if (!/^https?:$/.test(url.protocol) || url.username || url.password) {
      throw new Error();
    }
    return url;
  } catch {
    throw new OpdsError("url");
  }
}

function resolveLink(value: string | null | undefined, base: URL): string | undefined {
  if (!value?.trim()) return undefined;
  try {
    const url = new URL(value.trim(), base);
    if (!/^https?:$/.test(url.protocol) || url.username || url.password) return undefined;
    return url.href;
  } catch {
    return undefined;
  }
}

function decodeXmlEntities(value: string): string {
  return value
    .replace(/&#x([0-9a-f]+);/gi, (_, code: string) =>
      String.fromCodePoint(Number.parseInt(code, 16)),
    )
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number.parseInt(code, 10)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function normalizeText(value: string | null | undefined): string | undefined {
  const text = value ? decodeXmlEntities(value).replace(/\s+/g, " ").trim() : "";
  return text || undefined;
}

function normalizeMediaType(value: string | null | undefined): string {
  return value?.split(";")[0]?.trim().toLowerCase() || "";
}

function bookFormatFromMediaType(value: string | null | undefined): BookFormat | undefined {
  const type = normalizeMediaType(value);
  if (type === "application/epub+zip" || type === "application/epub") return "epub";
  if (type === "application/pdf" || type === "application/x-pdf") return "pdf";
  return undefined;
}

function isAcquisitionRel(value: string | null | undefined): boolean {
  if (!value) return false;
  const rels = value.split(/\s+/);
  return rels.some(
    (rel) =>
      rel === ACQUISITION_REL || rel.startsWith(`${ACQUISITION_REL}/`) || rel === "acquisition",
  );
}

function parseJsonAuthors(value: unknown): string {
  if (typeof value === "string") return value.trim();
  const authors = Array.isArray(value) ? value : value ? [value] : [];
  return authors
    .map((author) => {
      if (typeof author === "string") return author;
      if (!author || typeof author !== "object") return "";
      const record = author as Record<string, unknown>;
      return typeof record.name === "string" ? record.name : "";
    })
    .filter(Boolean)
    .join(", ");
}

function parseJsonLink(link: unknown, base: URL): OpdsAcquisition | undefined {
  if (!link || typeof link !== "object") return undefined;
  const record = link as Record<string, unknown>;
  const format = bookFormatFromMediaType(typeof record.type === "string" ? record.type : undefined);
  const href = typeof record.href === "string" ? resolveLink(record.href, base) : undefined;
  if (
    !format ||
    !href ||
    !isAcquisitionRel(typeof record.rel === "string" ? record.rel : undefined)
  ) {
    return undefined;
  }
  return {
    href,
    type:
      typeof record.type === "string"
        ? record.type
        : `application/${format === "epub" ? "epub+zip" : "pdf"}`,
    format,
    title: typeof record.title === "string" ? record.title : undefined,
  };
}

function parseOpdsJson(body: string, base: URL): OpdsPage {
  let data: unknown;
  try {
    data = JSON.parse(body);
  } catch {
    throw new OpdsError("feed");
  }
  if (!data || typeof data !== "object") throw new OpdsError("feed");
  const feed = data as Record<string, unknown>;
  const links = Array.isArray(feed.links) ? feed.links : [];
  const navigation: OpdsNavigationLink[] = [];
  let next: string | undefined;
  let searchHref: string | undefined;
  let searchType: string | undefined;
  for (const item of links) {
    if (!item || typeof item !== "object") continue;
    const link = item as Record<string, unknown>;
    const href = typeof link.href === "string" ? resolveLink(link.href, base) : undefined;
    if (!href) continue;
    if (link.rel === "next") next = href;
    if (link.rel === "search") {
      searchHref = href;
      searchType = typeof link.type === "string" ? link.type : undefined;
    }
  }
  for (const item of Array.isArray(feed.navigation) ? feed.navigation : []) {
    if (!item || typeof item !== "object") continue;
    const link = item as Record<string, unknown>;
    const href = typeof link.href === "string" ? resolveLink(link.href, base) : undefined;
    const title = normalizeText(typeof link.title === "string" ? link.title : undefined);
    if (title && href) {
      navigation.push({ title, href, type: typeof link.type === "string" ? link.type : undefined });
    }
  }
  const publications: OpdsBook[] = [];
  const addPublications = (items: unknown) => {
    if (!Array.isArray(items)) return;
    for (const item of items) {
      if (!item || typeof item !== "object") continue;
      const publication = item as Record<string, unknown>;
      const metadata =
        publication.metadata && typeof publication.metadata === "object"
          ? (publication.metadata as Record<string, unknown>)
          : {};
      const title = normalizeText(typeof metadata.title === "string" ? metadata.title : undefined);
      if (!title) continue;
      const acquisitions = (Array.isArray(publication.links) ? publication.links : [])
        .map((link) => parseJsonLink(link, base))
        .filter((link): link is OpdsAcquisition => Boolean(link));
      if (acquisitions.length === 0) continue;
      const identifier = metadata.identifier;
      const idValue = typeof identifier === "string" ? identifier : undefined;
      publications.push({
        id: idValue || acquisitions[0].href,
        title,
        author: parseJsonAuthors(metadata.author),
        summary: normalizeText(
          typeof metadata.description === "string" ? metadata.description : undefined,
        ),
        language: normalizeText(
          typeof metadata.language === "string" ? metadata.language : undefined,
        ),
        acquisitions: acquisitions.sort(
          (a, b) => (a.format === "epub" ? -1 : 1) - (b.format === "epub" ? -1 : 1),
        ),
      });
    }
  };
  addPublications(feed.publications);
  for (const group of Array.isArray(feed.groups) ? feed.groups : []) {
    if (group && typeof group === "object") {
      addPublications((group as Record<string, unknown>).publications);
    }
  }
  const metadata =
    feed.metadata && typeof feed.metadata === "object"
      ? (feed.metadata as Record<string, unknown>)
      : {};
  return {
    title: normalizeText(typeof metadata.title === "string" ? metadata.title : undefined),
    navigation,
    books: publications,
    next,
    searchHref,
    searchType,
  };
}

function parseOpenSearchTemplate(body: string, base: URL): string | undefined {
  if (/<!DOCTYPE/i.test(body)) throw new OpdsError("feed");
  let malformed = false;
  const document = new DOMParser({
    errorHandler: {
      warning: () => {},
      error: () => {
        malformed = true;
      },
      fatalError: () => {
        malformed = true;
      },
    },
  }).parseFromString(body, "application/xml");
  if (malformed || document.documentElement?.localName !== "OpenSearchDescription") {
    throw new OpdsError("feed");
  }

  const candidates = Array.from(document.getElementsByTagName("*")).filter(
    (element) => element.localName === "Url" && element.getAttribute("template"),
  );
  const preferred =
    candidates.find((element) =>
      (element.getAttribute("type") || "").toLowerCase().includes("opds-catalog"),
    ) ??
    candidates.find((element) =>
      (element.getAttribute("type") || "").toLowerCase().includes("atom+xml"),
    ) ??
    candidates[0];
  return preferred ? resolveLink(preferred.getAttribute("template"), base) : undefined;
}

function parseOpdsXml(body: string, base: URL): OpdsPage {
  if (/<!DOCTYPE/i.test(body)) throw new OpdsError("feed");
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
    throw new OpdsError("feed");
  }
  const children = (parent: Element, tag: string) =>
    Array.from(parent.getElementsByTagNameNS(ATOM, tag)).filter(
      (node) => node.parentNode === parent,
    );
  const firstText = (parent: Element, tag: string) =>
    normalizeText(children(parent, tag)[0]?.textContent);
  const linkHref = (link: Element) => resolveLink(link.getAttribute("href"), base);

  const navigation: OpdsNavigationLink[] = [];
  for (const entry of children(root, ATOM_ENTRY)) {
    const entryLinks = children(entry, "link");
    const hasAcquisition = entryLinks.some((link) => isAcquisitionRel(link.getAttribute("rel")));
    if (hasAcquisition) continue;
    const title = firstText(entry, "title");
    const subsection = entryLinks.find((link) =>
      (link.getAttribute("rel") || "").split(/\s+/).includes("subsection"),
    );
    const href = subsection ? linkHref(subsection) : undefined;
    if (title && href) {
      navigation.push({
        title,
        href,
        type: subsection?.getAttribute("type") || undefined,
      });
    }
  }

  const books: OpdsBook[] = [];
  for (const entry of children(root, ATOM_ENTRY)) {
    const acquisitions: OpdsAcquisition[] = [];
    for (const link of children(entry, "link")) {
      if (!isAcquisitionRel(link.getAttribute("rel"))) continue;
      const format = bookFormatFromMediaType(link.getAttribute("type"));
      const href = linkHref(link);
      if (!format || !href) continue;
      acquisitions.push({
        href,
        type: link.getAttribute("type") || "",
        format,
        title: normalizeText(link.getAttribute("title")),
      });
    }
    if (acquisitions.length === 0) continue;
    const title = firstText(entry, "title");
    if (!title) continue;
    const id = firstText(entry, "id")?.replace(/^urn:uuid:/, "") || acquisitions[0].href;
    const author = children(entry, "author")
      .map((node) => firstText(node, "name"))
      .filter((name): name is string => Boolean(name))
      .join(", ");
    books.push({
      id,
      title,
      author,
      summary: firstText(entry, "summary") || firstText(entry, "content"),
      language: firstText(entry, "language"),
      acquisitions: acquisitions.sort(
        (a, b) => (a.format === "epub" ? -1 : 1) - (b.format === "epub" ? -1 : 1),
      ),
    });
  }

  const feedLinks = children(root, "link");
  const nextLink = feedLinks.find((link) =>
    (link.getAttribute("rel") || "").split(/\s+/).includes("next"),
  );
  const searchLink = feedLinks.find((link) =>
    (link.getAttribute("rel") || "").split(/\s+/).includes("search"),
  );
  return {
    title: firstText(root, "title"),
    navigation,
    books,
    next: nextLink ? linkHref(nextLink) : undefined,
    searchHref: searchLink ? linkHref(searchLink) : undefined,
    searchType: searchLink?.getAttribute("type") || undefined,
  };
}

function inferFormat(bytes: Uint8Array): BookFormat | undefined {
  if (
    bytes.length >= 4 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    bytes[2] === 0x03 &&
    bytes[3] === 0x04
  ) {
    return "epub";
  }
  if (
    bytes.length >= 5 &&
    bytes[0] === 0x25 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x44 &&
    bytes[3] === 0x46 &&
    bytes[4] === 0x2d
  ) {
    return "pdf";
  }
  return undefined;
}

function filenameFromResponse(url: URL, response: Response, format: BookFormat): string {
  const disposition = response.headers.get("content-disposition") || "";
  const utf8Match = disposition.match(/filename\*=UTF-8''([^;]+)/i);
  const plainMatch = disposition.match(/filename="?([^";]+)"?/i);
  const candidate = utf8Match?.[1] || plainMatch?.[1];
  if (candidate) {
    try {
      return decodeURIComponent(candidate).replace(/[\\/:*?"<>|]/g, "_");
    } catch {
      return candidate.replace(/[\\/:*?"<>|]/g, "_");
    }
  }
  const pathname = url.pathname.split("/").filter(Boolean).pop();
  if (pathname) {
    const decoded = decodeURIComponent(pathname).replace(/[\\/:*?"<>|]/g, "_");
    if (/\.(?:epub|pdf)$/i.test(decoded)) return decoded;
  }
  return `book.${format}`;
}

async function readDownloadResponse(
  response: Response,
  requestUrl: URL,
  signal?: AbortSignal,
): Promise<DownloadedBook> {
  if (response.status === 401) throw new OpdsError("credentials");
  if (response.status === 403) throw new OpdsError("permission");
  if (!response.ok) throw new OpdsError("http");
  const contentLength = Number(response.headers.get("content-length") || 0);
  if (contentLength > MAX_DOWNLOAD_BYTES) throw new OpdsError("size");
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await response.arrayBuffer());
  } catch {
    if (signal?.aborted) throw new OpdsError("http");
    throw new OpdsError("download");
  }
  if (bytes.byteLength > MAX_DOWNLOAD_BYTES) throw new OpdsError("size");
  const format = inferFormat(bytes);
  if (!format) throw new OpdsError("download");
  return {
    bytes,
    format,
    filename: filenameFromResponse(requestUrl, response, format),
  };
}

export class OpdsClient {
  readonly base: URL;
  private readonly headers: Record<string, string>;
  private searchHref?: string;
  private searchType?: string;

  constructor(
    address: string,
    username = "",
    password = "",
    private readonly fetcher: Fetcher = defaultFetcher,
  ) {
    if (password && !username) throw new OpdsError("url");
    this.base = normalizeUrl(address);
    this.headers = username
      ? {
          Authorization: makeBasicAuth(username, password),
          Accept:
            "application/opds+json, application/atom+xml;profile=opds-catalog, application/xml, */*",
        }
      : {
          Accept:
            "application/opds+json, application/atom+xml;profile=opds-catalog, application/xml, */*",
        };
  }

  private headersFor(url: URL): Record<string, string> {
    return url.origin === this.base.origin ? this.headers : { Accept: this.headers.Accept };
  }

  private async request(url: URL, signal?: AbortSignal, download = false): Promise<Response> {
    let response: Response;
    try {
      response = await this.fetcher(url.href, {
        headers: this.headersFor(url),
        redirect: "follow",
        signal,
        timeoutMs: download ? 120_000 : 30_000,
      });
    } catch {
      if (signal?.aborted) throw new OpdsError("http");
      throw new OpdsError("http");
    }
    if (response.status === 401 || response.status === 403) {
      throw new OpdsError(download ? "permission" : "credentials");
    }
    if (!response.ok) throw new OpdsError("http");
    return response;
  }

  async page(href: string, signal?: AbortSignal): Promise<OpdsPage> {
    const url = normalizeUrl(href, this.base);
    const body = await (await this.request(url, signal)).text();
    let page: OpdsPage;
    if (/^\s*[{[]/.test(body)) {
      page = parseOpdsJson(body, url);
    } else {
      page = parseOpdsXml(body, url);
    }
    if (page.searchHref) this.searchHref = page.searchHref;
    if (page.searchType) this.searchType = page.searchType;
    return page;
  }

  private async resolveSearchTemplate(signal?: AbortSignal): Promise<string | undefined> {
    if (!this.searchHref || !this.searchType) return this.searchHref;
    if (!normalizeMediaType(this.searchType).includes("opensearchdescription+xml")) {
      return this.searchHref;
    }
    const descriptorUrl = normalizeUrl(this.searchHref, this.base);
    const body = await (await this.request(descriptorUrl, signal)).text();
    return parseOpenSearchTemplate(body, descriptorUrl);
  }

  async search(query: string, signal?: AbortSignal, searchTemplate?: string): Promise<OpdsPage> {
    const normalizedQuery = query.trim();
    if (!normalizedQuery) return this.page(this.base.href, signal);
    const encodedQuery = encodeURIComponent(normalizedQuery);
    const explicitTemplate = searchTemplate ?? (await this.resolveSearchTemplate(signal));
    if (explicitTemplate) {
      if (/\{(?:searchTerms|query)\}/i.test(explicitTemplate)) {
        return this.page(
          explicitTemplate.replace(/\{(?:searchTerms|query)\}/gi, encodedQuery),
          signal,
        );
      }
      const url = new URL(explicitTemplate);
      url.searchParams.set("query", normalizedQuery);
      return this.page(url.href, signal);
    }
    const url = new URL(this.base.href);
    url.searchParams.set("query", normalizedQuery);
    return this.page(url.href, signal);
  }

  async download(
    book: Pick<OpdsBook, "acquisitions">,
    acquisition = book.acquisitions[0],
    signal?: AbortSignal,
  ): Promise<DownloadedBook> {
    if (!acquisition) throw new OpdsError("download");
    const url = normalizeUrl(acquisition.href, this.base);
    const response = await this.request(url, signal, true);
    return readDownloadResponse(response, url, signal);
  }
}

export async function downloadBookFromUrl(
  address: string,
  signal?: AbortSignal,
  fetcher: Fetcher = defaultFetcher,
): Promise<DownloadedBook> {
  const url = normalizeUrl(address);
  let response: Response;
  try {
    response = await fetcher(url.href, {
      headers: { Accept: "application/epub+zip, application/pdf, */*" },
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
  return readDownloadResponse(response, url, signal);
}
