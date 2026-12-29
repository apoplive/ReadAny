import { describe, expect, it, vi } from "vitest";

// A feed that repeats the same guid must not attempt a duplicate insert, and a
// second fetch of the same feed (same guids) must not re-insert either.
const insertedIds: string[] = [];
const articles: Record<string, unknown>[] = [];

vi.mock("../services/platform", () => ({
  getPlatformService: () => ({
    getAppDataDir: async () => "file:///d/",
    getDataDir: async () => "file:///d/",
    joinPath: async (...p: string[]) => p.join("/"),
    mkdir: async () => undefined,
    writeFile: async () => undefined,
    deleteFile: async () => undefined,
    fetch: vi.fn(async (url: string) => ({
      ok: true,
      status: 200,
      text: async () =>
        url.includes("rss")
          ? FEED
          : `<html><body><article><p>${"正文。".repeat(120)}</p></article></body></html>`,
    })),
  }),
}));
vi.mock("../db/rss-queries", () => ({
  findArticleByGuid: vi.fn(async (_f: string, guid: string) =>
    articles.find((a) => a.guid === guid) ?? null,
  ),
  insertArticle: vi.fn(async (a: Record<string, unknown>) => {
    insertedIds.push(a.id as string);
    articles.push({ ...a });
  }),
  updateArticle: vi.fn(async (id: string, patch: Record<string, unknown>) => {
    const a = articles.find((x) => x.id === id);
    if (a) Object.assign(a, patch);
  }),
  getArticlesByFeed: vi.fn(async () =>
    articles.filter((a) => a.status === "fetched"),
  ),
  getFeeds: vi.fn(async () => []),
  getOverflowArticles: vi.fn(async () => []),
  deleteArticle: vi.fn(),
  insertFeed: vi.fn(),
  findFeedByUrl: vi.fn(async () => null),
  updateFeed: vi.fn(),
}));
vi.mock("../db/book-queries", () => ({
  insertBook: vi.fn(async () => undefined),
  updateBook: vi.fn(async () => undefined),
  deleteBook: vi.fn(async () => undefined),
}));
vi.mock("../db/group-queries", () => ({ ensureRssGroup: vi.fn(async () => "rss") }));

import { fetchFeed } from "./rss-service";
import type { RssFeed } from "../types/rss";

// Same guid twice in one feed payload.
const FEED = `<?xml version="1.0"?>
<rss version="2.0"><channel><title>源</title><link>https://e.com</link>
<item><title>一</title><link>https://e.com/1</link><guid>dup</guid></item>
<item><title>一(重复)</title><link>https://e.com/1</link><guid>dup</guid></item>
<item><title>二</title><link>https://e.com/2</link><guid>two</guid></item>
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

describe("fetchFeed duplicate guids", () => {
  it("inserts each distinct guid once", async () => {
    articles.length = 0;
    insertedIds.length = 0;
    await fetchFeed(feed);
    expect(insertedIds).toHaveLength(2); // dup + two
    expect(new Set(insertedIds).size).toBe(2);
  });

  it("does not re-insert on a repeated fetch", async () => {
    insertedIds.length = 0;
    await fetchFeed(feed);
    expect(insertedIds).toHaveLength(0);
  });
});
