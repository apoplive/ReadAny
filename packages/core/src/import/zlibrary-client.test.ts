import { describe, expect, it, vi } from "vitest";
import {
  ZLibraryClient,
  type ZLibraryError,
  discoverZLibraryBaseUrl,
  resolveZLibraryBaseUrl,
} from "./zlibrary-client";

const bookPayload = {
  success: 1,
  books: [
    {
      id: "123",
      hash: "book-hash",
      title: "测试图书",
      author: "测试作者",
      extension: "EPUB",
      language: "chinese",
      description: "<p>一本测试书。</p>",
      filesizeString: "1.2 MB",
    },
  ],
  pagination: { current: 1, total_pages: 2, total_items: 31 },
};

describe("ZLibraryClient", () => {
  it("logs in with rpc.php and returns the session", async () => {
    const fetcher = vi.fn(
      async () =>
        new Response(JSON.stringify({ response: { id: "user-1", remix_userkey: "secret-key" } }), {
          status: 200,
        }),
    );
    const onSession = vi.fn();
    const client = new ZLibraryClient(
      { baseUrl: "https://lib.example", email: "a@example.com", password: "password", onSession },
      fetcher,
    );

    const page = await client.rootPage();

    expect(page.navigation).toHaveLength(5);
    expect(client.currentSession).toEqual({ userId: "user-1", userKey: "secret-key" });
    expect(onSession).toHaveBeenCalledWith({ userId: "user-1", userKey: "secret-key" });
    expect(fetcher).toHaveBeenCalledWith(
      "https://lib.example/rpc.php",
      expect.objectContaining({ method: "POST" }),
    );
  });

  it("searches, maps book data, and builds pagination links", async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify(bookPayload), { status: 200 }));
    const client = new ZLibraryClient(
      { baseUrl: "https://lib.example", userId: "user-1", userKey: "secret-key" },
      fetcher,
    );

    const page = await client.search("测试", 1, { extension: "EPUB", language: "chinese" });

    expect(page.books[0]).toMatchObject({
      id: "123:book-hash",
      title: "测试图书",
      author: "测试作者",
      summary: "一本测试书。",
    });
    expect(page.books[0].downloads[0]).toMatchObject({ format: "epub" });
    expect(page.next).toContain("page=2");
    expect(fetcher).toHaveBeenCalledWith(
      "https://lib.example/eapi/book/search",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({
          Cookie: "remix_userid=user-1; remix_userkey=secret-key",
          source: "readany",
        }),
      }),
    );
  });

  it("resolves and downloads the selected ebook", async () => {
    const ebook = new TextEncoder().encode("epub-content");
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ success: 1, file: { downloadLink: "https://cdn.example/book.epub" } }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(ebook, {
          status: 200,
          headers: {
            "content-type": "application/epub+zip",
            "content-disposition": 'attachment; filename="downloaded.epub"',
          },
        }),
      );
    const client = new ZLibraryClient(
      { baseUrl: "https://lib.example", userId: "user-1", userKey: "secret-key" },
      fetcher,
    );

    const result = await client.download(
      { id: "123", hash: "book-hash", title: "测试图书", author: "测试作者" },
      "epub",
    );

    expect(result.filename).toBe("downloaded.epub");
    expect(result.format).toBe("epub");
    expect(Array.from(result.bytes)).toEqual(Array.from(ebook));
  });

  it("reports the daily download limit", async () => {
    const fetcher = vi.fn(
      async () =>
        new Response(JSON.stringify({ success: 1, file: { allowDownload: false } }), {
          status: 200,
        }),
    );
    const client = new ZLibraryClient(
      { baseUrl: "https://lib.example", userId: "user-1", userKey: "secret-key" },
      fetcher,
    );

    await expect(
      client.resolveDownloadLink({ id: "123", hash: "book-hash", title: "", author: "" }),
    ).rejects.toEqual(expect.objectContaining<Partial<ZLibraryError>>({ reason: "quota" }));
  });

  it("skips blocked mirrors whose health endpoint reports a false success", async () => {
    const fetcher = vi.fn(async (url: string) => {
      if (url.startsWith("https://z-lib.gd/")) {
        return new Response(JSON.stringify({ success: 1, books: [] }), { status: 200 });
      }
      return new Response("<html><title>Just a moment...</title><body>DiamWall</body></html>", {
        status: 200,
      });
    });

    await expect(discoverZLibraryBaseUrl(fetcher)).resolves.toBe("https://z-lib.gd");
    expect(fetcher).toHaveBeenCalledWith(
      "https://z-lib.gd/eapi/book/most-popular",
      expect.objectContaining({ method: "GET" }),
    );
  });

  it("replaces a stale preferred mirror with a working one", async () => {
    const fetcher = vi.fn(async (url: string) => {
      if (url.startsWith("https://z-lib.fo/")) {
        return new Response(JSON.stringify({ success: 1, books: [] }), { status: 200 });
      }
      return new Response("Just a moment...", { status: 403 });
    });

    await expect(resolveZLibraryBaseUrl("https://z-library.sk", fetcher)).resolves.toBe(
      "https://z-lib.fo",
    );
  });
});
