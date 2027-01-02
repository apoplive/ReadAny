import type { DictionaryEntry, DictionaryImportFile, DictionaryPack } from "../types/dictionary";
import { parseMdx, scanMdx, type MdxByteSource, type MdxScanMetadata } from "./mdx-parser";

type TextDecoderConstructor = new (label?: string) => TextDecoder;

function getTextDecoderConstructor(): TextDecoderConstructor {
  const runtime = globalThis as typeof globalThis & {
    TextDecoder?: TextDecoderConstructor;
  };
  if (!runtime.TextDecoder) {
    const polyfill = require("text-encoding") as { TextDecoder: TextDecoderConstructor };
    runtime.TextDecoder = polyfill.TextDecoder;
  }
  return runtime.TextDecoder;
}

let utf8Decoder: TextDecoder | undefined;

function decodeText(bytes: Uint8Array): string {
  utf8Decoder ??= new (getTextDecoderConstructor())("utf-8");
  return utf8Decoder.decode(bytes).replace(/^\uFEFF/, "");
}

function readUint32BE(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset] * 0x1000000 +
      (bytes[offset + 1] << 16) +
      (bytes[offset + 2] << 8) +
      bytes[offset + 3]) >>>
    0
  );
}

function readUint64BE(bytes: Uint8Array, offset: number): number {
  const high = readUint32BE(bytes, offset);
  const low = readUint32BE(bytes, offset + 4);
  const value = high * 0x100000000 + low;
  if (!Number.isSafeInteger(value)) {
    throw new Error("StarDict 条目偏移超出安全整数范围");
  }
  return value;
}

function readUint16LE(bytes: Uint8Array, offset: number): number {
  return bytes[offset] | (bytes[offset + 1] << 8);
}

function concatBytes(parts: Uint8Array[]): Uint8Array {
  const length = parts.reduce((total, part) => total + part.length, 0);
  const output = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.length;
  }
  return output;
}

async function inflateGzip(bytes: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === "undefined") {
    throw new Error("当前平台不支持 gzip 解压");
  }
  const source = new Blob([bytes as BlobPart]).stream();
  const decompressed = source.pipeThrough(new DecompressionStream("gzip"));
  return new Uint8Array(await new Response(decompressed).arrayBuffer());
}

async function inflateRawDeflate(bytes: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === "undefined") {
    throw new Error("当前平台不支持 deflate 解压");
  }
  const source = new Blob([bytes as BlobPart]).stream();
  const decompressed = source.pipeThrough(new DecompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(decompressed).arrayBuffer());
}

async function inflateDictZip(bytes: Uint8Array): Promise<Uint8Array> {
  if (bytes.length < 18 || bytes[0] !== 0x1f || bytes[1] !== 0x8b || bytes[2] !== 0x08) {
    throw new Error("无效的 .dict.dz 文件");
  }

  const flags = bytes[3];
  if (!(flags & 0x04)) return inflateGzip(bytes);

  const extraLength = readUint16LE(bytes, 10);
  const extraStart = 12;
  const extraEnd = Math.min(bytes.length, extraStart + extraLength);
  let chunkLengths: number[] | null = null;

  let cursor = extraStart;
  while (cursor + 4 <= extraEnd) {
    const subfieldLength = readUint16LE(bytes, cursor + 2);
    const payloadStart = cursor + 4;
    const payloadEnd = Math.min(extraEnd, payloadStart + subfieldLength);
    if (bytes[cursor] === 0x52 && bytes[cursor + 1] === 0x41 && payloadEnd - payloadStart >= 6) {
      const expectedChunkSize = readUint16LE(bytes, payloadStart + 2);
      const chunkCount = readUint16LE(bytes, payloadStart + 4);
      const tableStart = payloadStart + 6;
      if (expectedChunkSize >= 2 && chunkCount > 0 && tableStart + chunkCount * 2 <= payloadEnd) {
        chunkLengths = Array.from({ length: chunkCount }, (_, index) =>
          readUint16LE(bytes, tableStart + index * 2),
        );
      }
      break;
    }
    cursor = payloadEnd;
  }

  if (!chunkLengths) return inflateGzip(bytes);

  try {
    const decompressedChunks: Uint8Array[] = [];
    let compressedOffset = extraEnd;
    for (let index = 0; index < chunkLengths.length; index++) {
      const compressedLength = chunkLengths[index];
      if (compressedOffset + compressedLength > bytes.length) {
        throw new Error("dictzip 分块长度无效");
      }
      decompressedChunks.push(
        await inflateRawDeflate(
          bytes.subarray(compressedOffset, compressedOffset + compressedLength),
        ),
      );
      compressedOffset += compressedLength;
    }
    return concatBytes(decompressedChunks);
  } catch {
    return inflateGzip(bytes);
  }
}

function parseIfo(bytes: Uint8Array): Record<string, string> {
  const values: Record<string, string> = {};
  for (const line of decodeText(bytes).split(/\r?\n/)) {
    const separator = line.indexOf("=");
    if (separator <= 0) continue;
    values[line.slice(0, separator).trim()] = line.slice(separator + 1).trim();
  }
  return values;
}

interface IdxRecord {
  word: string;
  offset: number;
  size: number;
}

function parseIdx(bytes: Uint8Array, offsetBits: 32 | 64): IdxRecord[] {
  const records: IdxRecord[] = [];
  const offsetSize = offsetBits === 64 ? 8 : 4;
  let cursor = 0;
  while (cursor < bytes.length) {
    let terminator = cursor;
    while (terminator < bytes.length && bytes[terminator] !== 0) terminator++;
    if (terminator >= bytes.length) break;
    const word = decodeText(bytes.subarray(cursor, terminator));
    const metaStart = terminator + 1;
    if (metaStart + offsetSize + 4 > bytes.length) break;
    const offset =
      offsetBits === 64 ? readUint64BE(bytes, metaStart) : readUint32BE(bytes, metaStart);
    const size = readUint32BE(bytes, metaStart + offsetSize);
    records.push({ word, offset, size });
    cursor = metaStart + offsetSize + 4;
  }
  return records;
}

function parseSyn(bytes: Uint8Array): Map<string, number> {
  const aliases = new Map<string, number>();
  let cursor = 0;
  while (cursor < bytes.length) {
    let terminator = cursor;
    while (terminator < bytes.length && bytes[terminator] !== 0) terminator++;
    if (terminator + 5 > bytes.length) break;
    const alias = decodeText(bytes.subarray(cursor, terminator));
    aliases.set(alias, readUint32BE(bytes, terminator + 1));
    cursor = terminator + 5;
  }
  return aliases;
}

function decodeXmlEntities(value: string): string {
  const named: Record<string, string> = {
    amp: "&",
    apos: "'",
    gt: ">",
    lt: "<",
    nbsp: " ",
    quot: '"',
  };
  return value.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (match, entity: string) => {
    if (entity[0] === "#") {
      const code =
        entity[1]?.toLowerCase() === "x"
          ? Number.parseInt(entity.slice(2), 16)
          : Number.parseInt(entity.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : match;
    }
    return named[entity.toLowerCase()] ?? match;
  });
}

function cleanDefinition(value: string): string {
  return decodeXmlEntities(
    value
      .replace(/<\s*br\s*\/?\s*>/gi, "\n")
      .replace(/<\s*\/\s*(?:p|div|li|tr|h[1-6])\s*>/gi, "\n")
      .replace(/<\s*li[^>]*>/gi, "• ")
      .replace(/<[^>]+>/g, " "),
  )
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n[ \t]+/g, "\n")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function findTypeBlockEnd(data: Uint8Array, start: number): number {
  let end = start;
  while (end < data.length && data[end] !== 0) end++;
  return end;
}

function parseArticle(data: Uint8Array, sametypesequence: string): string {
  const chunks: string[] = [];
  if (sametypesequence) {
    let cursor = 0;
    for (let index = 0; index < sametypesequence.length; index++) {
      const type = sametypesequence[index];
      let end: number;
      if (index === sametypesequence.length - 1) {
        end = data.length;
      } else {
        end = findTypeBlockEnd(data, cursor);
      }
      if (type !== "P" && type !== "X") {
        const text = decodeText(data.subarray(cursor, end));
        if (text.trim()) chunks.push(text);
      }
      cursor = Math.min(data.length, end + 1);
    }
  } else {
    let cursor = 0;
    while (cursor + 5 <= data.length) {
      const type = String.fromCharCode(data[cursor]);
      const length = readUint32BE(data, cursor + 1);
      cursor += 5;
      const end = Math.min(data.length, cursor + length);
      if (type !== "P" && type !== "X" && length > 0) {
        const text = decodeText(data.subarray(cursor, end));
        if (text.trim()) chunks.push(text);
      }
      cursor = end;
    }
  }
  return cleanDefinition(chunks.join("\n"));
}

function baseName(name: string): string {
  const normalized = name.replace(/\\/g, "/");
  const file = normalized.slice(normalized.lastIndexOf("/") + 1);
  if (file.toLowerCase().endsWith(".dict.dz")) return file.slice(0, -8);
  const dot = file.lastIndexOf(".");
  return dot > 0 ? file.slice(0, dot) : file;
}

function extension(name: string): string {
  const normalized = name.toLowerCase();
  const lower = normalized.slice(normalized.lastIndexOf("/") + 1);
  if (lower.endsWith(".dict.dz")) return ".dict.dz";
  const dot = lower.lastIndexOf(".");
  return dot >= 0 ? lower.slice(dot) : "";
}

async function parseStarDictGroup(
  ifoFile: DictionaryImportFile,
  files: DictionaryImportFile[],
): Promise<Omit<DictionaryPack, "id" | "importedAt">> {
  const stem = baseName(ifoFile.name);
  const related = files.filter((file) => baseName(file.name) === stem);
  const idxFile = related.find((file) => extension(file.name) === ".idx");
  const dictionaryFile = related.find((file) => {
    const ext = extension(file.name);
    return ext === ".dict.dz" || ext === ".dict";
  });
  if (!idxFile || !dictionaryFile) {
    throw new Error("StarDict 词典缺少同名 .idx 或 .dict/.dict.dz 文件");
  }

  const ifo = parseIfo(ifoFile.data);
  const offsetBits = ifo.idxoffsetbits === "64" ? 64 : 32;
  const dictionaryData =
    extension(dictionaryFile.name) === ".dict.dz"
      ? await inflateDictZip(dictionaryFile.data)
      : dictionaryFile.data;
  const records = parseIdx(idxFile.data, offsetBits);
  const synFile = related.find((file) => extension(file.name) === ".syn");
  const aliases = synFile ? parseSyn(synFile.data) : new Map<string, number>();
  const sequence = ifo.sametypesequence ?? "";

  const entries: DictionaryEntry[] = records.map((record) => {
    const end = record.offset + record.size;
    const definition =
      record.offset >= 0 && end <= dictionaryData.length
        ? parseArticle(dictionaryData.subarray(record.offset, end), sequence)
        : "";
    return { word: record.word, definition };
  });

  for (const [alias, recordIndex] of aliases) {
    const source = entries[recordIndex];
    if (source?.definition) {
      entries.push({ word: alias, definition: source.definition, phonetic: source.phonetic });
    }
  }

  const name = ifo.bookname || stem;
  return {
    name,
    format: "stardict",
    language: ifo.lang || ifo.dicttype || undefined,
    entryCount: entries.length,
    sourceFiles: related.map((file) => file.name),
    entries,
  };
}

export async function parseAllStarDictFiles(
  files: DictionaryImportFile[],
): Promise<Array<Omit<DictionaryPack, "id" | "importedAt">>> {
  const ifoFiles = files.filter((file) => extension(file.name) === ".ifo");
  const packs: Array<Omit<DictionaryPack, "id" | "importedAt">> = [];
  for (const ifoFile of ifoFiles) {
    packs.push(await parseStarDictGroup(ifoFile, files));
  }
  return packs;
}

export async function parseStarDictFiles(
  files: DictionaryImportFile[],
): Promise<Omit<DictionaryPack, "id" | "importedAt"> | null> {
  const ifoFile = files.find((file) => extension(file.name) === ".ifo");
  if (!ifoFile) return null;
  return parseStarDictGroup(ifoFile, files);
}

function definitionToString(value: unknown): string {
  if (typeof value === "string") return cleanDefinition(value);
  if (Array.isArray(value)) return value.map(definitionToString).filter(Boolean).join("\n");
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const parts = [record.definition, record.translation, record.meaning, record.text]
      .map(definitionToString)
      .filter(Boolean);
    if (parts.length) return parts.join("\n");
  }
  return "";
}

export function parseJsonDictionaryFile(
  file: DictionaryImportFile,
): Omit<DictionaryPack, "id" | "importedAt"> | null {
  if (extension(file.name) !== ".json") return null;
  const parsed: unknown = JSON.parse(decodeText(file.data));
  const entries: DictionaryEntry[] = [];
  let name = baseName(file.name);
  let language: string | undefined;

  if (Array.isArray(parsed)) {
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const record = item as Record<string, unknown>;
      const word = String(record.word ?? record.headword ?? record.term ?? "").trim();
      const definition = definitionToString(
        record.definition ?? record.meaning ?? record.translation,
      );
      if (!word || !definition) continue;
      entries.push({
        word,
        definition,
        phonetic: typeof record.phonetic === "string" ? record.phonetic : undefined,
        partOfSpeech: typeof record.partOfSpeech === "string" ? record.partOfSpeech : undefined,
      });
    }
  } else if (parsed && typeof parsed === "object") {
    const root = parsed as Record<string, unknown>;
    if (typeof root.name === "string") name = root.name;
    if (typeof root.language === "string") language = root.language;
    const source =
      root.entries && typeof root.entries === "object"
        ? root.entries
        : root.words && typeof root.words === "object"
          ? root.words
          : root;
    if (Array.isArray(source)) {
      const nested = source as unknown[];
      for (const item of nested) {
        if (!item || typeof item !== "object") continue;
        const record = item as Record<string, unknown>;
        const word = String(record.word ?? record.headword ?? record.term ?? "").trim();
        const definition = definitionToString(
          record.definition ?? record.meaning ?? record.translation,
        );
        if (word && definition) entries.push({ word, definition });
      }
    } else if (source && typeof source === "object") {
      for (const [word, value] of Object.entries(source as Record<string, unknown>)) {
        if (word === "name" || word === "language" || word === "version") continue;
        const definition = definitionToString(value);
        if (word.trim() && definition) entries.push({ word: word.trim(), definition });
      }
    }
  }

  if (!entries.length) throw new Error("JSON 词典中没有可用的词条");
  return {
    name,
    format: "json",
    language,
    entryCount: entries.length,
    sourceFiles: [file.name],
    entries,
  };
}

export function parseTsvDictionaryFile(
  file: DictionaryImportFile,
): Omit<DictionaryPack, "id" | "importedAt"> | null {
  const ext = extension(file.name);
  if (ext !== ".tsv" && ext !== ".txt") return null;
  const entries: DictionaryEntry[] = [];
  for (const line of decodeText(file.data).split(/\r?\n/)) {
    if (!line.trim() || line.startsWith("#")) continue;
    const tab = line.indexOf("\t");
    if (tab <= 0) continue;
    const word = line.slice(0, tab).trim();
    const definition = cleanDefinition(line.slice(tab + 1));
    if (word && definition) entries.push({ word, definition });
  }
  if (!entries.length) {
    throw new Error("TSV/TXT 词典应为“词条<Tab>释义”格式，每行一个词条");
  }
  return {
    name: baseName(file.name),
    format: "tsv",
    entryCount: entries.length,
    sourceFiles: [file.name],
    entries,
  };
}

function cleanMdxDefinition(value: string): string {
  return cleanDefinition(
    value
      .replace(/@@@LINK=[^\n\r<]*/g, "")
      .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
      .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " "),
  );
}

function getMdxLinkTarget(definition: string): string | null {
  return definition.match(/@@@LINK\s*=\s*([^\r\n<]+)/i)?.[1]?.trim() || null;
}

function prepareMdxRuntime(): void {
  getTextDecoderConstructor();
}

export function resolveMdxLinkedEntries(
  sources: Array<{ word: string; definition: string }>,
): DictionaryEntry[] {
  const entries: DictionaryEntry[] = [];
  const normalizedSources = sources
    .map((item) => ({ word: item.word.trim(), definition: item.definition }))
    .filter((item) => item.word);
  const byWord = new Map<string, { word: string; definition: string }>();
  for (const item of normalizedSources) {
    const key = item.word.toLocaleLowerCase();
    if (!byWord.has(key)) byWord.set(key, item);
  }
  const linkedDefinition = (source: { word: string; definition: string }): string => {
    let current = source.definition;
    const visited = new Set<string>();
    for (let depth = 0; depth < 16; depth++) {
      const target = current.match(/@@@LINK\s*=\s*([^\r\n<]+)/i)?.[1]?.trim();
      if (!target) break;
      const key = target.toLocaleLowerCase();
      if (visited.has(key)) return "";
      visited.add(key);
      const next = byWord.get(key);
      if (!next) return "";
      current = next.definition;
    }
    return current.match(/@@@LINK\s*=/i) ? "" : current;
  };
  for (const item of normalizedSources) {
    const definition = cleanMdxDefinition(linkedDefinition(item));
    if (definition) entries.push({ word: item.word, definition });
  }
  return entries;
}

export async function parseMdxDictionaryFile(
  file: DictionaryImportFile,
): Promise<Omit<DictionaryPack, "id" | "importedAt"> | null> {
  if (extension(file.name) !== ".mdx") return null;
  prepareMdxRuntime();
  const parsed = parseMdx(file.data);
  const sources = parsed.entries
    .map((item) => ({ word: item.word.trim(), definition: item.definition }))
    .filter((item) => item.word);
  const entries = resolveMdxLinkedEntries(sources);
  if (!entries.length) throw new Error("MDX 词典中没有可用的词条");
  return {
    name: parsed.title?.trim() || baseName(file.name),
    format: "mdx",
    language: parsed.language,
    entryCount: entries.length,
    sourceFiles: [file.name],
    entries,
  };
}

export interface StreamMdxDictionaryPackOptions {
  name: string;
  source: MdxByteSource;
  id: string;
  importedAt: number;
  write: (chunk: string) => void;
  onEntry?: (entry: DictionaryEntry) => void;
}

export async function streamMdxDictionaryPack(
  options: StreamMdxDictionaryPackOptions,
): Promise<Omit<DictionaryPack, "entries">> {
  const { name, source, id, importedAt } = options;
  let buffer = "";
  let metadata: MdxScanMetadata | undefined;
  let entryCount = 0;

  const flush = () => {
    if (!buffer) return;
    options.write(buffer);
    buffer = "";
  };
  const emit = (chunk: string) => {
    buffer += chunk;
    if (buffer.length >= 256 * 1024) flush();
  };
  const emitEntry = (entry: DictionaryEntry) => {
    emit(`${entryCount ? "," : ""}${JSON.stringify(entry)}`);
    entryCount++;
    options.onEntry?.(entry);
  };

  await scanMdx(source, {
    onMetadata: (info) => {
      metadata = info;
      const resolvedName = info.title?.trim() || baseName(name);
      const header = {
        id,
        name: resolvedName,
        format: "mdx",
        ...(info.language ? { language: info.language } : {}),
        sourceFiles: [name],
        importedAt,
      };
      emit(`${JSON.stringify(header).slice(0, -1)},"entries":[`);
    },
    onEntry: (item) => {
      const word = item.word.trim();
      if (!word) return;
      const definition = getMdxLinkTarget(item.definition)
        ? item.definition.trim()
        : cleanMdxDefinition(item.definition);
      if (definition) emitEntry({ word, definition });
    },
  });

  emit(`],"entryCount":${entryCount}}`);
  flush();
  if (!metadata || entryCount === 0) throw new Error("MDX 词典中没有可用的词条");
  const resolvedName = metadata.title?.trim() || baseName(name);
  return {
    id,
    name: resolvedName,
    format: "mdx",
    ...(metadata.language ? { language: metadata.language } : {}),
    entryCount,
    sourceFiles: [name],
    importedAt,
  };
}
