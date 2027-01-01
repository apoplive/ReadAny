/*
 * MDX 1.2/2.0 reader for ReadAny.
 * The LZO1X decompressor is adapted from lzo1x (MIT), and the RIPEMD-128
 * implementation is adapted from js-mdict (MIT).
 */

import { inflate } from "pako";
import { decodeTextWithFallback } from "../utils/text-decoding";

export interface ParsedMdxEntry {
  word: string;
  definition: string;
}

export interface ParsedMdxDictionary {
  title?: string;
  language?: string;
  entries: ParsedMdxEntry[];
}

export interface MdxByteSource {
  readonly size: number;
  read(offset: number, length: number): Promise<Uint8Array>;
}

export interface MdxScanMetadata {
  title?: string;
  language?: string;
  entryCount: number;
}

export interface MdxScanOptions {
  onMetadata?: (metadata: MdxScanMetadata) => void | Promise<void>;
  onEntry: (entry: ParsedMdxEntry) => void | Promise<void>;
}

interface HeaderOptions {
  title?: string;
  language?: string;
  encoding: string;
  numWidth: number;
  version: number;
  encrypt: number;
}

interface KeyBlockInfo {
  entries: number;
  packedSize: number;
  unpackedSize: number;
}

interface KeyItem {
  word: string;
  offset: number;
}

function decodeBytes(bytes: Uint8Array, label: string): string {
  let value = decodeTextWithFallback(bytes, label);
  while (value.endsWith("\0")) value = value.slice(0, -1);
  return value;
}

function readUnsigned(bytes: Uint8Array, offset: number, length: number): number {
  let value = 0;
  for (let index = 0; index < length; index++) {
    value = value * 256 + (bytes[offset + index] ?? 0);
  }
  if (!Number.isSafeInteger(value)) {
    throw new Error("MDX 数字超出安全整数范围");
  }
  return value;
}

function readUint32LE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] ?? 0) |
      ((bytes[offset + 1] ?? 0) << 8) |
      ((bytes[offset + 2] ?? 0) << 16) |
      ((bytes[offset + 3] ?? 0) << 24)) >>>
    0
  );
}

function parseHeader(text: string): Record<string, string> {
  const values: Record<string, string> = {};
  for (const match of text.matchAll(/([A-Za-z0-9_]+)="([\s\S]*?)"/g)) {
    values[match[1]] = match[2]
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'")
      .replace(/&amp;/g, "&");
  }
  return values;
}

function parseOptions(header: Record<string, string>): HeaderOptions {
  const version = Number.parseFloat(
    header.GeneratedByEngineVersion || header.RequiredEngineVersion || "1.2",
  );
  const rawEncryption = header.Encrypted?.toLowerCase();
  const encrypt =
    !rawEncryption || rawEncryption === "no"
      ? 0
      : rawEncryption === "yes"
        ? 1
        : Number.parseInt(rawEncryption, 10) || 0;
  const encoding = header.Encoding || "UTF-8";
  return {
    title: header.Title,
    language: encoding,
    encoding,
    numWidth: version >= 2 ? 8 : 4,
    version,
    encrypt,
  };
}

function isUtf16(encoding: string): boolean {
  const normalized = encoding.toLowerCase().replace(/[_-]/g, "");
  return normalized === "utf16" || normalized === "utf16le";
}

function lzo1xDecompress(input: Uint8Array, expectedOutputLength?: number): Uint8Array {
  const inputEnd = input.length;
  if (inputEnd < 3) throw new RangeError("lzo1x: unexpected end of input");
  const presized = expectedOutputLength !== undefined;
  let output = presized
    ? new Uint8Array(expectedOutputLength)
    : new Uint8Array(Math.max(64, input.length * 2));
  let outPosition = 0;
  const ensure = (needed: number) => {
    if (presized) {
      if (outPosition + needed > output.length) throw new RangeError("lzo1x: output overrun");
      return;
    }
    if (outPosition + needed <= output.length) return;
    let capacity = output.length;
    while (capacity < outPosition + needed) capacity *= 2;
    const grown = new Uint8Array(capacity);
    grown.set(output.subarray(0, outPosition));
    output = grown;
  };

  let inputPosition = 0;
  let state = 0;
  let nextState = 0;
  let matchLength = 0;
  let matchSource = 0;
  const first = input[inputPosition];
  if (first >= 22) {
    const length = first - 17;
    inputPosition++;
    if (inputPosition + length > inputEnd) throw new RangeError("lzo1x: unexpected end of input");
    ensure(length);
    for (let index = 0; index < length; index++) output[outPosition++] = input[inputPosition++];
    state = 4;
  } else if (first >= 18) {
    const length = first - 17;
    inputPosition++;
    if (inputPosition + length > inputEnd) throw new RangeError("lzo1x: unexpected end of input");
    ensure(length);
    for (let index = 0; index < length; index++) output[outPosition++] = input[inputPosition++];
    state = length;
    nextState = length;
  }

  const readLengthLadder = () => {
    let extra = 0;
    while (inputPosition < inputEnd && input[inputPosition] === 0) {
      extra += 255;
      inputPosition++;
      if (extra > 262_144) throw new RangeError("lzo1x: unexpected end of input");
    }
    if (inputPosition >= inputEnd) throw new RangeError("lzo1x: unexpected end of input");
    return extra + input[inputPosition++];
  };

  let sawEnd = false;
  while (true) {
    if (inputPosition >= inputEnd) throw new RangeError("lzo1x: unexpected end of input");
    const instruction = input[inputPosition++];
    if (instruction & 0xc0) {
      if (inputPosition >= inputEnd) throw new RangeError("lzo1x: unexpected end of input");
      const high = input[inputPosition++];
      matchSource = outPosition - ((high << 3) + ((instruction >> 2) & 7) + 1);
      matchLength = (instruction >> 5) + 1;
      nextState = instruction & 3;
    } else if (instruction & 0x20) {
      matchLength = (instruction & 31) + 2;
      if (matchLength === 2) matchLength += readLengthLadder() + 31;
      if (inputPosition + 2 > inputEnd) throw new RangeError("lzo1x: unexpected end of input");
      const word = input[inputPosition] | (input[inputPosition + 1] << 8);
      inputPosition += 2;
      matchSource = outPosition - ((word >>> 2) + 1);
      nextState = word & 3;
    } else if (instruction & 0x10) {
      matchLength = (instruction & 7) + 2;
      if (matchLength === 2) matchLength += readLengthLadder() + 7;
      if (inputPosition + 2 > inputEnd) throw new RangeError("lzo1x: unexpected end of input");
      const word = input[inputPosition] | (input[inputPosition + 1] << 8);
      inputPosition += 2;
      const distance = ((instruction & 8) << 11) + (word >>> 2);
      nextState = word & 3;
      if (distance === 0) {
        sawEnd = true;
        break;
      }
      matchSource = outPosition - distance - 16_384;
    } else if (state === 0) {
      let length = instruction + 3;
      if (length === 3) length += readLengthLadder() + 15;
      if (inputPosition + length > inputEnd) {
        throw new RangeError("lzo1x: unexpected end of input");
      }
      ensure(length);
      for (let index = 0; index < length; index++) output[outPosition++] = input[inputPosition++];
      state = 4;
      continue;
    } else if (state !== 4) {
      if (inputPosition >= inputEnd) throw new RangeError("lzo1x: unexpected end of input");
      nextState = instruction & 3;
      matchSource = outPosition - ((instruction >> 2) + (input[inputPosition++] << 2) + 1);
      matchLength = 2;
    } else {
      if (inputPosition >= inputEnd) throw new RangeError("lzo1x: unexpected end of input");
      nextState = instruction & 3;
      matchSource = outPosition - ((instruction >> 2) + (input[inputPosition++] << 2) + 2049);
      matchLength = 3;
    }

    if (matchSource < 0) throw new RangeError("lzo1x: invalid lookbehind reference");
    ensure(matchLength + nextState);
    for (let index = 0; index < matchLength; index++) {
      output[outPosition++] = output[matchSource++];
    }
    state = nextState;
    if (nextState > 0) {
      if (inputPosition + nextState > inputEnd) {
        throw new RangeError("lzo1x: unexpected end of input");
      }
      for (let index = 0; index < nextState; index++) {
        output[outPosition++] = input[inputPosition++];
      }
    }
  }

  if (!sawEnd || matchLength !== 3) throw new RangeError("lzo1x: missing end-of-stream marker");
  if (presized && outPosition !== expectedOutputLength) {
    throw new RangeError(
      `lzo1x: decompressed length mismatch (${outPosition}/${expectedOutputLength})`,
    );
  }
  return outPosition === output.length ? output : output.slice(0, outPosition);
}

function rotateLeft(value: number, count: number): number {
  return (value >>> (32 - count)) | (value << count);
}

const RIPEMD_S = [
  [11, 14, 15, 12, 5, 8, 7, 9, 11, 13, 14, 15, 6, 7, 9, 8],
  [7, 6, 8, 13, 11, 9, 7, 15, 7, 12, 15, 9, 11, 7, 13, 12],
  [11, 13, 6, 7, 14, 9, 13, 15, 14, 8, 13, 6, 5, 12, 7, 5],
  [11, 12, 14, 15, 14, 15, 9, 8, 9, 14, 5, 6, 8, 6, 5, 12],
  [8, 9, 9, 11, 13, 15, 15, 5, 7, 7, 8, 11, 14, 14, 12, 6],
  [9, 13, 15, 7, 12, 8, 9, 11, 7, 7, 12, 7, 6, 15, 13, 11],
  [9, 7, 15, 11, 8, 6, 6, 14, 12, 13, 5, 14, 13, 13, 7, 5],
  [15, 5, 8, 11, 14, 14, 6, 14, 6, 9, 12, 9, 12, 5, 15, 8],
];

const RIPEMD_X = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
  [7, 4, 13, 1, 10, 6, 15, 3, 12, 0, 9, 5, 2, 14, 11, 8],
  [3, 10, 14, 4, 9, 15, 8, 1, 2, 7, 0, 6, 13, 11, 5, 12],
  [1, 9, 11, 10, 0, 8, 12, 4, 13, 3, 7, 15, 14, 5, 6, 2],
  [5, 14, 7, 0, 9, 2, 11, 4, 13, 6, 15, 8, 1, 10, 3, 12],
  [6, 11, 3, 7, 0, 13, 5, 10, 14, 15, 8, 12, 4, 9, 1, 2],
  [15, 5, 1, 3, 7, 14, 6, 9, 11, 8, 12, 2, 10, 0, 4, 13],
  [8, 6, 4, 1, 3, 11, 15, 0, 5, 12, 2, 13, 9, 7, 10, 14],
];

const RIPEMD_K = [
  0x00000000, 0x5a827999, 0x6ed9eba1, 0x8f1bbcdc, 0x50a28be6, 0x5c4dd124, 0x6d703ef3, 0x00000000,
];

function ripemdRound(round: number, x: number, y: number, z: number): number {
  switch (round) {
    case 0:
    case 7:
      return x ^ y ^ z;
    case 1:
    case 5:
      return (x & y) | (~x & z);
    case 2:
    case 6:
      return (x | ~y) ^ z;
    default:
      return (x & z) | (y & ~z);
  }
}

function ripemd128(data: Uint8Array): Uint8Array {
  const paddedLength = data.length + ((data.length % 64 < 56 ? 56 : 120) - (data.length % 64));
  const padded = new Uint8Array(paddedLength + 8);
  padded.set(data);
  padded[data.length] = 0x80;
  const bitLength = data.length * 8;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLength, bitLength >>> 0, true);
  view.setUint32(paddedLength + 4, Math.floor(bitLength / 0x100000000), true);

  const hash = new Uint32Array([0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476]);
  const words = new Uint32Array(padded.buffer);
  for (let block = 0; block < words.length; block += 16) {
    let leftA = hash[0];
    let leftB = hash[1];
    let leftC = hash[2];
    let leftD = hash[3];
    let rightA = hash[0];
    let rightB = hash[1];
    let rightC = hash[2];
    let rightD = hash[3];
    for (let step = 0; step < 64; step++) {
      const round = step >> 4;
      const nextA =
        rotateLeft(
          leftA +
            ripemdRound(round, leftB, leftC, leftD) +
            words[block + RIPEMD_X[round][step & 15]] +
            RIPEMD_K[round],
          RIPEMD_S[round][step & 15],
        ) >>> 0;
      const previousD = leftD;
      leftD = leftC;
      leftC = leftB;
      leftB = nextA;
      leftA = previousD;
    }
    for (let step = 0; step < 64; step++) {
      const round = (step >> 4) + 4;
      const parallelRound = 3 - (step >> 4);
      const nextA =
        rotateLeft(
          rightA +
            ripemdRound(parallelRound, rightB, rightC, rightD) +
            words[block + RIPEMD_X[round][step & 15]] +
            RIPEMD_K[round],
          RIPEMD_S[round][step & 15],
        ) >>> 0;
      const previousD = rightD;
      rightD = rightC;
      rightC = rightB;
      rightB = nextA;
      rightA = previousD;
    }
    const nextD = (hash[1] + leftC + rightD) >>> 0;
    hash[1] = (hash[2] + leftD + rightA) >>> 0;
    hash[2] = (hash[3] + leftA + rightB) >>> 0;
    hash[3] = (hash[0] + leftB + rightC) >>> 0;
    hash[0] = nextD;
  }
  return new Uint8Array(hash.buffer.slice(0));
}

function decryptMdxBlock(block: Uint8Array): Uint8Array {
  const seed = new Uint8Array(8);
  seed.set(block.subarray(4, 8));
  seed[4] ^= 0x95;
  seed[5] ^= 0x36;
  const key = ripemd128(seed);
  const output = block.slice();
  let previous = 0x36;
  for (let index = 8; index < output.length; index++) {
    const encrypted = block[index];
    let value = ((encrypted >> 4) | (encrypted << 4)) & 0xff;
    value ^= previous ^ ((index - 8) & 0xff) ^ key[(index - 8) % key.length];
    previous = encrypted;
    output[index] = value;
  }
  return output;
}

function decompressBlock(block: Uint8Array, unpackedSize: number, encrypted: boolean): Uint8Array {
  const compression = readUint32LE(block, 0);
  const source = encrypted ? decryptMdxBlock(block) : block;
  if (compression === 0) return source.subarray(8, 8 + unpackedSize);
  const payload = source.subarray(8);
  if (compression === 1) return lzo1xDecompress(payload, unpackedSize);
  if (compression === 2) {
    const result = inflate(payload);
    return result.subarray(0, unpackedSize);
  }
  throw new Error(`不支持的 MDX 压缩类型: ${compression}`);
}

function readKeyBlockInfo(
  data: Uint8Array,
  count: number,
  options: HeaderOptions,
): { infos: KeyBlockInfo[]; compressedSize: number; unpackedSize: number } {
  const infos: KeyBlockInfo[] = [];
  const width = options.numWidth;
  let offset = 0;
  let compressedSize = 0;
  let unpackedSize = 0;
  for (let index = 0; index < count; index++) {
    const entries = readUnsigned(data, offset, width);
    offset += width;

    let firstLength = readUnsigned(data, offset, width / 4);
    offset += width / 4;
    if (options.version >= 2) {
      firstLength = isUtf16(options.encoding) ? (firstLength + 1) * 2 : firstLength + 1;
    } else if (isUtf16(options.encoding)) {
      firstLength *= 2;
    }
    offset += firstLength;

    let lastLength = readUnsigned(data, offset, width / 4);
    offset += width / 4;
    if (options.version >= 2) {
      lastLength = isUtf16(options.encoding) ? (lastLength + 1) * 2 : lastLength + 1;
    } else if (isUtf16(options.encoding)) {
      lastLength *= 2;
    }
    offset += lastLength;

    const packedSize = readUnsigned(data, offset, width);
    offset += width;
    const blockUnpackedSize = readUnsigned(data, offset, width);
    offset += width;
    infos.push({ entries, packedSize, unpackedSize: blockUnpackedSize });
    compressedSize += packedSize;
    unpackedSize += blockUnpackedSize;
  }
  return { infos, compressedSize, unpackedSize };
}

function parseKeyBlock(block: Uint8Array, entryCount: number, options: HeaderOptions): KeyItem[] {
  const result: KeyItem[] = [];
  const width = isUtf16(options.encoding) ? 2 : 1;
  let offset = 0;
  for (let index = 0; index < entryCount && offset < block.length; index++) {
    const recordOffset = readUnsigned(block, offset, options.numWidth);
    const keyStart = offset + options.numWidth;
    let keyEnd = keyStart;
    while (keyEnd + width <= block.length) {
      if (width === 1 ? block[keyEnd] === 0 : block[keyEnd] === 0 && block[keyEnd + 1] === 0) {
        break;
      }
      keyEnd += width;
    }
    if (keyEnd + width > block.length) break;
    const word = decodeBytes(
      block.subarray(keyStart, keyEnd),
      isUtf16(options.encoding) ? "utf-16le" : options.encoding,
    );
    result.push({ word, offset: recordOffset });
    offset = keyEnd + width;
  }
  return result;
}

export function parseMdx(data: Uint8Array): ParsedMdxDictionary {
  const headerLength = readUnsigned(data, 0, 4);
  const header = parseHeader(decodeBytes(data.subarray(4, 4 + headerLength), "utf-16le"));
  const options = parseOptions(header);
  const keyHeaderStart = 4 + headerLength + 4;
  const keyHeaderWidth = options.numWidth;
  let cursor = keyHeaderStart;
  const keyBlockCount = readUnsigned(data, cursor, keyHeaderWidth);
  cursor += keyHeaderWidth;
  const keyCount = readUnsigned(data, cursor, keyHeaderWidth);
  cursor += keyHeaderWidth;
  let keyInfoUnpackedSize = 0;
  if (options.version >= 2) {
    keyInfoUnpackedSize = readUnsigned(data, cursor, keyHeaderWidth);
    cursor += keyHeaderWidth;
  }
  const keyInfoPackedSize = readUnsigned(data, cursor, keyHeaderWidth);
  cursor += keyHeaderWidth;
  const keyBlocksPackedSize = readUnsigned(data, cursor, keyHeaderWidth);
  cursor += keyHeaderWidth;
  if (options.version >= 2) cursor += 4;

  let keyInfo = data.subarray(cursor, cursor + keyInfoPackedSize);
  cursor += keyInfoPackedSize;
  if (options.version >= 2 && options.encrypt === 2) {
    keyInfo = decryptMdxBlock(keyInfo);
  }
  if (options.version >= 2 && keyInfo.length >= 8 && readUint32LE(keyInfo, 0) === 2) {
    keyInfo = inflate(keyInfo.subarray(8));
    if (keyInfoUnpackedSize > 0 && keyInfo.length > keyInfoUnpackedSize) {
      keyInfo = keyInfo.subarray(0, keyInfoUnpackedSize);
    }
  }

  const decodedKeyInfo = readKeyBlockInfo(keyInfo, keyBlockCount, options);
  const keyBlocksStart = cursor;
  const keys: KeyItem[] = [];
  cursor = keyBlocksStart;
  for (const info of decodedKeyInfo.infos) {
    const block = data.subarray(cursor, cursor + info.packedSize);
    cursor += info.packedSize;
    const unpacked = decompressBlock(block, info.unpackedSize, (options.encrypt & 1) === 1);
    keys.push(...parseKeyBlock(unpacked, info.entries, options));
  }
  if (keys.length > keyCount) keys.length = keyCount;

  const recordHeaderStart = keyBlocksStart + keyBlocksPackedSize;
  cursor = recordHeaderStart;
  const recordBlockCount = readUnsigned(data, cursor, keyHeaderWidth);
  cursor += keyHeaderWidth;
  cursor += keyHeaderWidth;
  const recordInfoCompressedSize = readUnsigned(data, cursor, keyHeaderWidth);
  cursor += keyHeaderWidth;
  const recordBlocksCompressedSize = readUnsigned(data, cursor, keyHeaderWidth);
  cursor += keyHeaderWidth;

  const recordInfo = data.subarray(cursor, cursor + recordInfoCompressedSize);
  const recordInfoOffsets: Array<{ packedSize: number; unpackedSize: number }> = [];
  let infoCursor = 0;
  let totalUnpackedSize = 0;
  for (let index = 0; index < recordBlockCount; index++) {
    const packedSize = readUnsigned(recordInfo, infoCursor, keyHeaderWidth);
    infoCursor += keyHeaderWidth;
    const unpackedSize = readUnsigned(recordInfo, infoCursor, keyHeaderWidth);
    infoCursor += keyHeaderWidth;
    recordInfoOffsets.push({ packedSize, unpackedSize });
    totalUnpackedSize += unpackedSize;
  }
  cursor += recordInfoCompressedSize;

  const definitionEncoding = isUtf16(options.encoding) ? "utf-16le" : options.encoding;
  const entries: ParsedMdxEntry[] = [];
  let keyIndex = 0;
  let unpackedAccumulator = 0;
  let compressedBytesRead = 0;
  for (const info of recordInfoOffsets) {
    const block = data.subarray(
      cursor + compressedBytesRead,
      cursor + compressedBytesRead + info.packedSize,
    );
    compressedBytesRead += info.packedSize;
    const unpacked = decompressBlock(block, info.unpackedSize, options.encrypt === 1);
    const blockStart = unpackedAccumulator;
    const blockEnd = blockStart + info.unpackedSize;
    while (keyIndex < keys.length && keys[keyIndex].offset < blockEnd) {
      const key = keys[keyIndex];
      const nextOffset = keys[keyIndex + 1]?.offset ?? totalUnpackedSize;
      if (key.offset >= blockStart) {
        const start = key.offset - blockStart;
        const end = Math.min(nextOffset, blockEnd) - blockStart;
        if (end > start) {
          entries.push({
            word: key.word,
            definition: decodeBytes(unpacked.subarray(start, end), definitionEncoding),
          });
        }
      }
      keyIndex++;
    }
    unpackedAccumulator = blockEnd;
  }
  if (compressedBytesRead !== recordBlocksCompressedSize) {
    throw new Error("MDX 记录块大小不匹配");
  }

  if (entries.length === 0) throw new Error("MDX 词典中没有可用的词条");
  return {
    title: options.title,
    language: options.language,
    entries,
  };
}

async function readSourceRange(
  source: MdxByteSource,
  offset: number,
  length: number,
): Promise<Uint8Array> {
  const boundedLength = Math.max(0, Math.min(length, source.size - offset));
  if (!boundedLength) return new Uint8Array();
  return source.read(offset, boundedLength);
}

async function readSourceUnsigned(
  source: MdxByteSource,
  offset: number,
  length: number,
): Promise<number> {
  return readUnsigned(await readSourceRange(source, offset, length), 0, length);
}

export async function scanMdx(
  source: MdxByteSource,
  options: MdxScanOptions,
): Promise<MdxScanMetadata> {
  const headerLength = await readSourceUnsigned(source, 0, 4);
  const header = parseHeader(
    decodeBytes(
      await readSourceRange(source, 4, headerLength),
      "utf-16le",
    ),
  );
  const headerOptions = parseOptions(header);
  const keyHeaderStart = 4 + headerLength + 4;
  const keyHeaderWidth = headerOptions.numWidth;
  let cursor = keyHeaderStart;
  const keyBlockCount = await readSourceUnsigned(source, cursor, keyHeaderWidth);
  cursor += keyHeaderWidth;
  const keyCount = await readSourceUnsigned(source, cursor, keyHeaderWidth);
  cursor += keyHeaderWidth;
  let keyInfoUnpackedSize = 0;
  if (headerOptions.version >= 2) {
    keyInfoUnpackedSize = await readSourceUnsigned(source, cursor, keyHeaderWidth);
    cursor += keyHeaderWidth;
  }
  const keyInfoPackedSize = await readSourceUnsigned(source, cursor, keyHeaderWidth);
  cursor += keyHeaderWidth;
  const keyBlocksPackedSize = await readSourceUnsigned(source, cursor, keyHeaderWidth);
  cursor += keyHeaderWidth;
  if (headerOptions.version >= 2) cursor += 4;

  let keyInfo = await readSourceRange(source, cursor, keyInfoPackedSize);
  cursor += keyInfoPackedSize;
  if (headerOptions.version >= 2 && headerOptions.encrypt === 2) {
    keyInfo = decryptMdxBlock(keyInfo);
  }
  if (
    headerOptions.version >= 2 &&
    keyInfo.length >= 8 &&
    readUint32LE(keyInfo, 0) === 2
  ) {
    keyInfo = inflate(keyInfo.subarray(8));
    if (keyInfoUnpackedSize > 0 && keyInfo.length > keyInfoUnpackedSize) {
      keyInfo = keyInfo.subarray(0, keyInfoUnpackedSize);
    }
  }

  const decodedKeyInfo = readKeyBlockInfo(keyInfo, keyBlockCount, headerOptions);
  const keyBlocksStart = cursor;
  const keys: KeyItem[] = [];
  cursor = keyBlocksStart;
  for (const info of decodedKeyInfo.infos) {
    const block = await readSourceRange(source, cursor, info.packedSize);
    cursor += info.packedSize;
    const unpacked = decompressBlock(
      block,
      info.unpackedSize,
      (headerOptions.encrypt & 1) === 1,
    );
    keys.push(...parseKeyBlock(unpacked, info.entries, headerOptions));
  }
  if (keys.length > keyCount) keys.length = keyCount;

  const metadata: MdxScanMetadata = {
    title: headerOptions.title,
    language: headerOptions.language,
    entryCount: keys.length,
  };
  await options.onMetadata?.(metadata);

  const recordHeaderStart = keyBlocksStart + keyBlocksPackedSize;
  cursor = recordHeaderStart;
  const recordBlockCount = await readSourceUnsigned(source, cursor, keyHeaderWidth);
  cursor += keyHeaderWidth;
  cursor += keyHeaderWidth;
  const recordInfoCompressedSize = await readSourceUnsigned(source, cursor, keyHeaderWidth);
  cursor += keyHeaderWidth;
  const recordBlocksCompressedSize = await readSourceUnsigned(source, cursor, keyHeaderWidth);
  cursor += keyHeaderWidth;

  const recordInfo = await readSourceRange(source, cursor, recordInfoCompressedSize);
  const recordInfoOffsets: Array<{ packedSize: number; unpackedSize: number }> = [];
  let infoCursor = 0;
  let totalUnpackedSize = 0;
  for (let index = 0; index < recordBlockCount; index++) {
    const packedSize = readUnsigned(recordInfo, infoCursor, keyHeaderWidth);
    infoCursor += keyHeaderWidth;
    const unpackedSize = readUnsigned(recordInfo, infoCursor, keyHeaderWidth);
    infoCursor += keyHeaderWidth;
    recordInfoOffsets.push({ packedSize, unpackedSize });
    totalUnpackedSize += unpackedSize;
  }
  cursor += recordInfoCompressedSize;

  const definitionEncoding = isUtf16(headerOptions.encoding)
    ? "utf-16le"
    : headerOptions.encoding;
  let keyIndex = 0;
  let unpackedAccumulator = 0;
  let compressedBytesRead = 0;
  for (const info of recordInfoOffsets) {
    const block = await readSourceRange(
      source,
      cursor + compressedBytesRead,
      info.packedSize,
    );
    compressedBytesRead += info.packedSize;
    const unpacked = decompressBlock(
      block,
      info.unpackedSize,
      headerOptions.encrypt === 1,
    );
    const blockStart = unpackedAccumulator;
    const blockEnd = blockStart + info.unpackedSize;
    while (keyIndex < keys.length && keys[keyIndex].offset < blockEnd) {
      const key = keys[keyIndex];
      const nextOffset = keys[keyIndex + 1]?.offset ?? totalUnpackedSize;
      if (key.offset >= blockStart) {
        const start = key.offset - blockStart;
        const end = Math.min(nextOffset, blockEnd) - blockStart;
        if (end > start) {
          await options.onEntry({
            word: key.word,
            definition: decodeBytes(unpacked.subarray(start, end), definitionEncoding),
          });
        }
      }
      keyIndex++;
    }
    unpackedAccumulator = blockEnd;
  }
  if (compressedBytesRead !== recordBlocksCompressedSize) {
    throw new Error("MDX 记录块大小不匹配");
  }
  if (metadata.entryCount === 0) throw new Error("MDX 词典中没有可用的词条");
  return metadata;
}
