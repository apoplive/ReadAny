import { describe, expect, it, vi } from "vitest";
import type { Book } from "../types";
import { fetchBookExternalInfo } from "./book-external-info";
import { type IPlatformService, setPlatformService } from "./platform";

const book = {
  id: "book-dune",
  filePath: "/books/dune.epub",
  format: "epub",
  meta: { title: "Dune", author: "Frank Herbert" },
  addedAt: 1,
  updatedAt: 1,
  progress: 0,
  isVectorized: false,
  vectorizeProgress: 0,
  tags: [],
  syncStatus: "local",
} satisfies Book;

function createPlatform() {
  const cache = new Map<string, string>();
  const fetch = vi.fn(async (url: string, _init?: RequestInit) => {
    if (url.includes("m.douban.com/rexxar/api/v2/search/subjects")) {
      return new Response(
        JSON.stringify({
          subjects: {
            items: [
              {
                target: {
                  id: "123",
                  title: "Dune",
                  abstract: "",
                  card_subtitle: "Frank Herbert / Ace / 1990",
                  rating: { value: 8.6, count: 1200 },
                },
              },
            ],
          },
        }),
      );
    }
    if (url === "https://m.douban.com/rexxar/api/v2/book/123") {
      return new Response(
        JSON.stringify({
          id: "123",
          title: "Dune",
          rating: { value: 8.6, count: 1200 },
          author_intro: "American science-fiction author.",
        }),
      );
    }
    if (url.startsWith("https://m.douban.com/rexxar/api/v2/book/123/reviews")) {
      return new Response(
        JSON.stringify({
          reviews: [
            {
              id: "review-123",
              abstract: "A landmark of science fiction.",
              user: { name: "Reader One" },
              create_time: "2024-01-02 03:04:05",
              url: "https://book.douban.com/review/123/",
            },
          ],
        }),
      );
    }
    if (url.includes("search.douban.com")) {
      return new Response(
        `<script>window.__DATA__ = ${JSON.stringify({
          items: [
            {
              id: "123",
              title: "Dune",
              abstract: "Frank Herbert / Ace / 1990",
              url: "https://book.douban.com/subject/123/",
              rating: { value: 8.6, count: 1200 },
            },
          ],
        })};</script>`,
      );
    }
    if (url === "https://book.douban.com/subject/123/") {
      return new Response(`
        <span>作者简介</span>
        <div class="intro"><p>American science-fiction author.</p></div>
        <li class="comment-item">
          <span class="comment-info"><a>Reader One</a></span>
          <p class="comment-content"><span class="short">A landmark of science fiction.</span></p>
        </li>
      `);
    }
    if (url.includes("goodreads.com/book/auto_complete")) {
      return new Response(
        JSON.stringify([
          {
            bookId: "44767458",
            bookUrl: "/book/show/44767458-dune",
            bookTitleBare: "Dune",
            avgRating: "4.29",
            ratingsCount: 1748580,
            author: { name: "Frank Herbert" },
          },
        ]),
      );
    }
    if (url === "https://www.goodreads.com/book/show/44767458-dune") {
      const data = {
        props: {
          pageProps: {
            apolloState: {
              "Review:1": {
                __typename: "Review",
                id: "review-1",
                text: "Loved this book.",
                rating: 5,
                createdAt: 1700000000000,
                likeCount: 12,
                creator: { __ref: "User:1" },
              },
              "User:1": { __typename: "User", name: "Alice" },
            },
          },
        },
      };
      return new Response(
        `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify(data)}</script>`,
      );
    }
    if (url.includes("weread.qq.com")) {
      return new Response(
        JSON.stringify({
          books: [
            {
              bookInfo: {
                bookId: "1",
                title: "Dune",
                author: "Frank Herbert",
                readerLink: "https://weread.qq.com/web/reader/1",
                newRating: 900,
                newRatingCount: 321,
                newRatingDetail: { title: "神作" },
              },
            },
          ],
        }),
      );
    }
    return new Response(null, { status: 404 });
  });
  const platform = {
    platformType: "desktop",
    isDesktop: true,
    isMobile: false,
    fetch,
    kvGetItem: vi.fn(async (key: string) => cache.get(key) ?? null),
    kvSetItem: vi.fn(async (key: string, value: string) => {
      cache.set(key, value);
    }),
  } as unknown as IPlatformService;
  return { platform, fetch };
}

describe("book external info", () => {
  it("collects Douban, Goodreads, and WeChat Read data and caches the result", async () => {
    const { platform, fetch } = createPlatform();
    setPlatformService(platform);

    const info = await fetchBookExternalInfo(book);

    expect(info.authorBio).toBe("American science-fiction author.");
    expect(info.ratings).toHaveLength(3);
    expect(info.ratings.find((item) => item.source === "douban")).toMatchObject({
      score: 8.6,
      maxScore: 10,
      count: 1200,
    });
    expect(info.ratings.find((item) => item.source === "douban")?.reviews[0]).toMatchObject({
      author: "Reader One",
      content: "A landmark of science fiction.",
    });
    const doubanSearchCall = fetch.mock.calls.find(([url]) =>
      String(url).includes("m.douban.com/rexxar/api/v2/search/subjects"),
    );
    expect(String(doubanSearchCall?.[0])).toContain("q=Dune");
    expect((doubanSearchCall?.[1]?.headers as Record<string, string>)?.Referer).toBe(
      "https://m.douban.com/",
    );
    expect(info.ratings.find((item) => item.source === "goodreads")).toMatchObject({
      score: 4.29,
      maxScore: 5,
      count: 1748580,
    });
    expect(info.ratings.find((item) => item.source === "goodreads")?.reviews[0]).toMatchObject({
      author: "Alice",
      content: "Loved this book.",
    });
    expect(info.ratings.find((item) => item.source === "weread")).toMatchObject({
      score: 9,
      maxScore: 10,
      count: 321,
      label: "神作",
    });
    const goodreadsSearch = fetch.mock.calls
      .map(([url]) => String(url))
      .find((url) => url.includes("goodreads.com/book/auto_complete"));
    const wereadSearch = fetch.mock.calls
      .map(([url]) => String(url))
      .find((url) => url.includes("weread.qq.com/web/search/global"));
    expect(goodreadsSearch).toContain("q=Dune");
    expect(goodreadsSearch).not.toContain("Dune%20Frank");
    expect(wereadSearch).toContain("keyword=Dune");
    expect(wereadSearch).not.toContain("Dune%20Frank");

    const callCount = fetch.mock.calls.length;
    const cached = await fetchBookExternalInfo(book);
    expect(cached).toEqual(info);
    expect(fetch).toHaveBeenCalledTimes(callCount);
  });
});
