import { Uint8ArrayReader, Uint8ArrayWriter, ZipReader } from "@zip.js/zip.js";
import { describe, expect, it } from "vitest";
import { buildEpub } from "./epub-builder";

async function readEntries(bytes: Uint8Array): Promise<Map<string, string>> {
  const reader = new ZipReader(new Uint8ArrayReader(bytes));
  const entries = await reader.getEntries();
  const out = new Map<string, string>();
  for (const entry of entries) {
    const data = await (entry as { getData: (w: Uint8ArrayWriter) => Promise<Uint8Array> }).getData(
      new Uint8ArrayWriter(),
    );
    out.set(entry.filename, new TextDecoder().decode(data));
  }
  await reader.close();
  return out;
}

describe("buildEpub", () => {
  it("produces a valid EPUB with mimetype first and required files", async () => {
    const bytes = await buildEpub(
      [
        { title: "文章一", bodyHtml: "<p>正文一</p>" },
        { title: "文章二", bodyHtml: "<p>正文二</p>", author: "作者" },
      ],
      { title: "测试源", author: "测试源", language: "zh" },
    );

    const files = await readEntries(bytes);
    expect(files.get("mimetype")).toBe("application/epub+zip");
    expect(files.has("META-INF/container.xml")).toBe(true);
    expect(files.has("OEBPS/content.opf")).toBe(true);
    expect(files.has("OEBPS/nav.xhtml")).toBe(true);
    expect(files.has("OEBPS/art1.xhtml")).toBe(true);
    expect(files.has("OEBPS/art2.xhtml")).toBe(true);

    const opf = files.get("OEBPS/content.opf") ?? "";
    expect(opf).toContain("<dc:title>测试源</dc:title>");
    expect(opf).toContain("<dc:language>zh</dc:language>");
    // spine references both articles
    expect(opf).toContain('idref="art1"');
    expect(opf).toContain('idref="art2"');

    const art1 = files.get("OEBPS/art1.xhtml") ?? "";
    expect(art1).toContain("<h1>文章一</h1>");
    expect(art1).toContain("<p>正文一</p>");
  });

  it("escapes xml-special characters in titles", async () => {
    const bytes = await buildEpub([{ title: "A & B <C>", bodyHtml: "<p>x</p>" }], {
      title: "T & T",
    });
    const files = await readEntries(bytes);
    expect(files.get("OEBPS/content.opf")).toContain("<dc:title>T &amp; T</dc:title>");
    expect(files.get("OEBPS/art1.xhtml")).toContain("<h1>A &amp; B &lt;C&gt;</h1>");
  });

  it("embeds cover images in the manifest and EPUB2 metadata", async () => {
    const cover = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
    const bytes = await buildEpub([{ title: "正文", bodyHtml: "<p>x</p>" }], {
      title: "有封面的书",
      cover: { bytes: cover, mediaType: "image/jpeg" },
    });
    const files = await readEntries(bytes);
    const opf = files.get("OEBPS/content.opf") ?? "";

    expect(files.has("OEBPS/cover.jpg")).toBe(true);
    expect(opf).toContain('href="cover.jpg" media-type="image/jpeg" properties="cover-image"');
    expect(opf).toContain('<meta name="cover" content="cover-image"/>');
  });

  it("includes a toc.ncx and nav outline listing every chapter", async () => {
    const bytes = await buildEpub(
      [
        { title: "第一篇", bodyHtml: "<p>a</p>" },
        { title: "第二篇", bodyHtml: "<p>b</p>" },
        { title: "第三篇", bodyHtml: "<p>c</p>" },
      ],
      { title: "源" },
    );
    const files = await readEntries(bytes);

    const ncx = files.get("OEBPS/toc.ncx") ?? "";
    expect(ncx).toContain("navMap");
    expect(ncx).toContain("<text>第一篇</text>");
    expect(ncx).toContain("<text>第二篇</text>");
    expect(ncx).toContain("<text>第三篇</text>");
    expect(ncx).toContain('src="art3.xhtml"');

    const nav = files.get("OEBPS/nav.xhtml") ?? "";
    expect(nav).toContain('epub:type="toc"');
    expect(nav).toContain("第三篇");

    const opf = files.get("OEBPS/content.opf") ?? "";
    // the spine points at the ncx so readers show the outline
    expect(opf).toContain('<spine toc="ncx">');
    expect(opf).toContain('href="toc.ncx"');
  });

  it("throws when there are no chapters", async () => {
    await expect(buildEpub([], { title: "x" })).rejects.toThrow();
  });
});
