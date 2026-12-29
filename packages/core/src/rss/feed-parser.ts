/**
 * RSS 2.0 / Atom feed parser.
 *
 * Uses @xmldom/xmldom (a core dependency) because React Native has no global
 * DOMParser; the desktop webview does, but this shared code must run on both.
 */
import {
  elementChildren,
  firstChildByNames,
  nodeText,
  parseXmlDocument,
  type XmlNode,
} from "./xml-utils";

export interface ParsedFeedItem {
  guid: string;
  title: string;
  url?: string;
  author?: string;
  publishedAt?: number;
  /** summary/description HTML from the feed, used when full-text fetch is off. */
  summaryHtml?: string;
  /** <content:encoded> / Atom <content>, often the full article body. */
  contentHtml?: string;
}

export interface ParsedFeed {
  title: string;
  siteUrl?: string;
  description?: string;
  items: ParsedFeedItem[];
}

function parseDate(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : undefined;
}

function absolutize(url: string | undefined, base: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    return new URL(url, base || undefined).toString();
  } catch {
    return url;
  }
}

/** Atom link: prefer rel="alternate", else the first href. */
function atomLink(entry: XmlNode, base?: string): string | undefined {
  const links = elementChildren(entry).filter((c) => c.localName === "link");
  const preferred =
    links.find((l) => l.getAttribute("rel") === "alternate") ??
    links.find((l) => !l.getAttribute("rel")) ??
    links[0];
  return absolutize(preferred?.getAttribute("href") || undefined, base);
}

export function parseFeedXml(xml: string, feedUrl?: string): ParsedFeed {
  const doc = parseXmlDocument(xml);
  const root = doc.documentElement as XmlNode;
  const isAtom = root.localName === "feed";
  return isAtom ? parseAtom(root, feedUrl) : parseRss(root, feedUrl);
}

function parseRss(root: XmlNode, feedUrl?: string): ParsedFeed {
  const channel = firstChildByNames(root, ["channel"]) ?? root;
  const siteUrl = absolutize(nodeText(firstChildByNames(channel, ["link"])), feedUrl);
  const items: ParsedFeedItem[] = [];
  for (const item of elementChildren(channel).filter((c) => c.localName === "item")) {
    const link = absolutize(nodeText(firstChildByNames(item, ["link"])), feedUrl);
    const guid =
      nodeText(firstChildByNames(item, ["guid"])) ||
      link ||
      nodeText(firstChildByNames(item, ["title"]));
    if (!guid) continue;
    items.push({
      guid,
      title: nodeText(firstChildByNames(item, ["title"])) || "(无标题)",
      url: link,
      author: nodeText(firstChildByNames(item, ["author", "creator"])) || undefined,
      publishedAt: parseDate(
        nodeText(firstChildByNames(item, ["pubDate", "published", "date"])),
      ),
      summaryHtml: nodeText(firstChildByNames(item, ["description", "summary"])) || undefined,
      contentHtml: nodeText(firstChildByNames(item, ["encoded", "content"])) || undefined,
    });
  }
  return {
    title: nodeText(firstChildByNames(channel, ["title"])) || feedUrl || "",
    siteUrl,
    description: nodeText(firstChildByNames(channel, ["description", "subtitle"])) || undefined,
    items,
  };
}

function parseAtom(root: XmlNode, feedUrl?: string): ParsedFeed {
  const siteUrl = atomLink(root, feedUrl);
  const items: ParsedFeedItem[] = [];
  for (const entry of elementChildren(root).filter((c) => c.localName === "entry")) {
    const link = atomLink(entry, feedUrl);
    const guid =
      nodeText(firstChildByNames(entry, ["id"])) ||
      link ||
      nodeText(firstChildByNames(entry, ["title"]));
    if (!guid) continue;
    const contentEl = firstChildByNames(entry, ["content"]);
    let contentHtml: string | undefined;
    if (contentEl) {
      contentHtml =
        contentEl.getAttribute("type") === "xhtml"
          ? elementChildren(contentEl)
              .map((c) => c.outerHTML ?? c.textContent ?? "")
              .join("")
          : nodeText(contentEl);
    }
    items.push({
      guid,
      title: nodeText(firstChildByNames(entry, ["title"])) || "(无标题)",
      url: link,
      author: nodeText(firstChildByNames(entry, ["name"])) || undefined,
      publishedAt: parseDate(
        nodeText(firstChildByNames(entry, ["published", "updated", "issued"])),
      ),
      summaryHtml: nodeText(firstChildByNames(entry, ["summary"])) || undefined,
      contentHtml: contentHtml || undefined,
    });
  }
  return {
    title: nodeText(firstChildByNames(root, ["title"])) || feedUrl || "",
    siteUrl,
    description: nodeText(firstChildByNames(root, ["subtitle"])) || undefined,
    items,
  };
}
