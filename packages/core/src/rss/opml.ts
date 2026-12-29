/**
 * OPML import / export for RSS subscriptions.
 *
 * Uses @xmldom/xmldom (core dependency) so it runs on mobile too, where there
 * is no global DOMParser.
 */
import {
  elementChildren,
  firstChildByNames,
  nodeText,
  parseXmlDocument,
  type XmlNode,
} from "./xml-utils";

export interface OpmlOutline {
  title: string;
  xmlUrl?: string;
  htmlUrl?: string;
  /** Category path from nested outlines, joined with "/". */
  folder?: string;
}

export interface OpmlDocument {
  title: string;
  outlines: OpmlOutline[];
}

/** Parse an OPML document into a flat list of subscriptions. */
export function parseOpml(xml: string): OpmlDocument {
  const doc = parseXmlDocument(xml);
  const root = doc.documentElement as XmlNode;
  const head = firstChildByNames(root, ["head"]);
  const title = (head ? nodeText(firstChildByNames(head, ["title"])) : "") || "Subscriptions";
  const body = firstChildByNames(root, ["body"]);
  const outlines: OpmlOutline[] = [];
  if (body) walk(body, undefined, outlines);
  return { title, outlines };
}

function walk(parent: XmlNode, folder: string | undefined, out: OpmlOutline[]): void {
  for (const node of elementChildren(parent)) {
    if (node.localName !== "outline" && node.nodeName !== "outline") continue;
    const xmlUrl = node.getAttribute("xmlUrl") || node.getAttribute("xmlurl") || undefined;
    const label = (node.getAttribute("text") || node.getAttribute("title") || "").trim();
    if (xmlUrl) {
      out.push({
        title: label || xmlUrl,
        xmlUrl,
        htmlUrl: node.getAttribute("htmlUrl") || node.getAttribute("htmlurl") || undefined,
        folder,
      });
    } else {
      const nextFolder = label ? (folder ? `${folder}/${label}` : label) : folder;
      walk(node, nextFolder, out);
    }
  }
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** Build an OPML document, grouping feeds by their folder path. */
export function buildOpml(
  feeds: Array<{ title: string; url: string; siteUrl?: string; folder?: string }>,
  title = "ReadAny Subscriptions",
): string {
  const byFolder = new Map<string, typeof feeds>();
  for (const feed of feeds) {
    const key = feed.folder?.trim() || "";
    const list = byFolder.get(key) ?? [];
    list.push(feed);
    byFolder.set(key, list);
  }

  const lines: string[] = [];
  lines.push('<?xml version="1.0" encoding="UTF-8"?>');
  lines.push('<opml version="2.0">');
  lines.push("  <head>");
  lines.push(`    <title>${escapeXml(title)}</title>`);
  lines.push(`    <dateCreated>${new Date().toUTCString()}</dateCreated>`);
  lines.push("  </head>");
  lines.push("  <body>");

  const emitLeaf = (feed: (typeof feeds)[number], indent: string) => {
    const html = feed.siteUrl ? ` htmlUrl="${escapeXml(feed.siteUrl)}"` : "";
    lines.push(
      `${indent}<outline type="rss" text="${escapeXml(feed.title)}" title="${escapeXml(
        feed.title,
      )}" xmlUrl="${escapeXml(feed.url)}"${html}/>`,
    );
  };

  for (const [folder, list] of byFolder) {
    if (!folder) {
      for (const feed of list) emitLeaf(feed, "    ");
      continue;
    }
    const segments = folder.split("/").filter(Boolean);
    let indent = "    ";
    for (const seg of segments) {
      lines.push(`${indent}<outline text="${escapeXml(seg)}" title="${escapeXml(seg)}">`);
      indent += "  ";
    }
    for (const feed of list) emitLeaf(feed, indent);
    for (let i = segments.length - 1; i >= 0; i--) {
      indent = indent.slice(0, -2);
      lines.push(`${indent}</outline>`);
    }
  }

  lines.push("  </body>");
  lines.push("</opml>");
  return lines.join("\n");
}
