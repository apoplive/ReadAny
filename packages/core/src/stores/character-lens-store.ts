import { create } from "zustand";
import {
  buildVisibleCharacterLensProfiles,
  createCharacterLensKnowledge,
  isCharacterKnowledgeForBookVersion,
  replaceCharacterAnalysisRange,
} from "../services/character-lens-knowledge";
import type {
  CharacterAnalysisBatch,
  CharacterAnalysisRun,
  CharacterAppearance,
  CharacterLensBookState,
  CharacterLensKnowledge,
  CharacterLensProfile,
  CharacterReadingPosition,
} from "../types/character-lens";
import { withPersist } from "./persist";

export interface CharacterLensUpsert {
  name: string;
  aliases: string[];
  identity: string;
  appearances: CharacterAppearance[];
}

export interface CharacterLensStoreState {
  scanCacheVersion: number;
  enabled: boolean;
  bookCharacterLensSettings: Record<string, boolean>;
  books: Record<string, CharacterLensBookState>;
  setEnabled: (enabled: boolean) => void;
  setBookEnabled: (bookId: string, enabled: boolean) => void;
  isEnabledForBook: (bookId: string) => boolean;
  getBookProfiles: (bookId: string) => CharacterLensProfile[];
  getVisibleProfiles: (
    bookId: string,
    position: CharacterReadingPosition,
    chapterTitleForIndex?: (sectionIndex: number) => string,
  ) => CharacterLensProfile[];
  getKnowledge: (bookId: string, bookVersion: string) => CharacterLensKnowledge;
  applyAnalysisBatch: (bookId: string, batch: CharacterAnalysisBatch) => void;
  saveAnalysisRun: (bookId: string, run: CharacterAnalysisRun) => void;
  upsertCharacters: (bookId: string, characters: CharacterLensUpsert[]) => void;
  markSectionScanned: (bookId: string, sectionIndex: number) => void;
  clearSectionScanned: (bookId: string, sectionIndex: number) => void;
  isSectionScanned: (bookId: string, sectionIndex: number) => boolean;
  clearBook: (bookId: string) => void;
}

function emptyBookState(): CharacterLensBookState {
  return { profiles: {}, scannedSections: {} };
}

const CHARACTER_LENS_SCAN_CACHE_VERSION = 4;

export const useCharacterLensStore = create<CharacterLensStoreState>()(
  withPersist<CharacterLensStoreState>(
    "character-lens-store",
    (set, get) => ({
      scanCacheVersion: CHARACTER_LENS_SCAN_CACHE_VERSION,
      enabled: false,
      bookCharacterLensSettings: {},
      books: {},
      setEnabled: (enabled) => set({ enabled }),
      setBookEnabled: (bookId, enabled) =>
        set((state) => ({
          bookCharacterLensSettings: {
            ...state.bookCharacterLensSettings,
            [bookId]: enabled,
          },
        })),
      isEnabledForBook: (bookId) => {
        const state = get();
        return state.bookCharacterLensSettings[bookId] ?? state.enabled;
      },
      getBookProfiles: (bookId) =>
        Object.values(get().books[bookId]?.profiles ?? {}).sort((a, b) =>
          a.name.localeCompare(b.name),
        ),
      getVisibleProfiles: (bookId, position, chapterTitleForIndex) => {
        const book = get().books[bookId];
        if (isCharacterKnowledgeForBookVersion(book?.knowledge, bookId, position.bookVersion)) {
          return buildVisibleCharacterLensProfiles(book.knowledge, position, chapterTitleForIndex);
        }
        return Object.values(book?.profiles ?? {}).sort((a, b) => a.name.localeCompare(b.name));
      },
      getKnowledge: (bookId, bookVersion) => {
        const current = get().books[bookId]?.knowledge;
        if (isCharacterKnowledgeForBookVersion(current, bookId, bookVersion)) {
          return current;
        }
        const knowledge = createCharacterLensKnowledge(bookId, bookVersion);
        set((state) => {
          const book = state.books[bookId] ?? emptyBookState();
          return {
            books: {
              ...state.books,
              [bookId]: { ...book, knowledge },
            },
          };
        });
        return knowledge;
      },
      applyAnalysisBatch: (bookId, batch) =>
        set((state) => {
          const current = state.books[bookId] ?? emptyBookState();
          const knowledge = isCharacterKnowledgeForBookVersion(
            current.knowledge,
            bookId,
            batch.bookVersion,
          )
            ? current.knowledge
            : createCharacterLensKnowledge(bookId, batch.bookVersion);
          return {
            books: {
              ...state.books,
              [bookId]: {
                ...current,
                knowledge: replaceCharacterAnalysisRange(knowledge, batch),
              },
            },
          };
        }),
      saveAnalysisRun: (bookId, run) =>
        set((state) => {
          const current = state.books[bookId] ?? emptyBookState();
          const knowledge = isCharacterKnowledgeForBookVersion(
            current.knowledge,
            bookId,
            run.bookVersion,
          )
            ? current.knowledge
            : createCharacterLensKnowledge(bookId, run.bookVersion);
          return {
            books: {
              ...state.books,
              [bookId]: {
                ...current,
                knowledge: {
                  ...knowledge,
                  runs: { ...knowledge.runs, [run.id]: run },
                  updatedAt: run.updatedAt,
                },
              },
            },
          };
        }),
      upsertCharacters: (bookId, characters) =>
        set((state) => {
          const current = state.books[bookId] ?? emptyBookState();
          const profiles = { ...current.profiles };
          for (const character of characters) {
            const key = character.name.toLocaleLowerCase();
            const existing = profiles[key];
            const existingAppearances = new Map(
              (existing?.appearances ?? []).map((item) => [item.chapterIndex, item]),
            );
            for (const appearance of character.appearances) {
              existingAppearances.set(appearance.chapterIndex, appearance);
            }
            profiles[key] = {
              name: existing?.name || character.name,
              aliases: Array.from(
                new Set([...(existing?.aliases ?? []), ...character.aliases]),
              ).slice(0, 16),
              identity: existing?.identity || character.identity || "",
              appearances: Array.from(existingAppearances.values()).sort(
                (a, b) => a.chapterIndex - b.chapterIndex,
              ),
              updatedAt: Date.now(),
            };
          }
          return {
            books: {
              ...state.books,
              [bookId]: { ...current, profiles },
            },
          };
        }),
      markSectionScanned: (bookId, sectionIndex) =>
        set((state) => {
          const current = state.books[bookId] ?? emptyBookState();
          return {
            books: {
              ...state.books,
              [bookId]: {
                ...current,
                scannedSections: {
                  ...current.scannedSections,
                  [String(sectionIndex)]: Date.now(),
                },
              },
            },
          };
        }),
      clearSectionScanned: (bookId, sectionIndex) =>
        set((state) => {
          const current = state.books[bookId] ?? emptyBookState();
          const scannedSections = { ...current.scannedSections };
          delete scannedSections[String(sectionIndex)];
          return {
            books: {
              ...state.books,
              [bookId]: { ...current, scannedSections },
            },
          };
        }),
      isSectionScanned: (bookId, sectionIndex) =>
        Boolean(get().books[bookId]?.scannedSections[String(sectionIndex)]),
      clearBook: (bookId) =>
        set((state) => {
          const books = { ...state.books };
          delete books[bookId];
          return { books };
        }),
    }),
    undefined,
    (persisted) => {
      if (persisted.scanCacheVersion === CHARACTER_LENS_SCAN_CACHE_VERSION) return persisted;
      return {
        ...persisted,
        scanCacheVersion: CHARACTER_LENS_SCAN_CACHE_VERSION,
        books: Object.fromEntries(
          Object.entries(persisted.books ?? {}).map(([bookId, book]) => [
            bookId,
            { ...book, scannedSections: {}, knowledge: book.knowledge },
          ]),
        ),
      };
    },
  ),
);
