import { describe, expect, it } from "vitest";
import { Uint8ArrayReader, Uint8ArrayWriter, ZipReader } from "@zip.js/zip.js";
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

  it("throws when there are no chapters", async () => {
    await expect(buildEpub([], { title: "x" })).rejects.toThrow();
  });
});
