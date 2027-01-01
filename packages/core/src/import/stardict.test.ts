import { describe, expect, it } from "vitest";
import {
  getLemmaCandidates,
  getWordLensMinCjkLength,
  getWordLensMinLength,
  scanWordLensText,
} from "../services/dictionary-service";
import {
  parseAllStarDictFiles,
  parseJsonDictionaryFile,
  parseStarDictFiles,
  resolveMdxLinkedEntries,
  streamMdxDictionaryPack,
} from "./stardict";

const encoder = new TextEncoder();

function concat(parts: Uint8Array[]): Uint8Array {
  const output = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.length;
  }
  return output;
}

function uint32BE(value: number): Uint8Array {
  return new Uint8Array([value >>> 24, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff]);
}

function uint32LE(value: number): Uint8Array {
  return new Uint8Array([value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, value >>> 24]);
}

function utf16le(value: string): Uint8Array {
  const bytes = new Uint8Array(value.length * 2);
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    bytes[index * 2] = code & 0xff;
    bytes[index * 2 + 1] = code >>> 8;
  }
  return bytes;
}

function makeUncompressedMdx() {
  const header = utf16le(
    '<Dictionary GeneratedByEngineVersion="1.2" RequiredEngineVersion="1.2" Encrypted="No" Encoding="UTF-8" Title="Stream Test"/>',
  );
  const definitions = [
    encoder.encode("a hue"),
    encoder.encode("the second letter"),
    encoder.encode("@@@LINK=alpha"),
  ];
  const dictionaryData = concat(definitions);
  const words = ["alpha", "beta", "gamma"];
  const offsets = [0, definitions[0].length, definitions[0].length + definitions[1].length];
  const keyData = concat(
    words.flatMap((word, index) => [
      uint32BE(offsets[index]),
      encoder.encode(`${word}\0`),
    ]),
  );
  const uncompressedKeyBlock = concat([uint32LE(0), new Uint8Array(4), keyData]);
  const keyInfo = concat([
    uint32BE(words.length),
    new Uint8Array([words[0].length]),
    encoder.encode(words[0]),
    new Uint8Array([words[2].length]),
    encoder.encode(words[2]),
    uint32BE(uncompressedKeyBlock.length),
    uint32BE(keyData.length),
  ]);
  const uncompressedRecordBlock = concat([
    uint32LE(0),
    new Uint8Array(4),
    dictionaryData,
  ]);
  const recordInfo = concat([
    uint32BE(uncompressedRecordBlock.length),
    uint32BE(dictionaryData.length),
  ]);
  return concat([
    uint32BE(header.length),
    header,
    new Uint8Array(4),
    uint32BE(1),
    uint32BE(words.length),
    uint32BE(keyInfo.length),
    uint32BE(uncompressedKeyBlock.length),
    keyInfo,
    uncompressedKeyBlock,
    uint32BE(1),
    uint32BE(0),
    uint32BE(recordInfo.length),
    uint32BE(uncompressedRecordBlock.length),
    recordInfo,
    uncompressedRecordBlock,
  ]);
}

function makeStarDict(stem = "sample", bookName = "Sample") {
  const definitions = [
    encoder.encode("a large house"),
    encoder.encode("<b>quick</b><br>moving fast"),
  ];
  const dict = concat(definitions);
  const firstIndex = concat([
    encoder.encode("manor\0"),
    uint32BE(0),
    uint32BE(definitions[0].length),
  ]);
  const secondIndex = concat([
    encoder.encode("swift\0"),
    uint32BE(definitions[0].length),
    uint32BE(definitions[1].length),
  ]);
  return [
    {
      name: `${stem}.ifo`,
      data: encoder.encode(
        `StarDict's dict ifo file\nversion=2.4.2\nbookname=${bookName}\nwordcount=2\nsametypesequence=m\n`,
      ),
    },
    { name: `${stem}.idx`, data: concat([firstIndex, secondIndex]) },
    { name: `${stem}.dict`, data: dict },
  ];
}

describe("StarDict import", () => {
  it("reads uncompressed dictionaries and cleans HTML definitions", async () => {
    const parsed = await parseStarDictFiles(makeStarDict());
    expect(parsed?.name).toBe("Sample");
    expect(parsed?.entries).toEqual([
      { word: "manor", definition: "a large house" },
      { word: "swift", definition: "quick\nmoving fast" },
    ]);
  });

  it("imports every StarDict group in a multi-dictionary selection", async () => {
    const packs = await parseAllStarDictFiles([
      ...makeStarDict("first", "First"),
      ...makeStarDict("second", "Second"),
    ]);
    expect(packs.map((pack) => pack.name)).toEqual(["First", "Second"]);
  });

  it("imports word-to-definition JSON dictionaries", () => {
    const parsed = parseJsonDictionaryFile({
      name: "compact.json",
      data: encoder.encode(
        JSON.stringify({ name: "Compact", entries: { serendipity: "happy accident" } }),
      ),
    });
    expect(parsed?.entries).toEqual([{ word: "serendipity", definition: "happy accident" }]);
  });

  it("follows MDX link entries to their target definitions", () => {
    expect(
      resolveMdxLinkedEntries([
        { word: "color", definition: "<b>a hue</b>" },
        { word: "colour", definition: "@@@LINK=color" },
        { word: "tone", definition: "@@@LINK=colour" },
      ]),
    ).toEqual([
      { word: "color", definition: "a hue" },
      { word: "colour", definition: "a hue" },
      { word: "tone", definition: "a hue" },
    ]);
  });

  it("streams large MDX dictionaries and resolves links without materializing the source", async () => {
    const data = makeUncompressedMdx();
    const chunks: string[] = [];
    const source = {
      size: data.length,
      read: async (offset: number, length: number) => data.subarray(offset, offset + length),
    };
    const metadata = await streamMdxDictionaryPack({
      name: "stream.mdx",
      source,
      id: "dict-stream",
      importedAt: 1,
      write: (chunk) => chunks.push(chunk),
    });
    const pack = JSON.parse(chunks.join("")) as {
      name: string;
      entries: Array<{ word: string; definition: string }>;
      entryCount: number;
    };

    expect(metadata).toMatchObject({ id: "dict-stream", name: "Stream Test", entryCount: 3 });
    expect(pack.name).toBe("Stream Test");
    expect(pack.entryCount).toBe(3);
    expect(resolveMdxLinkedEntries(pack.entries)).toEqual([
      { word: "alpha", definition: "a hue" },
      { word: "beta", definition: "the second letter" },
      { word: "gamma", definition: "a hue" },
    ]);
  });
});

describe("Word Lens", () => {
  it("normalizes common English inflections", () => {
    expect(getLemmaCandidates("studies")).toContain("study");
    expect(getLemmaCandidates("running")).toContain("run");
    expect(getLemmaCandidates("children")).toContain("child");
  });

  it("selects level-appropriate words and preserves source offsets", () => {
    const glossary = new Map([
      ["serendipity", "happy accident"],
      ["ephemeral", "lasting a very short time"],
    ]);
    const text = "The ephemeral beauty was a serendipity.";
    const tokens = scanWordLensText(text, glossary, "C1");
    expect(tokens.map((token) => token.word)).toEqual(["ephemeral", "serendipity"]);
    expect(text.slice(tokens[0].start, tokens[0].end)).toBe("ephemeral");
    expect(getWordLensMinLength("C1")).toBeGreaterThan(getWordLensMinLength("A1"));
  });

  it("matches Chinese dictionary headwords with longest-first selection", () => {
    const glossary = new Map([
      ["阅读", "看书"],
      ["阅读理解", "理解读物"],
    ]);
    const tokens = scanWordLensText("阅读理解很重要", glossary, "B1");
    expect(tokens[0]?.word).toBe("阅读理解");
  });

  it("allows common two-character Chinese words at beginner levels", () => {
    expect(getWordLensMinCjkLength("A1")).toBe(2);
    expect(getWordLensMinCjkLength("B1")).toBe(3);
    const tokens = scanWordLensText("他被虐待了", new Map([["虐待", "残酷对待"]]), "A1");
    expect(tokens.map((token) => token.word)).toEqual(["虐待"]);
  });

  it("matches English dictionary phrases before individual words", () => {
    const glossary = new Map([["take care of", "look after"]]);
    const text = "Please take care of the garden.";
    const tokens = scanWordLensText(text, glossary, "B1");
    expect(tokens).toHaveLength(1);
    expect(tokens[0]).toMatchObject({ word: "take care of", matchedWord: "take care of" });
  });
});
