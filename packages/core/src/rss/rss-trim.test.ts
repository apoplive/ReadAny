import { describe, expect, it, vi } from "vitest";

// trimFeed now only removes overflow article rows (content lives inside the
// shared feed EPUB, rebuilt afterwards).
const deleted: string[] = [];
vi.mock("../db/rss-queries", () => ({
  getOverflowArticles: vi.fn(async (_feedId: string, limit: number) => {
    const total = 6;
    const overflow = [];
    for (let i = limit; i < total; i++) overflow.push({ id: `art-${i}`, bookId: "shared" });
    return overflow;
  }),
  deleteArticle: vi.fn(async (id: string) => {
    deleted.push(id);
  }),
  getArticlesByFeed: vi.fn(async () => []),
  getFeeds: vi.fn(async () => []),
  insertArticle: vi.fn(),
  insertFeed: vi.fn(),
  findArticleByGuid: vi.fn(async () => null),
  findFeedByUrl: vi.fn(async () => null),
  updateArticle: vi.fn(),
  updateFeed: vi.fn(),
}));
vi.mock("../db/book-queries", () => ({
  insertBook: vi.fn(),
  updateBook: vi.fn(),
  deleteBook: vi.fn(async () => undefined),
}));
vi.mock("../db/group-queries", () => ({ ensureRssGroup: vi.fn(async () => "rss") }));
vi.mock("../services/platform", () => ({
  getPlatformService: () => ({
    getAppDataDir: async () => "file:///data/Documents/",
    getDataDir: async () => "file:///data/Documents/",
    joinPath: async (...p: string[]) => p.join("/"),
    deleteFile: async () => undefined,
    mkdir: async () => undefined,
    writeFile: async () => undefined,
  }),
}));

import { trimFeed } from "./rss-service";
import type { RssFeed } from "../types/rss";

const feed: RssFeed = {
  id: "f1",
  title: "T",
  url: "https://x/rss",
  articleLimit: 4,
  fetchFullText: true,
  addedAt: 0,
  updatedAt: 0,
};

describe("trimFeed", () => {
  it("removes articles beyond the retention limit", async () => {
    deleted.length = 0;
    const removed = await trimFeed(feed);
    expect(removed).toBe(2); // 6 total, limit 4
    expect(deleted).toEqual(["art-4", "art-5"]);
  });

  it("removes nothing when within the limit", async () => {
    deleted.length = 0;
    const removed = await trimFeed({ ...feed, articleLimit: 10 });
    expect(removed).toBe(0);
    expect(deleted).toEqual([]);
  });
});
