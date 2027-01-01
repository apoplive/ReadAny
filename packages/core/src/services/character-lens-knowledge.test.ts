import { describe, expect, it } from "vitest";
import type {
  CharacterAnalysisBatch,
  CharacterAnchor,
  CharacterClaim,
  CharacterLensKnowledge,
  CharacterMention,
  CharacterPersona,
  CharacterResolution,
} from "../types/character-lens";
import {
  buildCharacterLensChapterDigest,
  buildVisibleCharacterLensProfiles,
  createCharacterLensKnowledge,
  getCharacterLensCardDetails,
  getCharacterLensCardSummary,
  getVisibleCharacterLensView,
  replaceCharacterAnalysisRange,
  validateCharacterAnalysisBatch,
} from "./character-lens-knowledge";

const BOOK_ID = "book";
const BOOK_VERSION = "hash-v1";

function anchor(
  sectionIndex: number,
  blockIndex: number,
  startOffset: number,
  endOffset: number,
  excerpt: string,
): CharacterAnchor {
  return {
    bookVersion: BOOK_VERSION,
    sectionIndex,
    blockIndex,
    startOffset,
    endOffset,
    excerpt,
  };
}

function persona(id: string, displayName: string, firstAnchor: CharacterAnchor): CharacterPersona {
  return {
    id,
    displayName,
    firstEvidence: { quote: displayName, anchor: firstAnchor },
    createdAt: 1,
    updatedAt: 1,
    origin: "auto",
  };
}

function mention(
  id: string,
  text: string,
  mentionAnchor: CharacterAnchor,
  resolutionId: string,
): CharacterMention {
  return {
    id,
    text,
    anchor: mentionAnchor,
    resolutionId,
    updatedAt: 1,
    origin: "auto",
  };
}

function resolution(
  id: string,
  mentionId: string,
  status: CharacterResolution["status"],
  unlockedAt: CharacterResolution["unlockedAt"],
  personaId?: string,
  candidates: CharacterResolution["candidates"] = [],
): CharacterResolution {
  return {
    id,
    mentionId,
    status,
    personaId,
    candidates,
    basis: "context",
    unlockedAt,
    updatedAt: 1,
    origin: "auto",
  };
}

function addRecords(
  knowledge: CharacterLensKnowledge,
  records: {
    personas?: CharacterPersona[];
    mentions?: CharacterMention[];
    resolutions?: CharacterResolution[];
    claims?: CharacterClaim[];
  },
): CharacterLensKnowledge {
  return {
    ...knowledge,
    personas: {
      ...knowledge.personas,
      ...Object.fromEntries((records.personas ?? []).map((item) => [item.id, item])),
    },
    mentions: {
      ...knowledge.mentions,
      ...Object.fromEntries((records.mentions ?? []).map((item) => [item.id, item])),
    },
    resolutions: {
      ...knowledge.resolutions,
      ...Object.fromEntries((records.resolutions ?? []).map((item) => [item.id, item])),
    },
    claims: {
      ...knowledge.claims,
      ...Object.fromEntries((records.claims ?? []).map((item) => [item.id, item])),
    },
  };
}

function emptyBatch(id: string): CharacterAnalysisBatch {
  return {
    id,
    bookId: BOOK_ID,
    bookVersion: BOOK_VERSION,
    range: { sectionIndex: 0 },
    configVersion: "v2",
    personas: [],
    mentions: [],
    resolutions: [],
    claims: [],
    scenes: [],
    events: [],
    createdAt: 10,
  };
}

describe("character lens knowledge model", () => {
  it("keeps identical names as separate mentions and does not pollute personas from unresolved mentions", () => {
    const first = anchor(0, 0, 0, 5, "奥雷里亚诺");
    const second = anchor(0, 1, 0, 5, "奥雷里亚诺");
    const third = anchor(0, 2, 0, 5, "奥雷里亚诺");
    const knowledge = addRecords(createCharacterLensKnowledge(BOOK_ID, BOOK_VERSION), {
      personas: [
        persona("persona-a", "奥雷里亚诺", first),
        persona("persona-b", "奥雷里亚诺", second),
      ],
      mentions: [
        mention("mention-a", "奥雷里亚诺", first, "resolution-a"),
        mention("mention-b", "奥雷里亚诺", second, "resolution-b"),
        mention("mention-c", "奥雷里亚诺", third, "resolution-c"),
      ],
      resolutions: [
        resolution("resolution-a", "mention-a", "confirmed", first, "persona-a", [
          { personaId: "persona-a", unlockedAt: first },
        ]),
        resolution("resolution-b", "mention-b", "confirmed", second, "persona-b", [
          { personaId: "persona-b", unlockedAt: second },
        ]),
        resolution("resolution-c", "mention-c", "unknown", third),
      ],
    });

    const view = getVisibleCharacterLensView(knowledge, {
      bookVersion: BOOK_VERSION,
      sectionIndex: 0,
      blockIndex: 2,
    });

    expect(view.mentions.map((item) => item.resolution.status)).toEqual([
      "confirmed",
      "confirmed",
      "unknown",
    ]);
    expect(view.mentions.map((item) => item.resolution.personaId)).toEqual([
      "persona-a",
      "persona-b",
      undefined,
    ]);

    const profiles = buildVisibleCharacterLensProfiles(knowledge, {
      bookVersion: BOOK_VERSION,
      sectionIndex: 0,
      blockIndex: 2,
    });
    expect(profiles.map((profile) => profile.personaId)).toEqual(["persona-a", "persona-b"]);
    expect(profiles.every((profile) => profile.appearances.length === 1)).toBe(true);
  });

  it("falls back to the first appearance quote when a persona has no identity claim", () => {
    const first = anchor(0, 0, 0, 3, "Ann arrived at the station.");
    const knowledge = addRecords(createCharacterLensKnowledge(BOOK_ID, BOOK_VERSION), {
      personas: [persona("persona-a", "Ann", first)],
      mentions: [mention("mention-a", "Ann", first, "resolution-a")],
      resolutions: [resolution("resolution-a", "mention-a", "confirmed", first, "persona-a")],
    });

    const profiles = buildVisibleCharacterLensProfiles(knowledge, {
      bookVersion: BOOK_VERSION,
      sectionIndex: 0,
      blockIndex: 0,
    });

    expect(profiles[0]?.identity).toContain("首次出场");
    expect(profiles[0]?.identity).toContain("Ann arrived at the station.");
  });

  it("does not leak future analyses after reading only chapter 1", () => {
    const first = anchor(0, 0, 0, 3, "Ann");
    const future = anchor(4, 0, 0, 3, "Ben");
    const early = addRecords(createCharacterLensKnowledge(BOOK_ID, BOOK_VERSION), {
      personas: [persona("persona-a", "Ann", first)],
      mentions: [mention("mention-a", "Ann", first, "resolution-a")],
      resolutions: [resolution("resolution-a", "mention-a", "confirmed", first, "persona-a")],
    });
    const full = addRecords(early, {
      personas: [persona("persona-b", "Ben", future)],
      mentions: [mention("mention-b", "Ben", future, "resolution-b")],
      resolutions: [resolution("resolution-b", "mention-b", "confirmed", future, "persona-b")],
    });
    const position = {
      bookVersion: BOOK_VERSION,
      sectionIndex: 0,
      blockIndex: 0,
    };

    expect(getVisibleCharacterLensView(full, position)).toEqual(
      getVisibleCharacterLensView(early, position),
    );
  });

  it("filters within the current chapter by the current text offset", () => {
    const early = anchor(0, 0, 0, 3, "Ann");
    const reveal = anchor(0, 2, 100, 117, "Ann is the killer");
    const knowledge = addRecords(createCharacterLensKnowledge(BOOK_ID, BOOK_VERSION), {
      personas: [persona("persona-a", "Ann", early)],
      mentions: [mention("mention-a", "Ann", early, "resolution-a")],
      resolutions: [resolution("resolution-a", "mention-a", "confirmed", early, "persona-a")],
      claims: [
        {
          id: "claim-reveal",
          subjectPersonaId: "persona-a",
          kind: "identity",
          text: "Ann is the killer",
          sourceType: "narrator",
          evidence: { quote: "Ann is the killer", anchor: reveal },
          unlockedAt: { sectionIndex: 0, blockIndex: 2, startOffset: 100 },
          updatedAt: 1,
        },
      ],
    });

    const beforeReveal = getVisibleCharacterLensView(knowledge, {
      bookVersion: BOOK_VERSION,
      sectionIndex: 0,
      textOffset: 50,
      chapterCompleted: false,
    });
    const afterReveal = getVisibleCharacterLensView(knowledge, {
      bookVersion: BOOK_VERSION,
      sectionIndex: 0,
      textOffset: 110,
      chapterCompleted: false,
    });

    expect(beforeReveal.claims).toEqual([]);
    expect(afterReveal.claims.map((claim) => claim.id)).toEqual(["claim-reveal"]);
  });

  it("keeps two undercover identities separate until the reveal claim is unlocked", () => {
    const identityA = anchor(1, 0, 0, 3, "Ann");
    const identityB = anchor(2, 0, 0, 4, "Lily");
    const revealAnchor = anchor(5, 0, 0, 20, "Lily is Ann");
    const revealClaim: CharacterClaim = {
      id: "claim-identity",
      subjectPersonaId: "persona-b",
      objectPersonaId: "persona-a",
      kind: "identity",
      text: "Lily is Ann in disguise",
      sourceType: "narrator",
      evidence: { quote: "Lily is Ann", anchor: revealAnchor },
      unlockedAt: { sectionIndex: 5, blockIndex: 0 },
      updatedAt: 2,
      origin: "auto",
    };
    const knowledge = addRecords(createCharacterLensKnowledge(BOOK_ID, BOOK_VERSION), {
      personas: [persona("persona-a", "Ann", identityA), persona("persona-b", "Lily", identityB)],
      mentions: [
        mention("mention-a", "Ann", identityA, "resolution-a"),
        mention("mention-b", "Lily", identityB, "resolution-b"),
      ],
      resolutions: [
        resolution("resolution-a", "mention-a", "confirmed", identityA, "persona-a"),
        resolution("resolution-b", "mention-b", "confirmed", identityB, "persona-b"),
      ],
      claims: [revealClaim],
    });

    expect(
      getVisibleCharacterLensView(knowledge, {
        bookVersion: BOOK_VERSION,
        sectionIndex: 4,
        blockIndex: 0,
      }).identityLinks,
    ).toEqual([]);
    expect(
      getVisibleCharacterLensView(knowledge, {
        bookVersion: BOOK_VERSION,
        sectionIndex: 5,
        blockIndex: 0,
      }).identityLinks,
    ).toEqual([
      {
        claimId: "claim-identity",
        personaIds: ["persona-b", "persona-a"],
        text: "Lily is Ann in disguise",
        sourceType: "narrator",
      },
    ]);
  });

  it("keeps conflicting testimony and separates story time from unlock time", () => {
    const early = anchor(1, 0, 0, 20, "He never went there");
    const later = anchor(6, 0, 0, 24, "I saw him there that night");
    const claims: CharacterClaim[] = [
      {
        id: "claim-testimony",
        subjectPersonaId: "persona-a",
        kind: "testimony",
        text: "He never went there",
        sourceType: "character",
        sourcePersonaId: "persona-b",
        evidence: { quote: "He never went there", anchor: early },
        unlockedAt: { sectionIndex: 1, blockIndex: 0 },
        storyTime: { label: "long before the investigation", uncertain: true },
        updatedAt: 1,
      },
      {
        id: "claim-correction",
        subjectPersonaId: "persona-a",
        kind: "correction",
        text: "I saw him there that night",
        sourceType: "character",
        sourcePersonaId: "persona-b",
        evidence: { quote: "I saw him there", anchor: later },
        unlockedAt: { sectionIndex: 6, blockIndex: 0 },
        storyTime: { label: "the night of the incident", order: 1 },
        updatedAt: 2,
      },
    ];
    const knowledge = addRecords(createCharacterLensKnowledge(BOOK_ID, BOOK_VERSION), {
      personas: [
        persona("persona-a", "Ann", anchor(0, 0, 0, 3, "Ann")),
        persona("persona-b", "Ben", anchor(0, 1, 0, 3, "Ben")),
      ],
      claims,
    });

    expect(
      getVisibleCharacterLensView(knowledge, {
        bookVersion: BOOK_VERSION,
        sectionIndex: 5,
        blockIndex: 0,
      }).claims.map((claim) => claim.id),
    ).toEqual(["claim-testimony"]);
    expect(
      getVisibleCharacterLensView(knowledge, {
        bookVersion: BOOK_VERSION,
        sectionIndex: 6,
        blockIndex: 0,
      }).claims.map((claim) => claim.id),
    ).toEqual(["claim-testimony", "claim-correction"]);
  });

  it("validates evidence ranges and drops hallucinated source references", () => {
    const validAnchor = anchor(0, 0, 4, 7, "Ann");
    const batch: CharacterAnalysisBatch = {
      ...emptyBatch("batch-1"),
      personas: [persona("persona-a", "Ann", validAnchor)],
      mentions: [
        mention("mention-a", "Ann", validAnchor, "resolution-a"),
        mention("mention-bad", "Bob", anchor(0, 0, 0, 3, "Bob"), "resolution-bad"),
      ],
      resolutions: [
        resolution("resolution-a", "mention-a", "confirmed", validAnchor, "persona-a"),
        resolution("resolution-bad", "mention-bad", "confirmed", validAnchor, "persona-a"),
      ],
    };

    const result = validateCharacterAnalysisBatch(batch, [
      { sectionIndex: 0, text: "The Ann arrived." },
    ]);

    expect(result.batch.mentions.map((item) => item.id)).toEqual(["mention-a"]);
    expect(result.batch.resolutions.map((item) => item.id)).toEqual(["resolution-a"]);
    expect(result.issues.some((issue) => issue.includes("mention-bad"))).toBe(true);
  });

  it("replaces only automatic results in the rescanned range and preserves manual records", () => {
    const sectionZero = anchor(0, 0, 0, 3, "Ann");
    const sectionOne = anchor(1, 0, 0, 3, "Ben");
    const knowledge = addRecords(createCharacterLensKnowledge(BOOK_ID, BOOK_VERSION), {
      mentions: [
        mention("old-auto", "Ann", sectionZero, "old-resolution"),
        {
          ...mention("manual-annotation", "Ann", sectionZero, "manual-resolution"),
          origin: "manual",
        },
        mention("other-chapter", "Ben", sectionOne, "other-resolution"),
      ],
    });
    const batch: CharacterAnalysisBatch = {
      ...emptyBatch("batch-2"),
      mentions: [mention("new-auto", "Ann", sectionZero, "new-resolution")],
      resolutions: [resolution("new-resolution", "new-auto", "unknown", sectionZero)],
    };

    const replaced = replaceCharacterAnalysisRange(knowledge, batch);

    expect(Object.keys(replaced.mentions).sort()).toEqual([
      "manual-annotation",
      "new-auto",
      "other-chapter",
    ]);
    expect(replaced.mentions["new-auto"]?.autoRunId).toBe("batch-2");
    expect(replaced.mentions["manual-annotation"]?.origin).toBe("manual");
  });

  it("keeps a later-chapter resolution when an early mention is rescanned", () => {
    const early = anchor(0, 0, 0, 3, "Ann");
    const later = anchor(2, 0, 0, 3, "Ann");
    const knowledge = addRecords(createCharacterLensKnowledge(BOOK_ID, BOOK_VERSION), {
      personas: [persona("persona-a", "Ann", early)],
      mentions: [
        mention("mention-a", "Ann", early, "resolution-late"),
        mention("mention-future", "Ann", later, "resolution-future"),
      ],
      resolutions: [
        resolution("resolution-late", "mention-a", "confirmed", later, "persona-a"),
        resolution("resolution-future", "mention-future", "confirmed", later, "persona-a"),
      ],
    });
    const batch: CharacterAnalysisBatch = {
      ...emptyBatch("batch-rescan"),
      mentions: [mention("mention-a", "Ann", early, "resolution-new")],
      resolutions: [resolution("resolution-new", "mention-a", "unknown", early)],
    };

    const replaced = replaceCharacterAnalysisRange(knowledge, batch);

    expect(replaced.resolutions["resolution-late"]).toBeDefined();
    expect(replaced.resolutions["resolution-future"]).toBeDefined();
    expect(replaced.mentions["mention-a"]?.resolutionId).toBe("resolution-new");
  });

  it("does not overwrite a persona first appearance from a later chapter", () => {
    const original = anchor(0, 0, 0, 3, "Ann");
    const later = anchor(4, 0, 0, 3, "Ann");
    const knowledge = addRecords(createCharacterLensKnowledge(BOOK_ID, BOOK_VERSION), {
      personas: [persona("persona-a", "Ann", original)],
    });
    const batch: CharacterAnalysisBatch = {
      ...emptyBatch("batch-later"),
      range: { sectionIndex: 4 },
      personas: [persona("persona-a", "Ann", later)],
    };

    const replaced = replaceCharacterAnalysisRange(knowledge, batch);

    expect(replaced.personas["persona-a"]?.firstEvidence.anchor).toEqual(original);
  });

  it("builds chapter notes from that chapter only and links corrections back to old evidence", () => {
    const first = anchor(0, 0, 0, 3, "Ann");
    const oldEvidence = anchor(0, 0, 0, 20, "Ann was a guard");
    const correctionEvidence = anchor(2, 0, 0, 24, "Ann had left the guard");
    const knowledge = addRecords(createCharacterLensKnowledge(BOOK_ID, BOOK_VERSION), {
      personas: [persona("persona-a", "Ann", first)],
      mentions: [mention("mention-a", "Ann", first, "resolution-a")],
      resolutions: [resolution("resolution-a", "mention-a", "confirmed", first, "persona-a")],
      claims: [
        {
          id: "claim-guard",
          subjectPersonaId: "persona-a",
          kind: "identity",
          text: "Ann was a guard",
          sourceType: "narrator",
          evidence: { quote: "Ann was a guard", anchor: oldEvidence },
          unlockedAt: { sectionIndex: 0, blockIndex: 0 },
          updatedAt: 1,
        },
        {
          id: "claim-left",
          subjectPersonaId: "persona-a",
          kind: "correction",
          text: "Ann had left the guard",
          sourceType: "narrator",
          evidence: { quote: "Ann had left the guard", anchor: correctionEvidence },
          unlockedAt: { sectionIndex: 2, blockIndex: 0 },
          updatedAt: 2,
        },
      ],
    });
    const earlyPosition = {
      bookVersion: BOOK_VERSION,
      sectionIndex: 0,
      blockIndex: 0,
      chapterCompleted: true,
    };
    const earlyDigest = buildCharacterLensChapterDigest(knowledge, earlyPosition, 0, "第一章");
    const fullPosition = {
      bookVersion: BOOK_VERSION,
      sectionIndex: 2,
      blockIndex: 0,
      chapterCompleted: true,
    };
    const correctionDigest = buildCharacterLensChapterDigest(knowledge, fullPosition, 2, "第三章");
    const rescannedEarlyDigest = buildCharacterLensChapterDigest(
      knowledge,
      fullPosition,
      0,
      "第一章",
    );

    expect(earlyDigest.markdown).toContain("Ann was a guard");
    expect(earlyDigest.markdown).not.toContain("Ann had left the guard");
    expect(correctionDigest.markdown).toContain("Ann had left the guard");
    expect(correctionDigest.markdown).toContain("readany://section/0");
    expect(correctionDigest.markdown).not.toContain("Ann was a guard");
    expect(rescannedEarlyDigest.markdown).toBe(earlyDigest.markdown);
  });

  it("keeps the scene summary short when a persona has many unlocked clues", () => {
    const current = anchor(5, 2, 0, 3, "Ann");
    const claims: CharacterClaim[] = Array.from({ length: 40 }, (_, index) => ({
      id: `claim-${index}`,
      subjectPersonaId: "persona-a",
      kind: index % 2 ? "relation" : "testimony",
      text: `Ann clue ${index}`,
      sourceType: "narrator",
      evidence: {
        quote: `Ann clue ${index}`,
        anchor: anchor(index < 35 ? 0 : 5, index < 35 ? index : 2, 0, 12, `Ann clue ${index}`),
      },
      unlockedAt: { sectionIndex: index < 35 ? 0 : 5, blockIndex: index < 35 ? index : 2 },
      updatedAt: index,
    }));
    claims.push({
      id: "future-identity",
      subjectPersonaId: "persona-a",
      kind: "identity",
      text: "Ann is the assassin",
      sourceType: "narrator",
      evidence: {
        quote: "Ann is the assassin",
        anchor: anchor(6, 0, 0, 19, "Ann is the assassin"),
      },
      unlockedAt: { sectionIndex: 6, blockIndex: 0 },
      updatedAt: 100,
    });
    const knowledge = addRecords(createCharacterLensKnowledge(BOOK_ID, BOOK_VERSION), {
      personas: [persona("persona-a", "Ann", current)],
      mentions: [mention("mention-a", "Ann", current, "resolution-a")],
      resolutions: [resolution("resolution-a", "mention-a", "confirmed", current, "persona-a")],
      claims,
    });

    const summary = getCharacterLensCardSummary(
      knowledge,
      { bookVersion: BOOK_VERSION, sectionIndex: 5, blockIndex: 2, chapterCompleted: true },
      { mentionId: "mention-a" },
    );

    expect(summary?.oldClues.length).toBeLessThanOrEqual(2);
    expect(JSON.stringify(summary)).not.toContain("assassin");
    expect(summary?.candidates.length).toBeLessThanOrEqual(3);
    const details = getCharacterLensCardDetails(
      knowledge,
      { bookVersion: BOOK_VERSION, sectionIndex: 5, blockIndex: 2, chapterCompleted: true },
      { mentionId: "mention-a" },
    );
    expect(details?.relationClues.length).toBeGreaterThan(0);
    expect(JSON.stringify(details)).not.toContain("assassin");
  });
});
