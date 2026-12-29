/**
 * RSS subscription types.
 *
 * A feed is a synced record; each article becomes an EPUB book so the existing
 * reader / vectorization / file-sync pipelines apply unchanged.
 */

export type RssArticleStatus = "pending" | "fetched" | "failed";

export interface RssFeed {
  id: string;
  title: string;
  url: string;
  siteUrl?: string;
  /** OPML category path, used to round-trip exports. */
  folder?: string;
  /** book_group this feed's articles are filed under. */
  groupId?: string;
  /** Max articles kept per feed (newest first). */
  articleLimit: number;
  /** Fetch full article text from the source page (vs. the feed's summary). */
  fetchFullText: boolean;
  lastFetchedAt?: number;
  lastError?: string;
  addedAt: number;
  updatedAt: number;
  deletedAt?: number;
}

export interface RssArticle {
  id: string;
  feedId: string;
  guid: string;
  title: string;
  url?: string;
  author?: string;
  publishedAt?: number;
  /** books.id of the feed's rolling EPUB (shared by all its articles). */
  bookId?: string;
  status: RssArticleStatus;
  error?: string;
  /** Chapter body (XHTML fragment) used to rebuild the feed's EPUB. */
  content?: string;
  addedAt: number;
  updatedAt: number;
  deletedAt?: number;
}

/** The reserved group id that holds every feed's books. */
export const RSS_GROUP_ID = "rss";
export const RSS_GROUP_NAME = "RSS 订阅";
