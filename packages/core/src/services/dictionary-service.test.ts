import { afterEach, describe, expect, it, vi } from "vitest";

import { useDictionaryStore } from "../stores/dictionary-store";
import type { ISyncBackend } from "../sync/sync-backend";
import { syncDictionaryPacks } from "./dictionary-service";
import { type IPlatformService, setPlatformService } from "./platform";

describe("dictionary sync", () => {
  afterEach(() => {
    setPlatformService(null as unknown as IPlatformService);
    useDictionaryStore.setState({ dictionaries: [] });
  });

  it("skips oversized dictionary packs on mobile before downloading them", async () => {
    const stored = new Map<string, string>();
    setPlatformService({
      platformType: "mobile",
      isMobile: true,
      isDesktop: false,
      getDataDir: async () => "/data/readany",
      joinPath: async (...parts: string[]) => parts.join("/"),
      mkdir: async () => {},
      kvGetItem: async (key: string) => stored.get(key) ?? null,
      kvSetItem: async (key: string, value: string) => {
        stored.set(key, value);
      },
    } as unknown as IPlatformService);
    const get = vi.fn(async () => new Uint8Array());
    const backend = {
      type: "webdav",
      listDir: async () => [
        {
          name: "dict-huge.json",
          path: "/readany/sync/dictionaries/dict-huge.json",
          size: 147 * 1024 * 1024,
          lastModified: 0,
          isDirectory: false,
        },
      ],
      get,
    } as unknown as ISyncBackend;
    useDictionaryStore.setState({ dictionaries: [] });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    try {
      const result = await syncDictionaryPacks(backend);
      const secondResult = await syncDictionaryPacks(backend);
      expect(result.skipped).toBe(1);
      expect(secondResult.skipped).toBe(1);
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }

    expect(get).not.toHaveBeenCalled();
  });
});
