/**
 * RSS subscription service — orchestrates fetching and EPUB generation.
 *
 * One subscription = ONE EPUB book (rolling): every article is a chapter and
 * the book is rebuilt when its article set changes. This keeps the file count,
 * book-row count and synced snapshot bounded by the number of feeds instead of
 * by the number of articles.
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
import { getDB } from "../db/database";
import { deleteBook, insertBook, updateBook } from "../db/book-queries";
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
const FETCH_TIMEOUT_MS = 15_000;
/** How many feeds to fetch at once. Keeps the host happy without being serial. */
const FETCH_CONCURRENCY = 6;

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

/** The single book that holds every article of a feed. */
function feedBookId(feed: RssFeed): string {
  return makeId("rssbook", feed.url);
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

async function writeBookFile(bookId: string, bytes: Uint8Array): Promise<string> {
  const platform = getPlatformService();
  // Match the app's own book-write path: resolve against the app data dir and
  // create the "books" directory before writing (Android File.write throws when
  // the parent dir is missing on a fresh install).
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
 * Turn a parsed item into a chapter, returning the chapter XHTML (full text
 * when enabled, else the feed summary). The body is stored on the article row
 * so the book can be rebuilt later without re-fetching every article.
 */
async function buildChapterContent(
  item: ParsedFeedItem,
  feed: RssFeed,
): Promise<{ title: string; bodyHtml: string }> {
  let bodyHtml = "";
  let extractedTitle: string | undefined;
  const articleUrl = resolveUrl(item.url, feed.siteUrl);

  if (feed.fetchFullText && articleUrl) {
    try {
      const page = await httpGetText(articleUrl);
      const extracted = extractReadableHtml(page, item.title);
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

  return { title: extractedTitle || item.title, bodyHtml };
}

/** Assemble the feed's current articles (newest-first) into book chapters. */
function articlesToChapters(articles: RssArticle[]): EpubChapterInput[] {
  return articles
    .filter((a) => a.content && a.content.trim().length > 0)
    .map((a) => ({
      title: a.title,
      bodyHtml: a.content as string,
      publishedAt: a.publishedAt ? new Date(a.publishedAt).toISOString() : undefined,
      author: a.author,
      sourceUrl: a.url,
    }));
}

/**
 * Rebuild (or create) the feed's single EPUB from its current articles and
 * upsert the book row. Returns the number of chapters written.
 */
export async function rebuildFeedBook(feed: RssFeed): Promise<number> {
  const articles = await getArticlesByFeed(feed.id); // newest-first, non-deleted
  const chapters = articlesToChapters(articles);
  const bookId = feedBookId(feed);
  const now = Date.now();

  if (chapters.length === 0) {
    // Nothing to show yet; drop any stale book.
    await deleteBook(bookId).catch(() => undefined);
    return 0;
  }

  const bytes = await buildEpub(chapters, {
    title: feed.title || feed.url,
    author: feed.title,
    source: feed.siteUrl || feed.url,
  });
  const relative = await writeBookFile(bookId, bytes);

  const existing = articles[0]?.bookId;
  const meta = {
    title: feed.title || feed.url,
    author: feed.title || "",
    language: "zh",
    description: feed.siteUrl,
    totalChapters: chapters.length,
  };

  if (existing === bookId) {
    await updateBook(bookId, { filePath: relative, meta });
  } else {
    const book: Book = {
      id: bookId,
      filePath: relative,
      format: "epub",
      meta,
      groupId: RSS_GROUP_ID,
      addedAt: now,
      updatedAt: now,
      progress: 0,
      isVectorized: false,
      vectorizeProgress: 0,
      tags: [],
      syncStatus: "local",
    };
    await insertBook(book).catch(async (err) => {
      // Already exists (e.g. first rebuild after migration) -> update instead.
      void err;
      await updateBook(bookId, { filePath: relative, meta });
    });
  }

  // Point every article at the shared book so deletes/cleanup stay consistent.
  for (const article of articles) {
    if (article.bookId !== bookId) {
      await updateArticle(article.id, { bookId });
    }
  }

  return chapters.length;
}

/**
 * Fetch one feed, store any new articles (with their chapter body), then rebuild
 * the feed's single EPUB. Never throws — errors are recorded on the feed.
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

    if (parsed.title && (!feed.title || feed.title === feed.url)) {
      await updateFeed(feed.id, { title: parsed.title, siteUrl: parsed.siteUrl });
      feed = { ...feed, title: parsed.title, siteUrl: parsed.siteUrl };
    }

    const sortedItems = parsed.items
      .slice()
      .sort((a, b) => (b.publishedAt ?? 0) - (a.publishedAt ?? 0));
    // Feeds occasionally repeat a guid; keep only the first occurrence so we
    // never try to insert the same article id twice in one pass.
    const seenGuids = new Set<string>();
    const items = sortedItems.filter((item) => {
      const guid = item.guid?.trim();
      if (!guid || seenGuids.has(guid)) return false;
      seenGuids.add(guid);
      return true;
    });

    for (const item of items) {
      const guid = item.guid?.trim();
      if (!guid) continue;
      const existing = await findArticleByGuid(feed.id, guid);
      if (existing && existing.status === "fetched" && existing.content) continue;

      const articleId = existing?.id ?? makeId("rssart", `${feed.id}:${guid}`);
      const now = Date.now();
      if (!existing) {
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
      }

      try {
        const { title, bodyHtml } = await buildChapterContent(item, feed);
        await updateArticle(articleId, { status: "fetched", content: bodyHtml, title });
        result.generated++;
      } catch (err) {
        result.failed++;
        await updateArticle(articleId, {
          status: "failed",
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    try {
      await trimFeed(feed);
    } catch (err) {
      throw new Error(`修剪旧文章失败: ${err instanceof Error ? err.message : String(err)}`);
    }
    try {
      await rebuildFeedBook(feed);
    } catch (err) {
      throw new Error(`生成电子书失败: ${err instanceof Error ? err.message : String(err)}`);
    }
    await updateFeed(feed.id, { lastFetchedAt: Date.now(), lastError: undefined });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    result.error = message;
    await updateFeed(feed.id, { lastError: message });
  }
  return result;
}

/**
 * Remove RSS-group books that no longer belong to any feed. Cleans up the
 * per-article books created by earlier versions (before the rolling-book model).
 */
export async function cleanupOrphanRssBooks(): Promise<number> {
  const feeds = await getFeeds();
  const expected = new Set(feeds.map((f) => feedBookId(f)));
  const db = await getDB();
  const rows = await db.select<{ id: string }>(
    "SELECT id FROM books WHERE group_id = ? AND deleted_at IS NULL",
    [RSS_GROUP_ID],
  );
  const platform = getPlatformService();
  const appData = await platform.getAppDataDir();
  let removed = 0;
  for (const row of rows) {
    if (expected.has(row.id)) continue;
    const rel = canonicalBookFilePath(row.id, undefined, "epub");
    const abs = await platform.joinPath(appData, rel);
    await platform.deleteFile(abs).catch(() => undefined);
    await deleteBook(row.id).catch(() => undefined);
    removed++;
  }
  return removed;
}

/** Fetch every subscribed feed (sequentially — gentle on the network/host). */
export async function fetchAllFeeds(): Promise<FetchFeedResult[]> {
  const feeds = await getFeeds();
  const results: FetchFeedResult[] = new Array(feeds.length);
  let next = 0;
  // Fetch several feeds at once. Serially, N feeds each waiting on their own
  // article fetches can take many minutes and looks like a hang.
  const workers = new Array(Math.min(FETCH_CONCURRENCY, feeds.length)).fill(0).map(async () => {
    for (;;) {
      const index = next++;
      if (index >= feeds.length) return;
      try {
        results[index] = await fetchFeed(feeds[index]);
      } catch (err) {
        results[index] = {
          feedId: feeds[index].id,
          title: feeds[index].title,
          newArticles: 0,
          generated: 0,
          failed: 0,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    }
  });
  await Promise.all(workers);
  // Sweep away any per-article books left by the pre-rolling-book model.
  await cleanupOrphanRssBooks().catch(() => undefined);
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
 * Enforce a feed's retention limit: drop the oldest article rows beyond the
 * limit. Their content lives inside the shared EPUB, which is rebuilt right
 * after, so removing the rows is enough (no per-article file to delete).
 */
export async function trimFeed(feed: RssFeed): Promise<number> {
  const overflow = await getOverflowArticles(feed.id, feed.articleLimit);
  for (const article of overflow) {
    await deleteArticle(article.id);
  }
  return overflow.length;
}

/** Remove a feed, its single EPUB book and all of its article rows. */
export async function removeFeed(feedId: string): Promise<void> {
  const feeds = await getFeeds();
  const feed = feeds.find((f) => f.id === feedId);
  if (feed) {
    const bookId = feedBookId(feed);
    const platform = getPlatformService();
    const appData = await platform.getAppDataDir();
    const rel = canonicalBookFilePath(bookId, undefined, "epub");
    const abs = await platform.joinPath(appData, rel);
    await platform.deleteFile(abs).catch(() => undefined);
    await deleteBook(bookId).catch(() => undefined);
  }
  const articles = await getArticlesByFeed(feedId, { includeDeleted: true });
  for (const article of articles) {
    await deleteArticle(article.id);
  }
  const { deleteFeed } = await import("../db/rss-queries");
  await deleteFeed(feedId);
}
