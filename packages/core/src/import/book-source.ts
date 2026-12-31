import { CalibreWebClient, CalibreWebError } from "./calibre-web-client";
import {
  type BookFormat,
  type DownloadedBook,
  OpdsClient,
  OpdsError,
  type OpdsPage,
} from "./opds-client";

export type BookSourceErrorReason =
  | "url"
  | "credentials"
  | "permission"
  | "feed"
  | "link"
  | "download"
  | "upload"
  | "size"
  | "quota"
  | "blocked"
  | "http";

export interface BookSourceLink {
  title: string;
  href: string;
  type?: string;
}

export interface BookSourceDownload {
  id: string;
  href: string;
  type: string;
  format: BookFormat;
  title?: string;
}

export interface BookSourceUpload {
  bytes: Uint8Array;
  filename: string;
  format: string;
}

export interface BookSourceBook {
  id: string;
  title: string;
  author: string;
  summary?: string;
  language?: string;
  downloads: BookSourceDownload[];
}

export interface BookSourcePage {
  title?: string;
  navigation: BookSourceLink[];
  books: BookSourceBook[];
  next?: string;
  searchHref?: string;
}

export interface BookSourceAdapter {
  readonly kind: "calibre-web" | "opds" | "light-novel" | "zlibrary";
  readonly sourceUrl: string;
  readonly defaultHref: string;
  page(href: string, signal?: AbortSignal): Promise<BookSourcePage>;
  search(query: string, signal?: AbortSignal): Promise<BookSourcePage>;
  download(
    book: BookSourceBook,
    download: BookSourceDownload,
    signal?: AbortSignal,
  ): Promise<DownloadedBook>;
  getDownloadOptions?(
    book: BookSourceBook,
    download: BookSourceDownload,
    signal?: AbortSignal,
  ): Promise<BookSourceDownload[]>;
  upload?(book: BookSourceUpload, signal?: AbortSignal): Promise<{ location?: string }>;
}

export class BookSourceError extends Error {
  constructor(readonly reason: BookSourceErrorReason) {
    super(reason);
    this.name = "BookSourceError";
  }
}

export function toBookSourceError(cause: unknown): BookSourceError {
  if (cause instanceof BookSourceError) return cause;
  if (cause instanceof CalibreWebError || cause instanceof OpdsError) {
    return new BookSourceError(cause.reason);
  }
  if (
    cause instanceof Error &&
    cause.name === "ZLibraryError" &&
    "reason" in cause &&
    typeof cause.reason === "string"
  ) {
    return new BookSourceError(cause.reason as BookSourceErrorReason);
  }
  return new BookSourceError("http");
}

export function createOpdsSourceAdapter(
  address: string,
  username = "",
  password = "",
  searchTemplate?: string,
): BookSourceAdapter {
  const client = new OpdsClient(address, username, password);
  const mapPage = (page: OpdsPage): BookSourcePage => ({
    title: page.title,
    navigation: page.navigation,
    next: page.next,
    searchHref: page.searchHref,
    books: page.books.map((book) => ({
      id: book.id,
      title: book.title,
      author: book.author,
      summary: book.summary,
      language: book.language,
      downloads: book.acquisitions.map((item, index) => ({
        id: `${book.id}:${index}:${item.href}`,
        href: item.href,
        type: item.type,
        format: item.format,
        title: item.title,
      })),
    })),
  });
  const wrap = async <T>(work: () => Promise<T>): Promise<T> => {
    try {
      return await work();
    } catch (cause) {
      throw toBookSourceError(cause);
    }
  };
  return {
    kind: "opds",
    sourceUrl: client.base.href,
    defaultHref: client.base.href,
    page: (href, signal) => wrap(async () => mapPage(await client.page(href, signal))),
    search: (query, signal) =>
      wrap(async () => mapPage(await client.search(query, signal, searchTemplate))),
    download: (_book, download, signal) =>
      wrap(() =>
        client.download(
          {
            acquisitions: [
              {
                href: download.href,
                type: download.type,
                format: download.format,
                title: download.title,
              },
            ],
          },
          {
            href: download.href,
            type: download.type,
            format: download.format,
            title: download.title,
          },
          signal,
        ),
      ),
  };
}

export function createCalibreWebSourceAdapter(
  address: string,
  username = "",
  password = "",
): BookSourceAdapter {
  const client = new CalibreWebClient(address, username, password);
  const wrap = async <T>(work: () => Promise<T>): Promise<T> => {
    try {
      return await work();
    } catch (cause) {
      throw toBookSourceError(cause);
    }
  };
  const mapPage = (page: Awaited<ReturnType<CalibreWebClient["page"]>>): BookSourcePage => ({
    navigation: [],
    next: page.next,
    books: page.books.map((book) => ({
      id: book.id,
      title: book.title,
      author: book.author,
      downloads: [
        {
          id: `${book.id}:epub`,
          href: book.downloadUrl,
          type: "application/epub+zip",
          format: "epub",
        },
      ],
    })),
  });
  return {
    kind: "calibre-web",
    sourceUrl: client.base.href,
    defaultHref: new URL("opds/books/letter/00", client.base).href,
    page: (href, signal) => wrap(async () => mapPage(await client.page(href, signal))),
    search: (query, signal) => wrap(async () => mapPage(await client.search(query, signal))),
    download: (book, download, signal) =>
      wrap(async () => {
        const bytes = await client.download(
          {
            id: book.id,
            title: book.title,
            author: book.author,
            downloadUrl: download.href,
          },
          signal,
        );
        const safeTitle = book.title.replace(/[\\/:*?"<>|%\p{Cc}]/gu, "_").trim() || "book";
        return { bytes, format: "epub", filename: `${safeTitle.slice(0, 80)}.epub` };
      }),
    upload: (book, signal) =>
      wrap(async () =>
        client.upload(
          book.bytes,
          book.filename,
          book.format,
          uploadContentType(book.format),
          signal,
        ),
      ),
  };
}

function uploadContentType(format: string): string {
  switch (format.toLowerCase()) {
    case "epub":
      return "application/epub+zip";
    case "pdf":
      return "application/pdf";
    case "mobi":
      return "application/x-mobipocket-ebook";
    case "azw":
    case "azw3":
      return "application/vnd.amazon.ebook";
    case "fb2":
      return "application/x-fictionbook+xml";
    case "txt":
      return "text/plain";
    case "cbz":
      return "application/vnd.comicbook+zip";
    default:
      return "application/octet-stream";
  }
}
