import { load } from "cheerio/slim";
import str2gbk from "str2gbk";
import { buildEpub } from "../rss/epub-builder";
import { type BrowserSession, type FetchOptions, getPlatformService } from "../services/platform";
import { decodeTextWithFallback } from "../utils/text-decoding";
import type {
  BookSourceAdapter,
  BookSourceBook,
  BookSourceDownload,
  BookSourcePage,
} from "./book-source";
import { BookSourceError } from "./book-source";
import { type DownloadedBook, OpdsError } from "./opds-client";

export const WENKU8_SOURCE_URL = "wenku8://catalog";

const WENKU8_HOSTS = ["https://www.wenku8.net", "https://www.wenku8.cc", "https://www.wenku8.com"];
const MAX_EPUB_BYTES = 300 * 1024 * 1024;
const WENKU8_BROWSER_HEADERS = {
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.6",
  "Cache-Control": "no-cache",
  Pragma: "no-cache",
  "User-Agent":
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
};

type Fetcher = (url: string, options?: FetchOptions) => Promise<Response>;
type SessionProvider = (
  url: string,
  options?: { forceRefresh?: boolean },
) => Promise<BrowserSession>;

async function defaultSessionProvider(
  url: string,
  options?: { forceRefresh?: boolean },
): Promise<BrowserSession> {
  const platform = getPlatformService();
  if (!platform.establishWebSession) {
    throw new Error("Browser sessions are not supported on this platform");
  }
  return platform.establishWebSession(url, options);
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function decodeGbk(bytes: Uint8Array): string {
  return decodeTextWithFallback(bytes, "gbk");
}

function encodeGbkQuery(value: string): string {
  return Array.from(str2gbk(value), (byte) => `%${byte.toString(16).padStart(2, "0")}`).join("");
}

function isCloudflareChallenge(response: Response, html: string): boolean {
  if (response.headers.get("cf-mitigated")?.toLowerCase() === "challenge") return true;
  const head = html.slice(0, 32_768);
  return (
    /<title[^>]*>[^<]*(?:Just a moment|Verifying your browser|Checking your browser|Attention Required|Sorry, you have been blocked)/i.test(
      head,
    ) || /<h1[^>]*>[^<]*(?:Sorry, you have been blocked|Verify you are human)/i.test(head)
  );
}

function isWenku8LoginPage(responseUrl: string, html: string): boolean {
  if (/\/login\.php(?:$|[?#])/i.test(responseUrl)) return true;
  const head = html.slice(0, 32_768);
  return (
    /<form\b[^>]*action=["'][^"']*login\.php/i.test(head) ||
    (/<input\b[^>]*name=["']username["']/i.test(head) &&
      /<input\b[^>]*type=["']password["']/i.test(head))
  );
}

function bookIdFromHref(href: string | undefined): string | undefined {
  if (!href) return undefined;
  return href.match(/\/book\/(\d+)/)?.[1] ?? href.match(/\/novel\/\d+\/(\d+)\//)?.[1];
}

function safeFilename(title: string): string {
  const value = title.replace(/[\\/:*?"<>|%\p{Cc}]/gu, "_").trim() || "light-novel";
  return `${Array.from(value).slice(0, 80).join("")}.epub`;
}

function pageUrl(base: URL, page: number): string {
  const url = new URL(base.href);
  url.searchParams.set("page", String(page));
  return url.href;
}

function nextPageFromHtml(html: string, currentUrl: URL): string | undefined {
  const $ = load(html);
  const indicator = $("#pagelink em").first().text().trim();
  const [currentText, totalText] = indicator.split("/");
  const current = Number.parseInt(currentText, 10);
  const total = Number.parseInt(totalText, 10);
  if (!Number.isFinite(current) || !Number.isFinite(total) || current >= total) return undefined;
  return pageUrl(currentUrl, current + 1);
}

function parseBookCards(html: string, pageUrlValue: URL): BookSourcePage {
  const $ = load(html);
  const books: BookSourceBook[] = [];
  const seen = new Set<string>();
  const cards = $("#content table tr > td > div").toArray();

  for (const node of cards) {
    const card = $(node);
    const link = card.find('a[href*="/book/"]').first();
    const id = bookIdFromHref(link.attr("href"));
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const title =
      link.text().trim() ||
      (link.attr("title") || "").replace(/\s*[（(][^（()）]*[)）]\s*$/, "").trim();
    if (!title) continue;
    const authorLine = card.find("div > div:nth-child(2) > p:nth-child(2)").first().text().trim();
    const author = authorLine.match(/(?:小说作者|作者)\s*[:：]\s*([^/]+)/)?.[1]?.trim() || "";
    const summary = card
      .find("div > div:nth-child(2) > p:nth-child(5)")
      .first()
      .text()
      .replace(/^\s*简介\s*[:：]\s*/, "")
      .trim();
    books.push({
      id,
      title,
      author,
      summary: summary || undefined,
      downloads: [
        {
          id: `${id}:epub`,
          href: `wenku8://book/${id}`,
          type: "application/epub+zip",
          format: "epub",
          title: "EPUB",
        },
      ],
    });
  }

  if (books.length === 0) {
    const direct = $("a")
      .toArray()
      .map((node) => $(node))
      .find((link) => link.text().includes("小说目录"));
    const id = bookIdFromHref(direct?.attr("href"));
    if (id) {
      const title =
        $("#title").first().text().trim() ||
        $("h1").first().text().trim() ||
        $("title").first().text().split(/[_|-]/)[0]?.trim() ||
        `Wenku8 ${id}`;
      books.push({
        id,
        title,
        author: "",
        downloads: [
          {
            id: `${id}:epub`,
            href: `wenku8://book/${id}`,
            type: "application/epub+zip",
            format: "epub",
            title: "EPUB",
          },
        ],
      });
    }
  }

  return {
    title: "轻小说文库",
    navigation: [],
    books,
    next: nextPageFromHtml(html, pageUrlValue),
  };
}

function parseChapterBody(html: string): string {
  const $ = load(html);
  const chunks: string[] = [];
  $("#content")
    .contents()
    .each((_index, node) => {
      const current = node as { type?: string; data?: string };
      if (current.type === "text") {
        const text = String(current.data || "")
          .replace(/\u00a0/g, "")
          .trim();
        if (text) chunks.push(`<p>${escapeHtml(text)}</p>`);
        return;
      }
      if (current.type !== "tag") return;
      const element = $(node);
      if (element.hasClass("divimage")) {
        const src = element.find("img").first().attr("src");
        if (src) chunks.push(`<p class="image"><img src="${escapeHtml(src)}" alt=""/></p>`);
      }
    });
  if (chunks.length) return chunks.join("\n");
  const fallback = $("#content").text().trim();
  return fallback ? `<p>${escapeHtml(fallback)}</p>` : "";
}

export class Wenku8Client {
  readonly base: URL;
  private webSession?: BrowserSession;
  private webSessionPromise?: Promise<BrowserSession>;

  constructor(
    private readonly fetcher: Fetcher = (url, options) => getPlatformService().fetch(url, options),
    private readonly sessionProvider: SessionProvider = defaultSessionProvider,
  ) {
    this.base = new URL(WENKU8_HOSTS[0]);
  }

  private async refreshWebSession(forceRefresh = false): Promise<BrowserSession> {
    if (!this.webSessionPromise) {
      const promise = this.sessionProvider(new URL("/login.php", this.base).href, { forceRefresh })
        .then((session) => {
          this.webSession = session;
          return session;
        })
        .finally(() => {
          if (this.webSessionPromise === promise) this.webSessionPromise = undefined;
        });
      this.webSessionPromise = promise;
    }
    return this.webSessionPromise;
  }

  private async requestHtml(
    url: string,
    signal?: AbortSignal,
  ): Promise<{ html: string; url: URL }> {
    const parsed = new URL(url);
    const candidates = WENKU8_HOSTS.includes(parsed.origin)
      ? [
          parsed.href,
          ...WENKU8_HOSTS.filter((host) => host !== parsed.origin).map(
            (host) => new URL(parsed.pathname + parsed.search, host).href,
          ),
        ]
      : [parsed.href];
    let lastStatus = 0;
    let blockedByChallenge = false;
    let authenticationRequired = false;
    let sessionRefreshAttempted = false;
    let forceSessionRefreshAttempted = false;
    for (let pass = 0; pass < 3; pass++) {
      let retryWithSession = false;
      blockedByChallenge = false;
      for (const candidate of candidates) {
        let response: Response;
        try {
          response = await this.fetcher(candidate, {
            headers: {
              ...WENKU8_BROWSER_HEADERS,
              ...(this.webSession
                ? {
                    Cookie: this.webSession.cookie,
                    "User-Agent": this.webSession.userAgent || WENKU8_BROWSER_HEADERS["User-Agent"],
                  }
                : {}),
              Referer: `${this.base.origin}/`,
            },
            redirect: "follow",
            signal,
            timeoutMs: 30_000,
          });
        } catch {
          continue;
        }
        lastStatus = response.status;
        if (response.status === 401) throw new OpdsError("credentials");
        if (
          response.ok ||
          response.status === 403 ||
          response.status === 429 ||
          response.status === 503
        ) {
          let html = "";
          try {
            html = decodeGbk(new Uint8Array(await response.arrayBuffer()));
          } catch {
            continue;
          }
          const cloudflareChallenge = isCloudflareChallenge(response, html);
          const loginRequired =
            !cloudflareChallenge && isWenku8LoginPage(response.url || candidate, html);
          if (cloudflareChallenge || loginRequired) {
            blockedByChallenge ||= cloudflareChallenge;
            authenticationRequired ||= loginRequired;
            if (!sessionRefreshAttempted) {
              sessionRefreshAttempted = true;
              try {
                await this.refreshWebSession(false);
                retryWithSession = true;
              } catch {
                // Keep trying the remaining hosts without a browser session.
              }
              if (retryWithSession) break;
            } else if (this.webSession?.cached && !forceSessionRefreshAttempted) {
              forceSessionRefreshAttempted = true;
              try {
                await this.refreshWebSession(true);
                retryWithSession = true;
              } catch {
                // Keep trying the remaining hosts without a browser session.
              }
              if (retryWithSession) break;
            }
            continue;
          }
          if (response.ok) {
            return {
              html,
              url: new URL(response.url || candidate),
            };
          }
        }
      }
      if (!retryWithSession) break;
    }
    if (authenticationRequired) throw new BookSourceError("blocked");
    if (blockedByChallenge) throw new BookSourceError("blocked");
    if (lastStatus === 403) throw new OpdsError("permission");
    throw new OpdsError("http");
  }

  async page(href: string, signal?: AbortSignal): Promise<BookSourcePage> {
    const target =
      href === WENKU8_SOURCE_URL || href.startsWith("wenku8://")
        ? new URL("/modules/article/articlelist.php?page=1", this.base).href
        : href;
    const { html, url } = await this.requestHtml(target, signal);
    return parseBookCards(html, url);
  }

  async search(query: string, signal?: AbortSignal): Promise<BookSourcePage> {
    const normalized = query.trim();
    if (!normalized) return this.page(WENKU8_SOURCE_URL, signal);
    const target = new URL(
      `/modules/article/search.php?searchtype=articlename&searchkey=${encodeGbkQuery(normalized)}&page=1`,
      this.base,
    ).href;
    const { html, url } = await this.requestHtml(target, signal);
    return parseBookCards(html, url);
  }

  async download(
    book: Pick<BookSourceBook, "title" | "author">,
    download: Pick<BookSourceDownload, "href">,
    signal?: AbortSignal,
  ): Promise<DownloadedBook> {
    const id = bookIdFromHref(download.href);
    if (!id) throw new OpdsError("download");
    const catalogUrl = new URL(`/novel/${Math.floor(Number(id) / 1000)}/${id}/index.htm`, this.base)
      .href;
    const { html: catalogHtml, url: resolvedCatalogUrl } = await this.requestHtml(
      catalogUrl,
      signal,
    );
    const $ = load(catalogHtml);
    const chapterLinks: Array<{ id: string; title: string }> = [];
    const seen = new Set<string>();
    for (const node of $("a[href]").toArray()) {
      const link = $(node);
      const href = link.attr("href") || "";
      const filename = href.split("/").pop() || "";
      const chapterId = filename.match(/^(\d+)\.htm(?:$|[?#])/)?.[1];
      const title = link.text().trim();
      if (!chapterId || !title || seen.has(chapterId)) continue;
      seen.add(chapterId);
      chapterLinks.push({ id: chapterId, title });
    }
    if (!chapterLinks.length) throw new OpdsError("feed");

    const chapters: Array<{ title: string; bodyHtml: string; sourceUrl: string }> = [];
    for (let start = 0; start < chapterLinks.length; start += 4) {
      const batch = chapterLinks.slice(start, start + 4);
      const loaded = await Promise.all(
        batch.map(async (chapter) => {
          const chapterUrl = new URL(`${chapter.id}.htm`, resolvedCatalogUrl).href;
          const { html, url } = await this.requestHtml(chapterUrl, signal);
          const title = load(html)("#title").first().text().trim() || chapter.title;
          return { title, bodyHtml: parseChapterBody(html), sourceUrl: url.href };
        }),
      );
      for (const chapter of loaded) {
        if (chapter.bodyHtml) chapters.push(chapter);
      }
    }
    if (!chapters.length) throw new OpdsError("download");

    const bytes = await buildEpub(chapters, {
      title: book.title,
      author: book.author || undefined,
      language: "zh",
      source: resolvedCatalogUrl.href,
    });
    if (bytes.byteLength > MAX_EPUB_BYTES) throw new OpdsError("size");
    return { bytes, format: "epub", filename: safeFilename(book.title) };
  }
}

export function createWenku8SourceAdapter(username = "", password = ""): BookSourceAdapter {
  if (password && !username) throw new BookSourceError("url");
  const client = new Wenku8Client();
  const wrap = async <T>(work: () => Promise<T>): Promise<T> => {
    try {
      return await work();
    } catch (cause) {
      if (cause instanceof OpdsError) throw new BookSourceError(cause.reason);
      throw new BookSourceError("http");
    }
  };
  return {
    kind: "light-novel",
    sourceUrl: WENKU8_SOURCE_URL,
    defaultHref: WENKU8_SOURCE_URL,
    page: (href, signal) => wrap(() => client.page(href, signal)),
    search: (query, signal) => wrap(() => client.search(query, signal)),
    download: (book, download, signal) => wrap(() => client.download(book, download, signal)),
  };
}
