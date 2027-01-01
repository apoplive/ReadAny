import { afterEach, describe, expect, it, vi } from "vitest";

import { useDictionaryStore } from "../stores/dictionary-store";
import type { ISyncBackend } from "../sync/sync-backend";
import {
  installDictionaryFiles,
  lookupDictionary,
  lookupDictionaryWords,
  serializeWordLensGlossary,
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

  it("streams oversized dictionary packs to disk on mobile when supported", async () => {
    const files = new Map<string, string>();
    setPlatformService({
      platformType: "mobile",
      isMobile: true,
      isDesktop: false,
      getDataDir: async () => "/data/readany",
      joinPath: async (...parts: string[]) => parts.join("/"),
      mkdir: async () => {},
      readTextFileChunks: async (
        path: string,
        _chunkSize: number,
        onChunk: (chunk: string) => void,
      ) => {
        const content = files.get(path) ?? "";
        onChunk(content.slice(0, 20));
        onChunk(content.slice(20));
      },
      deleteFile: async (path: string) => {
        files.delete(path);
      },
      kvGetItem: async () => null,
      kvSetItem: async () => {},
    } as unknown as IPlatformService);
    const pack = {
      id: "dict-huge",
      name: "Huge",
      format: "json",
      entryCount: 1,
      importedAt: 1,
      entries: [{ word: "测试", definition: "测试释义" }],
    };
    const getFileToPath = vi.fn(async (_remote: string, local: string) => {
      files.set(local, JSON.stringify(pack));
    });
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
      getFileToPath,
    } as unknown as ISyncBackend;
    useDictionaryStore.setState({ dictionaries: [] });

    const result = await syncDictionaryPacks(backend);

    expect(result.downloaded).toBe(1);
    expect(getFileToPath).toHaveBeenCalledWith(
      "/readany/sync/dictionaries/dict-huge.json",
      "/data/readany/dictionaries/dict-huge.json",
    );
  });

  it("drops stale dictionary metadata whose pack file is missing locally", async () => {
    setPlatformService({
      platformType: "mobile",
      isMobile: true,
      isDesktop: false,
      getDataDir: async () => "/data/readany",
      joinPath: async (...parts: string[]) => parts.join("/"),
      mkdir: async () => {},
      exists: async () => false,
      readFile: async () => new Uint8Array(),
      kvGetItem: async () => null,
      kvSetItem: async () => {},
    } as unknown as IPlatformService);
    const backend = {
      type: "webdav",
      listDir: async () => [],
      putFile: vi.fn(async () => {}),
    } as unknown as ISyncBackend;
    useDictionaryStore.setState({
      dictionaries: [
        {
          id: "dict-missing",
          name: "Missing",
          format: "json",
          entryCount: 1,
          sourceFiles: [],
          importedAt: 1,
        },
      ],
    });

    const result = await syncDictionaryPacks(backend);

    expect(result.uploadFailed).toBe(0);
    expect(result.skipped).toBe(1);
    expect(result.uploaded).toBe(0);
    expect(useDictionaryStore.getState().dictionaries).toHaveLength(0);
  });

  it("restores a missing local pack file even when metadata already exists", async () => {
    const files = new Map<string, string>();
    setPlatformService({
      platformType: "desktop",
      isMobile: false,
      isDesktop: true,
      getDataDir: async () => "/data/readany",
      joinPath: async (...parts: string[]) => parts.join("/"),
      mkdir: async () => {},
      exists: async (path: string) => files.has(path),
      writeFile: async (path: string, data: Uint8Array) => {
        files.set(path, new TextDecoder().decode(data));
      },
      kvGetItem: async () => null,
      kvSetItem: async () => {},
    } as unknown as IPlatformService);
    const pack = {
      id: "dict-missing",
      name: "Missing",
      format: "json",
      entryCount: 1,
      importedAt: 1,
      entries: [{ word: "test", definition: "测试" }],
    };
    const backend = {
      type: "webdav",
      listDir: async () => [
        {
          name: "dict-missing.json",
          path: "/readany/sync/dictionaries/dict-missing.json",
          size: 100,
          lastModified: 0,
          isDirectory: false,
        },
      ],
      get: vi.fn(async () => new TextEncoder().encode(JSON.stringify(pack))),
    } as unknown as ISyncBackend;
    useDictionaryStore.setState({
      dictionaries: [
        {
          id: "dict-missing",
          name: "Missing",
          format: "json",
          entryCount: 1,
          sourceFiles: [],
          importedAt: 1,
        },
      ],
    });

    const result = await syncDictionaryPacks(backend);

    expect(result.downloaded).toBe(1);
    expect(result.downloadFailed).toBe(0);
    expect(files.has("/data/readany/dictionaries/dict-missing.json")).toBe(true);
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
    await expect(lookupDictionaryWords(["word1", "word199998", "missing"])).resolves.toEqual({
      word1: { matchedWord: "word1", gloss: "definition 1" },
      word199998: { matchedWord: "word199998", gloss: "definition 199998" },
    });
  });

  it("serializes large word lens glossaries without spreading them into an object", () => {
    const glossary = new Map<string, string>([
      ['a"b', "line\\nbreak"],
      ["测试", "释义"],
    ]);

    expect(JSON.parse(serializeWordLensGlossary(glossary))).toEqual({
      'a"b': "line\\nbreak",
      测试: "释义",
    });
  });
});
