import {
  parseAllStarDictFiles,
  parseJsonDictionaryFile,
  parseMdxDictionaryFile,
  parseTsvDictionaryFile,
  resolveMdxLinkedEntries,
  streamMdxDictionaryPack,
} from "../import/stardict";
import type { MdxByteSource } from "../import/mdx-parser";
import { useDictionaryStore } from "../stores/dictionary-store";
import type { ISyncBackend, RemoteFile } from "../sync/sync-backend";
import type {
  DictionaryEntry,
  DictionaryImportFile,
  DictionaryLookupResult,
  DictionaryPack,
  DictionaryPackMeta,
  WordLensLevel,
  WordLensToken,
} from "../types/dictionary";
import { getPlatformService } from "./platform";

const DICTIONARY_DIR = "dictionaries";
const REMOTE_DICTIONARY_DIR = "/readany/sync/dictionaries";
const MAX_MOBILE_DICTIONARY_PACK_BYTES = 16 * 1024 * 1024;
const OVERSIZED_DICTIONARY_SYNC_KEY = "dictionary_sync_oversized_v1";
const GLOSS_INDEX_SUFFIX = ".gloss.json";
const packCache = new Map<string, DictionaryEntry[]>();
const lookupCache = new Map<string, DictionaryLookupResult | null>();
let glossaryCache: Promise<Map<string, string>> | null = null;
const glossIndexCache = new Map<string, Promise<Map<string, string>>>();
let dictionaryIndexCache: DictionaryIndex | null = null;
let dictionaryIndexPromise: Promise<DictionaryIndex> | null = null;
const MAX_LOOKUP_CACHE_ENTRIES = 256;

interface DictionaryIndex {
  entries: DictionaryEntry[];
  byWord: Map<string, DictionaryEntry[]>;
}

function clearLookupCache(): void {
  lookupCache.clear();
  glossaryCache = null;
  glossIndexCache.clear();
  dictionaryIndexCache = null;
  dictionaryIndexPromise = null;
}

function cacheLookup(
  key: string,
  result: DictionaryLookupResult | null,
): DictionaryLookupResult | null {
  if (lookupCache.size >= MAX_LOOKUP_CACHE_ENTRIES) {
    const oldest = lookupCache.keys().next().value;
    if (oldest) lookupCache.delete(oldest);
  }
  lookupCache.set(key, result);
  return result;
}

function createId(): string {
  try {
    return `dict-${crypto.randomUUID()}`;
  } catch {
    return `dict-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  }
}

function normalizeWord(value: string): string {
  return value
    .normalize("NFKC")
    .toLocaleLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/^[\s"'“”‘’.,!?;:()[\]{}<>]+|[\s"'“”‘’.,!?;:()[\]{}<>]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function getLemmaCandidates(word: string): string[] {
  const normalized = normalizeWord(word);
  if (!normalized) return [];
  const candidates = new Set<string>([normalized]);

  const add = (value: string) => {
    if (value.length >= 2) candidates.add(value);
  };
  const irregular: Record<string, string[]> = {
    am: ["be"],
    are: ["be"],
    been: ["be"],
    being: ["be"],
    children: ["child"],
    did: ["do"],
    does: ["do"],
    gone: ["go"],
    had: ["have"],
    has: ["have"],
    is: ["be"],
    men: ["man"],
    mice: ["mouse"],
    people: ["person"],
    ran: ["run"],
    saw: ["see"],
    took: ["take"],
    was: ["be"],
    went: ["go"],
    were: ["be"],
    women: ["woman"],
    worse: ["bad"],
    worst: ["bad"],
  };
  for (const candidate of irregular[normalized] ?? []) add(candidate);

  if (normalized.endsWith("ies") && normalized.length > 4) add(`${normalized.slice(0, -3)}y`);
  if (normalized.endsWith("ves") && normalized.length > 4) {
    add(`${normalized.slice(0, -3)}f`);
    add(`${normalized.slice(0, -3)}fe`);
  }
  for (const suffix of ["ing", "ed", "er", "est", "ly"]) {
    if (!normalized.endsWith(suffix) || normalized.length <= suffix.length + 2) continue;
    const stem = normalized.slice(0, -suffix.length);
    add(stem);
    add(`${stem}e`);
    if (stem.length > 2 && stem[stem.length - 1] === stem[stem.length - 2]) {
      add(stem.slice(0, -1));
    }
    if (stem.endsWith("i")) add(`${stem.slice(0, -1)}y`);
  }
  if (normalized.endsWith("es") && normalized.length > 4) add(normalized.slice(0, -2));
  if (normalized.endsWith("s") && !normalized.endsWith("ss") && normalized.length > 3) {
    add(normalized.slice(0, -1));
  }
  return Array.from(candidates);
}

async function getDictionaryDir(): Promise<string> {
  const platform = getPlatformService();
  const root = await platform.getDataDir();
  const dir = await platform.joinPath(root, DICTIONARY_DIR);
  try {
    await platform.mkdir(dir);
  } catch {
    // Directory already exists.
  }
  return dir;
}

async function writePack(pack: DictionaryPack): Promise<void> {
  const platform = getPlatformService();
  const dir = await getDictionaryDir();
  const path = await platform.joinPath(dir, `${pack.id}.json`);
  await platform.writeTextFile(path, JSON.stringify(pack));
}

async function readPackEntries(id: string): Promise<DictionaryEntry[]> {
  const cached = packCache.get(id);
  if (cached) return cached;
  const platform = getPlatformService();
  const dir = await getDictionaryDir();
  const path = await platform.joinPath(dir, `${id}.json`);
  const parsed = await readDictionaryPackFile(path, id);
  const entries =
    parsed.format === "mdx" && parsed.entries.some((entry) => /@@@LINK/i.test(entry.definition))
      ? resolveMdxLinkedEntries(parsed.entries)
      : parsed.entries;
  packCache.set(id, entries);
  return entries;
}

export async function installDictionaryFiles(
  files: DictionaryImportFile[],
): Promise<DictionaryPackMeta[]> {
  if (!files.length) throw new Error("未选择词典文件");
  const parsedPacks: Array<Omit<DictionaryPack, "id" | "importedAt">> = [];
  const starDicts = await parseAllStarDictFiles(files);
  parsedPacks.push(...starDicts);

  let matched = starDicts.length > 0;
  for (const file of files) {
    const lower = file.name.toLowerCase();
    if (lower.endsWith(".json")) {
      matched = true;
      const parsed = parseJsonDictionaryFile(file);
      if (parsed) parsedPacks.push(parsed);
    } else if (lower.endsWith(".tsv") || lower.endsWith(".txt")) {
      matched = true;
      const parsed = parseTsvDictionaryFile(file);
      if (parsed) parsedPacks.push(parsed);
    } else if (lower.endsWith(".mdx")) {
      matched = true;
      const parsed = await parseMdxDictionaryFile(file);
      if (parsed) parsedPacks.push(parsed);
    }
  }
  if (!matched) {
    throw new Error("不支持的词典格式。请选择 StarDict、MDX、JSON 或 TSV/TXT 文件");
  }
  if (!parsedPacks.length) throw new Error("没有找到可导入的词典");

  const installed: DictionaryPackMeta[] = [];
  for (const parsed of parsedPacks) {
    const pack: DictionaryPack = {
      ...parsed,
      id: createId(),
      importedAt: Date.now(),
    };
    await writePack(pack);
    await writeGlossIndexRecord(pack.id, buildGlossMap(pack.entries));
    packCache.set(pack.id, pack.entries);
    const { entries: _entries, ...meta } = pack;
    useDictionaryStore.getState().addDictionary(meta);
    installed.push(meta);
  }
  clearLookupCache();
  return installed;
}

export interface DictionaryPathFile {
  name: string;
  path: string;
}

async function installMdxDictionaryPath(file: DictionaryPathFile): Promise<DictionaryPackMeta> {
  const platform = getPlatformService();
  if (
    !platform.copyFile ||
    !platform.getFileSize ||
    !platform.readFileRange ||
    !platform.writeTextFileChunks
  ) {
    const installed = await installDictionaryFiles([
      { name: file.name, data: await platform.readFile(file.path) },
    ]);
    if (!installed[0]) throw new Error("MDX 词典导入失败");
    return installed[0];
  }

  const id = createId();
  const importedAt = Date.now();
  const directory = await getDictionaryDir();
  const sourcePath = await platform.joinPath(directory, `.mdx-source-${id}.mdx`);
  const outputPath = await platform.joinPath(directory, `${id}.json`);
  let metadata: Omit<DictionaryPack, "entries"> | undefined;
  let reader: Awaited<ReturnType<NonNullable<typeof platform.openFileReader>>> | undefined;
  try {
    await platform.copyFile(file.path, sourcePath);
    const size = await platform.getFileSize(sourcePath);
    reader = platform.openFileReader ? await platform.openFileReader(sourcePath) : undefined;
    const source: MdxByteSource = {
      size,
      read: reader
        ? (offset, length) => reader!.read(offset, length)
        : (offset, length) => platform.readFileRange!(sourcePath, offset, length),
    };
    const glossRecord = new Map<string, string>();
    await platform.writeTextFileChunks(outputPath, async (write) => {
      metadata = await streamMdxDictionaryPack({
        name: file.name,
        source,
        id,
        importedAt,
        write,
        onEntry: (entry) => {
          addGlossEntry(glossRecord, entry);
        },
      });
    });
    if (!metadata) throw new Error("MDX 词典导入失败");
    await writeGlossIndexRecord(id, glossRecord);
    useDictionaryStore.getState().addDictionary(metadata);
    clearLookupCache();
    return metadata;
  } catch (error) {
    await platform.deleteFile(outputPath).catch(() => undefined);
    throw error;
  } finally {
    await reader?.close();
    await platform.deleteFile(sourcePath).catch(() => undefined);
  }
}

export async function installDictionaryPaths(
  files: DictionaryPathFile[],
): Promise<DictionaryPackMeta[]> {
  if (!files.length) throw new Error("未选择词典文件");
  const installed: DictionaryPackMeta[] = [];
  const regularFiles: DictionaryImportFile[] = [];
  for (const file of files) {
    if (getDictionaryExtension(file.name) === ".mdx") {
      installed.push(await installMdxDictionaryPath(file));
    } else {
      regularFiles.push({
        name: file.name,
        data: await getPlatformService().readFile(file.path),
      });
    }
  }
  if (regularFiles.length) installed.push(...(await installDictionaryFiles(regularFiles)));
  if (!installed.length) throw new Error("没有找到可导入的词典");
  return installed;
}

function getPathParts(path: string): { directory: string; filename: string } {
  const normalized = path.replace(/\\/g, "/");
  const separator = normalized.lastIndexOf("/");
  return {
    directory: separator >= 0 ? normalized.slice(0, separator) : "",
    filename: normalized.slice(separator + 1),
  };
}

function getDictionaryFileStem(filename: string): string {
  const lower = filename.toLowerCase();
  if (lower.endsWith(".dict.dz")) return filename.slice(0, -8);
  const dot = filename.lastIndexOf(".");
  return dot > 0 ? filename.slice(0, dot) : filename;
}

function getDictionaryExtension(filename: string): string {
  const lower = filename.toLowerCase();
  if (lower.endsWith(".dict.dz")) return ".dict.dz";
  const dot = lower.lastIndexOf(".");
  return dot >= 0 ? lower.slice(dot) : "";
}

function isDirectoryDictionaryFile(path: string): boolean {
  const ext = getDictionaryExtension(getPathParts(path).filename);
  return (
    ext === ".ifo" ||
    ext === ".idx" ||
    ext === ".dict" ||
    ext === ".dict.dz" ||
    ext === ".syn" ||
    ext === ".mdx" ||
    ext === ".json" ||
    ext === ".tsv" ||
    ext === ".txt"
  );
}

interface DictionaryDirectoryFile {
  name: string;
  path: string;
}

async function collectDictionaryPaths(root: string): Promise<DictionaryDirectoryFile[]> {
  const platform = getPlatformService();
  const listDirectory = platform.listDirectory;
  if (!listDirectory) throw new Error("当前平台不支持选择词典目录");
  const files: DictionaryDirectoryFile[] = [];
  const visit = async (directory: string): Promise<void> => {
    const entries = await listDirectory(directory);
    for (const entry of entries) {
      if (entry.isDirectory) {
        await visit(entry.path);
      } else if (isDirectoryDictionaryFile(entry.name)) {
        files.push({ name: entry.name, path: entry.path });
      }
    }
  };
  await visit(root);
  return files;
}

export async function installDictionaryDirectory(root: string): Promise<DictionaryPackMeta[]> {
  const paths = await collectDictionaryPaths(root);
  if (!paths.length) {
    throw new Error("目录中没有可导入的 StarDict、MDX、JSON 或 TSV/TXT 词典");
  }

  const groups = new Map<string, DictionaryDirectoryFile[]>();
  for (const file of paths) {
    const { directory } = getPathParts(file.path);
    const filename = file.name;
    const ext = getDictionaryExtension(filename);
    const starDictExtensions = new Set([".ifo", ".idx", ".dict", ".dict.dz", ".syn"]);
    const key = starDictExtensions.has(ext)
      ? `stardict:${directory}:${getDictionaryFileStem(filename)}`
      : `single:${file.path}`;
    const group = groups.get(key);
    if (group) group.push(file);
    else groups.set(key, [file]);
  }

  const platform = getPlatformService();
  const installed: DictionaryPackMeta[] = [];
  for (const [key, group] of groups) {
    if (
      key.startsWith("stardict:") &&
      !group.some((file) => getDictionaryExtension(file.name) === ".ifo")
    ) {
      continue;
    }
    if (group.length === 1 && getDictionaryExtension(group[0].name) === ".mdx") {
      installed.push(...(await installDictionaryPaths(group)));
      continue;
    }
    const files: DictionaryImportFile[] = [];
    for (const file of group) {
      files.push({
        name: file.name,
        data: await platform.readFile(file.path),
      });
    }
    installed.push(...(await installDictionaryFiles(files)));
  }
  if (!installed.length) throw new Error("没有找到完整的词典文件组");
  return installed;
}

export interface DictionarySyncOptions {
  receiveOnly?: boolean;
}

function isRemoteDictionaryPack(file: RemoteFile): boolean {
  return (
    !file.isDirectory &&
    !file.name.includes("..") &&
    !/\.gloss\.json$/i.test(file.name) &&
    /^[a-zA-Z0-9][a-zA-Z0-9._-]*\.json$/i.test(file.name)
  );
}

function parseSyncedDictionaryPackText(text: string, expectedId: string): DictionaryPack {
  const parsed = JSON.parse(text) as Partial<DictionaryPack>;
  if (
    parsed.id !== expectedId ||
    typeof parsed.name !== "string" ||
    !Array.isArray(parsed.entries)
  ) {
    throw new Error("同步词典包格式无效");
  }
  return {
    ...parsed,
    entryCount:
      typeof parsed.entryCount === "number" && Number.isFinite(parsed.entryCount)
        ? parsed.entryCount
        : parsed.entries.length,
  } as DictionaryPack;
}

class StreamingDictionaryPackParser {
  private onEntry?: (entry: DictionaryEntry) => void;
  private prefix = "";
  private header: Partial<DictionaryPack> = {};
  private entries: DictionaryEntry[] = [];
  private inEntries = false;
  private done = false;
  private currentEntry = "";
  private depth = 0;
  private inString = false;
  private escaped = false;
  private tail = "";

  constructor(onEntry?: (entry: DictionaryEntry) => void) {
    this.onEntry = onEntry;
  }

  feed(chunk: string): void {
    if (this.done) {
      if (this.tail.length < 4096) this.tail += chunk;
      return;
    }
    if (!this.inEntries) {
      this.prefix += chunk;
      const match = /"entries"\s*:\s*\[/.exec(this.prefix);
      if (!match) return;
      const beforeEntries = this.prefix.slice(0, match.index).trim().replace(/,\s*$/, "");
      try {
        this.header = JSON.parse(`${beforeEntries}}`) as Partial<DictionaryPack>;
      } catch {
        throw new Error("同步词典包头部格式无效");
      }
      const rest = this.prefix.slice(match.index + match[0].length);
      this.prefix = "";
      this.inEntries = true;
      this.consumeEntries(rest);
      return;
    }
    this.consumeEntries(chunk);
  }

  private consumeEntries(text: string): void {
    for (let index = 0; index < text.length; index++) {
      const char = text[index];
      if (this.done) {
        this.tail += text.slice(index);
        return;
      }
      if (this.depth === 0) {
        if (char === "]") {
          this.done = true;
        } else if (char === "{") {
          this.currentEntry = char;
          this.depth = 1;
          this.inString = false;
          this.escaped = false;
        }
        continue;
      }

      this.currentEntry += char;
      if (this.inString) {
        if (this.escaped) {
          this.escaped = false;
        } else if (char === "\\") {
          this.escaped = true;
        } else if (char === '"') {
          this.inString = false;
        }
      } else if (char === '"') {
        this.inString = true;
      } else if (char === "{" || char === "[") {
        this.depth++;
      } else if (char === "}" || char === "]") {
        this.depth--;
        if (this.depth === 0) {
          const entry = JSON.parse(this.currentEntry) as DictionaryEntry;
          if (this.onEntry) this.onEntry(entry);
          else this.entries.push(entry);
          this.currentEntry = "";
        }
      }
    }
  }

  finish(expectedId: string): DictionaryPack {
    if (!this.inEntries || !this.done || this.depth !== 0) {
      throw new Error("同步词典包条目数组不完整");
    }
    const tailId = /"id"\s*:\s*"([^"]+)"/.exec(this.tail)?.[1];
    if (tailId && tailId !== expectedId) {
      throw new Error("同步词典包格式无效");
    }
    if (typeof this.header.name !== "string") {
      throw new Error("同步词典包格式无效");
    }
    const importedAt = /"importedAt"\s*:\s*(\d+)/.exec(this.tail)?.[1];
    return {
      ...(this.header as Omit<DictionaryPack, "id" | "importedAt" | "entries" | "name">),
      id: expectedId,
      name: this.header.name,
      entries: this.entries,
      entryCount:
        typeof this.header.entryCount === "number" && Number.isFinite(this.header.entryCount)
          ? this.header.entryCount
          : this.entries.length,
      importedAt: importedAt ? Number(importedAt) : Date.now(),
    } as DictionaryPack;
  }
}

async function localDictionaryPackExists(path: string): Promise<boolean> {
  const platform = getPlatformService();
  try {
    if (platform.exists) return await platform.exists(path);
    if (platform.getFileSize) {
      const size = await platform.getFileSize(path);
      return Number.isFinite(size) && size > 0;
    }
  } catch {
    return false;
  }
  return true;
}

async function readDictionaryPackFile(path: string, expectedId: string): Promise<DictionaryPack> {
  const platform = getPlatformService();
  if (platform.readTextFileChunks) {
    const parser = new StreamingDictionaryPackParser();
    await platform.readTextFileChunks(path, 256 * 1024, (chunk) => parser.feed(chunk));
    return parser.finish(expectedId);
  }
  return parseSyncedDictionaryPackText(await platform.readTextFile(path), expectedId);
}

export async function syncDictionaryPacks(
  backend: ISyncBackend,
  options: DictionarySyncOptions = {},
): Promise<{
  uploaded: number;
  downloaded: number;
  skipped: number;
  failed: number;
  uploadFailed: number;
  downloadFailed: number;
}> {
  const platform = getPlatformService();
  const directory = await getDictionaryDir();
  let ignoredOversized = new Map<string, number>();
  if (platform.isMobile) {
    try {
      const stored = await platform.kvGetItem(OVERSIZED_DICTIONARY_SYNC_KEY);
      const parsed = stored ? (JSON.parse(stored) as Record<string, unknown>) : {};
      ignoredOversized = new Map(
        Object.entries(parsed).filter(
          (entry): entry is [string, number] => typeof entry[1] === "number",
        ),
      );
    } catch {
      // A malformed cache only causes a one-time retry.
    }
  }
  let remoteFiles: RemoteFile[] = [];
  try {
    remoteFiles = (await backend.listDir(REMOTE_DICTIONARY_DIR)).filter(isRemoteDictionaryPack);
  } catch {
    await backend.ensureDirectory?.(REMOTE_DICTIONARY_DIR);
  }
  const remoteIds = new Set(
    remoteFiles.map((file) => file.name.replace(/\.json$/i, "")).filter(Boolean),
  );
  let uploaded = 0;
  let downloaded = 0;
  let skipped = 0;
  let uploadFailed = 0;
  let downloadFailed = 0;
  let ignoredStateChanged = false;

  if (!options.receiveOnly) {
    const localDictionaries = [...useDictionaryStore.getState().dictionaries];
    for (const dictionary of localDictionaries) {
      if (remoteIds.has(dictionary.id)) continue;
      try {
        const localPath = await platform.joinPath(directory, `${dictionary.id}.json`);
        if (!(await localDictionaryPackExists(localPath))) {
          // Metadata without a backing pack file cannot be uploaded. Drop the
          // stale entry instead of retrying the same missing file forever.
          useDictionaryStore.getState().removeDictionary(dictionary.id);
          skipped++;
          continue;
        }
        const remotePath = `${REMOTE_DICTIONARY_DIR}/${dictionary.id}.json`;
        if (backend.putFile) {
          try {
            await backend.putFile(remotePath, localPath);
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            if (!/direct file|putFile/i.test(message)) throw error;
            await backend.put(remotePath, await platform.readFile(localPath));
          }
        } else {
          await backend.put(remotePath, await platform.readFile(localPath));
        }
        uploaded++;
      } catch (error) {
        uploadFailed++;
        console.warn(`[DictionarySync] Failed to upload ${dictionary.name}:`, error);
      }
    }
  }

  for (const file of remoteFiles) {
    const id = file.name.replace(/\.json$/i, "");
    if (!id) continue;
    const existingLocal = useDictionaryStore
      .getState()
      .dictionaries.some((item) => item.id === id);
    if (existingLocal) {
      const localPath = await platform.joinPath(directory, `${id}.json`);
      if (await localDictionaryPackExists(localPath)) continue;
      // Keep the metadata entry but restore the missing pack file below.
    }
    const oversizedMobilePack =
      platform.isMobile && file.size > MAX_MOBILE_DICTIONARY_PACK_BYTES;
    if (oversizedMobilePack && !backend.getFileToPath) {
      downloadFailed++;
      if (ignoredOversized.get(id) !== file.size) {
        ignoredOversized.set(id, file.size);
        ignoredStateChanged = true;
        console.warn(
          `[DictionarySync] Skipped oversized dictionary ${file.name} on mobile (${file.size} bytes)`,
        );
      }
      continue;
    }
    if (ignoredOversized.delete(id)) ignoredStateChanged = true;
    try {
      const localPath = await platform.joinPath(directory, `${id}.json`);
      const remotePath = `${REMOTE_DICTIONARY_DIR}/${file.name}`;
      let pack: DictionaryPack;
      if (oversizedMobilePack) {
        await backend.getFileToPath!(remotePath, localPath);
        try {
          pack = await readDictionaryPackFile(localPath, id);
        } catch (error) {
          await platform.deleteFile(localPath).catch(() => undefined);
          throw error;
        }
      } else {
        const bytes = await backend.get(remotePath);
        pack = parseSyncedDictionaryPackText(new TextDecoder().decode(bytes), id);
        await platform.writeFile(localPath, bytes);
      }
      packCache.set(id, pack.entries);
      await writeGlossIndexRecord(id, buildGlossMap(pack.entries));
      const { entries: _entries, ...meta } = pack;
      useDictionaryStore.getState().addDictionary(meta);
      downloaded++;
    } catch (error) {
      downloadFailed++;
      console.warn(`[DictionarySync] Failed to download ${file.name}:`, error);
    }
  }
  if (ignoredStateChanged) {
    try {
      await platform.kvSetItem(
        OVERSIZED_DICTIONARY_SYNC_KEY,
        JSON.stringify(Object.fromEntries(ignoredOversized)),
      );
    } catch {
      // The dictionary was still skipped safely; only the warning can repeat.
    }
  }
  // Gloss caches are tiny compared to dictionary packs. Prefer syncing them
  // so a phone never has to re-scan hundreds of megabytes of definitions.
  const glossDictionaries = useDictionaryStore.getState().dictionaries;
  for (const dictionary of glossDictionaries) {
    const localGlossPath = await platform.joinPath(
      directory,
      `${dictionary.id}${GLOSS_INDEX_SUFFIX}`,
    );
    const remoteGlossPath = `${REMOTE_DICTIONARY_DIR}/${dictionary.id}${GLOSS_INDEX_SUFFIX}`;
    let hasLocalGloss = false;
    try {
      hasLocalGloss = Boolean(await platform.readTextFile(localGlossPath));
    } catch {
      hasLocalGloss = false;
    }
    if (!hasLocalGloss) {
      try {
        const remoteGloss = await backend.get(remoteGlossPath);
        if (remoteGloss?.length) {
          await platform.writeFile(localGlossPath, remoteGloss);
          hasLocalGloss = true;
        }
      } catch {
        // No remote gloss cache yet.
      }
    }
    if (!hasLocalGloss && !platform.isMobile) {
      try {
        await ensureGlossIndex(dictionary.id);
        hasLocalGloss = await platform.exists(localGlossPath);
      } catch (error) {
        console.warn(`[DictionarySync] Failed to build gloss cache for ${dictionary.name}:`, error);
      }
    }
    if (!options.receiveOnly && hasLocalGloss) {
      try {
        const existingRemote = await backend.get(remoteGlossPath).catch(() => null);
        if (!existingRemote?.length) {
          await backend.put(remoteGlossPath, await platform.readFile(localGlossPath));
        }
      } catch (error) {
        console.warn(`[DictionarySync] Failed to upload gloss cache for ${dictionary.name}:`, error);
      }
    }
  }
  clearLookupCache();
  return {
    uploaded,
    downloaded,
    skipped,
    failed: uploadFailed + downloadFailed,
    uploadFailed,
    downloadFailed,
  };
}

export async function removeInstalledDictionary(id: string): Promise<void> {
  const platform = getPlatformService();
  const dir = await getDictionaryDir();
  const path = await platform.joinPath(dir, `${id}.json`);
  const glossPath = await platform.joinPath(dir, `${id}${GLOSS_INDEX_SUFFIX}`);
  try {
    await platform.deleteFile(path);
  } catch {
    // The metadata can still be removed if the file is already gone.
  }
  try {
    await platform.deleteFile(glossPath);
  } catch {
    // The gloss cache may not exist yet.
  }
  packCache.delete(id);
  clearLookupCache();
  useDictionaryStore.getState().removeDictionary(id);
}

async function loadInstalledEntries(): Promise<DictionaryEntry[]> {
  const dictionaries = useDictionaryStore.getState().dictionaries;
  const all: DictionaryEntry[] = [];
  for (const dictionary of dictionaries) {
    try {
      const entries = await readPackEntries(dictionary.id);
      for (const entry of entries) all.push(entry);
    } catch (error) {
      console.warn(`[Dictionary] Failed to load ${dictionary.name}:`, error);
    }
  }
  return all;
}

async function getDictionaryIndex(): Promise<DictionaryIndex> {
  if (dictionaryIndexCache) return dictionaryIndexCache;
  if (!dictionaryIndexPromise) {
    dictionaryIndexPromise = (async () => {
      const entries = await loadInstalledEntries();
      const byWord = new Map<string, DictionaryEntry[]>();
      for (let index = 0; index < entries.length; index++) {
        const entry = entries[index];
        const key = normalizeWord(entry.word);
        if (key) {
          const current = byWord.get(key);
          if (current) current.push(entry);
          else byWord.set(key, [entry]);
        }
        // Large MDX packs can contain hundreds of thousands of entries. Yield
        // periodically so word-lens startup never blocks the React Native UI.
        if ((index + 1) % 1500 === 0) {
          await new Promise<void>((resolve) => setTimeout(resolve, 0));
        }
      }
      dictionaryIndexCache = { entries, byWord };
      return dictionaryIndexCache;
    })().finally(() => {
      dictionaryIndexPromise = null;
    });
  }
  return dictionaryIndexPromise;
}

function findEntries(index: DictionaryIndex, query: string): DictionaryEntry[] | null {
  const candidates = getLemmaCandidates(query);
  for (const candidate of candidates) {
    const matches = index.byWord.get(candidate);
    if (matches?.length) return matches;
  }
  return null;
}

export async function lookupDictionary(query: string): Promise<DictionaryLookupResult | null> {
  const normalized = normalizeWord(query);
  if (!normalized) return null;
  if (lookupCache.has(normalized)) return lookupCache.get(normalized) ?? null;
  const platform = getPlatformService();
  if (platform.isMobile && !dictionaryIndexCache) {
    // On mobile the full dictionary packs can be hundreds of megabytes. Answer
    // the tap instantly from the compact gloss cache and leave the heavy full
    // index unbuilt until it is actually required.
    const glossMatch = await lookupGlossAcrossDictionaries(getLemmaCandidates(normalized));
    if (glossMatch) {
      return cacheLookup(normalized, {
        query,
        matchedWord: glossMatch.matched,
        entries: [{ word: glossMatch.matched, definition: glossMatch.gloss }],
      });
    }
    return null;
  }
  const index = await getDictionaryIndex();
  if (!index.entries.length) return cacheLookup(normalized, null);

  if (normalized.split(/\s+/).length > 1) {
    const direct = findEntries(index, normalized);
    if (direct) {
      return cacheLookup(normalized, { query, matchedWord: direct[0].word, entries: direct });
    }
    const words = normalized.match(/[a-z][a-z'’-]{1,}|[\u3400-\u9fff]{2,}/g) ?? [];
    for (const word of words) {
      const match = findEntries(index, word);
      if (match) {
        return cacheLookup(normalized, { query, matchedWord: match[0].word, entries: match });
      }
    }
    return cacheLookup(normalized, null);
  }

  const match = findEntries(index, normalized);
  return cacheLookup(
    normalized,
    match ? { query, matchedWord: match[0].word, entries: match } : null,
  );
}

export async function lookupDictionaryWords(
  queries: string[],
): Promise<Record<string, { matchedWord: string; gloss: string }>> {
  const result: Record<string, { matchedWord: string; gloss: string }> = {};
  if (!queries.length) return result;
  const pending = new Map<string, { query: string; candidates: string[] }>();
  for (const query of queries) {
    const normalized = normalizeWord(query);
    if (!normalized) continue;
    pending.set(query, {
      query,
      candidates: getLemmaCandidates(normalized),
    });
  }
  const dictionaries = useDictionaryStore.getState().dictionaries;
  for (const dictionary of dictionaries) {
    if (!pending.size) break;
    try {
      const gloss = await getCachedGlossIndex(dictionary.id);
      for (const [query, item] of pending) {
        for (const candidate of item.candidates) {
          const value = gloss.get(candidate);
          if (value) {
            result[query] = { matchedWord: candidate, gloss: value };
            pending.delete(query);
            break;
          }
        }
      }
    } catch (error) {
      console.warn(`[Dictionary] Failed to load gloss cache ${dictionary.name}:`, error);
    }
    await yieldToEventLoop();
  }
  const fallbackQueries: string[] = [];
  for (const item of pending.values()) {
    const normalized = normalizeWord(item.query);
    if (!WORD_LENS_WORD_PATTERN.test(normalized)) fallbackQueries.push(item.query);
  }
  if (fallbackQueries.length) {
    const index = await getDictionaryIndex();
    for (const query of fallbackQueries) {
      const match = findEntries(index, normalizeWord(query));
      if (!match?.length) continue;
      result[query] = {
        matchedWord: match[0].word,
        gloss: compactGloss(match[0].definition),
      };
    }
  }
  return result;
}

function compactGloss(definition: string): string {
  const line =
    definition
      .split(/\r?\n/)
      .map((part) => part.trim())
      .find(Boolean) ?? "";
  return line.length > 72 ? `${line.slice(0, 69)}…` : line;
}

const WORD_LENS_WORD_PATTERN = /^[a-z][a-z' -]*$|^[\u3400-\u9fff]{2,12}$/u;

function acceptsWordLensEntry(word: string, gloss: string): boolean {
  return Boolean(word && gloss && word.length <= 48 && WORD_LENS_WORD_PATTERN.test(word));
}

function addGlossEntry(
  target: Map<string, string>,
  entry: DictionaryEntry,
  pendingLinks?: Map<string, string>,
): void {
  const word = normalizeWord(entry.word);
  if (!word || target.has(word)) return;
  if (typeof entry.definition !== "string") return;
  const linkTarget = /@@@LINK\s*=\s*([^\r\n<]+)/i.exec(entry.definition)?.[1];
  if (linkTarget) {
    pendingLinks?.set(word, normalizeWord(linkTarget));
    return;
  }
  const gloss = compactGloss(entry.definition);
  if (acceptsWordLensEntry(word, gloss)) target.set(word, gloss);
}

function resolveGlossLinks(
  gloss: Map<string, string>,
  pendingLinks: Map<string, string>,
): void {
  for (const [word, firstTarget] of pendingLinks) {
    let target = firstTarget;
    const visited = new Set<string>();
    while (target && !visited.has(target)) {
      visited.add(target);
      const found = gloss.get(target);
      if (found) {
        if (acceptsWordLensEntry(word, found)) gloss.set(word, found);
        break;
      }
      target = pendingLinks.get(target) ?? "";
    }
  }
}

function buildGlossMap(entries: DictionaryEntry[]): Map<string, string> {
  const gloss = new Map<string, string>();
  const pendingLinks = new Map<string, string>();
  for (const entry of entries) addGlossEntry(gloss, entry, pendingLinks);
  resolveGlossLinks(gloss, pendingLinks);
  return gloss;
}

function parseGlossCacheText(text: string): Map<string, string> | null {
  const parsed = JSON.parse(text) as unknown;
  if (Array.isArray(parsed)) {
    const map = new Map<string, string>();
    for (const pair of parsed) {
      if (Array.isArray(pair) && typeof pair[0] === "string" && typeof pair[1] === "string") {
        map.set(pair[0], pair[1]);
      }
    }
    return map;
  }
  if (parsed && typeof parsed === "object") {
    return new Map(Object.entries(parsed as Record<string, string>));
  }
  return null;
}

function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

class StreamingGlossCacheParser {
  private buffer = "";
  private position = 0;
  private started = false;
  private finished = false;
  private depth = 0;
  private inString = false;
  private escaped = false;
  private itemStart = 0;
  private pairs = 0;
  invalid = false;

  constructor(private readonly onPair: (word: string, gloss: string) => void) {}

  feed(chunk: string): void {
    this.buffer += chunk;
    this.drain();
  }

  end(): void {
    this.drain();
    if (!this.started || !this.finished || this.depth !== 0) this.invalid = true;
  }

  private drain(): void {
    const buffer = this.buffer;
    let position = this.position;
    while (position < buffer.length && !this.invalid) {
      const char = buffer[position];
      if (!this.started) {
        if (/\s/.test(char)) {
          position += 1;
          continue;
        }
        if (char === "[") {
          this.started = true;
          position += 1;
          continue;
        }
        this.invalid = true;
        break;
      }
      if (this.finished) {
        position += 1;
        continue;
      }
      if (this.depth === 0) {
        if (/\s|,/.test(char)) {
          position += 1;
          continue;
        }
        if (char === "]") {
          this.finished = true;
          position += 1;
          continue;
        }
        if (char === "[") {
          this.depth = 1;
          this.itemStart = position;
          this.inString = false;
          this.escaped = false;
          position += 1;
          continue;
        }
        this.invalid = true;
        break;
      }
      if (this.inString) {
        if (this.escaped) this.escaped = false;
        else if (char === "\\") this.escaped = true;
        else if (char === '"') this.inString = false;
        position += 1;
        continue;
      }
      if (char === '"') {
        this.inString = true;
        position += 1;
        continue;
      }
      if (char === "[") {
        this.depth += 1;
        position += 1;
        continue;
      }
      if (char === "]") {
        this.depth -= 1;
        position += 1;
        if (this.depth === 0) {
          try {
            const pair = JSON.parse(buffer.slice(this.itemStart, position)) as unknown;
            if (
              Array.isArray(pair) &&
              typeof pair[0] === "string" &&
              typeof pair[1] === "string"
            ) {
              this.onPair(pair[0], pair[1]);
              this.pairs += 1;
            }
          } catch {
            this.invalid = true;
          }
        }
        continue;
      }
      position += 1;
    }
    this.buffer = buffer.slice(position);
    this.position = 0;
  }

  get pairCount(): number {
    return this.pairs;
  }
}

async function getGlossIndexPath(id: string): Promise<string> {
  const platform = getPlatformService();
  const dir = await getDictionaryDir();
  return platform.joinPath(dir, `${id}${GLOSS_INDEX_SUFFIX}`);
}

async function writeGlossIndexRecord(id: string, gloss: Map<string, string>): Promise<void> {
  try {
    const path = await getGlossIndexPath(id);
    const text = JSON.stringify(Array.from(gloss.entries()));
    await getPlatformService().writeTextFile(path, text);
  } catch (error) {
    console.warn(`[Dictionary] Failed to write gloss cache ${id}:`, error);
  }
}

async function buildGlossRecordFromPackFile(id: string): Promise<Map<string, string>> {
  const platform = getPlatformService();
  const dir = await getDictionaryDir();
  const path = await platform.joinPath(dir, `${id}.json`);
  const gloss = new Map<string, string>();
  const pendingLinks = new Map<string, string>();
  const add = (entry: DictionaryEntry) => addGlossEntry(gloss, entry, pendingLinks);
  if (platform.readTextFileChunks) {
    const parser = new StreamingDictionaryPackParser(add);
    await platform.readTextFileChunks(path, 256 * 1024, (chunk) => parser.feed(chunk), 8);
  } else {
    const parsed = parseSyncedDictionaryPackText(await platform.readTextFile(path), id);
    parsed.entries.forEach(add);
  }
  resolveGlossLinks(gloss, pendingLinks);
  return gloss;
}

async function ensureGlossIndex(id: string): Promise<Map<string, string>> {
  const platform = getPlatformService();
  const path = await getGlossIndexPath(id);
  if (platform.readTextFileChunks) {
    try {
      const gloss = new Map<string, string>();
      const parser = new StreamingGlossCacheParser((word, value) => gloss.set(word, value));
      await platform.readTextFileChunks(
        path,
        128 * 1024,
        (chunk) => parser.feed(chunk),
        2,
      );
      parser.end();
      if (!parser.invalid) return gloss;
    } catch {
      // Missing or invalid cache — rebuild it from the pack below.
    }
  }
  if (platform.readTextFile) {
    try {
      const text = await platform.readTextFile(path);
      if (text) {
        const parsed = parseGlossCacheText(text);
        if (parsed) return parsed;
      }
    } catch {
      // Missing or invalid cache — rebuild it from the pack below.
    }
  }
  const gloss = await buildGlossRecordFromPackFile(id);
  await writeGlossIndexRecord(id, gloss);
  return gloss;
}

function getCachedGlossIndex(id: string): Promise<Map<string, string>> {
  const cached = glossIndexCache.get(id);
  if (cached) return cached;
  const pending = ensureGlossIndex(id).catch((error) => {
    glossIndexCache.delete(id);
    throw error;
  });
  glossIndexCache.set(id, pending);
  return pending;
}

async function lookupGlossAcrossDictionaries(
  candidates: string[],
): Promise<{ matched: string; gloss: string } | null> {
  const dictionaries = useDictionaryStore.getState().dictionaries;
  for (const dictionary of dictionaries) {
    try {
      const gloss = await getCachedGlossIndex(dictionary.id);
      for (const candidate of candidates) {
        const value = gloss.get(candidate);
        if (value) return { matched: candidate, gloss: value };
      }
    } catch (error) {
      console.warn(`[Dictionary] Failed to load gloss cache ${dictionary.name}:`, error);
    }
    await yieldToEventLoop();
  }
  return null;
}

async function buildWordLensGlossary(): Promise<Map<string, string>> {
  const glossary = new Map<string, string>();
  const dictionaries = useDictionaryStore.getState().dictionaries;
  for (const dictionary of dictionaries) {
    try {
      const gloss = await getCachedGlossIndex(dictionary.id);
      for (const [word, value] of gloss) {
        if (!glossary.has(word)) glossary.set(word, value);
      }
    } catch (error) {
      console.warn(`[Dictionary] Failed to load gloss cache ${dictionary.name}:`, error);
    }
    await yieldToEventLoop();
  }
  return glossary;
}

export async function getWordLensGlossary(): Promise<Map<string, string>> {
  if (!glossaryCache) {
    glossaryCache = buildWordLensGlossary().catch((error) => {
      glossaryCache = null;
      throw error;
    });
  }
  return glossaryCache;
}

export function filterWordLensGlossary(
  glossary: Map<string, string>,
  level: WordLensLevel,
): Map<string, string> {
  const filtered = new Map<string, string>();
  const minLatinLength = getWordLensMinLength(level);
  const minCjkLength = getWordLensMinCjkLength(level);
  for (const [word, gloss] of glossary) {
    if (/^[a-z][a-z' -]*$/u.test(word)) {
      const parts = word.split(/\s+/);
      if (word.length < minLatinLength) continue;
      if (parts.length === 1 && COMMON_WORDS.has(word)) continue;
      filtered.set(word, gloss);
    } else if (/^[\u3400-\u9fff]{2,12}$/u.test(word)) {
      if (Array.from(word).length < minCjkLength) continue;
      filtered.set(word, gloss);
    }
  }
  return filtered;
}

export function serializeWordLensGlossary(glossary: Map<string, string>): string {
  const parts: string[] = [];
  for (const [word, gloss] of glossary) {
    parts.push(`${JSON.stringify(word)}:${JSON.stringify(gloss)}`);
  }
  return `{${parts.join(",")}}`;
}

export function getWordLensMinLength(level: WordLensLevel): number {
  const thresholds: Record<WordLensLevel, number> = {
    A1: 4,
    A2: 5,
    B1: 6,
    B2: 7,
    C1: 9,
    C2: 11,
  };
  return thresholds[level];
}

export function getWordLensMinCjkLength(level: WordLensLevel): number {
  const thresholds: Record<WordLensLevel, number> = {
    A1: 2,
    A2: 2,
    B1: 3,
    B2: 3,
    C1: 4,
    C2: 4,
  };
  return thresholds[level];
}

const COMMON_WORDS = new Set([
  "about",
  "after",
  "again",
  "against",
  "always",
  "another",
  "because",
  "before",
  "being",
  "between",
  "could",
  "doing",
  "during",
  "every",
  "first",
  "from",
  "have",
  "having",
  "herself",
  "himself",
  "house",
  "into",
  "itself",
  "might",
  "more",
  "most",
  "never",
  "other",
  "ought",
  "people",
  "place",
  "right",
  "same",
  "should",
  "since",
  "some",
  "still",
  "such",
  "than",
  "that",
  "their",
  "them",
  "then",
  "there",
  "these",
  "they",
  "thing",
  "think",
  "this",
  "those",
  "through",
  "time",
  "under",
  "until",
  "very",
  "want",
  "were",
  "what",
  "when",
  "where",
  "which",
  "while",
  "will",
  "with",
  "would",
  "your",
  "yourself",
]);

function lookupGloss(
  glossary: Map<string, string>,
  word: string,
): { matched: string; gloss: string } | null {
  for (const candidate of getLemmaCandidates(word)) {
    const gloss = glossary.get(candidate);
    if (gloss) return { matched: candidate, gloss };
  }
  return null;
}

export function scanWordLensText(
  text: string,
  glossary: Map<string, string>,
  level: WordLensLevel,
  maxTokens = 16,
): WordLensToken[] {
  if (!text || !glossary.size || maxTokens <= 0) return [];
  const tokens: WordLensToken[] = [];
  const minLatinLength = getWordLensMinLength(level);
  const minCjkLength = getWordLensMinCjkLength(level);
  const occupied = new Uint8Array(text.length);

  const latin = /[A-Za-z][A-Za-z'’-]*/g;
  const words = Array.from(text.matchAll(latin));
  for (let wordIndex = 0; wordIndex < words.length && tokens.length < maxTokens; ) {
    const maxPhraseWords = Math.min(6, words.length - wordIndex);
    let matched:
      | {
          start: number;
          end: number;
          word: string;
          matchedWord: string;
          gloss: string;
          words: number;
        }
      | undefined;
    for (let count = maxPhraseWords; count >= 1; count--) {
      const first = words[wordIndex];
      const last = words[wordIndex + count - 1];
      const start = first.index ?? 0;
      const end = (last.index ?? 0) + last[0].length;
      const word = text.slice(start, end);
      if (count > 1) {
        const normalized = normalizeWord(word);
        const gloss = glossary.get(normalized);
        if (gloss && normalized.length >= minLatinLength) {
          matched = { start, end, word, matchedWord: normalized, gloss, words: count };
          break;
        }
        continue;
      }
      if (word.length < minLatinLength || COMMON_WORDS.has(word.toLowerCase())) continue;
      const found = lookupGloss(glossary, word);
      if (found) {
        matched = { start, end, word, matchedWord: found.matched, gloss: found.gloss, words: 1 };
      }
    }
    if (!matched) {
      wordIndex += 1;
      continue;
    }
    for (let index = matched.start; index < matched.end; index++) occupied[index] = 1;
    tokens.push({
      start: matched.start,
      end: matched.end,
      word: matched.word,
      matchedWord: matched.matchedWord,
      gloss: matched.gloss,
    });
    wordIndex += matched.words;
  }

  for (let index = 0; index < text.length && tokens.length < maxTokens; index++) {
    if (occupied[index] || !/[\u3400-\u9fff]/u.test(text[index])) continue;
    let matchedWord = "";
    let gloss = "";
    for (let length = 8; length >= minCjkLength; length--) {
      if (index + length > text.length) continue;
      const candidate = text.slice(index, index + length);
      if (!/^[㐀-䶿一-鿿豈-﫿]+$/u.test(candidate)) continue;
      const value = glossary.get(candidate);
      if (value) {
        matchedWord = candidate;
        gloss = value;
        break;
      }
    }
    if (!matchedWord) continue;
    const endIndex = index + matchedWord.length;
    for (let cursor = index; cursor < endIndex; cursor++) occupied[cursor] = 1;
    tokens.push({ start: index, end: endIndex, word: matchedWord, matchedWord, gloss });
    index = endIndex - 1;
  }

  return tokens.sort((left, right) => left.start - right.start);
}
