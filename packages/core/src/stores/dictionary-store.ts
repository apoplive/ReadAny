import { create } from "zustand";
import type { DictionaryPackMeta, WordLensLevel } from "../types/dictionary";
import { withPersist } from "./persist";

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
  ),
);
