import { describe, expect, it, vi } from "vitest";
import { OpdsClient, OpdsError, type OpdsErrorReason, downloadBookFromUrl } from "./opds-client";

const epubBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]);
const pdfBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 1, 2, 3]);

const atomFeed = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xmlns:opds="http://opds-spec.org/2010/catalog">
  <title>Example Catalog</title>
  <link rel="self" href="/opds"/>
  <link rel="search" href="/opds/search?q={searchTerms}"/>
  <link rel="next" href="page-2"/>
  <entry>
    <title>Fiction</title>
    <id>section-fiction</id>
    <link rel="subsection" href="/opds/fiction" type="application/atom+xml;profile=opds-catalog"/>
  </entry>
  <entry>
    <title>Pride &amp; Prejudice</title>
    <id>urn:uuid:book-1</id>
    <author><name>Jane Austen</name></author>
    <summary>Classic fiction.</summary>
    <link rel="http://opds-spec.org/acquisition" href="books/pride.epub" type="application/epub+zip"/>
    <link rel="http://opds-spec.org/acquisition" href="books/pride.pdf" type="application/pdf"/>
  </entry>
  <entry>
    <title>CBETA Test</title>
    <id>book-2</id>
    <link rel="http://opds-spec.org/acquisition/open-access" href="https://example.org/book.epub" type="application/epub+zip; charset=binary"/>
  </entry>
</feed>`;

function asReason(reason: OpdsErrorReason) {
  return expect.objectContaining({ reason });
}

describe("OpdsClient", () => {
  it("parses OPDS 1 navigation, books, pagination, search, and relative links", async () => {
    const fetcher = vi.fn(async () => new Response(atomFeed, { status: 200 }));
    const client = new OpdsClient("https://catalog.example/opds", "", "", fetcher);

    const page = await client.page("https://catalog.example/opds");

    expect(page.title).toBe("Example Catalog");
    expect(page.navigation).toEqual([
      {
        title: "Fiction",
        href: "https://catalog.example/opds/fiction",
        type: "application/atom+xml;profile=opds-catalog",
      },
    ]);
    expect(page.next).toBe("https://catalog.example/page-2");
    expect(page.searchHref).toBe("https://catalog.example/opds/search?q={searchTerms}");
    expect(page.books).toHaveLength(2);
    expect(page.books[0]).toMatchObject({
      id: "book-1",
      title: "Pride & Prejudice",
      author: "Jane Austen",
      summary: "Classic fiction.",
    });
    expect(page.books[0].acquisitions.map((item) => item.format)).toEqual(["epub", "pdf"]);
    expect(page.books[0].acquisitions[0].href).toBe("https://catalog.example/books/pride.epub");
  });

  it("uses an OPDS search link template", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(new Response(atomFeed, { status: 200 }))
      .mockResolvedValueOnce(new Response(atomFeed, { status: 200 }));
    const client = new OpdsClient("https://catalog.example/opds", "", "", fetcher);

    await client.page("https://catalog.example/opds");
    await client.search("汉文 典籍");

    expect(fetcher).toHaveBeenLastCalledWith(
      "https://catalog.example/opds/search?q=%E6%B1%89%E6%96%87%20%E5%85%B8%E7%B1%8D",
      expect.objectContaining({ timeoutMs: 30_000 }),
    );
  });

  it("resolves OpenSearch description links before searching", async () => {
    const feedWithOpenSearch = atomFeed.replace(
      'href="/opds/search?q={searchTerms}"',
      'href="/opensearch.xml" type="application/opensearchdescription+xml"',
    );
    const openSearch = `<?xml version="1.0" encoding="UTF-8"?>
<OpenSearchDescription xmlns="http://a9.com/-/spec/opensearch/1.1/">
  <ShortName>Example</ShortName>
  <Url type="text/html" template="https://catalog.example/find?q={searchTerms}"/>
  <Url type="application/atom+xml;profile=opds-catalog" template="/opds/search?query={searchTerms}"/>
</OpenSearchDescription>`;
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(new Response(feedWithOpenSearch, { status: 200 }))
      .mockResolvedValueOnce(new Response(openSearch, { status: 200 }))
      .mockResolvedValueOnce(new Response(atomFeed, { status: 200 }));
    const client = new OpdsClient("https://catalog.example/opds", "", "", fetcher);

    await client.page("https://catalog.example/opds");
    await client.search("敌人");

    expect(fetcher).toHaveBeenNthCalledWith(
      2,
      "https://catalog.example/opensearch.xml",
      expect.objectContaining({ timeoutMs: 30_000 }),
    );
    expect(fetcher).toHaveBeenLastCalledWith(
      "https://catalog.example/opds/search?query=%E6%95%8C%E4%BA%BA",
      expect.objectContaining({ timeoutMs: 30_000 }),
    );
  });

  it("parses OPDS 2 JSON feeds", async () => {
    const json = JSON.stringify({
      metadata: { title: "Open Catalog" },
      links: [
        { rel: "search", href: "/search{?query}", type: "application/opds+json" },
        { rel: "next", href: "/page/2" },
      ],
      navigation: [{ title: "Popular", href: "/popular", type: "application/opds+json" }],
      publications: [
        {
          metadata: {
            identifier: "urn:isbn:9780000000001",
            title: "A Public Book",
            author: [{ name: "Example Author" }],
            description: "An open book.",
            language: "en",
          },
          links: [
            { rel: "self", href: "/book/1", type: "application/opds-publication+json" },
            {
              rel: "http://opds-spec.org/acquisition/open-access",
              href: "https://downloads.example/book.pdf",
              type: "application/pdf",
            },
          ],
        },
      ],
    });
    const fetcher = vi.fn(
      async () =>
        new Response(json, { status: 200, headers: { "content-type": "application/opds+json" } }),
    );
    const client = new OpdsClient("https://open.example/opds", "", "", fetcher);

    const page = await client.page("https://open.example/opds");

    expect(page.navigation[0]).toMatchObject({
      title: "Popular",
      href: "https://open.example/popular",
    });
    expect(page.next).toBe("https://open.example/page/2");
    expect(page.books[0]).toMatchObject({
      id: "urn:isbn:9780000000001",
      title: "A Public Book",
      author: "Example Author",
      summary: "An open book.",
    });
    expect(page.books[0].acquisitions[0]).toMatchObject({
      format: "pdf",
      href: "https://downloads.example/book.pdf",
    });
  });

  it("maps authentication failures", async () => {
    const client = new OpdsClient(
      "https://private.example/opds",
      "member@example.com",
      "",
      vi.fn(async () => new Response("Unauthorized", { status: 401 })),
    );

    await expect(client.page("https://private.example/opds")).rejects.toMatchObject(
      asReason("credentials"),
    );
  });

  it("only sends credentials to the catalog origin", async () => {
    const feed = atomFeed.replace("books/pride.epub", "https://files.example/pride.epub");
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(new Response(feed, { status: 200 }))
      .mockResolvedValueOnce(new Response(epubBytes, { status: 200 }));
    const client = new OpdsClient("https://catalog.example/opds", "reader", "secret", fetcher);

    const page = await client.page("https://catalog.example/opds");
    await client.download(page.books[0], page.books[0].acquisitions[0]);

    expect(fetcher.mock.calls[1][1]?.headers).not.toHaveProperty("Authorization");
  });

  it("verifies downloaded EPUB and PDF files", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(new Response(epubBytes, { status: 200 }))
      .mockResolvedValueOnce(new Response(pdfBytes, { status: 200 }))
      .mockResolvedValueOnce(new Response("not a book", { status: 200 }));

    await expect(
      downloadBookFromUrl("https://books.example/a.epub", undefined, fetcher),
    ).resolves.toMatchObject({
      format: "epub",
      filename: "a.epub",
    });
    await expect(
      downloadBookFromUrl("https://books.example/a.pdf", undefined, fetcher),
    ).resolves.toMatchObject({
      format: "pdf",
      filename: "a.pdf",
    });
    await expect(
      downloadBookFromUrl("https://books.example/a.epub", undefined, fetcher),
    ).rejects.toBeInstanceOf(OpdsError);
  });

  it("rejects non-HTTP URLs and oversized responses", async () => {
    await expect(downloadBookFromUrl("file:///tmp/book.epub")).rejects.toMatchObject(
      asReason("url"),
    );
    await expect(
      downloadBookFromUrl(
        "https://books.example/huge.epub",
        undefined,
        vi.fn(
          async () =>
            new Response(epubBytes, {
              status: 200,
              headers: { "content-length": String(301 * 1024 * 1024) },
            }),
        ),
      ),
    ).rejects.toMatchObject(asReason("size"));
  });
});
