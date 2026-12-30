import { describe, expect, it } from "vitest";
import {
  characterNameMatchesText,
  extractJson,
  findCharacterAppearances,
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
