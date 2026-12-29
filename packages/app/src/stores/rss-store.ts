/**
 * RSS subscription UI store (desktop).
 *
 * Keeps the feed list, per-feed article lists and the busy/refresh flags that
 * the management dialog renders. All persistence and network work lives in the
 * core RSS service — this store only mirrors it into React state.
 */
import {
  type RssArticle,
  type RssFeed,
  addFeed as coreAddFeed,
  exportOpml as coreExportOpml,
  fetchAllFeeds as coreFetchAllFeeds,
  fetchFeed as coreFetchFeed,
  getArticlesByFeed,
  getFeeds,
  importOpml as coreImportOpml,
  removeFeed as coreRemoveFeed,
} from "@readany/core";
import { create } from "zustand";

export interface AddFeedInput {
  url: string;
  title?: string;
  fetchFullText?: boolean;
  articleLimit?: number;
}

export interface ImportOpmlOptions {
  fetchFullText?: boolean;
  articleLimit?: number;
}

export interface ImportOpmlResult {
  added: number;
  skipped: number;
}

interface RssState {
  feeds: RssFeed[];
  /** Articles keyed by feed id. Missing key = not loaded yet. */
  articlesByFeed: Record<string, RssArticle[]>;
  isLoaded: boolean;
  isLoading: boolean;
  /** Feed ids currently being refreshed (or "__all__" for refresh-all). */
  refreshing: string[];
  addFeed: (input: AddFeedInput) => Promise<RssFeed>;
  importOpml: (opmlXml: string, options?: ImportOpmlOptions) => Promise<ImportOpmlResult>;
  exportOpml: () => Promise<string>;
  removeFeed: (feedId: string) => Promise<void>;
  refreshFeed: (feedId: string) => Promise<void>;
  refreshAll: () => Promise<void>;
  loadArticles: (feedId: string) => Promise<void>;
  reloadFeeds: () => Promise<void>;
  load: () => Promise<void>;
}

function sortFeeds(feeds: RssFeed[]): RssFeed[] {
  return [...feeds].sort((a, b) => {
    const aTime = a.lastFetchedAt ?? a.addedAt;
    const bTime = b.lastFetchedAt ?? b.addedAt;
    if (bTime !== aTime) return bTime - aTime;
    return a.title.localeCompare(b.title, undefined, { sensitivity: "base" });
  });
}

export const useRssStore = create<RssState>((set, get) => ({
  feeds: [],
  articlesByFeed: {},
  isLoaded: false,
  isLoading: false,
  refreshing: [],

  load: async () => {
    set({ isLoading: true });
    try {
      const feeds = await getFeeds();
      set({ feeds: sortFeeds(feeds), isLoaded: true });
    } catch (err) {
      console.warn("[RssStore] failed to load feeds:", err);
      set({ isLoaded: true });
    } finally {
      set({ isLoading: false });
    }
  },

  reloadFeeds: async () => {
    const feeds = await getFeeds();
    set({ feeds: sortFeeds(feeds) });
  },

  addFeed: async (input) => {
    const feed = await coreAddFeed(input);
    await get().reloadFeeds();
    return feed;
  },

  importOpml: async (opmlXml, options) => {
    const result = await coreImportOpml(opmlXml, options);
    await get().reloadFeeds();
    return { added: result.added.length, skipped: result.skipped };
  },

  exportOpml: async () => coreExportOpml(),

  removeFeed: async (feedId) => {
    await coreRemoveFeed(feedId);
    set((state) => {
      const next = { ...state.articlesByFeed };
      delete next[feedId];
      return { articlesByFeed: next };
    });
    await get().reloadFeeds();
  },

  refreshFeed: async (feedId) => {
    const feed = get().feeds.find((f) => f.id === feedId);
    if (!feed) return;
    set((state) => ({ refreshing: [...state.refreshing, feedId] }));
    try {
      await coreFetchFeed(feed);
      await get().reloadFeeds();
      set((state) => {
        const next = { ...state.articlesByFeed };
        delete next[feedId];
        return { articlesByFeed: next };
      });
      await get().loadArticles(feedId);
    } finally {
      set((state) => ({ refreshing: state.refreshing.filter((id) => id !== feedId) }));
    }
  },

  refreshAll: async () => {
    set({ refreshing: ["__all__"] });
    try {
      await coreFetchAllFeeds();
      await get().reloadFeeds();
    } finally {
      set({ refreshing: [] });
    }
  },

  loadArticles: async (feedId) => {
    const articles = await getArticlesByFeed(feedId);
    set((state) => ({
      articlesByFeed: { ...state.articlesByFeed, [feedId]: articles },
    }));
  },
}));
