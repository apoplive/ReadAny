import { describe, expect, it, vi } from "vitest";
import { CalibreWebClient } from "./calibre-web-client";

const server = "https://books.example.test";
const feed = (contents = "") =>
  new Response(`<feed xmlns="http://www.w3.org/2005/Atom">${contents}</feed>`);
const entry = (id: string, href: string, type = "application/epub+zip") =>
  `<entry><id>urn:uuid:${id}</id><title>中文书</title><author><name>作者</name></author>
  <link rel="http://opds-spec.org/acquisition" type="${type}" href="${href}" /></entry>`;

describe("CalibreWebClient", () => {
  it("probes the catalog and reads a paged EPUB list under a reverse-proxy prefix", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(feed())
      .mockResolvedValueOnce(
        feed(`
        <link rel="next" href="?offset=60" />
        ${entry("one", "/opds/download/1/epub/")}
        ${entry("two", "/calibre/opds/download/2/pdf/", "application/pdf")}
        ${entry("three", "https://other.example.test/book.epub")}`),
      );
    const client = new CalibreWebClient(`${server}/calibre/opds/`, "reader", "password", fetcher);
    expect(await client.connect()).toEqual({
      books: [
        {
          id: "one",
          title: "中文书",
          author: "作者",
          downloadUrl: `${server}/calibre/opds/download/1/epub/`,
        },
      ],
      next: `${server}/calibre/opds/books/letter/00?offset=60`,
    });
    expect(fetcher).toHaveBeenNthCalledWith(
      1,
      `${server}/calibre/opds`,
      expect.objectContaining({
        headers: { Authorization: `Basic ${btoa("reader:password")}` },
        redirect: "error",
      }),
    );
  });

  it("encodes server-side searches and rejects other origins before making a request", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(feed());
    const client = new CalibreWebClient(server, "", "", fetcher);
    await client.search(" 中文 & 书 ");
    const [called, options] = fetcher.mock.calls[0];
    expect(new URL(called).searchParams.get("query")).toEqual("中文 & 书");
    expect(options.headers).toEqual({});
    await expect(client.page("https://other.example.test/opds")).rejects.toMatchObject({
      reason: "link",
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("distinguishes bad credentials, download permission and unexpected payloads", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(new Response(null, { status: 403 }))
      .mockResolvedValueOnce(new Response("<html>login</html>"))
      .mockResolvedValueOnce(new Response("<html>login</html>"))
      .mockResolvedValueOnce(new Response(new Uint8Array([0x50, 0x4b, 3, 4])));
    const client = new CalibreWebClient(server, "reader", "password", fetcher);
    const book = {
      id: "one",
      title: "Book",
      author: "",
      downloadUrl: `${server}/opds/download/1/epub/`,
    };
    await expect(client.connect()).rejects.toMatchObject({ reason: "credentials" });
    await expect(client.download(book)).rejects.toMatchObject({ reason: "permission" });
    await expect(client.page("/opds")).rejects.toMatchObject({ reason: "feed" });
    await expect(client.download(book)).rejects.toMatchObject({ reason: "download" });
    await expect(client.download(book)).resolves.toEqual(new Uint8Array([0x50, 0x4b, 3, 4]));
  });
});
