import { describe, expect, it, vi } from "vitest";

// Emulate an Android-like FS: writeFile throws if the parent dir was not
// created. Records mkdir/write calls so we can assert ordering.
const created = new Set<string>();
const writes: string[] = [];
const platform = {
  getAppDataDir: async () => "file:///data/book/Documents/",
  getDataDir: async () => "file:///data/book/Documents/",
  joinPath: async (...parts: string[]) => {
    const joined = parts.join("/");
    const m = joined.match(/^(file:\/\/)(\/.*)/);
    return m ? m[1] + m[2].replace(/\/+/g, "/") : joined.replace(/\/+/g, "/");
  },
  mkdir: vi.fn(async (dir: string) => {
    created.add(dir.replace(/\/+$/, ""));
  }),
  writeFile: vi.fn(async (path: string) => {
    const dir = path.slice(0, path.lastIndexOf("/"));
    if (!created.has(dir.replace(/\/+$/, ""))) {
      throw new Error(`Parent directory missing: ${dir}`);
    }
    writes.push(path);
  }),
  deleteFile: async () => undefined,
};

vi.mock("../services/platform", () => ({ getPlatformService: () => platform }));
vi.mock("../db/rss-queries", () => ({
  getFeeds: vi.fn(async () => []),
  insertArticle: vi.fn(),
  insertFeed: vi.fn(),
  findArticleByGuid: vi.fn(async () => null),
  findFeedByUrl: vi.fn(async () => null),
  updateArticle: vi.fn(),
  updateFeed: vi.fn(),
  getArticlesByFeed: vi.fn(async () => []),
  deleteArticle: vi.fn(),
  getOverflowArticles: vi.fn(async () => []),
}));
vi.mock("../db/book-queries", () => ({ insertBook: vi.fn(), deleteBook: vi.fn() }));
vi.mock("../db/group-queries", () => ({ ensureRssGroup: vi.fn(async () => "rss") }));

import { fetchFeed } from "./rss-service";
import type { RssFeed } from "../types/rss";

const FEED_XML = `<?xml version="1.0"?>
<rss version="2.0"><channel><title>源</title><link>https://e.com</link>
<item><title>文章一</title><link>https://e.com/p/1</link><guid>g1</guid></item>
</channel></rss>`;

const ARTICLE_HTML = `<html><body><article><h1>文章一</h1><p>${"正文。".repeat(200)}</p></article></body></html>`;

// Stub global fetch via the platform.fetch used by httpGetText — but httpGetText
// uses platform.fetch, so add it:
(platform as Record<string, unknown>).fetch = vi.fn(async (url: string) => ({
  ok: true,
  status: 200,
  text: async () => (url.includes("rss") ? FEED_XML : ARTICLE_HTML),
}));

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

describe("fetchFeed writes article EPUBs into books/", () => {
  it("creates the books dir before writing and reports success", async () => {
    created.clear();
    writes.length = 0;
    const result = await fetchFeed(feed);
    expect(result.generated).toBe(1);
    expect(result.failed).toBe(0);
    expect(writes.some((p) => p.includes("/books/"))).toBe(true);
  });
});
