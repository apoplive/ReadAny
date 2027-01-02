import { getCharacterNameTerms } from "@readany/core/services";
import type { CharacterLensProfile } from "@readany/core/types";

const STYLE_ID = "readany-character-lens-style";
const CLASS_NAME = "readany-character-lens";
const CLICK_HANDLER_KEY = "__readany_character_lens_click_installed";

export interface CharacterLensAnchor {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export interface CharacterLensLookupTarget {
  personaId?: string;
  mentionId?: string;
}

export interface CharacterLensMentionAnnotation {
  mentionId: string;
  text: string;
  personaId: string;
  name: string;
  identity?: string;
  startOffset: number;
  endOffset: number;
}

interface MatchName {
  value: string;
  profile: CharacterLensProfile;
}

function installStyle(doc: Document): void {
  if (doc.getElementById(STYLE_ID)) return;
  const style = doc.createElement("style");
  style.id = STYLE_ID;
  style.textContent = `
    .${CLASS_NAME} {
      cursor: help;
      text-decoration-line: underline;
      text-decoration-style: wavy;
      text-decoration-thickness: 1px;
      text-decoration-color: color-mix(in srgb, var(--primary, #3b82f6) 72%, transparent);
      text-underline-offset: 0.17em;
      background: color-mix(in srgb, var(--primary, #3b82f6) 7%, transparent);
      border-radius: 2px;
    }
  `;
  doc.head?.appendChild(style);
}

function restoreCharacterBase(element: Element): string {
  let text = "";
  for (const node of Array.from(element.childNodes)) {
    if (node.nodeType === Node.TEXT_NODE) text += node.nodeValue ?? "";
    else if (node.nodeType === Node.ELEMENT_NODE) text += restoreCharacterBase(node as Element);
  }
  return text;
}

export function removeCharacterLensAnnotations(doc: Document): void {
  for (const element of Array.from(doc.querySelectorAll(`span.${CLASS_NAME}`))) {
    element.parentNode?.replaceChild(doc.createTextNode(restoreCharacterBase(element)), element);
  }
}

function isWordCharacter(char: string | undefined): boolean {
  return Boolean(char && /[\p{L}\p{N}]/u.test(char));
}

function isBoundaryMatch(text: string, start: number, length: number, name: string): boolean {
  if (/[\u3400-\u9fff]/u.test(name)) return true;
  return !isWordCharacter(text[start - 1]) && !isWordCharacter(text[start + length]);
}

function shouldSkipNode(node: Text): boolean {
  const parent = node.parentElement;
  if (!parent) return true;
  return Boolean(parent.closest(`span.${CLASS_NAME}, rt, rp, script, style, .readany-translation`));
}

export function injectCharacterLensAnnotations(
  doc: Document,
  profiles: CharacterLensProfile[],
  maxAnnotations = 80,
): number {
  removeCharacterLensAnnotations(doc);
  if (!doc.body || !profiles.length || maxAnnotations <= 0) return 0;
  installStyle(doc);

  const names: MatchName[] = [];
  for (const profile of profiles) {
    for (const value of getCharacterNameTerms(profile)) {
      const trimmed = value.trim();
      if (trimmed) names.push({ value: trimmed, profile });
    }
  }
  names.sort((left, right) => right.value.length - left.value.length);
  if (!names.length) return 0;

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
    const fragment = doc.createDocumentFragment();
    let cursor = 0;
    while (cursor < source.length && annotated < maxAnnotations) {
      let next: { start: number; end: number; profile: CharacterLensProfile } | null = null;
      for (const name of names) {
        let from = cursor;
        while (from < source.length) {
          const start = source.indexOf(name.value, from);
          if (start < 0) break;
          if (isBoundaryMatch(source, start, name.value.length, name.value)) {
            if (!next || start < next.start) {
              next = { start, end: start + name.value.length, profile: name.profile };
            }
            break;
          }
          from = start + 1;
        }
      }
      if (!next) break;
      if (next.start > cursor)
        fragment.appendChild(doc.createTextNode(source.slice(cursor, next.start)));
      const marker = doc.createElement("span");
      marker.className = CLASS_NAME;
      marker.setAttribute("data-character", next.profile.name);
      if (next.profile.personaId) marker.setAttribute("data-persona-id", next.profile.personaId);
      marker.setAttribute("cfi-skip", "");
      marker.setAttribute("cfi-inert", "");
      marker.title = next.profile.identity || next.profile.name;
      marker.textContent = source.slice(next.start, next.end);
      fragment.appendChild(marker);
      cursor = next.end;
      annotated += 1;
    }
    if (cursor < source.length) fragment.appendChild(doc.createTextNode(source.slice(cursor)));
    if (cursor > 0) node.parentNode?.replaceChild(fragment, node);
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

export async function injectCharacterLensAnnotationsAsync(
  doc: Document,
  profiles: CharacterLensProfile[],
  maxAnnotations = 80,
  shouldCancel: () => boolean = () => false,
): Promise<number> {
  removeCharacterLensAnnotations(doc);
  if (!doc.body || !profiles.length || maxAnnotations <= 0) return 0;
  installStyle(doc);

  const names: MatchName[] = [];
  for (const profile of profiles) {
    for (const value of getCharacterNameTerms(profile)) {
      const trimmed = value.trim();
      if (trimmed) names.push({ value: trimmed, profile });
    }
  }
  names.sort((left, right) => right.value.length - left.value.length);
  if (!names.length) return 0;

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
    const fragment = doc.createDocumentFragment();
    let cursor = 0;
    while (cursor < source.length && annotated < maxAnnotations) {
      let next: { start: number; end: number; profile: CharacterLensProfile } | null = null;
      for (const name of names) {
        let from = cursor;
        while (from < source.length) {
          const start = source.indexOf(name.value, from);
          if (start < 0) break;
          if (isBoundaryMatch(source, start, name.value.length, name.value)) {
            if (!next || start < next.start) {
              next = { start, end: start + name.value.length, profile: name.profile };
            }
            break;
          }
          from = start + 1;
        }
      }
      if (!next) break;
      if (next.start > cursor)
        fragment.appendChild(doc.createTextNode(source.slice(cursor, next.start)));
      const marker = doc.createElement("span");
      marker.className = CLASS_NAME;
      marker.setAttribute("data-character", next.profile.name);
      if (next.profile.personaId) marker.setAttribute("data-persona-id", next.profile.personaId);
      marker.setAttribute("cfi-skip", "");
      marker.setAttribute("cfi-inert", "");
      marker.title = next.profile.identity || next.profile.name;
      marker.textContent = source.slice(next.start, next.end);
      fragment.appendChild(marker);
      cursor = next.end;
      annotated += 1;
    }
    if (cursor < source.length) fragment.appendChild(doc.createTextNode(source.slice(cursor)));
    if (cursor > 0) node.parentNode?.replaceChild(fragment, node);
    processed += 1;
    if (processed % 8 === 0) await yieldToDocumentFrame(doc);
  }
  return annotated;
}

export async function injectCharacterMentionAnnotationsAsync(
  doc: Document,
  annotations: CharacterLensMentionAnnotation[],
  maxAnnotations = 300,
  shouldCancel: () => boolean = () => false,
  profiles: CharacterLensProfile[] = [],
): Promise<number> {
  removeCharacterLensAnnotations(doc);
  if (!doc.body || (!annotations.length && !profiles.length) || maxAnnotations <= 0) return 0;
  installStyle(doc);

  const sorted = [...annotations]
    .filter(
      (annotation) =>
        annotation.personaId && annotation.text && annotation.endOffset > annotation.startOffset,
    )
    .sort((left, right) => left.startOffset - right.startOffset);

  const termsByNormalized = new Map<
    string,
    { value: string; profiles: Map<string, CharacterLensProfile> }
  >();
  for (const profile of profiles) {
    for (const value of getCharacterNameTerms(profile)) {
      const normalized = value.toLocaleLowerCase();
      const entry = termsByNormalized.get(normalized) ?? { value, profiles: new Map() };
      entry.profiles.set(profile.personaId || profile.name.toLocaleLowerCase(), profile);
      termsByNormalized.set(normalized, entry);
    }
  }
  const safeTerms = Array.from(termsByNormalized.values())
    .filter((entry) => entry.profiles.size === 1)
    .map((entry) => ({
      value: entry.value,
      profile: Array.from(entry.profiles.values())[0] as CharacterLensProfile,
    }))
    .sort((left, right) => right.value.length - left.value.length);

  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
  const nodes: Array<{ node: Text; start: number; end: number }> = [];
  let offset = 0;
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    const length = node.nodeValue?.length ?? 0;
    if (length && !shouldSkipNode(node)) {
      nodes.push({ node, start: offset, end: offset + length });
      offset += length;
    }
  }

  const findNodeIndex = (textOffset: number): number => {
    let low = 0;
    let high = nodes.length - 1;
    while (low <= high) {
      const mid = (low + high) >> 1;
      const entry = nodes[mid];
      if (textOffset < entry.start) high = mid - 1;
      else if (textOffset >= entry.end) low = mid + 1;
      else return mid;
    }
    return -1;
  };

  const foundNodes = new Set<number>();
  const nodeOccupied: Uint8Array[] = nodes.map(
    (entry) => new Uint8Array(entry.node.nodeValue?.length ?? 0),
  );
  const nodeMatches: CharacterLensMentionAnnotation[][] = nodes.map(() => []);
  const lowerSourceCache = new Map<number, string>();
  const getLowerSource = (index: number): string => {
    let lower = lowerSourceCache.get(index);
    if (lower === undefined) {
      lower = (nodes[index].node.nodeValue ?? "").toLocaleLowerCase();
      lowerSourceCache.set(index, lower);
    }
    return lower;
  };
  const hasOverlap = (nodeIndex: number, start: number, end: number): boolean => {
    const occupied = nodeOccupied[nodeIndex];
    for (let index = start; index < end; index += 1) {
      if (occupied[index]) return true;
    }
    return false;
  };

  // Confirmed analysis anchors take priority over name-guessed annotations.
  let planned = 0;
  for (const annotation of sorted) {
    if (planned >= maxAnnotations) break;
    const nodeIndex = findNodeIndex(annotation.startOffset);
    if (nodeIndex < 0) continue;
    const entry = nodes[nodeIndex];
    if (annotation.endOffset > entry.end) continue;
    const start = annotation.startOffset - entry.start;
    const end = annotation.endOffset - entry.start;
    const source = entry.node.nodeValue ?? "";
    const actual = source.slice(start, end);
    if (actual.toLocaleLowerCase() !== annotation.text.toLocaleLowerCase()) continue;
    if (hasOverlap(nodeIndex, start, end)) continue;
    nodeOccupied[nodeIndex].fill(1, start, end);
    nodeMatches[nodeIndex].push({
      ...annotation,
      text: actual,
      startOffset: entry.start + start,
      endOffset: entry.start + end,
    });
    foundNodes.add(nodeIndex);
    planned += 1;
  }

  // Fill the remaining budget with unambiguous repeated name occurrences.
  for (let nodeIndex = 0; nodeIndex < nodes.length && planned < maxAnnotations; nodeIndex += 1) {
    const source = nodes[nodeIndex].node.nodeValue ?? "";
    if (!source) continue;
    const lowerSource = getLowerSource(nodeIndex);
    for (const term of safeTerms) {
      if (planned >= maxAnnotations) break;
      const lowerTerm = term.value.toLocaleLowerCase();
      if (!lowerTerm) continue;
      let from = 0;
      while (from < source.length && planned < maxAnnotations) {
        const start = lowerSource.indexOf(lowerTerm, from);
        if (start < 0) break;
        const end = start + term.value.length;
        from = start + Math.max(1, term.value.length);
        if (!isBoundaryMatch(source, start, term.value.length, source.slice(start, end))) continue;
        if (hasOverlap(nodeIndex, start, end)) continue;
        nodeOccupied[nodeIndex].fill(1, start, end);
        nodeMatches[nodeIndex].push({
          mentionId: "",
          text: source.slice(start, end),
          personaId: term.profile.personaId || "",
          name: term.profile.name,
          identity: term.profile.identity,
          startOffset: nodes[nodeIndex].start + start,
          endOffset: nodes[nodeIndex].start + end,
        });
        foundNodes.add(nodeIndex);
        planned += 1;
      }
    }
  }

  let annotated = 0;
  let processed = 0;
  for (const nodeIndex of Array.from(foundNodes).sort((left, right) => left - right)) {
    if (shouldCancel()) return annotated;
    const entry = nodes[nodeIndex];
    if (!entry.node.isConnected) continue;
    const source = entry.node.nodeValue ?? "";
    const matches = nodeMatches[nodeIndex].sort((left, right) => left.startOffset - right.startOffset);
    const fragment = doc.createDocumentFragment();
    let cursor = 0;
    for (const annotation of matches) {
      const start = annotation.startOffset - entry.start;
      const end = annotation.endOffset - entry.start;
      if (start < cursor || end > source.length) continue;
      if (start > cursor) fragment.appendChild(doc.createTextNode(source.slice(cursor, start)));
      const marker = doc.createElement("span");
      marker.className = CLASS_NAME;
      marker.setAttribute("data-character", annotation.name);
      if (annotation.personaId) marker.setAttribute("data-persona-id", annotation.personaId);
      if (annotation.mentionId) marker.setAttribute("data-mention-id", annotation.mentionId);
      marker.setAttribute("cfi-skip", "");
      marker.setAttribute("cfi-inert", "");
      marker.title = annotation.identity || annotation.name;
      marker.textContent = source.slice(start, end);
      fragment.appendChild(marker);
      cursor = end;
      annotated += 1;
    }
    if (!annotated) continue;
    if (cursor < source.length) fragment.appendChild(doc.createTextNode(source.slice(cursor)));
    if (cursor > 0) entry.node.parentNode?.replaceChild(fragment, entry.node);
    processed += 1;
    if (processed % 8 === 0) await yieldToDocumentFrame(doc);
  }
  return annotated;
}

export function installCharacterLensClickHandler(
  doc: Document,
  onCharacterClick: (
    name: string,
    anchor?: CharacterLensAnchor,
    target?: CharacterLensLookupTarget,
  ) => void,
): void {
  const docWithFlag = doc as Document & { [CLICK_HANDLER_KEY]?: boolean };
  if (docWithFlag[CLICK_HANDLER_KEY]) return;
  docWithFlag[CLICK_HANDLER_KEY] = true;
  doc.addEventListener("click", (event) => {
    const target = event.target as Element | null;
    const marker = target?.closest?.(`span.${CLASS_NAME}`) as HTMLElement | null;
    if (!marker) return;
    event.preventDefault();
    event.stopPropagation();
    const name = marker.dataset.character || marker.textContent || "";
    if (!name.trim()) return;
    const rect = marker.getBoundingClientRect();
    onCharacterClick(
      name.trim(),
      {
        left: rect.left,
        top: rect.top,
        right: rect.right,
        bottom: rect.bottom,
        width: rect.width,
        height: rect.height,
      },
      {
        personaId: marker.dataset.personaId || undefined,
        mentionId: marker.dataset.mentionId || undefined,
      },
    );
  });
}
