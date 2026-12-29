import { eventBus } from "../utils/event-bus";
import {
  getDB,
  getDeviceId,
  insertTombstone,
  nextSyncVersion,
  nextUpdatedAt,
} from "./db-core";
import type { RssArticle, RssFeed } from "../types/rss";

interface RssFeedRow {
  id: string;
  title: string;
  url: string;
  site_url: string | null;
  folder: string | null;
  group_id: string | null;
  article_limit: number | null;
  fetch_full_text: number | null;
  last_fetched_at: number | null;
  last_error: string | null;
  added_at: number;
  updated_at: number;
  deleted_at: number | null;
}

interface RssArticleRow {
  id: string;
  feed_id: string;
  guid: string;
  title: string;
  url: string | null;
  author: string | null;
  published_at: number | null;
  book_id: string | null;
  status: string;
  error: string | null;
  content: string | null;
  added_at: number;
  updated_at: number;
  deleted_at: number | null;
}

function rowToFeed(row: RssFeedRow): RssFeed {
  return {
    id: row.id,
    title: row.title,
    url: row.url,
    siteUrl: row.site_url || undefined,
    folder: row.folder || undefined,
    groupId: row.group_id || undefined,
    articleLimit: row.article_limit ?? 50,
    fetchFullText: (row.fetch_full_text ?? 1) === 1,
    lastFetchedAt: row.last_fetched_at || undefined,
    lastError: row.last_error || undefined,
    addedAt: row.added_at,
    updatedAt: row.updated_at || row.added_at,
    deletedAt: row.deleted_at || undefined,
  };
}

function rowToArticle(row: RssArticleRow): RssArticle {
  return {
    id: row.id,
    feedId: row.feed_id,
    guid: row.guid,
    title: row.title,
    url: row.url || undefined,
    author: row.author || undefined,
    publishedAt: row.published_at || undefined,
    bookId: row.book_id || undefined,
    status: (row.status as RssArticle["status"]) || "pending",
    error: row.error || undefined,
    content: row.content || undefined,
    addedAt: row.added_at,
    updatedAt: row.updated_at || row.added_at,
    deletedAt: row.deleted_at || undefined,
  };
}

// ---------------------------------------------------------------------------
// Feeds
// ---------------------------------------------------------------------------

export async function getFeeds(options: { includeDeleted?: boolean } = {}): Promise<RssFeed[]> {
  const db = await getDB();
  const where = options.includeDeleted ? "" : "WHERE deleted_at IS NULL";
  const rows = await db.select<RssFeedRow>(
    `SELECT * FROM rss_feeds ${where} ORDER BY added_at ASC`,
  );
  return rows.map(rowToFeed);
}

export async function getFeed(id: string): Promise<RssFeed | null> {
  const db = await getDB();
  const rows = await db.select<RssFeedRow>("SELECT * FROM rss_feeds WHERE id = ?", [id]);
  return rows[0] ? rowToFeed(rows[0]) : null;
}

export async function findFeedByUrl(url: string): Promise<RssFeed | null> {
  const db = await getDB();
  const rows = await db.select<RssFeedRow>(
    "SELECT * FROM rss_feeds WHERE url = ? AND deleted_at IS NULL",
    [url],
  );
  return rows[0] ? rowToFeed(rows[0]) : null;
}

export async function insertFeed(feed: RssFeed): Promise<void> {
  const db = await getDB();
  const deviceId = await getDeviceId();
  const syncVersion = await nextSyncVersion(db, "rss_feeds");
  const now = Date.now();
  await db.execute(
    `INSERT OR REPLACE INTO rss_feeds (id, title, url, site_url, folder, group_id, article_limit, fetch_full_text, last_fetched_at, last_error, added_at, updated_at, deleted_at, sync_version, last_modified_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      feed.id,
      feed.title,
      feed.url,
      feed.siteUrl || null,
      feed.folder || null,
      feed.groupId || null,
      feed.articleLimit ?? 50,
      feed.fetchFullText ? 1 : 0,
      feed.lastFetchedAt || null,
      feed.lastError || null,
      feed.addedAt || now,
      now,
      feed.deletedAt || null,
      syncVersion,
      deviceId,
    ],
  );
  eventBus.emit("rss:changed", { kind: "feed", id: feed.id });
}

export async function updateFeed(id: string, updates: Partial<RssFeed>): Promise<void> {
  const db = await getDB();
  const sets: string[] = [];
  const values: unknown[] = [];
  const push = (col: string, val: unknown) => {
    sets.push(`${col} = ?`);
    values.push(val);
  };
  if (updates.title !== undefined) push("title", updates.title);
  if (updates.url !== undefined) push("url", updates.url);
  if (updates.siteUrl !== undefined) push("site_url", updates.siteUrl || null);
  if (updates.folder !== undefined) push("folder", updates.folder || null);
  if (updates.groupId !== undefined) push("group_id", updates.groupId || null);
  if (updates.articleLimit !== undefined) push("article_limit", updates.articleLimit);
  if (updates.fetchFullText !== undefined) push("fetch_full_text", updates.fetchFullText ? 1 : 0);
  if (updates.lastFetchedAt !== undefined) push("last_fetched_at", updates.lastFetchedAt || null);
  if (updates.lastError !== undefined) push("last_error", updates.lastError || null);
  if (sets.length === 0) return;

  const updatedAt = await nextUpdatedAt(db, "rss_feeds", id);
  const deviceId = await getDeviceId();
  push("updated_at", updatedAt);
  push("last_modified_by", deviceId);
  values.push(id);
  await db.execute(`UPDATE rss_feeds SET ${sets.join(", ")} WHERE id = ?`, values);
  eventBus.emit("rss:changed", { kind: "feed", id });
}

export async function deleteFeed(id: string): Promise<void> {
  const db = await getDB();
  await insertTombstone(db, id, "rss_feeds");
  await db.execute("DELETE FROM rss_feeds WHERE id = ?", [id]);
  eventBus.emit("rss:changed", { kind: "feed", id });
}

// ---------------------------------------------------------------------------
// Articles
// ---------------------------------------------------------------------------

export async function getArticlesByFeed(
  feedId: string,
  options: { includeDeleted?: boolean } = {},
): Promise<RssArticle[]> {
  const db = await getDB();
  const where = options.includeDeleted ? "" : "AND deleted_at IS NULL";
  const rows = await db.select<RssArticleRow>(
    `SELECT * FROM rss_articles WHERE feed_id = ? ${where} ORDER BY published_at DESC, added_at DESC`,
    [feedId],
  );
  return rows.map(rowToArticle);
}

export async function getArticle(id: string): Promise<RssArticle | null> {
  const db = await getDB();
  const rows = await db.select<RssArticleRow>("SELECT * FROM rss_articles WHERE id = ?", [id]);
  return rows[0] ? rowToArticle(rows[0]) : null;
}

export async function findArticleByGuid(
  feedId: string,
  guid: string,
): Promise<RssArticle | null> {
  const db = await getDB();
  const rows = await db.select<RssArticleRow>(
    "SELECT * FROM rss_articles WHERE feed_id = ? AND guid = ?",
    [feedId, guid],
  );
  return rows[0] ? rowToArticle(rows[0]) : null;
}

export async function insertArticle(article: RssArticle): Promise<void> {
  const db = await getDB();
  const deviceId = await getDeviceId();
  const syncVersion = await nextSyncVersion(db, "rss_articles");
  const now = Date.now();
  await db.execute(
    `INSERT OR REPLACE INTO rss_articles (id, feed_id, guid, title, url, author, published_at, book_id, status, error, content, added_at, updated_at, deleted_at, sync_version, last_modified_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      article.id,
      article.feedId,
      article.guid,
      article.title,
      article.url || null,
      article.author || null,
      article.publishedAt || null,
      article.bookId || null,
      article.status || "pending",
      article.error || null,
      article.content ?? null,
      article.addedAt || now,
      now,
      article.deletedAt || null,
      syncVersion,
      deviceId,
    ],
  );
}

export async function updateArticle(id: string, updates: Partial<RssArticle>): Promise<void> {
  const db = await getDB();
  const sets: string[] = [];
  const values: unknown[] = [];
  const push = (col: string, val: unknown) => {
    sets.push(`${col} = ?`);
    values.push(val);
  };
  if (updates.title !== undefined) push("title", updates.title);
  if (updates.url !== undefined) push("url", updates.url || null);
  if (updates.author !== undefined) push("author", updates.author || null);
  if (updates.publishedAt !== undefined) push("published_at", updates.publishedAt || null);
  if (updates.bookId !== undefined) push("book_id", updates.bookId || null);
  if (updates.status !== undefined) push("status", updates.status);
  if (updates.error !== undefined) push("error", updates.error || null);
  if (updates.content !== undefined) push("content", updates.content ?? null);
  if (sets.length === 0) return;

  const updatedAt = await nextUpdatedAt(db, "rss_articles", id);
  const deviceId = await getDeviceId();
  push("updated_at", updatedAt);
  push("last_modified_by", deviceId);
  values.push(id);
  await db.execute(`UPDATE rss_articles SET ${sets.join(", ")} WHERE id = ?`, values);
}

export async function deleteArticle(id: string): Promise<void> {
  const db = await getDB();
  await insertTombstone(db, id, "rss_articles");
  await db.execute("DELETE FROM rss_articles WHERE id = ?", [id]);
}

/**
 * List a feed's articles beyond its retention limit (oldest first). The caller
 * is responsible for removing them (and the generated EPUB + book row) so the
 * on-disk and snapshot footprint stays bounded.
 */
export async function getOverflowArticles(
  feedId: string,
  limit: number,
): Promise<Array<{ id: string; bookId: string | null }>> {
  const db = await getDB();
  const rows = await db.select<{ id: string; book_id: string | null }>(
    `SELECT id, book_id FROM rss_articles
     WHERE feed_id = ? AND deleted_at IS NULL
     ORDER BY published_at DESC, added_at DESC
     LIMIT -1 OFFSET ?`,
    [feedId, Math.max(0, limit)],
  );
  return rows.map((row) => ({ id: row.id, bookId: row.book_id }));
}
