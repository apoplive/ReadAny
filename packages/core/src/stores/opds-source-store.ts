import { create } from "zustand";
import { withPersist } from "./persist";

export interface SavedOpdsSource {
  id: string;
  name: string;
  url: string;
  username?: string;
  password?: string;
  kind: "opds" | "light-novel";
  updatedAt: number;
}

export interface OpdsSourceStoreState {
  _hasHydrated: boolean;
  sources: SavedOpdsSource[];
  deletedSources: Record<string, number>;
  addSource: (source: Omit<SavedOpdsSource, "id" | "updatedAt"> & { id?: string }) => string;
  updateSource: (id: string, updates: Partial<Omit<SavedOpdsSource, "id">>) => void;
  removeSource: (id: string) => void;
  replaceSources: (
    sources: SavedOpdsSource[],
    deletedSources?: Record<string, number>,
  ) => void;
}

function createId(): string {
  try {
    return `opds-${crypto.randomUUID()}`;
  } catch {
    return `opds-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  }
}

export const useOpdsSourceStore = create<OpdsSourceStoreState>()(
  withPersist<OpdsSourceStoreState>("opds-sources", (set) => ({
    _hasHydrated: false,
    sources: [],
    deletedSources: {},
    addSource: (source) => {
      const id = source.id || createId();
      const now = Date.now();
      set((state) => ({
        sources: [
          ...state.sources.filter((item) => item.id !== id),
          { ...source, id, updatedAt: now },
        ],
        deletedSources: Object.fromEntries(
          Object.entries(state.deletedSources).filter(([sourceId]) => sourceId !== id),
        ),
      }));
      return id;
    },
    updateSource: (id, updates) =>
      set((state) => ({
        sources: state.sources.map((item) =>
          item.id === id ? { ...item, ...updates, updatedAt: Date.now() } : item,
        ),
      })),
    removeSource: (id) =>
      set((state) => ({
        sources: state.sources.filter((item) => item.id !== id),
        deletedSources: { ...state.deletedSources, [id]: Date.now() },
      })),
    replaceSources: (sources, deletedSources = {}) =>
      set({ sources, deletedSources }),
  })),
);
