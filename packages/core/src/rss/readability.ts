/**
 * Minimal readability-style full-text extraction for HTML article pages.
 *
 * DOM-free by design: React Native has no DOMParser and core ships no HTML
 * parser, so this works on raw markup with string/regex passes — the same
 * approach the mobile metadata extractor uses.
 */

const STRIP_TAGS = [
  "script",
  "style",
  "noscript",
  "nav",
  "header",
  "footer",
  "aside",
  "form",
  "iframe",
  "svg",
  "button",
  "template",
  "figure",
];

const ALLOWED_TAGS = new Set([
  "p",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "ul",
  "ol",
  "li",
  "blockquote",
  "pre",
  "code",
  "em",
  "strong",
  "b",
  "i",
  "u",
  "s",
  "a",
  "br",
  "hr",
  "img",
  "blockquote",
  "sup",
  "sub",
  "dl",
  "dt",
  "dd",
]);

const VOID_TAGS = new Set(["br", "hr", "img"]);

export interface ExtractedArticle {
  title?: string;
  html: string;
  textLength: number;
}

/** Remove an element and its contents by tag name. */
function stripElement(html: string, tag: string): string {
  const re = new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?<\\/${tag}>`, "gi");
  return html.replace(re, " ");
}

function decodeEntities(value: string): string {
  return value
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => safeFromCharCode(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => safeFromCharCode(parseInt(dec, 10)))
    .replace(/&amp;/g, "&");
}

function safeFromCharCode(code: number): string {
  try {
    return String.fromCodePoint(code);
  } catch {
    return "";
  }
}

/** Extract the <title> or og:title of the page. */
export function extractHtmlTitle(html: string): string | undefined {
  const og = html.match(
    /<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i,
  );
  if (og) return decodeEntities(og[1]).trim();
  const title = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return title ? decodeEntities(title[1]).trim() : undefined;
}

/**
 * Pull the article body: collect block-level paragraphs, keep only an allowed
 * subset of tags, and return an XHTML fragment.
 */
export function extractReadableHtml(pageHtml: string, fallbackTitle?: string): ExtractedArticle {
  const title = extractHtmlTitle(pageHtml) || fallbackTitle;

  // Prefer <article>, else the whole body.
  const articleMatch =
    pageHtml.match(/<article\b[^>]*>([\s\S]*?)<\/article>/i) ??
    pageHtml.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i);
  let body = articleMatch ? articleMatch[1] : pageHtml;

  for (const tag of STRIP_TAGS) {
    body = stripElement(body, tag);
  }
  // Drop comments and CDATA noise.
  body = body.replace(/<!--[\s\S]*?-->/g, " ");

  // Convert headings/paragraphs/list items into explicit blocks so structure
  // survives even when the source nests them loosely.
  const blocks: string[] = [];
  const blockRe = /<(h[1-6]|p|li|blockquote|pre)\b[^>]*>([\s\S]*?)<\/\1>|<img\b[^>]*\/?>/gi;
  let match: RegExpExecArray | null;
  while ((match = blockRe.exec(body)) !== null) {
    if (!match[1]) {
      // Standalone <img .../> match.
      const img = sanitizeInline(match[0]).trim();
      if (img) blocks.push(img);
      continue;
    }
    const tag = match[1].toLowerCase();
    const inner = sanitizeInline(match[2]).trim();
    if (!inner || stripTags(inner).replace(/\s/g, "").length === 0) continue;
    if (tag === "li") {
      blocks.push(`<p>• ${inner}</p>`);
    } else {
      blocks.push(`<${tag}>${inner}</${tag}>`);
    }
  }

  // Fallback: if no block tags were found, wrap the stripped plain text.
  let html = blocks.join("\n");
  if (blocks.length === 0) {
    const plain = stripTags(body).trim();
    html = plain ? `<p>${escapeText(plain)}</p>` : "";
  }

  const textLength = stripTags(html).replace(/\s+/g, "").length;
  return { title, html, textLength };
}

/** Keep a safe subset of inline tags; drop everything else but keep text. */
function sanitizeInline(html: string): string {
  return html.replace(/<\/?([a-zA-Z0-9]+)\b([^>]*)>/g, (full, rawTag: string, attrs: string) => {
    const tag = rawTag.toLowerCase();
    if (!ALLOWED_TAGS.has(tag)) return "";
    if (VOID_TAGS.has(tag)) {
      if (tag === "img") {
        const src = attr(attrs, "src");
        const alt = attr(attrs, "alt") || "";
        return src ? `<img src="${escapeAttr(src)}" alt="${escapeAttr(alt)}"/>` : "";
      }
      return `<${tag}/>`;
    }
    if (tag === "a") {
      const href = attr(attrs, "href");
      return href
        ? full.startsWith("</")
          ? "</a>"
          : `<a href="${escapeAttr(href)}">`
        : full.startsWith("</")
          ? "</a>"
          : "<a>";
    }
    return full.startsWith("</") ? `</${tag}>` : `<${tag}>`;
  });
}

function attr(attrs: string, name: string): string | undefined {
  const m = attrs.match(new RegExp(`${name}\\s*=\\s*["']([^"']*)["']`, "i"));
  return m ? decodeEntities(m[1]) : undefined;
}

function stripTags(html: string): string {
  return decodeEntities(html.replace(/<[^>]*>/g, " "));
}

function escapeText(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function escapeAttr(value: string): string {
  return escapeText(value).replace(/"/g, "&quot;");
}
