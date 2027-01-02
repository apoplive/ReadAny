import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AIConfig } from "../types/chat";

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));

vi.mock("../ai/llm-provider", () => ({
  createChatModel: vi.fn(async () => ({ invoke: invokeMock })),
}));

import { createCharacterLensKnowledge } from "./character-lens-knowledge";
import {
  analyzeCharacterKnowledgeWithAI,
  splitCharacterKnowledgeChunks,
} from "./character-lens-knowledge-ai";

beforeEach(() => {
  invokeMock.mockReset();
  invokeMock.mockResolvedValue({
    content: JSON.stringify({
      scenes: [],
      personas: [],
      mentions: [],
      resolutions: [],
      claims: [],
      events: [],
    }),
  });
});

describe("splitCharacterKnowledgeChunks", () => {
  it("keeps a short chapter in one chunk", () => {
    const text = "A short chapter.";
    expect(splitCharacterKnowledgeChunks(text)).toEqual([
      { text, startOffset: 0, endOffset: text.length },
    ]);
  });

  it("splits at natural boundaries and preserves exact source offsets", () => {
    const paragraph = `${"甲".repeat(240)}。\n\n`;
    const text = paragraph.repeat(6);
    const chunks = splitCharacterKnowledgeChunks(text, 1_000);

    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.map((chunk) => chunk.text).join("")).toBe(text);
    for (const chunk of chunks) {
      expect(chunk.text.length).toBeLessThanOrEqual(1_000);
      expect(text.slice(chunk.startOffset, chunk.endOffset)).toBe(chunk.text);
    }
  });

  it("chunks the chapter and caps accumulated history", async () => {
    const bookVersion = "version-1";
    const knowledge = createCharacterLensKnowledge("book", bookVersion);
    for (let index = 0; index < 120; index++) {
      const id = `persona-${index}`;
      const name = `Person${index}`;
      knowledge.personas[id] = {
        id,
        displayName: name,
        firstEvidence: {
          quote: name,
          anchor: {
            bookVersion,
            sectionIndex: 0,
            blockIndex: 0,
            startOffset: index,
            endOffset: index + name.length,
            excerpt: name,
          },
        },
        createdAt: 1,
        updatedAt: 1,
        origin: "auto",
      };
    }
    for (let index = 0; index < 240; index++) {
      const id = `claim-${index}`;
      knowledge.claims[id] = {
        id,
        subjectPersonaId: `persona-${index % 120}`,
        kind: "identity",
        text: `Historical clue ${index}`,
        sourceType: "narrator",
        evidence: {
          quote: `Historical clue ${index}`,
          anchor: {
            bookVersion,
            sectionIndex: 0,
            blockIndex: 0,
            startOffset: index,
            endOffset: index + 10,
            excerpt: `Historical clue ${index}`,
          },
        },
        unlockedAt: { sectionIndex: 0, blockIndex: 0, startOffset: index },
        updatedAt: 1,
        origin: "auto",
      };
    }

    const chapterText = Array.from({ length: 3_000 }, () => "章节正文内容。").join("");
    await analyzeCharacterKnowledgeWithAI({
      aiConfig: {} as unknown as AIConfig,
      bookId: "book",
      bookVersion,
      sectionIndex: 1,
      chapterTitle: "Chapter",
      chapterText,
      knownKnowledge: knowledge,
    });

    expect(invokeMock.mock.calls.length).toBeGreaterThan(1);
    const firstPayload = JSON.parse(invokeMock.mock.calls[0][0][1].content as string);
    expect(firstPayload.chapterText.length).toBeLessThanOrEqual(16_000);
    expect(firstPayload.knownPersonas.length).toBeLessThanOrEqual(60);
    expect(firstPayload.knownClaims.length).toBeLessThanOrEqual(100);
  });
});

describe("character response compatibility", () => {
  it("accepts a top-level persona array and synthesizes a trackable mention", async () => {
    invokeMock.mockResolvedValue({
      content: JSON.stringify([{ name: "伊凡", identity: "庶务官" }]),
    });

    const batch = await analyzeCharacterKnowledgeWithAI({
      aiConfig: {} as unknown as AIConfig,
      bookId: "book",
      bookVersion: "version-1",
      sectionIndex: 0,
      chapterTitle: "小职员之死",
      chapterText: "庶务官伊凡坐在剧院里。",
    });

    expect(batch.personas).toHaveLength(1);
    expect(batch.mentions).toHaveLength(1);
    expect(batch.mentions[0]).toMatchObject({ text: "伊凡" });
    expect(batch.resolutions[0]).toMatchObject({
      mentionId: batch.mentions[0].id,
      personaId: batch.personas[0].id,
      status: "confirmed",
    });
  });

  it("accepts the alternate characters response key", async () => {
    invokeMock.mockResolvedValue({
      content: JSON.stringify({ characters: [{ name: "切尔维亚科夫", identity: "小职员" }] }),
    });

    const batch = await analyzeCharacterKnowledgeWithAI({
      aiConfig: {} as unknown as AIConfig,
      bookId: "book",
      bookVersion: "version-1",
      sectionIndex: 0,
      chapterTitle: "小职员之死",
      chapterText: "切尔维亚科夫打了个喷嚏。",
    });

    expect(batch.personas[0]?.displayName).toBe("切尔维亚科夫");
    expect(batch.mentions[0]?.text).toBe("切尔维亚科夫");
  });

  it("turns a compatibility persona identity field into an identity claim", async () => {
    invokeMock.mockResolvedValue({
      content: JSON.stringify([{ name: "伊凡", identity: "庶务官" }]),
    });

    const batch = await analyzeCharacterKnowledgeWithAI({
      aiConfig: {} as unknown as AIConfig,
      bookId: "book",
      bookVersion: "version-1",
      sectionIndex: 4,
      chapterTitle: "小职员之死",
      chapterText: "庶务官伊凡坐在剧院里。",
    });

    expect(batch.claims).toContainEqual(
      expect.objectContaining({
        subjectPersonaId: batch.personas[0]?.id,
        kind: "identity",
        text: "庶务官",
        sourceType: "narrator",
      }),
    );
  });

  it("expands repeated unambiguous names across the whole chapter", async () => {
    invokeMock.mockResolvedValue({
      content: JSON.stringify({
        scenes: [],
        personas: [
          {
            id: "p1",
            displayName: "奥林·因坎旦萨",
            firstQuote: "奥林·因坎旦萨走进来",
          },
        ],
        mentions: [{ id: "m1", text: "奥林·因坎旦萨", occurrence: 0 }],
        resolutions: [
          {
            mentionId: "m1",
            status: "confirmed",
            personaId: "p1",
            basis: "完整姓名",
          },
        ],
        claims: [],
        events: [],
      }),
    });

    const chapterText = "奥林·因坎旦萨走进来。奥林看着他。奥林·因坎旦萨又走了。";
    const batch = await analyzeCharacterKnowledgeWithAI({
      aiConfig: {} as unknown as AIConfig,
      bookId: "book",
      bookVersion: "version-1",
      sectionIndex: 0,
      chapterTitle: "Chapter",
      chapterText,
    });

    expect(batch.mentions.map((mention) => mention.text)).toEqual([
      "奥林·因坎旦萨",
      "奥林·因坎旦萨",
      "奥林",
    ]);
    expect(new Set(batch.mentions.map((mention) => mention.anchor.startOffset)).size).toBe(3);
    expect(batch.resolutions.every((resolution) => resolution.status === "confirmed")).toBe(true);
  });

  it("adds direct mentions for returned personas omitted from the model mention list", async () => {
    invokeMock.mockResolvedValue({
      content: JSON.stringify({
        scenes: [],
        personas: [
          { id: "p1", displayName: "甲", firstQuote: "甲走进来" },
          { id: "p2", displayName: "乙", firstQuote: "乙坐下" },
          { id: "p3", displayName: "丙", firstQuote: "丙离开" },
        ],
        mentions: [{ id: "m1", text: "甲", occurrence: 0 }],
        resolutions: [
          {
            mentionId: "m1",
            status: "confirmed",
            personaId: "p1",
            basis: "姓名",
          },
        ],
        claims: [],
        events: [],
      }),
    });

    const batch = await analyzeCharacterKnowledgeWithAI({
      aiConfig: {} as unknown as AIConfig,
      bookId: "book",
      bookVersion: "version-1",
      sectionIndex: 0,
      chapterTitle: "Chapter",
      chapterText: "甲走进来。乙坐下。丙离开。甲又回来了。",
    });

    for (const persona of batch.personas) {
      const resolved = batch.resolutions.find(
        (resolution) =>
          resolution.personaId === persona.id && resolution.status === "confirmed",
      );
      expect(resolved).toBeDefined();
    }
    expect(batch.mentions.map((mention) => mention.text)).toEqual(
      expect.arrayContaining(["甲", "乙", "丙"]),
    );
    expect(batch.mentions.filter((mention) => mention.text === "甲")).toHaveLength(2);
  });

  it("keeps source casing when expanding repeated Latin names", async () => {
    invokeMock.mockResolvedValue({
      content: JSON.stringify({
        scenes: [],
        personas: [
          {
            id: "p1",
            displayName: "Elizabeth",
            firstQuote: "Elizabeth arrived",
          },
        ],
        mentions: [{ id: "m1", text: "Elizabeth", occurrence: 0 }],
        resolutions: [
          {
            mentionId: "m1",
            status: "confirmed",
            personaId: "p1",
            basis: "Full name",
          },
        ],
        claims: [],
        events: [],
      }),
    });

    const chapterText = "Elizabeth arrived. Then ELIZABETH left. Later Elizabeth returned.";
    const batch = await analyzeCharacterKnowledgeWithAI({
      aiConfig: {} as unknown as AIConfig,
      bookId: "book",
      bookVersion: "version-1",
      sectionIndex: 0,
      chapterTitle: "Chapter",
      chapterText,
    });

    expect(batch.mentions.map((mention) => mention.text)).toEqual([
      "Elizabeth",
      "ELIZABETH",
      "Elizabeth",
    ]);
    for (const mention of batch.mentions) {
      expect(chapterText.slice(mention.anchor.startOffset, mention.anchor.endOffset)).toBe(
        mention.text,
      );
    }
  });

  it("normalizes Chinese and descriptive claim kinds and infers relation claims", async () => {
    invokeMock.mockResolvedValue({
      content: JSON.stringify({
        scenes: [],
        personas: [
          { id: "ao", displayName: "奥林", firstQuote: "奥林走进房间" },
          { id: "hal", displayName: "哈尔", firstQuote: "哈尔抬起头" },
        ],
        mentions: [
          { id: "m1", text: "奥林", occurrence: 0 },
          { id: "m2", text: "哈尔", occurrence: 0 },
        ],
        resolutions: [
          { mentionId: "m1", status: "confirmed", personaId: "ao", basis: "姓名" },
          { mentionId: "m2", status: "confirmed", personaId: "hal", basis: "姓名" },
        ],
        claims: [
          {
            subjectPersonaId: "ao",
            objectPersonaId: "hal",
            kind: "关系",
            text: "奥林是哈尔的哥哥",
            sourceType: "narrator",
            quote: "奥林是哈尔的哥哥",
          },
          {
            subjectPersonaId: "ao",
            kind: "身份",
            text: "奥林是红雀队弃踢手",
            sourceType: "叙述者",
            quote: "奥林是红雀队弃踢手",
          },
          {
            subjectPersonaId: "ao",
            kind: "other",
            text: "据称奥林每天早晨都会打电话",
            sourceType: "narrator",
            quote: "据称奥林每天早晨都会打电话",
          },
        ],
        events: [],
      }),
    });

    const batch = await analyzeCharacterKnowledgeWithAI({
      aiConfig: {} as unknown as AIConfig,
      bookId: "book",
      bookVersion: "version-1",
      sectionIndex: 0,
      chapterTitle: "Chapter",
      chapterText: "奥林走进房间，哈尔抬起头。奥林是哈尔的哥哥，奥林是红雀队弃踢手，据称奥林每天早晨都会打电话。",
    });

    expect(batch.claims.map((claim) => claim.kind)).toEqual([
      "relation",
      "identity",
      "testimony",
    ]);
  });
});
