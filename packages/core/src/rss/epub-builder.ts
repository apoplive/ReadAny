/**
 * Build a minimal, valid EPUB 3 archive from RSS article(s).
 *
 * One feed's article set becomes one book; each article is a chapter. Uses the
 * project's dependency-free store-only ZIP builder (utils/store-only-zip)
 * instead of @zip.js/zip.js, which is not reliable on React Native.
 */
import { buildStoreOnlyZip, type ZipEntry } from "../utils/store-only-zip";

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
  cover?: {
    bytes: Uint8Array;
    mediaType: string;
  };
}

const encoder = new TextEncoder();
const enc = (s: string): Uint8Array => encoder.encode(s);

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

function randomUuid(): string {
  const cryptoObj = (globalThis as { crypto?: Crypto }).crypto;
  if (cryptoObj?.randomUUID) return cryptoObj.randomUUID();
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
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

  const entries: ZipEntry[] = [
    { name: "mimetype", data: enc("application/epub+zip") },
    {
      name: "META-INF/container.xml",
      data: enc(`<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>`),
    },
  ];

  const manifestItems: string[] = [];
  const spineItems: string[] = [];
  const navItems: string[] = [];
  const ncxPoints: string[] = [];
  let coverItem = "";
  let coverMetadata = "";

  if (options.cover) {
    const extensionByType: Record<string, string> = {
      "image/gif": "gif",
      "image/jpeg": "jpg",
      "image/png": "png",
      "image/webp": "webp",
    };
    const requestedType = options.cover.mediaType.toLowerCase();
    const mediaType = extensionByType[requestedType] ? requestedType : "image/jpeg";
    const coverHref = `cover.${extensionByType[mediaType]}`;
    entries.push({ name: `OEBPS/${coverHref}`, data: options.cover.bytes });
    coverItem = `<item id="cover-image" href="${coverHref}" media-type="${mediaType}" properties="cover-image"/>`;
    coverMetadata = '<meta name="cover" content="cover-image"/>';
  }

  for (let index = 0; index < chapters.length; index++) {
    const chapter = chapters[index];
    const id = `art${index + 1}`;
    const href = `${id}.xhtml`;
    const body = [
      `<h1>${esc(chapter.title)}</h1>`,
      chapter.author || chapter.publishedAt
        ? `<p class="meta">${esc([chapter.author, chapter.publishedAt].filter(Boolean).join(" · "))}</p>`
        : "",
      chapter.sourceUrl
        ? `<p class="source"><a href="${esc(chapter.sourceUrl)}">${esc(chapter.sourceUrl)}</a></p>`
        : "",
      chapter.bodyHtml,
    ]
      .filter(Boolean)
      .join("\n");
    entries.push({ name: `OEBPS/${href}`, data: enc(xhtmlDoc(chapter.title, body, lang)) });
    manifestItems.push(`<item id="${id}" href="${href}" media-type="application/xhtml+xml"/>`);
    spineItems.push(`<itemref idref="${id}"/>`);
    navItems.push(`<li><a href="${href}">${esc(chapter.title)}</a></li>`);
    ncxPoints.push(
      `<navPoint id="navPoint-${index + 1}" playOrder="${index + 1}">` +
        `<navLabel><text>${esc(chapter.title)}</text></navLabel>` +
        `<content src="${href}"/></navPoint>`,
    );
  }

  entries.push({
    name: "OEBPS/nav.xhtml",
    data: enc(`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="${esc(lang)}" lang="${esc(lang)}">
<head><meta charset="utf-8"/><title>目录</title></head>
<body><nav epub:type="toc" id="toc"><h1>目录</h1><ol>${navItems.join("")}</ol></nav></body>
</html>`),
  });
  manifestItems.push(
    '<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>',
  );

  const ncx = `<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <head>
    <meta name="dtb:uid" content="${uuid}"/>
    <meta name="dtb:depth" content="1"/>
    <meta name="dtb:totalPageCount" content="0"/>
    <meta name="dtb:maxPageNumber" content="0"/>
  </head>
  <docTitle><text>${esc(options.title)}</text></docTitle>
  <navMap>
    ${ncxPoints.join("\n    ")}
  </navMap>
</ncx>`;
  entries.push({ name: "OEBPS/toc.ncx", data: enc(ncx) });
  manifestItems.push('<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>');

  const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid" xml:lang="${esc(lang)}">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">${uuid}</dc:identifier>
    <dc:title>${esc(options.title)}</dc:title>
    <dc:language>${esc(lang)}</dc:language>
    ${options.author ? `<dc:creator>${esc(options.author)}</dc:creator>` : ""}
    ${options.source ? `<dc:source>${esc(options.source)}</dc:source>` : ""}
    ${options.description ? `<dc:description>${esc(options.description)}</dc:description>` : ""}
    ${coverMetadata}
    <meta property="dcterms:modified">${new Date().toISOString().replace(/\.\d+Z$/, "Z")}</meta>
  </metadata>
  <manifest>
    ${coverItem}
    ${manifestItems.join("\n    ")}
  </manifest>
  <spine toc="ncx">
    ${spineItems.join("\n    ")}
  </spine>
</package>`;
  entries.push({ name: "OEBPS/content.opf", data: enc(opf) });

  return buildStoreOnlyZip(entries);
}
