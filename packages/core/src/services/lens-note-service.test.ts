import { describe, expect, it } from "vitest";
import {
  buildCharacterLensHighlight,
  buildCharacterLensNoteContent,
  buildWordLensHighlight,
  buildWordLensNoteContent,
  mergeCharacterLensChapterNote,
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

  it("replaces only automatic chapter content and preserves handwritten notes", () => {
    const first = mergeCharacterLensChapterNote(
      "我手写的批注\n\n> 旧内容",
      "**本章出场**\n\n- Ann",
    );
    const second = mergeCharacterLensChapterNote(first, "**本章新增与更正**\n\n- Ann 已离队");

    expect(second).toContain("**本章新增与更正**");
    expect(second).not.toContain("**本章出场**");
    expect(second).toContain("我手写的批注");
    expect(second).toContain("> 旧内容");
  });

  it("clears automatic chapter content without deleting manual content", () => {
    const initial = mergeCharacterLensChapterNote("手写内容", "**本章出场**\n\n- Ann");
    const cleared = mergeCharacterLensChapterNote(initial, "");

    expect(cleared).toBe("手写内容");
  });

  it("preserves text added outside the automatic markers during a rescan", () => {
    const generated = mergeCharacterLensChapterNote(undefined, "- 旧自动内容");
    const edited = `${generated}\n\n补充：这是一条手写笔记`;
    const rescanned = mergeCharacterLensChapterNote(edited, "- 新自动内容");

    expect(rescanned).toContain("- 新自动内容");
    expect(rescanned).not.toContain("- 旧自动内容");
    expect(rescanned).toContain("补充：这是一条手写笔记");
  });
});
