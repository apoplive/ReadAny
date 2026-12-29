/**
 * RSS subscription service — orchestrates fetching, EPUB generation and
 * library insertion. Article bodies become real EPUB books filed under the
 * reserved RSS group, so the existing reader/sync/vectorization pipelines apply.
 */
import {
  deleteArticle,
  getArticlesByFeed,
  getFeeds,
  insertArticle,
  insertFeed,
  findArticleByGuid,
  findFeedByUrl,
  getOverflowArticles,
  updateArticle,
  updateFeed,
} from "../db/rss-queries";
import { deleteBook, insertBook } from "../db/book-queries";
import { ensureRssGroup } from "../db/group-queries";
import { canonicalBookFilePath } from "../sync/local-book-paths";
import { getPlatformService } from "../services/platform";
import type { Book } from "../types";
import type { RssArticle, RssFeed } from "../types/rss";
import { RSS_GROUP_ID } from "../types/rss";
import { buildEpub, type EpubChapterInput } from "./epub-builder";
import { parseFeedXml, type ParsedFeedItem } from "./feed-parser";
import { extractReadableHtml } from "./readability";

export interface FetchFeedResult {
  feedId: string;
  title: string;
  newArticles: number;
  generated: number;
  failed: number;
  error?: string;
}

const DEFAULT_UA =
  "Mozilla/5.0 (compatible; ReadAny/1.0; +https://github.com/codedogQBY/ReadAny)";
const FETCH_TIMEOUT_MS = 30_000;

function stableId(input: string): string {
  // djb2 — stable across platforms, good enough for ids.
  let hash = 5381;
  for (let i = 0; i < input.length; i++) {
    hash = ((hash << 5) + hash + input.charCodeAt(i)) | 0;
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function makeId(prefix: string, seed: string): string {
  return `${prefix}_${stableId(seed)}_${seed.length.toString(16)}`;
}

async function httpGetText(url: string): Promise<string> {
  const platform = getPlatformService();
  const res = await platform.fetch(url, {
    headers: { "User-Agent": DEFAULT_UA, Accept: "*/*" },
    timeoutMs: FETCH_TIMEOUT_MS,
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} for ${url}`);
  }
  return res.text();
}

/** Resolve a possibly-relative feed/article URL against the feed's base. */
function resolveUrl(url: string | undefined, base: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    return new URL(url, base || undefined).toString();
  } catch {
    return url;
  }
}

/** Turn a parsed item into chapter XHTML (full text when enabled, else summary). */
async function buildChapter(item: ParsedFeedItem, feed: RssFeed): Promise<EpubChapterInput> {
  let bodyHtml = "";
  let extractedTitle: string | undefined;

  const articleUrl = resolveUrl(item.url, feed.siteUrl);

  if (feed.fetchFullText && articleUrl) {
    try {
      const page = await httpGetText(articleUrl);
      const extracted = extractReadableHtml(page, item.title);
      // Require a minimum content length; otherwise fall back to the feed body.
      if (extracted.textLength >= 200) {
        bodyHtml = extracted.html;
        extractedTitle = extracted.title;
      }
    } catch {
      // Fall through to the feed-provided content.
    }
  }

  if (!bodyHtml) {
    bodyHtml = item.contentHtml || item.summaryHtml || "<p>（无法获取正文）</p>";
  }

  return {
    title: extractedTitle || item.title,
    bodyHtml,
    publishedAt: item.publishedAt ? new Date(item.publishedAt).toISOString() : undefined,
    author: item.author,
    sourceUrl: articleUrl,
  };
}

async function writeBookFile(bookId: string, bytes: Uint8Array): Promise<string> {
  const platform = getPlatformService();
  // Match the app's own book-write path: resolve against the app data dir and
  // create the "books" directory (nested) before writing. On Android a fresh
  // install has no books/ dir yet, and File.write() throws if the parent is
  // missing — which is why every article used to fail.
  const appData = await platform.getAppDataDir();
  const relative = canonicalBookFilePath(bookId, undefined, "epub");
  const absolute = await platform.joinPath(appData, relative);
  const dir = absolute.slice(0, absolute.lastIndexOf("/"));
  if (dir) {
    await platform.mkdir(dir);
  }
  await platform.writeFile(absolute, bytes);
  return relative;
}

/**
 * Fetch one feed and materialize new articles as EPUB books.
 * Never throws — errors are recorded on the feed and returned.
 */
export async function fetchFeed(feed: RssFeed): Promise<FetchFeedResult> {
  const result: FetchFeedResult = {
    feedId: feed.id,
    title: feed.title,
    newArticles: 0,
    generated: 0,
    failed: 0,
  };
  try {
    await ensureRssGroup();
    const xml = await httpGetText(feed.url);
    const parsed = parseFeedXml(xml, feed.url);

    // Update feed metadata if the title was missing/placeholder.
    if (parsed.title && (!feed.title || feed.title === feed.url)) {
      await updateFeed(feed.id, { title: parsed.title, siteUrl: parsed.siteUrl });
    }

    // Newest-first; cap to the feed's article limit on insertion.
    const items = parsed.items.slice().sort((a, b) => (b.publishedAt ?? 0) - (a.publishedAt ?? 0));

    for (const item of items) {
      const guid = item.guid?.trim();
      if (!guid) continue;
      const existing = await findArticleByGuid(feed.id, guid);
      if (existing) continue;

      const articleId = makeId("rssart", `${feed.id}:${guid}`);
      const now = Date.now();
      const article: RssArticle = {
        id: articleId,
        feedId: feed.id,
        guid,
        title: item.title,
        url: resolveUrl(item.url, feed.siteUrl),
        author: item.author,
        publishedAt: item.publishedAt,
        status: "pending",
        addedAt: now,
        updatedAt: now,
      };
      await insertArticle(article);
      result.newArticles++;

      try {
        const chapter = await buildChapter(item, feed);
        const bookId = makeId("rssbook", `${feed.id}:${guid}`);
        const bytes = await buildEpub([chapter], {
          title: feed.title || chapter.title,
          author: feed.title,
          source: feed.siteUrl || feed.url,
          description: parsed.description,
        });
        const relative = await writeBookFile(bookId, bytes);
        const book: Book = {
          id: bookId,
          filePath: relative,
          format: "epub",
          meta: {
            title: chapter.title,
            author: chapter.author || feed.title || "",
            language: "zh",
            publishDate: chapter.publishedAt,
            description: parsed.description,
          },
          groupId: RSS_GROUP_ID,
          addedAt: now,
          updatedAt: now,
          progress: 0,
          isVectorized: false,
          vectorizeProgress: 0,
          tags: [],
          syncStatus: "local",
        };
        await insertBook(book);
        await updateArticle(articleId, { status: "fetched", bookId });
        result.generated++;
      } catch (err) {
        result.failed++;
        await updateArticle(articleId, {
          status: "failed",
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    await trimFeed(feed);
    await updateFeed(feed.id, { lastFetchedAt: Date.now(), lastError: undefined });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    result.error = message;
    await updateFeed(feed.id, { lastError: message });
  }
  return result;
}

/** Fetch every subscribed feed (sequentially — gentle on the network/host). */
export async function fetchAllFeeds(): Promise<FetchFeedResult[]> {
  const feeds = await getFeeds();
  const results: FetchFeedResult[] = [];
  for (const feed of feeds) {
    results.push(await fetchFeed(feed));
  }
  return results;
}

// ---------------------------------------------------------------------------
// Subscription management
// ---------------------------------------------------------------------------

export async function addFeed(input: {
  url: string;
  title?: string;
  folder?: string;
  fetchFullText?: boolean;
  articleLimit?: number;
}): Promise<RssFeed> {
  const url = input.url.trim();
  if (!/^https?:\/\//i.test(url)) {
    throw new Error("Feed URL must start with http:// or https://");
  }
  const existing = await findFeedByUrl(url);
  if (existing) return existing;

  await ensureRssGroup();
  const now = Date.now();
  const feed: RssFeed = {
    id: makeId("rssfeed", url),
    title: input.title?.trim() || url,
    url,
    folder: input.folder,
    groupId: RSS_GROUP_ID,
    articleLimit: input.articleLimit ?? 50,
    fetchFullText: input.fetchFullText ?? true,
    addedAt: now,
    updatedAt: now,
  };
  await insertFeed(feed);
  return feed;
}

/** Import feeds from OPML text. Returns how many were added vs. skipped. */
export async function importOpml(
  opmlXml: string,
  options: { fetchFullText?: boolean; articleLimit?: number } = {},
): Promise<{ added: RssFeed[]; skipped: number }> {
  const { parseOpml } = await import("./opml");
  const doc = parseOpml(opmlXml);
  const added: RssFeed[] = [];
  let skipped = 0;
  for (const outline of doc.outlines) {
    if (!outline.xmlUrl) {
      skipped++;
      continue;
    }
    try {
      const feed = await addFeed({
        url: outline.xmlUrl,
        title: outline.title,
        folder: outline.folder,
        fetchFullText: options.fetchFullText,
        articleLimit: options.articleLimit,
      });
      added.push(feed);
    } catch {
      skipped++;
    }
  }
  return { added, skipped };
}

/** Export all subscriptions as OPML text. */
export async function exportOpml(): Promise<string> {
  const { buildOpml } = await import("./opml");
  const feeds = await getFeeds();
  return buildOpml(
    feeds.map((f) => ({ title: f.title, url: f.url, siteUrl: f.siteUrl, folder: f.folder })),
  );
}

/**
 * Delete one article's generated EPUB (on disk) and its book row, then the
 * article index row. Book deletion goes through deleteBook so the removal is
 * tombstoned and propagates to other devices.
 */
async function deleteArticleWithFiles(article: { id: string; bookId?: string | null }): Promise<void> {
  if (article.bookId) {
    const platform = getPlatformService();
    const dataDir = await platform.getDataDir();
    const rel = canonicalBookFilePath(article.bookId, undefined, "epub");
    const abs = await platform.joinPath(dataDir, rel);
    await platform.deleteFile(abs).catch(() => undefined);
    await deleteBook(article.bookId).catch(() => undefined);
  }
  await deleteArticle(article.id);
}

/**
 * Enforce a feed's retention limit: remove the oldest articles (with their EPUB
 * files and book rows) so neither local disk nor the synced snapshot grows
 * without bound as a subscription accumulates history.
 */
export async function trimFeed(feed: RssFeed): Promise<number> {
  const overflow = await getOverflowArticles(feed.id, feed.articleLimit);
  for (const article of overflow) {
    await deleteArticleWithFiles(article);
  }
  return overflow.length;
}

/** Remove a feed and its articles + generated EPUB files. */
export async function removeFeed(feedId: string): Promise<void> {
  const articles = await getArticlesByFeed(feedId, { includeDeleted: true });
  for (const article of articles) {
    await deleteArticleWithFiles(article);
  }
  const { deleteFeed } = await import("../db/rss-queries");
  await deleteFeed(feedId);
}
