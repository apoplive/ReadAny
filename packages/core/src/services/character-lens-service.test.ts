import { describe, expect, it } from "vitest";
import { characterNameMatchesText, findCharacterAppearances } from "./character-lens-service";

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
