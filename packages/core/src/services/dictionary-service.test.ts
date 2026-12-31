import { afterEach, describe, expect, it, vi } from "vitest";

import { useDictionaryStore } from "../stores/dictionary-store";
import type { ISyncBackend } from "../sync/sync-backend";
import {
  installDictionaryFiles,
  lookupDictionary,
  syncDictionaryPacks,
} from "./dictionary-service";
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
      expect(result.failed).toBe(1);
      expect(secondResult.failed).toBe(1);
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }

    expect(get).not.toHaveBeenCalled();
  });

  it("loads and looks up a dictionary with more entries than the argument limit", async () => {
    const files = new Map<string, string>();
    setPlatformService({
      platformType: "desktop",
      isMobile: false,
      isDesktop: true,
      getDataDir: async () => "/data/readany",
      joinPath: async (...parts: string[]) => parts.join("/"),
      mkdir: async () => {},
      writeTextFile: async (path: string, value: string) => {
        files.set(path, value);
      },
      readTextFile: async (path: string) => files.get(path) ?? "",
    } as unknown as IPlatformService);
    const entries: Record<string, string> = {};
    for (let index = 0; index < 200_000; index++) {
      entries[`word${index}`] = `definition ${index}`;
    }
    useDictionaryStore.setState({ dictionaries: [] });

    const installed = await installDictionaryFiles([
      {
        name: "large.json",
        data: new TextEncoder().encode(JSON.stringify({ name: "Large", entries })),
      },
    ]);

    expect(installed[0]?.entryCount).toBe(200_000);
    await expect(lookupDictionary("word199999")).resolves.toMatchObject({
      matchedWord: "word199999",
      entries: [{ definition: "definition 199999" }],
    });
  });
});
