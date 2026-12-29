/**
 * Shared XML helpers for the RSS module.
 *
 * @xmldom/xmldom gives a DOM that lacks the HTML-only `children` property, so
 * these helpers walk `childNodes` and filter element nodes explicitly, and
 * capture parse errors via xmldom's errorHandler.
 */
import { DOMParser } from "@xmldom/xmldom";

export interface XmlNode {
  localName?: string | null;
  nodeName: string;
  nodeType: number;
  textContent: string | null;
  childNodes: ArrayLike<XmlNode>;
  getElementsByTagName(name: string): ArrayLike<XmlNode>;
  getAttribute(name: string): string | null;
  outerHTML?: string;
}

export interface ParsedXmlDocument {
  documentElement: XmlNode | null;
  getElementsByTagName(name: string): ArrayLike<XmlNode>;
}

/** Parse XML, throwing when xmldom reports a fatal parse error. */
export function parseXmlDocument(xml: string): ParsedXmlDocument {
  let fatal: string | null = null;
  const parser = new DOMParser({
    errorHandler: {
      warning: () => undefined,
      error: () => undefined,
      fatalError: (msg: unknown) => {
        fatal = String(msg);
      },
    },
  });
  const doc = parser.parseFromString(xml, "application/xml") as unknown as ParsedXmlDocument & {
    getElementsByTagName(name: string): ArrayLike<XmlNode>;
  };
  const root = doc.documentElement;
  if (fatal || !root) {
    throw new Error(`Malformed XML: ${fatal ?? "missing root element"}`);
  }
  return doc;
}

export function elementChildren(node: XmlNode): XmlNode[] {
  const out: XmlNode[] = [];
  const children = node.childNodes;
  for (let i = 0; i < children.length; i++) {
    const child = children[i];
    if (child && child.nodeType === 1) out.push(child);
  }
  return out;
}

export function nodeText(node: XmlNode | null | undefined): string {
  return (node?.textContent ?? "").trim();
}

/** First matching child by local name or qualified name, checked direct first. */
export function firstChildByNames(parent: XmlNode, names: string[]): XmlNode | null {
  const children = elementChildren(parent);
  for (const name of names) {
    const direct = children.find((c) => c.localName === name || c.nodeName === name);
    if (direct) return direct;
  }
  for (const name of names) {
    const any = parent.getElementsByTagName(name)?.[0] as XmlNode | undefined;
    if (any) return any;
  }
  return null;
}
