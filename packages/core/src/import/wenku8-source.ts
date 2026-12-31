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
const WENKU8_SEARCH_INTERVAL_MS = 5_000;
const WENKU8_NAVIGATION = [
  { title: "轻小说列表", href: "wenku8://list/catalog" },
  { title: "最新小说", href: "wenku8://list/postdate" },
  { title: "今日更新", href: "wenku8://list/lastupdate" },
  { title: "热门轻小说", href: "wenku8://list/allvisit" },
  { title: "动画化作品", href: "wenku8://list/anime" },
  { title: "完结全本", href: "wenku8://list/completed" },
] as const;
const WENKU8_LIST_PATHS: Record<string, string> = {
  catalog: "/modules/article/articlelist.php?page=1",
  completed: "/modules/article/articlelist.php?fullflag=1&page=1",
  postdate: "/modules/article/toplist.php?sort=postdate&page=1",
  lastupdate: "/modules/article/toplist.php?sort=lastupdate&page=1",
  allvisit: "/modules/article/toplist.php?sort=allvisit&page=1",
  anime: "/modules/article/toplist.php?sort=anime&page=1",
};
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

let sharedDefaultSession: BrowserSession | undefined;
let sharedDefaultSessionPromise: Promise<BrowserSession> | undefined;

function sharedDefaultSessionProvider(
  url: string,
  options?: { forceRefresh?: boolean },
): Promise<BrowserSession> {
  if (!options?.forceRefresh && sharedDefaultSession) {
    return Promise.resolve(sharedDefaultSession);
  }
  if (!sharedDefaultSessionPromise) {
    const promise = defaultSessionProvider(url, options)
      .then((session) => {
        sharedDefaultSession = session;
        return session;
      })
      .finally(() => {
        if (sharedDefaultSessionPromise === promise) sharedDefaultSessionPromise = undefined;
      });
    sharedDefaultSessionPromise = promise;
  }
  return sharedDefaultSessionPromise;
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

function waitFor(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  if (signal?.aborted) return Promise.reject(new Error("Request aborted"));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error("Request aborted"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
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
  try {
    if (new URL(responseUrl).pathname.toLowerCase().endsWith("/login.php")) return true;
  } catch {
    if (/\/login\.php(?:$|[?#])/i.test(responseUrl)) return true;
  }
  const $ = load(html);
  const title = $("title").first().text().trim();
  if (/(?:用户|会员|帐号|账号)?登录\s*[-_|｜]?\s*(?:轻小说文库|Wenku8)/i.test(title)) return true;
  const hasBookLinks = $('a[href*="/book/"], a[href*="/novel/"]').length > 0;
  const hasLoginForm = $('form[action*="login.php"] input[type="password"]').length > 0;
  return hasLoginForm && !hasBookLinks;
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
    const titleLink = card.find("div > div:nth-child(2) > b > a").first();
    const anyBookLink = card
      .find('a[href*="/book/"], a[href*="/novel/"]')
      .toArray()
      .find((candidate) => bookIdFromHref($(candidate).attr("href")));
    const link = titleLink.length ? titleLink : anyBookLink ? $(anyBookLink) : undefined;
    const id = bookIdFromHref(link?.attr("href"));
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const title = (link?.text().trim() || link?.attr("title") || "")
      .replace(/\s*[（(][^（()）]*[)）]\s*$/, "")
      .trim();
    if (!title) continue;
    const paragraphs = card
      .find("p")
      .toArray()
      .map((paragraph) => $(paragraph).text().trim());
    const authorLine = paragraphs.find((text) => /(?:小说作者|作者)\s*[:：]/.test(text)) ?? "";
    const author =
      authorLine.match(/(?:小说作者|作者)\s*[:：]\s*([^/]+)/)?.[1]?.trim() ||
      authorLine
        .split("/")[0]
        ?.replace(/^\s*(?:小说作者|作者)\s*[:：]\s*/, "")
        .trim() ||
      "";
    const summary =
      paragraphs.find((text) => /^简介\s*[:：]/.test(text))?.replace(/^\s*简介\s*[:：]\s*/, "") ||
      "";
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
    navigation: [...WENKU8_NAVIGATION],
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
  private lastSearchAt = 0;
  private searchQueue: Promise<void> = Promise.resolve();

  constructor(
    private readonly fetcher: Fetcher = (url, options) => getPlatformService().fetch(url, options),
    private readonly sessionProvider: SessionProvider = sharedDefaultSessionProvider,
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
    const listRoute = href.match(/^wenku8:\/\/list\/([a-z]+)$/i)?.[1]?.toLowerCase();
    const target = listRoute
      ? new URL(WENKU8_LIST_PATHS[listRoute] ?? WENKU8_LIST_PATHS.catalog, this.base).href
      : href === WENKU8_SOURCE_URL || href.startsWith("wenku8://")
        ? new URL(WENKU8_LIST_PATHS.catalog, this.base).href
        : href;
    const { html, url } = await this.requestHtml(target, signal);
    return parseBookCards(html, url);
  }

  private async withSearchLock<T>(work: () => Promise<T>): Promise<T> {
    const previous = this.searchQueue;
    let release: () => void = () => {};
    this.searchQueue = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      return await work();
    } finally {
      release();
    }
  }

  async search(query: string, signal?: AbortSignal): Promise<BookSourcePage> {
    const normalized = query.trim();
    if (!normalized) return this.page(WENKU8_SOURCE_URL, signal);
    return this.withSearchLock(async () => {
      const waitMs = Math.max(0, this.lastSearchAt + WENKU8_SEARCH_INTERVAL_MS - Date.now());
      await waitFor(waitMs, signal);
      this.lastSearchAt = Date.now();
      const target = new URL(
        `/modules/article/search.php?searchtype=articlename&searchkey=${encodeGbkQuery(normalized)}&page=1`,
        this.base,
      ).href;
      let result = await this.requestHtml(target, signal);
      if (result.html.includes("两次搜索的间隔时间不得少于 5 秒")) {
        await waitFor(WENKU8_SEARCH_INTERVAL_MS, signal);
        this.lastSearchAt = Date.now();
        result = await this.requestHtml(target, signal);
      }
      return parseBookCards(result.html, result.url);
    });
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
    const chapterLinks: Array<{ id: string; title: string; url: string }> = [];
    const seen = new Set<string>();
    const catalogDirectory = new URL("./", resolvedCatalogUrl);
    for (const node of $("a[href]").toArray()) {
      const link = $(node);
      const href = link.attr("href") || "";
      let chapterUrl: URL;
      try {
        chapterUrl = new URL(href, resolvedCatalogUrl);
      } catch {
        continue;
      }
      if (chapterUrl.origin !== catalogDirectory.origin) continue;
      if (!chapterUrl.pathname.startsWith(catalogDirectory.pathname)) continue;
      const relativePath = chapterUrl.pathname.slice(catalogDirectory.pathname.length);
      const chapterId = relativePath.match(/^(\d+)\.htm$/)?.[1];
      const title = link.text().trim();
      if (!chapterId || !title || seen.has(chapterId)) continue;
      seen.add(chapterId);
      chapterLinks.push({ id: chapterId, title, url: chapterUrl.href });
    }
    if (!chapterLinks.length) throw new OpdsError("feed");

    const chapters: Array<{ title: string; bodyHtml: string; sourceUrl: string }> = [];
    for (let start = 0; start < chapterLinks.length; start += 4) {
      const batch = chapterLinks.slice(start, start + 4);
      const loaded = await Promise.all(
        batch.map(async (chapter) => {
          const { html, url } = await this.requestHtml(chapter.url, signal);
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
