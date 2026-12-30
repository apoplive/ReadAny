export type DictionaryFormat = "stardict" | "mdx" | "json" | "tsv";

export type WordLensLevel = "A1" | "A2" | "B1" | "B2" | "C1" | "C2";

export interface DictionaryEntry {
  word: string;
  definition: string;
  phonetic?: string;
  partOfSpeech?: string;
}

export interface DictionaryPackMeta {
  id: string;
  name: string;
  format: DictionaryFormat;
  language?: string;
  entryCount: number;
  importedAt: number;
  sourceFiles: string[];
}

export interface DictionaryPack extends DictionaryPackMeta {
  entries: DictionaryEntry[];
}

export interface DictionaryImportFile {
  name: string;
  data: Uint8Array;
}

export interface DictionaryLookupResult {
  query: string;
  matchedWord: string;
  entries: DictionaryEntry[];
}

export interface WordLensToken {
  start: number;
  end: number;
  word: string;
  matchedWord: string;
  gloss: string;
}
