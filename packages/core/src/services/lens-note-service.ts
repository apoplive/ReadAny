import { deleteHighlight, getHighlights, upsertHighlight } from "../db/highlight-queries";
import type {
  CharacterLensChapterDigest,
  CharacterLensProfile,
  DictionaryEntry,
  Highlight,
  HighlightColor,
} from "../types";

export const WORD_LENS_NOTE_COLOR: HighlightColor = "blue";
export const CHARACTER_LENS_NOTE_COLOR: HighlightColor = "purple";
const CHARACTER_LENS_AUTO_START = "<!-- readany:character-lens:auto:start -->";
const CHARACTER_LENS_AUTO_END = "<!-- readany:character-lens:auto:end -->";
const CHARACTER_LENS_MANUAL_MARKER = "<!-- readany:character-lens:manual -->";

export interface WordLensNoteInput {
  bookId: string;
  word: string;
  entries: DictionaryEntry[];
  chapterTitle?: string;
  now?: number;
}

export interface CharacterLensNoteInput {
  bookId: string;
  profile: CharacterLensProfile;
  chapterTitle?: string;
  now?: number;
}

export interface CharacterLensChapterNoteInput {
  bookId: string;
  digest: CharacterLensChapterDigest;
  now?: number;
}

function normalizeNoteKey(value: string): string {
  return value.normalize("NFKC").trim().toLocaleLowerCase().replace(/\s+/g, " ");
}

function stableHash(value: string): string {
  let first = 0xdeadbeef;
  let second = 0x41c6ce57;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    first = Math.imul(first ^ code, 2654435761);
    second = Math.imul(second ^ code, 1597334677);
  }
  first = Math.imul(first ^ (first >>> 16), 2246822507);
  second = Math.imul(second ^ (second >>> 16), 3266489909);
  return `${(first >>> 0).toString(16).padStart(8, "0")}${(second >>> 0)
    .toString(16)
    .padStart(8, "0")}`;
}

function createLensNoteId(kind: "word" | "character", bookId: string, key: string): string {
  return `lens-${kind}-${stableHash(`${bookId}\u0000${normalizeNoteKey(key)}`)}`;
}

function escapeMarkdownInline(value: string): string {
  return value.replace(/[\\`*_{}[\]()#+\-.!|>]/g, "\\$&");
}

export function buildWordLensNoteContent(entries: DictionaryEntry[]): string {
  const blocks = entries
    .filter((entry) => entry.definition.trim())
    .map((entry) => {
      const header = [
        `**${escapeMarkdownInline(entry.word.trim())}**`,
        entry.phonetic ? `\`${escapeMarkdownInline(entry.phonetic.trim())}\`` : "",
        entry.partOfSpeech ? `*${escapeMarkdownInline(entry.partOfSpeech.trim())}*` : "",
      ]
        .filter(Boolean)
        .join(" ");
      return `${header}\n\n${entry.definition.trim()}`;
    });
  return ["> 单词透镜", ...blocks].join("\n\n");
}

export function buildCharacterLensNoteContent(profile: CharacterLensProfile): string {
  const sections = ["> 人物透镜"];
  if (profile.identity.trim()) {
    sections.push(`**身份**\n\n${profile.identity.trim()}`);
  }
  const aliases = Array.from(new Set(profile.aliases.map((alias) => alias.trim()).filter(Boolean)));
  if (aliases.length) {
    sections.push(`**别名**\n\n${aliases.map(escapeMarkdownInline).join("、")}`);
  }
  if (profile.appearances.length) {
    sections.push(
      `**出现片段**\n\n${profile.appearances
        .map((appearance) => {
          const chapter = appearance.chapterTitle || `第 ${appearance.chapterIndex + 1} 章`;
          return appearance.excerpt
            ? `- **${chapter}**：${appearance.excerpt}`
            : `- **${chapter}**`;
        })
        .join("\n")}`,
    );
  }
  return sections.join("\n\n");
}

export function buildWordLensHighlight(input: WordLensNoteInput): Highlight {
  const timestamp = input.now ?? Date.now();
  const word = input.word.trim();
  return {
    id: createLensNoteId("word", input.bookId, word),
    bookId: input.bookId,
    cfi: "",
    text: word,
    color: WORD_LENS_NOTE_COLOR,
    note: buildWordLensNoteContent(input.entries),
    chapterTitle: input.chapterTitle || undefined,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
}

export function buildCharacterLensHighlight(input: CharacterLensNoteInput): Highlight {
  const timestamp = input.now ?? Date.now();
  return {
    id: createLensNoteId("character", input.bookId, input.profile.personaId || input.profile.name),
    bookId: input.bookId,
    cfi: "",
    text: input.profile.name,
    color: CHARACTER_LENS_NOTE_COLOR,
    note: buildCharacterLensNoteContent(input.profile),
    chapterTitle: input.chapterTitle || undefined,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
}

export function mergeCharacterLensChapterNote(
  existingNote: string | undefined,
  automaticMarkdown: string,
): string {
  const normalizedAutomatic = automaticMarkdown.trim();
  const automatic = normalizedAutomatic
    ? [CHARACTER_LENS_AUTO_START, normalizedAutomatic, CHARACTER_LENS_AUTO_END].join("\n")
    : "";
  let manual = "";
  if (existingNote?.includes(CHARACTER_LENS_MANUAL_MARKER)) {
    manual = existingNote.split(CHARACTER_LENS_MANUAL_MARKER).slice(1).join("").trim();
  } else if (
    existingNote?.includes(CHARACTER_LENS_AUTO_START) &&
    existingNote.includes(CHARACTER_LENS_AUTO_END)
  ) {
    const automaticStart = existingNote.indexOf(CHARACTER_LENS_AUTO_START);
    const automaticEnd =
      existingNote.indexOf(CHARACTER_LENS_AUTO_END, automaticStart) +
      CHARACTER_LENS_AUTO_END.length;
    manual = `${existingNote.slice(0, automaticStart)}${existingNote.slice(automaticEnd)}`.trim();
  } else if (existingNote?.trim()) {
    manual = existingNote.trim();
  }
  if (!automatic) return manual;
  if (!manual) return automatic;
  return `${automatic}\n\n${CHARACTER_LENS_MANUAL_MARKER}\n\n${manual}`;
}

export function buildCharacterLensChapterHighlight(
  input: CharacterLensChapterNoteInput,
  existingNote?: string,
): Highlight {
  const timestamp = input.now ?? Date.now();
  return {
    id: createLensNoteId("character", input.bookId, `chapter:${input.digest.sectionIndex}`),
    bookId: input.bookId,
    cfi: "",
    text: input.digest.chapterTitle || `第 ${input.digest.sectionIndex + 1} 章`,
    color: CHARACTER_LENS_NOTE_COLOR,
    note: mergeCharacterLensChapterNote(existingNote, input.digest.markdown),
    chapterTitle: input.digest.chapterTitle || undefined,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
}

export async function saveWordLensNote(input: WordLensNoteInput): Promise<Highlight | null> {
  if (!input.word.trim() || input.entries.length === 0) return null;
  const note = buildWordLensHighlight(input);
  await upsertHighlight(note);
  return note;
}

export async function saveCharacterLensNote(
  input: CharacterLensNoteInput,
): Promise<Highlight | null> {
  if (!input.profile.name.trim()) return null;
  const note = buildCharacterLensHighlight(input);
  await upsertHighlight(note);
  return note;
}

export async function saveCharacterLensChapterNote(
  input: CharacterLensChapterNoteInput,
): Promise<Highlight | null> {
  const id = createLensNoteId("character", input.bookId, `chapter:${input.digest.sectionIndex}`);
  const existing = (await getHighlights(input.bookId)).find((item) => item.id === id);
  if (
    !input.digest.markdown.trim() &&
    (!existing || !existing.note?.includes(CHARACTER_LENS_AUTO_START))
  ) {
    return null;
  }
  const note = buildCharacterLensChapterHighlight(input, existing?.note);
  if (!(note.note ?? "").trim()) {
    await deleteHighlight(id);
    return null;
  }
  await upsertHighlight(note);
  return note;
}
