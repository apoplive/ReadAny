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
const WENKU8_CHAPTER_CONCURRENCY = 2;
const WENKU8_CHAPTER_DELAY_MS = 200;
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

interface Wenku8Chapter {
  id: string;
  title: string;
  url: string;
}

interface Wenku8Volume {
  title: string;
  chapters: Wenku8Chapter[];
}

interface Wenku8Catalog {
  volumes: Wenku8Volume[];
  url: URL;
}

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

function parseWenku8Catalog(html: string, catalogUrl: URL): Wenku8Volume[] {
  const $ = load(html);
  const catalogDirectory = new URL("./", catalogUrl);
  const seen = new Set<string>();
  const volumes: Wenku8Volume[] = [];
  let currentVolume: Wenku8Volume | undefined;

  const parseChapter = (link: ReturnType<typeof $>): Wenku8Chapter | undefined => {
    const href = link.attr("href") || "";
    let chapterUrl: URL;
    try {
      chapterUrl = new URL(href, catalogUrl);
    } catch {
      return undefined;
    }
    if (chapterUrl.origin !== catalogDirectory.origin) return undefined;
    if (!chapterUrl.pathname.startsWith(catalogDirectory.pathname)) return undefined;
    const relativePath = chapterUrl.pathname.slice(catalogDirectory.pathname.length);
    const chapterId = relativePath.match(/^(\d+)\.htm$/)?.[1];
    const title = link.text().replace(/\s+/g, " ").trim();
    if (!chapterId || !title || seen.has(chapterId)) return undefined;
    seen.add(chapterId);
    return { id: chapterId, title, url: chapterUrl.href };
  };

  for (const row of $("table tr").toArray()) {
    const rowElement = $(row);
    const volumeTitle = rowElement.find("td.vcss").first().text().replace(/\s+/g, " ").trim();
    if (volumeTitle) {
      currentVolume = { title: volumeTitle, chapters: [] };
      volumes.push(currentVolume);
      continue;
    }
    const links = rowElement.find("td.ccss a[href]").length
      ? rowElement.find("td.ccss a[href]").toArray()
      : rowElement.find("a[href]").toArray();
    for (const node of links) {
      const chapter = parseChapter($(node));
      if (!chapter) continue;
      if (!currentVolume) {
        currentVolume = { title: "", chapters: [] };
        volumes.push(currentVolume);
      }
      currentVolume.chapters.push(chapter);
    }
  }

  if (volumes.length === 0) {
    const fallback: Wenku8Volume = { title: "", chapters: [] };
    for (const node of $("a[href]").toArray()) {
      const chapter = parseChapter($(node));
      if (chapter) fallback.chapters.push(chapter);
    }
    if (fallback.chapters.length) volumes.push(fallback);
  }

  return volumes.filter((volume) => volume.chapters.length > 0);
}

function selectedVolume(href: string): "all" | number {
  try {
    const value = new URL(href).searchParams.get("volume");
    if (value === "all" || value === null) return "all";
    const index = Number.parseInt(value, 10);
    return Number.isInteger(index) && index >= 0 ? index : "all";
  } catch {
    return "all";
  }
}

function inferImageMediaType(bytes: Uint8Array, declared?: string): string | undefined {
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return "image/png";
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "image/webp";
  }
  if (
    bytes.length >= 4 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38
  ) {
    return "image/gif";
  }
  const normalized = declared?.split(";")[0]?.trim().toLowerCase();
  return normalized?.startsWith("image/") ? normalized : undefined;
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
    let rateLimitRetries = 0;
    for (let pass = 0; pass < 5; pass++) {
      let retryWithSession = false;
      let rateLimited = false;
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
        if (response.status === 429 || response.status === 503) {
          rateLimited = true;
          continue;
        }
        if (response.ok || response.status === 403) {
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
            } else if (this.webSession && !forceSessionRefreshAttempted) {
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
      if (retryWithSession) continue;
      if (rateLimited && rateLimitRetries < 2) {
        rateLimitRetries++;
        await waitFor(1_000 * rateLimitRetries, signal);
        continue;
      }
      break;
    }
    if (authenticationRequired) throw new BookSourceError("blocked");
    if (blockedByChallenge) throw new BookSourceError("blocked");
    if (lastStatus === 403) throw new OpdsError("permission");
    throw new OpdsError("http");
  }

  private async requestImage(url: string, signal?: AbortSignal) {
    let response: Response;
    try {
      response = await this.fetcher(url, {
        headers: {
          Accept: "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
          "User-Agent": WENKU8_BROWSER_HEADERS["User-Agent"],
          Referer: `${this.base.origin}/`,
        },
        redirect: "follow",
        signal,
        timeoutMs: 30_000,
      });
    } catch {
      return undefined;
    }
    if (!response.ok) return undefined;
    const declaredLength = Number(response.headers.get("content-length") || 0);
    if (declaredLength > 10 * 1024 * 1024) return undefined;
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (!bytes.length || bytes.byteLength > 10 * 1024 * 1024) return undefined;
    const mediaType = inferImageMediaType(bytes, response.headers.get("content-type") || undefined);
    return mediaType ? { bytes, mediaType } : undefined;
  }

  private async loadCatalog(
    id: string,
    signal?: AbortSignal,
    catalogUrl?: string,
  ): Promise<Wenku8Catalog> {
    const target =
      catalogUrl ||
      new URL(`/novel/${Math.floor(Number(id) / 1000)}/${id}/index.htm`, this.base).href;
    const { html, url } = await this.requestHtml(target, signal);
    const volumes = parseWenku8Catalog(html, url);
    if (!volumes.length) throw new OpdsError("feed");
    return { volumes, url };
  }

  private async loadCover(id: string, catalog: Wenku8Catalog, signal?: AbortSignal) {
    const category = catalog.url.pathname.match(/\/novel\/(\d+)\//)?.[1];
    if (category) {
      const direct = await this.requestImage(
        `https://img.wenku8.com/image/${category}/${id}/${id}s.jpg`,
        signal,
      );
      if (direct) return direct;
    }

    try {
      const detailUrl = new URL(`/book/${id}.htm`, this.base).href;
      const { html, url } = await this.requestHtml(detailUrl, signal);
      const $ = load(html);
      const images = $("#content img[src], .bookimg img[src]").toArray();
      for (const node of images) {
        const src = $(node).attr("src");
        if (!src) continue;
        let imageUrl: string;
        try {
          imageUrl = new URL(src, url).href;
        } catch {
          continue;
        }
        const image = await this.requestImage(imageUrl, signal);
        if (image) return image;
      }
    } catch {
      // A missing cover must not prevent the EPUB from being downloaded.
    }
    return undefined;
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

  async getDownloadOptions(
    _book: Pick<BookSourceBook, "title" | "author">,
    download: Pick<BookSourceDownload, "href">,
    signal?: AbortSignal,
  ): Promise<BookSourceDownload[]> {
    const id = bookIdFromHref(download.href);
    if (!id) throw new OpdsError("download");
    const catalog = await this.loadCatalog(id, signal);
    const volumeCount = catalog.volumes.filter((volume) => volume.title).length;
    const base = `wenku8://book/${id}`;
    const label = volumeCount > 1 ? `整套 EPUB（${volumeCount} 卷）` : "整套 EPUB";
    const choices: BookSourceDownload[] = [
      {
        id: `${id}:epub:all`,
        href: `${base}?volume=all`,
        type: "application/epub+zip",
        format: "epub",
        title: label,
      },
    ];
    if (catalog.volumes.length > 1 || catalog.volumes.some((volume) => volume.title)) {
      catalog.volumes.forEach((volume, index) => {
        choices.push({
          id: `${id}:epub:volume-${index}`,
          href: `${base}?volume=${index}`,
          type: "application/epub+zip",
          format: "epub",
          title: volume.title || `第 ${index + 1} 卷`,
        });
      });
    }
    return choices;
  }

  async download(
    book: Pick<BookSourceBook, "title" | "author">,
    download: Pick<BookSourceDownload, "href">,
    signal?: AbortSignal,
  ): Promise<DownloadedBook> {
    const id = bookIdFromHref(download.href);
    if (!id) throw new OpdsError("download");
    const catalog = await this.loadCatalog(id, signal);
    const selection = selectedVolume(download.href);
    const volume = selection === "all" ? undefined : catalog.volumes[selection];
    if (selection !== "all" && !volume) throw new OpdsError("download");
    const selectedVolumes = volume ? [volume] : catalog.volumes;
    const chapterLinks = selectedVolumes.flatMap((item) => item.chapters);
    if (!chapterLinks.length) throw new OpdsError("feed");

    const chapters: Array<{ title: string; bodyHtml: string; sourceUrl: string }> = [];
    for (let start = 0; start < chapterLinks.length; start += WENKU8_CHAPTER_CONCURRENCY) {
      if (start > 0) await waitFor(WENKU8_CHAPTER_DELAY_MS, signal);
      const batch = chapterLinks.slice(start, start + WENKU8_CHAPTER_CONCURRENCY);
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

    const cover = await this.loadCover(id, catalog, signal);
    const title = volume?.title ? `${book.title} - ${volume.title}` : book.title;
    const bytes = await buildEpub(chapters, {
      title,
      author: book.author || undefined,
      language: "zh",
      source: catalog.url.href,
      cover,
    });
    if (bytes.byteLength > MAX_EPUB_BYTES) throw new OpdsError("size");
    return { bytes, format: "epub", filename: safeFilename(title) };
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
    getDownloadOptions: (book, download, signal) =>
      wrap(() => client.getDownloadOptions(book, download, signal)),
    download: (book, download, signal) => wrap(() => client.download(book, download, signal)),
  };
}
