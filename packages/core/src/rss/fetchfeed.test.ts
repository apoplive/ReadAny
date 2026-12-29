import { describe, expect, it, vi } from "vitest";

// Verify that fetching a feed with several articles produces ONE book whose
// EPUB contains one chapter per article (rolling-book model).
const articles: Record<string, unknown>[] = [];
const books: Record<string, unknown>[] = [];
const writes: Array<{ path: string; bytes: number }> = [];

const platform = {
  getAppDataDir: async () => "file:///data/Documents/",
  getDataDir: async () => "file:///data/Documents/",
  joinPath: async (...parts: string[]) => {
    const joined = parts.join("/");
    const m = joined.match(/^(file:\/\/)(\/.*)/);
    return m ? m[1] + m[2].replace(/\/+/g, "/") : joined.replace(/\/+/g, "/");
  },
  mkdir: vi.fn(async () => undefined),
  writeFile: vi.fn(async (path: string, bytes: Uint8Array) => {
    writes.push({ path, bytes: bytes.byteLength });
  }),
  deleteFile: async () => undefined,
  fetch: vi.fn(async (url: string) => ({
    ok: true,
    status: 200,
    text: async () =>
      url.includes("rss")
        ? FEED
        : `<html><body><article><h1>t</h1><p>${"正文段落。".repeat(120)}</p></article></body></html>`,
  })),
};

vi.mock("../services/platform", () => ({ getPlatformService: () => platform }));
vi.mock("../db/rss-queries", () => ({
  findArticleByGuid: vi.fn(async (_f: string, guid: string) =>
    articles.find((a) => a.guid === guid) ?? null,
  ),
  insertArticle: vi.fn(async (a: Record<string, unknown>) => {
    articles.push({ ...a });
  }),
  updateArticle: vi.fn(async (id: string, patch: Record<string, unknown>) => {
    const a = articles.find((x) => x.id === id);
    if (a) Object.assign(a, patch);
  }),
  getArticlesByFeed: vi.fn(async () =>
    articles
      .filter((a) => a.status === "fetched")
      .sort((a, b) => ((b.publishedAt as number) ?? 0) - ((a.publishedAt as number) ?? 0)),
  ),
  getFeeds: vi.fn(async () => []),
  getOverflowArticles: vi.fn(async () => []),
  deleteArticle: vi.fn(),
  insertFeed: vi.fn(),
  findFeedByUrl: vi.fn(async () => null),
  updateFeed: vi.fn(),
}));
vi.mock("../db/book-queries", () => ({
  insertBook: vi.fn(async (b: Record<string, unknown>) => {
    books.push({ ...b });
  }),
  updateBook: vi.fn(),
  deleteBook: vi.fn(async () => undefined),
}));
vi.mock("../db/group-queries", () => ({ ensureRssGroup: vi.fn(async () => "rss") }));

import { fetchFeed } from "./rss-service";
import type { RssFeed } from "../types/rss";

const FEED = `<?xml version="1.0"?>
<rss version="2.0"><channel><title>源</title><link>https://e.com</link>
<item><title>文章一</title><link>https://e.com/p/1</link><guid>g1</guid><pubDate>Mon, 01 Jan 2024 10:00:00 GMT</pubDate></item>
<item><title>文章二</title><link>https://e.com/p/2</link><guid>g2</guid><pubDate>Sun, 31 Dec 2023 10:00:00 GMT</pubDate></item>
<item><title>文章三</title><link>https://e.com/p/3</link><guid>g3</guid><pubDate>Sat, 30 Dec 2023 10:00:00 GMT</pubDate></item>
</channel></rss>`;

const feed: RssFeed = {
  id: "f1",
  title: "源",
  url: "https://e.com/rss",
  siteUrl: "https://e.com",
  articleLimit: 50,
  fetchFullText: true,
  addedAt: 0,
  updatedAt: 0,
};

describe("fetchFeed rolling book", () => {
  it("creates exactly one book for the feed", async () => {
    articles.length = 0;
    books.length = 0;
    writes.length = 0;
    const result = await fetchFeed(feed);
    expect(result.generated).toBe(3);
    expect(books).toHaveLength(1);
    expect(writes).toHaveLength(1); // one EPUB written
    expect(writes[0].path).toContain("/books/");
    const meta = books[0].meta as { totalChapters: number };
    expect(meta.totalChapters).toBe(3);
  });

  it("reuses the same book id across rebuilds", async () => {
    books.length = 0;
    await fetchFeed(feed);
    // All articles must share the single book id.
    const ids = new Set(articles.map((a) => a.bookId));
    expect(ids.size).toBe(1);
  });
});
