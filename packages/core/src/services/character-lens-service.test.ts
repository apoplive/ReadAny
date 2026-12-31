import { describe, expect, it } from "vitest";
import { useCharacterLensStore } from "../stores/character-lens-store";
import {
  characterNameMatchesText,
  detectCharactersWithVectorIndex,
  extractJson,
  findCharacterAppearances,
  findCharacterNameMatch,
  isCharacterAppearanceVerified,
  mergeCharacterDetections,
  responseText,
} from "./character-lens-service";

describe("character lens matching", () => {
  it("uses word boundaries for Latin names but accepts CJK names", () => {
    expect(characterNameMatchesText("Ann", "Ann arrived early.")).toBe(true);
    expect(characterNameMatchesText("Ann", "The manner was quiet.")).toBe(false);
    expect(characterNameMatchesText("林黛玉", "林黛玉走进园中。")).toBe(true);
  });

  it("finds prior chapter appearances through aliases", () => {
    const appearances = findCharacterAppearances(
      { name: "Elizabeth", aliases: ["Lizzy"], identity: "protagonist" },
      [
        { index: 0, title: "Chapter 1", text: "Lizzy met her sister." },
        { index: 1, title: "Chapter 2", text: "Elizabeth wrote a letter." },
        { index: 2, title: "Chapter 3", text: "A stranger appeared." },
      ],
      2,
    );
    expect(appearances.map((item) => item.chapterIndex)).toEqual([0, 1]);
    expect(appearances[0]?.excerpt).toContain("Lizzy met her sister.");
    expect(appearances[1]?.excerpt).toContain("Elizabeth wrote a letter.");
  });

  it("does not treat generic character roles as appearance evidence", () => {
    const appearances = findCharacterAppearances(
      { name: "益田", aliases: ["主任偵探", "偵探", "益田先生"], identity: "侦探" },
      [
        { index: 0, title: "Chapter 1", text: "一个侦探正在阅读文件。" },
        { index: 1, title: "Chapter 2", text: "益田先生打开了门。" },
      ],
      1,
    );
    expect(appearances.map((item) => item.chapterIndex)).toEqual([1]);
    expect(appearances[0]?.excerpt).toContain("益田");
    expect(
      findCharacterNameMatch({ name: "益田", aliases: ["偵探"], identity: "" }, "一个侦探"),
    ).toBeNull();
  });

  it("rejects stale appearance excerpts that contain no character name", () => {
    const profile = {
      name: "益田",
      aliases: ["主任偵探", "偵探", "益田先生"],
      identity: "侦探",
    };
    expect(
      isCharacterAppearanceVerified(profile, {
        excerpt: "玫瑰十字偵探社的偵探榎木津禮二郎，可以看見別人的記憶。",
      }),
    ).toBe(false);
    expect(
      isCharacterAppearanceVerified(profile, {
        excerpt: "名片還在印。對了……益田問。",
      }),
    ).toBe(true);
  });

  it("uses the vector index and ignores matches from unread chapters", async () => {
    const profiles = [
      {
        name: "Ann",
        aliases: [],
        identity: "protagonist",
        appearances: [],
        updatedAt: 0,
      },
    ];
    const unreadOnly = await detectCharactersWithVectorIndex(
      { bookId: "book", sectionIndex: 1, chapterText: "A quiet room.", knownProfiles: profiles },
      async () => [{ chunk: { chapterIndex: 4, content: "Ann appears much later." } }],
    );
    expect(unreadOnly).toEqual([]);

    const currentChapter = await detectCharactersWithVectorIndex(
      {
        bookId: "book",
        sectionIndex: 1,
        chapterText: "Ann opened the door.",
        knownProfiles: profiles,
      },
      async () => [{ chunk: { chapterIndex: 1, content: "Ann opened the door." } }],
    );
    expect(currentChapter?.map((item) => item.name)).toEqual(["Ann"]);
  });

  it("does not match vector evidence through a generic role alias", async () => {
    const profiles = [
      {
        name: "益田",
        aliases: ["主任偵探", "偵探", "益田先生"],
        identity: "侦探",
        appearances: [],
        updatedAt: 0,
      },
    ];
    const detections = await detectCharactersWithVectorIndex(
      {
        bookId: "book",
        sectionIndex: 3,
        chapterText: "屋里只有一名侦探。",
        knownProfiles: profiles,
      },
      async () => [{ chunk: { chapterIndex: 2, content: "另一名侦探正在调查。" } }],
    );
    expect(detections).toEqual([]);
  });

  it("returns null so callers can fall back when vector search is unavailable", async () => {
    const profiles = [
      {
        name: "Ann",
        aliases: [],
        identity: "",
        appearances: [],
        updatedAt: 0,
      },
    ];
    await expect(
      detectCharactersWithVectorIndex(
        { bookId: "book", sectionIndex: 0, chapterText: "Ann.", knownProfiles: profiles },
        async () => {
          throw new Error("not vectorized");
        },
      ),
    ).resolves.toBeNull();
  });

  it("merges known vector characters with new characters from incremental AI analysis", () => {
    const detections = mergeCharacterDetections(
      [{ name: "Ann", aliases: ["Annie"], identity: "protagonist" }],
      [
        { name: "ann", aliases: ["小安"], identity: "" },
        { name: "Ben", aliases: [], identity: "Ann's brother" },
      ],
    );

    expect(detections).toEqual([
      { name: "Ann", aliases: ["Annie", "小安"], identity: "protagonist" },
      { name: "Ben", aliases: [], identity: "Ann's brother" },
    ]);
  });

  it("does not overwrite an earlier identity with spoilers discovered later", () => {
    useCharacterLensStore.setState({ books: {} });
    useCharacterLensStore.getState().upsertCharacters("book", [
      {
        name: "Ann",
        aliases: [],
        identity: "A traveler",
        appearances: [],
      },
    ]);
    useCharacterLensStore.getState().upsertCharacters("book", [
      {
        name: "ann",
        aliases: ["Annie"],
        identity: "The hidden prince",
        appearances: [],
      },
    ]);

    expect(useCharacterLensStore.getState().getBookProfiles("book")[0]).toMatchObject({
      name: "Ann",
      aliases: ["Annie"],
      identity: "A traveler",
    });
  });
});

describe("character lens response parsing", () => {
  it("collects text from LangChain string, block, and reasoning content shapes", () => {
    expect(responseText("plain")).toBe("plain");
    expect(
      responseText([
        { type: "thinking", thinking: "reasoning" },
        { type: "text", text: '{"characters":[]}' },
      ]),
    ).toBe('reasoning\n{"characters":[]}');
    expect(responseText({ text: "nested" })).toBe("nested");
  });

  it("extracts JSON from prose and fenced blocks with trailing commas", () => {
    expect(
      extractJson(
        'Here is the result:\n```json\n{"characters":[{"name":"Ann","aliases":[],"identity":"friend",}]}\n```',
      ),
    ).toEqual({
      characters: [{ name: "Ann", aliases: [], identity: "friend" }],
    });
  });

  it("skips invalid brace snippets and parses a later valid object", () => {
    expect(extractJson('Example {not json}. Final: {"characters":[{"name":"林黛玉"}]}')).toEqual({
      characters: [{ name: "林黛玉" }],
    });
  });

  it("repairs raw control characters inside JSON strings", () => {
    expect(extractJson('{"characters":[{"name":"Ann","identity":"line 1\nline 2"}]}')).toEqual({
      characters: [{ name: "Ann", identity: "line 1\nline 2" }],
    });
  });

  it("throws a useful error when no JSON is present", () => {
    expect(() => extractJson("The model could not identify anyone.")).toThrow(
      "AI 未返回有效的人物 JSON",
    );
  });
});
