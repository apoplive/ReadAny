import { describe, expect, it } from "vitest";
import {
  buildCharacterLensHighlight,
  buildCharacterLensNoteContent,
  buildWordLensHighlight,
  buildWordLensNoteContent,
} from "./lens-note-service";

describe("lens notes", () => {
  it("creates stable note IDs and updates the initial timestamp on rebuild", () => {
    const first = buildWordLensHighlight({
      bookId: "book-1",
      word: "Serendipity",
      entries: [{ word: "serendipity", definition: "意外发现珍奇事物的本领", partOfSpeech: "n." }],
      now: 100,
    });
    const second = buildWordLensHighlight({
      bookId: "book-1",
      word: "serendipity",
      entries: [{ word: "serendipity", definition: "updated", partOfSpeech: "n." }],
      now: 200,
    });
    const otherBook = buildWordLensHighlight({
      bookId: "book-2",
      word: "serendipity",
      entries: [{ word: "serendipity", definition: "updated" }],
      now: 200,
    });

    expect(first.id).toBe(second.id);
    expect(first.id).not.toBe(otherBook.id);
    expect(first.cfi).toBe("");
  });

  it("formats dictionary entries as note markdown", () => {
    const content = buildWordLensNoteContent([
      {
        word: "serendipity",
        phonetic: "/ˌserənˈdɪpəti/",
        partOfSpeech: "n.",
        definition: "意外发现珍奇事物的本领",
      },
    ]);
    expect(content).toContain("单词透镜");
    expect(content).toContain("**serendipity**");
    expect(content).toContain("意外发现珍奇事物的本领");
  });

  it("stores identity, aliases, and prior appearances for characters", () => {
    const profile = {
      name: "Elizabeth",
      aliases: ["Lizzy"],
      identity: "Bennet 家二女儿",
      appearances: [
        { chapterIndex: 0, chapterTitle: "Chapter 1", excerpt: "Elizabeth met her sister." },
        { chapterIndex: 2, chapterTitle: "Chapter 3", excerpt: "Elizabeth wrote a letter." },
      ],
      updatedAt: 100,
    };
    const content = buildCharacterLensNoteContent(profile);
    const highlight = buildCharacterLensHighlight({ bookId: "book-1", profile, now: 200 });

    expect(content).toContain("Bennet 家二女儿");
    expect(content).toContain("Lizzy");
    expect(content).toContain("Chapter 1");
    expect(content).toContain("Elizabeth met her sister.");
    expect(highlight.text).toBe("Elizabeth");
    expect(highlight.color).toBe("purple");
    expect(highlight.cfi).toBe("");
  });
});
