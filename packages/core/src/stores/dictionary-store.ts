import { create } from "zustand";
import type { DictionaryPackMeta, WordLensLevel } from "../types/dictionary";
import { withPersist } from "./persist";

function normalizeDictionaryMeta(dictionary: Partial<DictionaryPackMeta>): DictionaryPackMeta {
  const id = typeof dictionary.id === "string" ? dictionary.id : "";
  const format =
    dictionary.format === "stardict" ||
    dictionary.format === "mdx" ||
    dictionary.format === "json" ||
    dictionary.format === "tsv"
      ? dictionary.format
      : "json";
  return {
    id,
    name: typeof dictionary.name === "string" && dictionary.name ? dictionary.name : id,
    format,
    ...(typeof dictionary.language === "string" ? { language: dictionary.language } : {}),
    entryCount:
      typeof dictionary.entryCount === "number" && Number.isFinite(dictionary.entryCount)
        ? Math.max(0, dictionary.entryCount)
        : 0,
    importedAt:
      typeof dictionary.importedAt === "number" && Number.isFinite(dictionary.importedAt)
        ? dictionary.importedAt
        : 0,
    sourceFiles: Array.isArray(dictionary.sourceFiles)
      ? dictionary.sourceFiles.filter((item): item is string => typeof item === "string")
      : [],
  };
}

export interface DictionaryStoreState {
  dictionaries: DictionaryPackMeta[];
  wordLensEnabled: boolean;
  wordLensLevel: WordLensLevel;
  bookWordLensSettings: Record<string, boolean>;
  addDictionary: (dictionary: DictionaryPackMeta) => void;
  removeDictionary: (id: string) => void;
  setWordLensEnabled: (enabled: boolean) => void;
  setWordLensLevel: (level: WordLensLevel) => void;
  setBookWordLens: (bookId: string, enabled: boolean) => void;
  isWordLensEnabledForBook: (bookId: string) => boolean;
}

export const useDictionaryStore = create<DictionaryStoreState>()(
  withPersist<DictionaryStoreState>(
    "dictionary-store",
    (set, get) => ({
      dictionaries: [],
      wordLensEnabled: false,
      wordLensLevel: "B1",
      bookWordLensSettings: {},
      addDictionary: (dictionary) =>
        set((state) => ({
          dictionaries: [
            ...state.dictionaries.filter((item) => item.id !== dictionary.id),
            dictionary,
          ],
        })),
      removeDictionary: (id) =>
        set((state) => ({
          dictionaries: state.dictionaries.filter((item) => item.id !== id),
          bookWordLensSettings: state.bookWordLensSettings,
        })),
      setWordLensEnabled: (wordLensEnabled) => set({ wordLensEnabled }),
      setWordLensLevel: (wordLensLevel) => set({ wordLensLevel }),
      setBookWordLens: (bookId, enabled) =>
        set((state) => ({
          bookWordLensSettings: { ...state.bookWordLensSettings, [bookId]: enabled },
        })),
      isWordLensEnabledForBook: (bookId) => {
        const state = get();
        return state.bookWordLensSettings[bookId] ?? state.wordLensEnabled;
      },
    }),
    undefined,
    (persisted) => ({
      ...persisted,
      dictionaries: Array.isArray(persisted.dictionaries)
        ? persisted.dictionaries.map(normalizeDictionaryMeta)
        : [],
    }),
  ),
);
