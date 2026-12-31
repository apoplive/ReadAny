import { create } from "zustand";
import type {
  CharacterAppearance,
  CharacterLensBookState,
  CharacterLensProfile,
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
  upsertCharacters: (bookId: string, characters: CharacterLensUpsert[]) => void;
  markSectionScanned: (bookId: string, sectionIndex: number) => void;
  clearSectionScanned: (bookId: string, sectionIndex: number) => void;
  isSectionScanned: (bookId: string, sectionIndex: number) => boolean;
  clearBook: (bookId: string) => void;
}

function emptyBookState(): CharacterLensBookState {
  return { profiles: {}, scannedSections: {} };
}

const CHARACTER_LENS_SCAN_CACHE_VERSION = 3;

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
            { ...book, scannedSections: {} },
          ]),
        ),
      };
    },
  ),
);
