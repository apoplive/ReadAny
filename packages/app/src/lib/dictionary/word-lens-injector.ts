import { type DictionaryLookupResult, type WordLensLevel, scanWordLensText } from "@readany/core";

const STYLE_ID = "readany-word-lens-style";
const ROOT_CLASS = "readany-word-lens";
const CLICK_HANDLER_KEY = "__readany_word_lens_click_installed";

export interface WordLensAnchor {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

function installStyles(doc: Document): void {
  if (doc.getElementById(STYLE_ID)) return;
  const style = doc.createElement("style");
  style.id = STYLE_ID;
  style.textContent = `
    .${ROOT_CLASS} {
      ruby-position: over;
      -webkit-ruby-position: before;
      ruby-align: center;
      cursor: help;
      text-decoration: underline;
      text-decoration-style: dotted;
      text-decoration-color: color-mix(in srgb, currentColor 48%, transparent);
      text-underline-offset: 0.16em;
    }
    .${ROOT_CLASS} rt {
      max-width: 12em;
      color: var(--readany-word-lens-color, color-mix(in srgb, currentColor 64%, transparent));
      font-family: inherit;
      font-size: 0.52em;
      font-style: normal;
      font-weight: 400;
      line-height: 1.12;
      overflow: hidden;
      text-decoration: none;
      text-overflow: ellipsis;
      user-select: none;
      -webkit-user-select: none;
      white-space: nowrap;
    }
  `;
  doc.head?.appendChild(style);
}

function restoreRubyBase(ruby: Element): string {
  let text = "";
  for (const node of Array.from(ruby.childNodes)) {
    if (node.nodeType === Node.TEXT_NODE) {
      text += node.nodeValue ?? "";
    } else if (node.nodeType === Node.ELEMENT_NODE) {
      const element = node as Element;
      const tag = element.localName?.toLowerCase();
      if (tag !== "rt" && tag !== "rp") text += restoreRubyBase(element);
    }
  }
  return text;
}

export function removeWordLensAnnotations(doc: Document): void {
  for (const ruby of Array.from(doc.querySelectorAll(`ruby.${ROOT_CLASS}`))) {
    const replacement = doc.createTextNode(restoreRubyBase(ruby));
    ruby.parentNode?.replaceChild(replacement, ruby);
  }
}

function shouldSkipNode(node: Text): boolean {
  const parent = node.parentElement;
  if (!parent) return true;
  return Boolean(
    parent.closest(`ruby, rt, rp, script, style, .readany-translation, .${ROOT_CLASS}`),
  );
}

export function injectWordLensAnnotations(
  doc: Document,
  glossary: Map<string, string>,
  level: WordLensLevel,
  maxAnnotations = 48,
): number {
  removeWordLensAnnotations(doc);
  if (!glossary.size || maxAnnotations <= 0 || !doc.body) return 0;
  installStyles(doc);

  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    if (node.nodeValue?.trim() && !shouldSkipNode(node)) nodes.push(node);
  }

  let annotated = 0;
  for (const node of nodes) {
    if (annotated >= maxAnnotations) break;
    const source = node.nodeValue ?? "";
    const tokens = scanWordLensText(
      source,
      glossary,
      level,
      Math.min(10, maxAnnotations - annotated),
    );
    if (!tokens.length) continue;

    const fragment = doc.createDocumentFragment();
    let cursor = 0;
    for (const token of tokens) {
      if (token.start > cursor) {
        fragment.appendChild(doc.createTextNode(source.slice(cursor, token.start)));
      }
      const ruby = doc.createElement("ruby");
      ruby.className = ROOT_CLASS;
      ruby.setAttribute("data-word", token.matchedWord);
      ruby.setAttribute("data-display-word", token.word);
      ruby.setAttribute("cfi-skip", "");
      ruby.setAttribute("cfi-inert", "");
      ruby.appendChild(doc.createTextNode(token.word));
      const rt = doc.createElement("rt");
      rt.textContent = token.gloss;
      ruby.appendChild(rt);
      fragment.appendChild(ruby);
      cursor = token.end;
      annotated += 1;
    }
    if (cursor < source.length) fragment.appendChild(doc.createTextNode(source.slice(cursor)));
    node.parentNode?.replaceChild(fragment, node);
  }
  return annotated;
}

function yieldToDocumentFrame(doc: Document): Promise<void> {
  return new Promise((resolve) => {
    const view = doc.defaultView;
    if (view?.requestAnimationFrame) {
      view.requestAnimationFrame(() => resolve());
      return;
    }
    setTimeout(resolve, 0);
  });
}

export async function injectWordLensAnnotationsAsync(
  doc: Document,
  glossary: Map<string, string>,
  level: WordLensLevel,
  maxAnnotations = 48,
  shouldCancel: () => boolean = () => false,
): Promise<number> {
  removeWordLensAnnotations(doc);
  if (!glossary.size || maxAnnotations <= 0 || !doc.body) return 0;
  installStyles(doc);

  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    if (node.nodeValue?.trim() && !shouldSkipNode(node)) nodes.push(node);
  }

  let annotated = 0;
  let processed = 0;
  for (const node of nodes) {
    if (shouldCancel() || !node.isConnected) return annotated;
    if (annotated >= maxAnnotations) break;
    const source = node.nodeValue ?? "";
    const tokens = scanWordLensText(
      source,
      glossary,
      level,
      Math.min(10, maxAnnotations - annotated),
    );
    processed += 1;
    if (tokens.length) {
      const fragment = doc.createDocumentFragment();
      let cursor = 0;
      for (const token of tokens) {
        if (token.start > cursor) {
          fragment.appendChild(doc.createTextNode(source.slice(cursor, token.start)));
        }
        const ruby = doc.createElement("ruby");
        ruby.className = ROOT_CLASS;
        ruby.setAttribute("data-word", token.matchedWord);
        ruby.setAttribute("data-display-word", token.word);
        ruby.setAttribute("cfi-skip", "");
        ruby.setAttribute("cfi-inert", "");
        ruby.appendChild(doc.createTextNode(token.word));
        const rt = doc.createElement("rt");
        rt.textContent = token.gloss;
        ruby.appendChild(rt);
        fragment.appendChild(ruby);
        cursor = token.end;
        annotated += 1;
      }
      if (cursor < source.length) fragment.appendChild(doc.createTextNode(source.slice(cursor)));
      node.parentNode?.replaceChild(fragment, node);
    }
    if (processed % 8 === 0) await yieldToDocumentFrame(doc);
  }
  return annotated;
}

export function installWordLensClickHandler(
  doc: Document,
  onLookup: (word: string, anchor?: WordLensAnchor) => void,
): void {
  const docWithFlag = doc as Document & { [CLICK_HANDLER_KEY]?: boolean };
  if (docWithFlag[CLICK_HANDLER_KEY]) return;
  docWithFlag[CLICK_HANDLER_KEY] = true;
  doc.addEventListener("click", (event) => {
    const target = event.target as Element | null;
    const ruby = target?.closest?.(`ruby.${ROOT_CLASS}`) as HTMLElement | null;
    if (!ruby) return;
    event.preventDefault();
    event.stopPropagation();
    const word = ruby.dataset.word || ruby.dataset.displayWord || ruby.textContent || "";
    if (!word.trim()) return;
    const rect = ruby.getBoundingClientRect();
    onLookup(word.trim(), {
      left: rect.left,
      top: rect.top,
      right: rect.right,
      bottom: rect.bottom,
      width: rect.width,
      height: rect.height,
    });
  });
}

export function applyDictionaryLookupResult(
  result: DictionaryLookupResult | null,
): DictionaryLookupResult | null {
  return result;
}
