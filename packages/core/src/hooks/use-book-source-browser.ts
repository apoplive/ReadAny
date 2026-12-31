import { useCallback, useEffect, useRef, useState } from "react";
import type {
  BookSourceAdapter,
  BookSourceBook,
  BookSourceDownload,
  BookSourceErrorReason,
  BookSourcePage,
} from "../import/book-source";
import { toBookSourceError } from "../import/book-source";
import type { DownloadedBook } from "../import/opds-client";

interface SourceHistoryEntry {
  href: string;
  page: BookSourcePage;
}

export interface UseBookSourceBrowserResult {
  adapter: BookSourceAdapter | null;
  page: BookSourcePage | null;
  currentHref: string;
  historyLength: number;
  busy: boolean;
  errorReason: BookSourceErrorReason | null;
  connect: (adapter: BookSourceAdapter) => Promise<boolean>;
  open: (href: string, keepHistory?: boolean) => Promise<boolean>;
  search: (query: string) => Promise<boolean>;
  next: () => Promise<boolean>;
  back: () => void;
  reload: () => Promise<boolean>;
  download: (book: BookSourceBook, download: BookSourceDownload) => Promise<DownloadedBook | null>;
  getDownloadOptions: (
    book: BookSourceBook,
    download: BookSourceDownload,
  ) => Promise<BookSourceDownload[] | null>;
  clearError: () => void;
  reset: () => void;
}

export function useBookSourceBrowser(): UseBookSourceBrowserResult {
  const [adapter, setAdapter] = useState<BookSourceAdapter | null>(null);
  const [page, setPage] = useState<BookSourcePage | null>(null);
  const [currentHref, setCurrentHref] = useState("");
  const [history, setHistory] = useState<SourceHistoryEntry[]>([]);
  const [busy, setBusy] = useState(false);
  const [errorReason, setErrorReason] = useState<BookSourceErrorReason | null>(null);
  const active = useRef<AbortController | null>(null);

  useEffect(() => () => active.current?.abort(), []);

  const run = useCallback(
    async <T>(work: (signal: AbortSignal) => Promise<T>): Promise<T | null> => {
      if (active.current) return null;
      const controller = new AbortController();
      active.current = controller;
      setBusy(true);
      setErrorReason(null);
      try {
        return await work(controller.signal);
      } catch (cause) {
        if (!controller.signal.aborted) setErrorReason(toBookSourceError(cause).reason);
        return null;
      } finally {
        active.current = null;
        if (!controller.signal.aborted) setBusy(false);
      }
    },
    [],
  );

  const reset = useCallback(() => {
    active.current?.abort();
    active.current = null;
    setAdapter(null);
    setPage(null);
    setCurrentHref("");
    setHistory([]);
    setBusy(false);
    setErrorReason(null);
  }, []);

  const clearError = useCallback(() => setErrorReason(null), []);

  const connect = useCallback(
    async (nextAdapter: BookSourceAdapter) => {
      const href = nextAdapter.defaultHref;
      const nextPage = await run((signal) => nextAdapter.page(href, signal));
      if (!nextPage) return false;
      setAdapter(nextAdapter);
      setPage(nextPage);
      setCurrentHref(href);
      setHistory([]);
      return true;
    },
    [run],
  );

  const open = useCallback(
    async (href: string, keepHistory = true) => {
      if (!adapter) return false;
      const nextPage = await run((signal) => adapter.page(href, signal));
      if (!nextPage) return false;
      if (keepHistory && page) {
        setHistory((items) => [...items, { href: currentHref, page }]);
      }
      setPage(nextPage);
      setCurrentHref(href);
      return true;
    },
    [adapter, currentHref, page, run],
  );

  const search = useCallback(
    async (query: string) => {
      if (!adapter) return false;
      const nextPage = await run((signal) => adapter.search(query, signal));
      if (!nextPage) return false;
      if (page) setHistory((items) => [...items, { href: currentHref, page }]);
      setPage(nextPage);
      return true;
    },
    [adapter, currentHref, page, run],
  );

  const next = useCallback(async () => {
    return page?.next ? open(page.next) : false;
  }, [open, page]);

  const back = useCallback(() => {
    if (history.length === 0) return;
    const previous = history[history.length - 1];
    setHistory((items) => items.slice(0, -1));
    setPage(previous.page);
    setCurrentHref(previous.href);
    setErrorReason(null);
  }, [history]);

  const reload = useCallback(async () => {
    return currentHref ? open(currentHref, false) : false;
  }, [currentHref, open]);

  const download = useCallback(
    async (book: BookSourceBook, item: BookSourceDownload) => {
      if (!adapter) return null;
      return run((signal) => adapter.download(book, item, signal));
    },
    [adapter, run],
  );

  const getDownloadOptions = useCallback(
    async (book: BookSourceBook, item: BookSourceDownload) => {
      if (!adapter?.getDownloadOptions) return [];
      return run((signal) => adapter.getDownloadOptions?.(book, item, signal) ?? Promise.resolve([]));
    },
    [adapter, run],
  );

  return {
    adapter,
    page,
    currentHref,
    historyLength: history.length,
    busy,
    errorReason,
    connect,
    open,
    search,
    next,
    back,
    reload,
    download,
    getDownloadOptions,
    clearError,
    reset,
  };
}
