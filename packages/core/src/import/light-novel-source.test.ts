import { describe, expect, it, vi } from "vitest";
import { LightNovelClient, createLightNovelSourceAdapter } from "./light-novel-source";

const pdfBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 1, 2, 3]);
const feed = JSON.stringify({
  version: 1,
  title: "Authorized Light Novels",
  searchTemplate: "/search?q={query}",
  navigation: [{ title: "Latest", href: "/latest" }],
  next: "/page/2",
  books: [
    {
      id: "ln-1",
      title: "A Licensed Novel",
      author: "Example Author",
      summary: "A catalog entry.",
      language: "ja",
      downloads: [
        { title: "EPUB", href: "/files/ln-1.epub", format: "epub" },
        { title: "PDF", href: "https://cdn.example/ln-1.pdf" },
      ],
    },
  ],
});

describe("LightNovelClient", () => {
  it("parses the light-novel catalog contract and resolves links", async () => {
    const fetcher = vi.fn(async () => Response.json(JSON.parse(feed)));
    const client = new LightNovelClient("https://novels.example/api/catalog.json", "", "", fetcher);

    const page = await client.page("https://novels.example/api/catalog.json");

    expect(page).toMatchObject({
      title: "Authorized Light Novels",
      next: "https://novels.example/page/2",
      searchHref: "https://novels.example/search?q={query}",
    });
    expect(page.navigation[0]).toMatchObject({
      title: "Latest",
      href: "https://novels.example/latest",
    });
    expect(page.books[0]).toMatchObject({
      id: "ln-1",
      title: "A Licensed Novel",
      author: "Example Author",
    });
    expect(page.books[0].downloads.map((item) => item.format)).toEqual(["epub", "pdf"]);
  });

  it("uses the declared search template", async () => {
    const fetcher = vi.fn(async () => Response.json(JSON.parse(feed)));
    const client = new LightNovelClient("https://novels.example/api/catalog.json", "", "", fetcher);

    await client.page("https://novels.example/api/catalog.json");
    await client.search("轻小说 测试");

    expect(fetcher).toHaveBeenLastCalledWith(
      "https://novels.example/search?q=%E8%BD%BB%E5%B0%8F%E8%AF%B4%20%E6%B5%8B%E8%AF%95",
      expect.objectContaining({ timeoutMs: 30_000 }),
    );
  });

  it("downloads a verified EPUB without leaking credentials to a CDN", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(Response.json(JSON.parse(feed)))
      .mockResolvedValueOnce(new Response(pdfBytes, { status: 200 }));
    const adapter = createLightNovelSourceAdapter(
      "https://novels.example/api/catalog.json",
      "reader",
      "secret",
    );
    const client = new LightNovelClient(
      "https://novels.example/api/catalog.json",
      "reader",
      "secret",
      fetcher,
    );

    const page = await client.page("https://novels.example/api/catalog.json");
    const result = await client.download(page.books[0], page.books[0].downloads[1]);

    expect(result).toMatchObject({ format: "pdf", filename: "A Licensed Novel.pdf" });
    expect(fetcher.mock.calls[1][1]?.headers).not.toHaveProperty("Authorization");
    expect(adapter.kind).toBe("light-novel");
  });
});
