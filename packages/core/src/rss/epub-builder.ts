/**
 * Build a minimal, valid EPUB 3 archive from RSS article(s).
 *
 * One feed's article set becomes one book; each article is a chapter. Using a
 * real EPUB means the existing reader, vectorization and file sync all work
 * with no special-casing.
 */
import {
  Uint8ArrayReader,
  Uint8ArrayWriter,
  TextReader,
  ZipWriter,
  configure,
} from "@zip.js/zip.js";

// React Native has no Web Worker: without this, ZipWriter tries to spawn one
// and fails with "undefined is not a function". Mirrors epub/zip.ts.
configure({ useWebWorkers: false });

export interface EpubChapterInput {
  title: string;
  /** Sanitized XHTML fragment (paragraphs/headings), no <html> wrapper. */
  bodyHtml: string;
  /** ISO date string for the article, if known. */
  publishedAt?: string;
  author?: string;
  sourceUrl?: string;
}

export interface BuildEpubOptions {
  title: string;
  author?: string;
  language?: string;
  /** Publication/site URL, stored as the dc:source. */
  source?: string;
  description?: string;
  /** Cover image bytes (optional). */
  cover?: { data: Uint8Array; mimeType: string; ext: string };
}

const STORE = { level: 0, lastModDate: new Date(0), lastAccessDate: new Date(0) };

function esc(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function xhtmlDoc(title: string, bodyHtml: string, lang: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="${esc(lang)}" lang="${esc(lang)}">
<head><meta charset="utf-8"/><title>${esc(title)}</title>
<style>body{font-family:serif;line-height:1.7;margin:1em;} img{max-width:100%;height:auto;} h1,h2,h3{line-height:1.3;}</style>
</head>
<body>
${bodyHtml}
</body>
</html>`;
}

export async function buildEpub(
  chapters: EpubChapterInput[],
  options: BuildEpubOptions,
): Promise<Uint8Array> {
  if (chapters.length === 0) {
    throw new Error("Cannot build an EPUB with no chapters");
  }
  const lang = options.language || "zh";
  const uuid = `urn:uuid:${randomUuid()}`;
  const writer = new ZipWriter(new Uint8ArrayWriter(), { extendedTimestamp: false });

  // mimetype MUST be first and uncompressed.
  await writer.add("mimetype", new TextReader("application/epub+zip"), STORE);

  await writer.add(
    "META-INF/container.xml",
    new TextReader(`<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>`),
  );

  const manifestItems: string[] = [];
  const spineItems: string[] = [];
  const navItems: string[] = [];

  for (let index = 0; index < chapters.length; index++) {
    const chapter = chapters[index];
    const id = `art${index + 1}`;
    const href = `${id}.xhtml`;
    const body = [
      `<h1>${esc(chapter.title)}</h1>`,
      chapter.author || chapter.publishedAt
        ? `<p class="meta">${esc(
            [chapter.author, chapter.publishedAt].filter(Boolean).join(" · "),
          )}</p>`
        : "",
      chapter.sourceUrl
        ? `<p class="source"><a href="${esc(chapter.sourceUrl)}">${esc(chapter.sourceUrl)}</a></p>`
        : "",
      chapter.bodyHtml,
    ]
      .filter(Boolean)
      .join("\n");
    await writer.add(`OEBPS/${href}`, new TextReader(xhtmlDoc(chapter.title, body, lang)));
    manifestItems.push(
      `<item id="${id}" href="${href}" media-type="application/xhtml+xml"/>`,
    );
    spineItems.push(`<itemref idref="${id}"/>`);
    navItems.push(`<li><a href="${href}">${esc(chapter.title)}</a></li>`);
  }

  // Navigation document (EPUB3 nav).
  await writer.add(
    "OEBPS/nav.xhtml",
    new TextReader(`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="${esc(lang)}" lang="${esc(lang)}">
<head><meta charset="utf-8"/><title>目录</title></head>
<body><nav epub:type="toc" id="toc"><h1>目录</h1><ol>${navItems.join("")}</ol></nav></body>
</html>`),
  );
  manifestItems.push('<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>');

  let coverMeta = "";
  if (options.cover) {
    const coverHref = `cover.${options.cover.ext}`;
    await writer.add(
      `OEBPS/${coverHref}`,
      new Uint8ArrayReader(options.cover.data),
      STORE,
    );
    manifestItems.push(
      `<item id="cover-image" href="${coverHref}" media-type="${esc(
        options.cover.mimeType,
      )}" properties="cover-image"/>`,
    );
    await writer.add(
      "OEBPS/cover.xhtml",
      new TextReader(
        xhtmlDoc(
          options.title,
          `<div style="text-align:center;"><img src="${coverHref}" alt="${esc(
            options.title,
          )}"/></div>`,
          lang,
        ),
      ),
    );
    manifestItems.push(
      '<item id="cover" href="cover.xhtml" media-type="application/xhtml+xml"/>',
    );
    spineItems.unshift('<itemref idref="cover"/>');
    coverMeta = '<meta name="cover" content="cover-image"/>';
  }

  const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid" xml:lang="${esc(lang)}">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">${uuid}</dc:identifier>
    <dc:title>${esc(options.title)}</dc:title>
    <dc:language>${esc(lang)}</dc:language>
    ${options.author ? `<dc:creator>${esc(options.author)}</dc:creator>` : ""}
    ${options.source ? `<dc:source>${esc(options.source)}</dc:source>` : ""}
    ${options.description ? `<dc:description>${esc(options.description)}</dc:description>` : ""}
    <meta property="dcterms:modified">${new Date().toISOString().replace(/\.\d+Z$/, "Z")}</meta>
    ${coverMeta}
  </metadata>
  <manifest>
    ${manifestItems.join("\n    ")}
  </manifest>
  <spine>
    ${spineItems.join("\n    ")}
  </spine>
</package>`;
  await writer.add("OEBPS/content.opf", new TextReader(opf));

  return writer.close();
}

function randomUuid(): string {
  const cryptoObj = (globalThis as { crypto?: Crypto }).crypto;
  if (cryptoObj?.randomUUID) return cryptoObj.randomUUID();
  // Fallback (RN/web without crypto.randomUUID).
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}
