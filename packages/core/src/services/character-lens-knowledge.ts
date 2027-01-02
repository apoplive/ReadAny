import type {
  CharacterAnalysisBatch,
  CharacterAnchor,
  CharacterClaim,
  CharacterClaimSource,
  CharacterEvidence,
  CharacterLensCardClue,
  CharacterLensCardDetails,
  CharacterLensCardSummary,
  CharacterLensChapterDigest,
  CharacterLensKnowledge,
  CharacterLensProfile,
  CharacterLensVisibleCandidate,
  CharacterLensVisibleMention,
  CharacterLensVisibleView,
  CharacterMention,
  CharacterPersona,
  CharacterReadingPosition,
  CharacterUnlockPoint,
} from "../types/character-lens";

export interface CharacterBatchValidationSource {
  sectionIndex: number;
  text: string;
}

export interface CharacterBatchValidationResult {
  batch: CharacterAnalysisBatch;
  issues: string[];
}

function stableHash(value: string): string {
  let first = 0xdeadbeef;
  let second = 0x41c6ce57;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    first = Math.imul(first ^ code, 2654435761);
    second = Math.imul(second ^ code, 1597334677);
  }
  first = Math.imul(first ^ (first >>> 16), 2246822507);
  second = Math.imul(second ^ (second >>> 16), 3266489909);
  return `${(first >>> 0).toString(16).padStart(8, "0")}${(second >>> 0)
    .toString(16)
    .padStart(8, "0")}`;
}

export function createCharacterEntityId(
  prefix: "persona" | "mention" | "resolution" | "claim" | "scene" | "event",
  bookVersion: string,
  ...parts: string[]
): string {
  return `${prefix}-${stableHash([bookVersion, ...parts].join("\u0000"))}`;
}

export function createCharacterLensKnowledge(
  bookId: string,
  bookVersion: string,
  now = Date.now(),
): CharacterLensKnowledge {
  return {
    schemaVersion: 2,
    bookId,
    bookVersion,
    personas: {},
    mentions: {},
    resolutions: {},
    claims: {},
    scenes: {},
    events: {},
    runs: {},
    updatedAt: now,
  };
}

export function isCharacterLocationVisible(
  location: Pick<CharacterUnlockPoint, "sectionIndex" | "blockIndex" | "startOffset">,
  position: CharacterReadingPosition,
): boolean {
  if (location.sectionIndex < position.sectionIndex) return true;
  if (location.sectionIndex > position.sectionIndex) return false;
  if (location.blockIndex !== undefined && position.blockIndex !== undefined) {
    return location.blockIndex <= position.blockIndex;
  }
  if (location.startOffset !== undefined && position.textOffset !== undefined) {
    return location.startOffset <= position.textOffset;
  }
  return position.chapterCompleted === true;
}

export function isCharacterAnchorVisible(
  anchor: CharacterAnchor,
  position: CharacterReadingPosition,
): boolean {
  return (
    anchor.bookVersion === position.bookVersion && isCharacterLocationVisible(anchor, position)
  );
}

function buildPersonaIdentity(
  persona: CharacterPersona,
  claims: CharacterClaim[],
  personasById: Record<string, CharacterPersona>,
): string {
  const relevant = claims
    .filter(
      (claim) =>
        claim.subjectPersonaId === persona.id &&
        (claim.kind === "identity" ||
          claim.kind === "self-identification" ||
          claim.kind === "correction"),
    )
    .sort((left, right) => left.updatedAt - right.updatedAt);
  if (!relevant.length) {
    const excerpt = (
      persona.firstEvidence.anchor.excerpt ||
      persona.firstEvidence.quote ||
      ""
    ).trim();
    if (!excerpt) return "";
    return `首次出场：${excerpt.length > 120 ? `${excerpt.slice(0, 120)}…` : excerpt}`;
  }
  return relevant
    .map((claim) => {
      if (claim.sourceType === "narrator") return claim.text;
      if (claim.sourceType === "character") {
        const sourceName = claim.sourcePersonaId
          ? personasById[claim.sourcePersonaId]?.displayName
          : undefined;
        return sourceName ? `${sourceName}声称：${claim.text}` : `角色声称：${claim.text}`;
      }
      if (claim.sourceType === "document") return `文献记载：${claim.text}`;
      return `待核实：${claim.text}`;
    })
    .join("；");
}

function resolveVisibleResolution(
  mention: CharacterMention,
  knowledge: CharacterLensKnowledge,
  position: CharacterReadingPosition,
  visiblePersonas: Map<string, CharacterPersona>,
): CharacterLensVisibleMention["resolution"] {
  const resolution = mention.resolutionId ? knowledge.resolutions[mention.resolutionId] : undefined;
  if (!resolution || !isCharacterLocationVisible(resolution.unlockedAt, position)) {
    return { status: "unknown", candidates: [] };
  }

  const candidates: CharacterLensVisibleCandidate[] = resolution.candidates
    .filter(
      (candidate) =>
        isCharacterLocationVisible(candidate.unlockedAt, position) &&
        visiblePersonas.has(candidate.personaId),
    )
    .map((candidate) => {
      const persona = visiblePersonas.get(candidate.personaId);
      return {
        personaId: candidate.personaId,
        name: persona?.displayName ?? "",
        rationale: candidate.rationale,
      };
    })
    .filter((candidate) => candidate.name);

  if (resolution.status === "confirmed" && resolution.personaId) {
    const persona = visiblePersonas.get(resolution.personaId);
    if (persona) {
      return {
        id: resolution.id,
        status: "confirmed",
        personaId: resolution.personaId,
        candidates,
        basis: resolution.basis,
      };
    }
  }

  return {
    id: resolution.id,
    status: resolution.status === "ambiguous" && candidates.length ? "ambiguous" : "unknown",
    candidates,
    basis: resolution.basis,
  };
}

export function getVisibleCharacterLensView(
  knowledge: CharacterLensKnowledge,
  position: CharacterReadingPosition,
): CharacterLensVisibleView {
  if (knowledge.bookVersion !== position.bookVersion) {
    return {
      bookId: knowledge.bookId,
      bookVersion: position.bookVersion,
      personas: [],
      mentions: [],
      claims: [],
      scenes: [],
      events: [],
      identityLinks: [],
    };
  }

  const visiblePersonaMap = new Map<string, CharacterPersona>();
  for (const persona of Object.values(knowledge.personas)) {
    if (isCharacterAnchorVisible(persona.firstEvidence.anchor, position)) {
      visiblePersonaMap.set(persona.id, persona);
    }
  }

  const visibleMentions: CharacterLensVisibleMention[] = Object.values(knowledge.mentions)
    .filter((mention) => isCharacterAnchorVisible(mention.anchor, position))
    .sort(
      (left, right) =>
        left.anchor.sectionIndex - right.anchor.sectionIndex ||
        (left.anchor.blockIndex ?? 0) - (right.anchor.blockIndex ?? 0) ||
        left.anchor.startOffset - right.anchor.startOffset,
    )
    .map((mention) => ({
      id: mention.id,
      text: mention.text,
      anchor: mention.anchor,
      sceneId: mention.sceneId,
      resolution: resolveVisibleResolution(mention, knowledge, position, visiblePersonaMap),
    }));

  for (const mention of visibleMentions) {
    if (mention.resolution.personaId) {
      const persona = visiblePersonaMap.get(mention.resolution.personaId);
      if (!persona) continue;
      visiblePersonaMap.set(persona.id, persona);
    }
  }

  const visibleClaims = Object.values(knowledge.claims)
    .filter(
      (claim) =>
        isCharacterLocationVisible(claim.unlockedAt, position) &&
        isCharacterAnchorVisible(claim.evidence.anchor, position),
    )
    .sort((left, right) => left.updatedAt - right.updatedAt);

  for (const claim of visibleClaims) {
    if (
      claim.sourcePersonaId &&
      !visiblePersonaMap.has(claim.sourcePersonaId) &&
      knowledge.personas[claim.sourcePersonaId]
    ) {
      visiblePersonaMap.set(claim.sourcePersonaId, knowledge.personas[claim.sourcePersonaId]);
    }
  }

  const visibleClaimsById = new Set(visibleClaims.map((claim) => claim.id));
  const identityLinks = visibleClaims
    .filter(
      (claim) =>
        claim.kind === "identity" &&
        claim.subjectPersonaId &&
        claim.objectPersonaId &&
        visiblePersonaMap.has(claim.subjectPersonaId) &&
        visiblePersonaMap.has(claim.objectPersonaId),
    )
    .map((claim) => ({
      claimId: claim.id,
      personaIds: [claim.subjectPersonaId as string, claim.objectPersonaId as string] as [
        string,
        string,
      ],
      text: claim.text,
      sourceType: claim.sourceType,
    }));

  const visibleScenes = Object.values(knowledge.scenes)
    .filter((scene) => isCharacterAnchorVisible(scene.anchor, position))
    .map((scene) => ({
      ...scene,
      endAnchor:
        scene.endAnchor && isCharacterAnchorVisible(scene.endAnchor, position)
          ? scene.endAnchor
          : undefined,
    }));
  const visibleSceneIds = new Set(visibleScenes.map((scene) => scene.id));
  const visibleEvents = Object.values(knowledge.events).filter(
    (event) =>
      isCharacterAnchorVisible(event.evidence.anchor, position) &&
      event.sceneIds.some((sceneId) => visibleSceneIds.has(sceneId)),
  );

  const visibleResolvedPersonaIds = new Set(
    visibleMentions
      .map((mention) => mention.resolution.personaId)
      .filter((personaId): personaId is string => Boolean(personaId)),
  );
  const visiblePersonas = Array.from(visiblePersonaMap.values())
    .filter(
      (persona) =>
        visibleResolvedPersonaIds.has(persona.id) ||
        visibleClaims.some(
          (claim) =>
            claim.sourcePersonaId === persona.id ||
            claim.subjectPersonaId === persona.id ||
            claim.objectPersonaId === persona.id,
        ),
    )
    .sort((left, right) => left.createdAt - right.createdAt);

  void visibleClaimsById;
  return {
    bookId: knowledge.bookId,
    bookVersion: knowledge.bookVersion,
    personas: visiblePersonas,
    mentions: visibleMentions,
    claims: visibleClaims,
    scenes: visibleScenes,
    events: visibleEvents,
    identityLinks,
  };
}

export function getCharacterLensAnalysisContext(
  knowledge: CharacterLensKnowledge,
  range: CharacterReadingPosition,
): CharacterLensVisibleView {
  return getVisibleCharacterLensView(knowledge, range);
}

function rangeContainsAnchor(
  range: CharacterAnalysisBatch["range"],
  anchor: CharacterAnchor,
): boolean {
  if (anchor.sectionIndex !== range.sectionIndex) return false;
  if (range.startBlockIndex === undefined || range.endBlockIndex === undefined) return true;
  if (anchor.blockIndex === undefined) return true;
  return anchor.blockIndex >= range.startBlockIndex && anchor.blockIndex <= range.endBlockIndex;
}

function rangeContainsUnlock(
  range: CharacterAnalysisBatch["range"],
  unlock: CharacterUnlockPoint,
): boolean {
  if (unlock.sectionIndex !== range.sectionIndex) return false;
  if (range.startBlockIndex === undefined || range.endBlockIndex === undefined) return true;
  if (unlock.blockIndex === undefined) return true;
  return unlock.blockIndex >= range.startBlockIndex && unlock.blockIndex <= range.endBlockIndex;
}

function recordById<T extends { id: string }>(items: T[]): Record<string, T> {
  return Object.fromEntries(items.map((item) => [item.id, item]));
}

function markAutomatic<T extends { origin?: "auto" | "manual" | "legacy"; autoRunId?: string }>(
  item: T,
  batchId: string,
): T {
  if (item.origin === "manual" || item.origin === "legacy") return item;
  return { ...item, origin: "auto", autoRunId: batchId };
}

export function replaceCharacterAnalysisRange(
  knowledge: CharacterLensKnowledge,
  batch: CharacterAnalysisBatch,
  now = Date.now(),
): CharacterLensKnowledge {
  if (knowledge.bookId !== batch.bookId || knowledge.bookVersion !== batch.bookVersion) {
    return knowledge;
  }

  const mentions = { ...knowledge.mentions };
  for (const mention of Object.values(mentions)) {
    if (
      mention.origin !== "manual" &&
      mention.origin !== "legacy" &&
      rangeContainsAnchor(batch.range, mention.anchor)
    ) {
      delete mentions[mention.id];
    }
  }

  const resolutions = Object.fromEntries(
    Object.entries(knowledge.resolutions).filter(([, resolution]) => {
      if (resolution.origin === "manual" || resolution.origin === "legacy") return true;
      return !rangeContainsUnlock(batch.range, resolution.unlockedAt);
    }),
  );
  const claims = Object.fromEntries(
    Object.entries(knowledge.claims).filter(([, claim]) => {
      if (claim.origin === "manual" || claim.origin === "legacy") return true;
      return !rangeContainsUnlock(batch.range, claim.unlockedAt);
    }),
  );
  const scenes = Object.fromEntries(
    Object.entries(knowledge.scenes).filter(([, scene]) => {
      if (scene.origin === "manual" || scene.origin === "legacy") return true;
      return !rangeContainsAnchor(batch.range, scene.anchor);
    }),
  );
  const events = Object.fromEntries(
    Object.entries(knowledge.events).filter(([, event]) => {
      if (event.origin === "manual" || event.origin === "legacy") return true;
      return !rangeContainsAnchor(batch.range, event.evidence.anchor);
    }),
  );
  const personas = Object.fromEntries(
    Object.entries(knowledge.personas).filter(([, persona]) => {
      if (persona.origin === "manual" || persona.origin === "legacy") return true;
      return !rangeContainsAnchor(batch.range, persona.firstEvidence.anchor);
    }),
  );
  const mergedPersonas = { ...personas };
  for (const persona of batch.personas) {
    if (mergedPersonas[persona.id]) continue;
    mergedPersonas[persona.id] = markAutomatic(persona, batch.id);
  }

  return {
    ...knowledge,
    personas: mergedPersonas,
    mentions: {
      ...mentions,
      ...recordById(batch.mentions.map((item) => markAutomatic(item, batch.id))),
    },
    resolutions: {
      ...resolutions,
      ...recordById(batch.resolutions.map((item) => markAutomatic(item, batch.id))),
    },
    claims: {
      ...claims,
      ...recordById(batch.claims.map((item) => markAutomatic(item, batch.id))),
    },
    scenes: {
      ...scenes,
      ...recordById(batch.scenes.map((item) => markAutomatic(item, batch.id))),
    },
    events: {
      ...events,
      ...recordById(batch.events.map((item) => markAutomatic(item, batch.id))),
    },
    updatedAt: now,
  };
}

function anchorIssue(
  label: string,
  anchor: CharacterAnchor,
  sources: Map<number, string>,
  bookVersion: string,
): string | null {
  if (anchor.bookVersion !== bookVersion) return `${label}: book version mismatch`;
  const text = sources.get(anchor.sectionIndex);
  if (text === undefined) return `${label}: source section missing`;
  if (
    anchor.startOffset < 0 ||
    anchor.endOffset <= anchor.startOffset ||
    anchor.endOffset > text.length
  ) {
    return `${label}: anchor range out of bounds`;
  }
  return null;
}

function evidenceIssue(
  label: string,
  evidence: CharacterEvidence,
  sources: Map<number, string>,
  bookVersion: string,
): string | null {
  const issue = anchorIssue(`${label} anchor`, evidence.anchor, sources, bookVersion);
  if (issue) return issue;
  const source = sources.get(evidence.anchor.sectionIndex) ?? "";
  const actual = source.slice(evidence.anchor.startOffset, evidence.anchor.endOffset);
  if (!evidence.quote.trim() || !actual.includes(evidence.quote.trim())) {
    return `${label}: evidence quote does not match source`;
  }
  return null;
}

export function validateCharacterAnalysisBatch(
  batch: CharacterAnalysisBatch,
  sourceBlocks: CharacterBatchValidationSource[],
  knownPersonaIds: string[] = [],
): CharacterBatchValidationResult {
  const sources = new Map(sourceBlocks.map((source) => [source.sectionIndex, source.text]));
  const issues: string[] = [];
  const knownPersonas = new Set(knownPersonaIds);

  const personas = batch.personas.filter((persona) => {
    const issue = evidenceIssue(
      `persona ${persona.id}`,
      persona.firstEvidence,
      sources,
      batch.bookVersion,
    );
    if (issue) issues.push(issue);
    if (!persona.id.trim() || !persona.displayName.trim()) {
      issues.push("persona: missing id or display name");
      return false;
    }
    knownPersonas.add(persona.id);
    return !issue;
  });

  const mentions = batch.mentions.filter((mention) => {
    const issue = anchorIssue(`mention ${mention.id}`, mention.anchor, sources, batch.bookVersion);
    if (issue) issues.push(issue);
    if (!mention.text.trim()) {
      issues.push(`mention ${mention.id}: empty text`);
      return false;
    }
    if (issue) return false;
    const actual = (sources.get(mention.anchor.sectionIndex) ?? "").slice(
      mention.anchor.startOffset,
      mention.anchor.endOffset,
    );
    if (
      actual !== mention.text &&
      actual.toLocaleLowerCase() !== mention.text.toLocaleLowerCase()
    ) {
      issues.push(`mention ${mention.id}: text does not match source range`);
      return false;
    }
    return true;
  });
  const mentionIds = new Set(mentions.map((mention) => mention.id));

  const resolutions = batch.resolutions.filter((resolution) => {
    if (!mentionIds.has(resolution.mentionId)) {
      issues.push(`resolution ${resolution.id}: mention missing`);
      return false;
    }
    if (resolution.personaId && !knownPersonas.has(resolution.personaId)) {
      issues.push(`resolution ${resolution.id}: persona missing`);
      return false;
    }
    const candidates = resolution.candidates.filter((candidate) => {
      if (knownPersonas.has(candidate.personaId)) return true;
      issues.push(`resolution ${resolution.id}: candidate persona missing`);
      return false;
    });
    resolution.candidates = candidates;
    return true;
  });

  const claims = batch.claims.filter((claim) => {
    const issue = evidenceIssue(`claim ${claim.id}`, claim.evidence, sources, batch.bookVersion);
    if (issue) issues.push(issue);
    if (
      (claim.subjectPersonaId && !knownPersonas.has(claim.subjectPersonaId)) ||
      (claim.objectPersonaId && !knownPersonas.has(claim.objectPersonaId)) ||
      (claim.sourcePersonaId && !knownPersonas.has(claim.sourcePersonaId))
    ) {
      issues.push(`claim ${claim.id}: unknown persona reference`);
      return false;
    }
    return !issue;
  });

  const scenes = batch.scenes.filter((scene) => {
    const issue = anchorIssue(`scene ${scene.id}`, scene.anchor, sources, batch.bookVersion);
    if (issue) issues.push(issue);
    const unknown = scene.participantPersonaIds.some((id) => !knownPersonas.has(id));
    if (unknown) issues.push(`scene ${scene.id}: unknown participant`);
    return !issue && !unknown;
  });
  const sceneIds = new Set(scenes.map((scene) => scene.id));

  const events = batch.events.filter((event) => {
    const issue = evidenceIssue(`event ${event.id}`, event.evidence, sources, batch.bookVersion);
    if (issue) issues.push(issue);
    const unknown = event.participantPersonaIds.some((id) => !knownPersonas.has(id));
    if (unknown) issues.push(`event ${event.id}: unknown participant`);
    if (event.sceneIds.some((id) => !sceneIds.has(id))) {
      issues.push(`event ${event.id}: scene missing`);
      return false;
    }
    return !issue && !unknown;
  });

  return {
    issues,
    batch: {
      ...batch,
      personas,
      mentions,
      resolutions,
      claims,
      scenes,
      events,
    },
  };
}

export function buildVisibleCharacterLensProfiles(
  knowledge: CharacterLensKnowledge,
  position: CharacterReadingPosition,
  chapterTitleForIndex: (sectionIndex: number) => string = (sectionIndex) =>
    `第 ${sectionIndex + 1} 章`,
): CharacterLensProfile[] {
  const view = getVisibleCharacterLensView(knowledge, position);
  const profiles: CharacterLensProfile[] = [];
  for (const persona of view.personas) {
    const appearances = view.mentions
      .filter(
        (mention) =>
          mention.resolution.status === "confirmed" && mention.resolution.personaId === persona.id,
      )
      .map((mention) => ({
        chapterIndex: mention.anchor.sectionIndex,
        chapterTitle: chapterTitleForIndex(mention.anchor.sectionIndex),
        cfi: mention.anchor.cfi,
        excerpt: mention.anchor.excerpt ?? mention.text,
        mentionId: mention.id,
        personaId: persona.id,
      }));
    if (!appearances.length) continue;
    const identity = buildPersonaIdentity(
      persona,
      view.claims,
      Object.fromEntries(view.personas.map((item) => [item.id, item])),
    );
    const aliases = view.claims
      .filter((claim) => claim.subjectPersonaId === persona.id && claim.kind === "alias")
      .map((claim) => (claim.value ?? claim.text).trim())
      .filter(Boolean);
    profiles.push({
      personaId: persona.id,
      name: persona.displayName,
      aliases: Array.from(new Set(aliases)),
      identity,
      appearances,
      updatedAt: persona.updatedAt,
    });
  }
  return profiles;
}

function claimSourceLabel(sourceType: CharacterClaimSource): string {
  switch (sourceType) {
    case "narrator":
      return "原文明确";
    case "character":
      return "角色说法";
    case "document":
      return "文献记载";
    default:
      return "待核实";
  }
}

function formatVisibleClaim(
  claim: CharacterClaim,
  personasById: Record<string, CharacterPersona>,
): string {
  const prefix = claimSourceLabel(claim.sourceType);
  if (claim.sourceType === "character") {
    const sourceName = claim.sourcePersonaId
      ? personasById[claim.sourcePersonaId]?.displayName
      : undefined;
    return `${sourceName ? `${sourceName}称` : prefix}：${claim.text}`;
  }
  if (claim.sourceType === "narrator") return claim.text;
  return `${prefix}：${claim.text}`;
}

export function getCharacterLensCardSummary(
  knowledge: CharacterLensKnowledge,
  position: CharacterReadingPosition,
  target: { mentionId?: string; personaId?: string },
): CharacterLensCardSummary | null {
  const view = getVisibleCharacterLensView(knowledge, position);
  const mention = target.mentionId
    ? view.mentions.find((item) => item.id === target.mentionId)
    : target.personaId
      ? [...view.mentions].reverse().find((item) => item.resolution.personaId === target.personaId)
      : undefined;
  if (mention?.resolution.status !== "confirmed" || !mention.resolution.personaId) {
    if (!mention && !target.personaId) return null;
    return {
      status: mention?.resolution.status ?? "unknown",
      name: mention?.text ?? "",
      resolutionLine: mention
        ? mention.resolution.status === "ambiguous"
          ? "此处可能指代多个人物"
          : "此处指代未确定"
        : "当前阅读位置尚无可确认的指代",
      oldClues: [],
      candidates: mention?.resolution.candidates.slice(0, 3) ?? [],
    };
  }

  const personaId = mention.resolution.personaId;
  const persona = view.personas.find((item) => item.id === personaId);
  if (!persona) return null;
  const personasById = Object.fromEntries(view.personas.map((item) => [item.id, item]));
  const currentAnchor = mention.anchor;
  const sceneId = mention.sceneId;
  const relevantClaims = view.claims
    .filter((claim) => claim.subjectPersonaId === personaId || claim.objectPersonaId === personaId)
    .sort((left, right) => {
      const leftScene = sceneId && left.sceneId === sceneId ? 0 : 1;
      const rightScene = sceneId && right.sceneId === sceneId ? 0 : 1;
      if (leftScene !== rightScene) return leftScene - rightScene;
      const leftBlock =
        left.evidence.anchor.sectionIndex === currentAnchor.sectionIndex &&
        left.evidence.anchor.blockIndex === currentAnchor.blockIndex
          ? 0
          : 1;
      const rightBlock =
        right.evidence.anchor.sectionIndex === currentAnchor.sectionIndex &&
        right.evidence.anchor.blockIndex === currentAnchor.blockIndex
          ? 0
          : 1;
      if (leftBlock !== rightBlock) return leftBlock - rightBlock;
      return (
        Math.abs(right.evidence.anchor.sectionIndex - currentAnchor.sectionIndex) -
        Math.abs(left.evidence.anchor.sectionIndex - currentAnchor.sectionIndex)
      );
    })
    .filter((claim) => {
      if (sceneId && claim.sceneId === sceneId) return true;
      if (
        claim.evidence.anchor.sectionIndex === currentAnchor.sectionIndex &&
        claim.evidence.anchor.blockIndex === currentAnchor.blockIndex
      ) {
        return true;
      }
      return Boolean(claim.evidence.anchor.excerpt?.includes(mention.text));
    });

  const currentClaim = relevantClaims.find(
    (claim) =>
      claim.kind === "identity" ||
      claim.kind === "self-identification" ||
      claim.kind === "correction" ||
      claim.kind === "relation",
  );
  const selectedClaimIds = new Set(currentClaim ? [currentClaim.id] : []);
  const oldClues: CharacterLensCardClue[] = relevantClaims
    .filter((claim) => !selectedClaimIds.has(claim.id))
    .sort((left, right) => {
      const leftScene = sceneId && left.sceneId === sceneId ? 0 : 1;
      const rightScene = sceneId && right.sceneId === sceneId ? 0 : 1;
      if (leftScene !== rightScene) return leftScene - rightScene;
      return right.evidence.anchor.sectionIndex - left.evidence.anchor.sectionIndex;
    })
    .slice(0, 2)
    .map((claim) => ({
      id: claim.id,
      text: formatVisibleClaim(claim, personasById),
      sourceType: claim.sourceType,
      sectionIndex: claim.evidence.anchor.sectionIndex,
      excerpt: claim.evidence.anchor.excerpt ?? claim.evidence.quote,
    }));

  return {
    status: "confirmed",
    name: persona.displayName,
    resolutionLine: `已确认指代：${persona.displayName}`,
    identityLine:
      currentClaim &&
      (currentClaim.kind === "identity" ||
        currentClaim.kind === "self-identification" ||
        currentClaim.kind === "correction")
        ? formatVisibleClaim(currentClaim, personasById)
        : undefined,
    relationLine:
      currentClaim?.kind === "relation"
        ? formatVisibleClaim(currentClaim, personasById)
        : undefined,
    oldClues,
    candidates: mention.resolution.candidates.slice(0, 3),
  };
}

export function getCharacterLensCardDetails(
  knowledge: CharacterLensKnowledge,
  position: CharacterReadingPosition,
  target: { mentionId?: string; personaId?: string },
): CharacterLensCardDetails | null {
  const view = getVisibleCharacterLensView(knowledge, position);
  const mention = target.mentionId
    ? view.mentions.find((item) => item.id === target.mentionId)
    : target.personaId
      ? [...view.mentions].reverse().find((item) => item.resolution.personaId === target.personaId)
      : undefined;
  const personaId = target.personaId ?? mention?.resolution.personaId;
  if (!personaId) return null;
  const persona = view.personas.find((item) => item.id === personaId);
  if (!persona) return null;
  const personasById = Object.fromEntries(view.personas.map((item) => [item.id, item]));
  const clues = view.claims
    .filter((claim) => claim.subjectPersonaId === personaId || claim.objectPersonaId === personaId)
    .sort((left, right) => {
      if (left.unlockedAt.sectionIndex !== right.unlockedAt.sectionIndex) {
        return left.unlockedAt.sectionIndex - right.unlockedAt.sectionIndex;
      }
      return (
        (left.unlockedAt.blockIndex ?? 0) - (right.unlockedAt.blockIndex ?? 0) ||
        (left.unlockedAt.startOffset ?? 0) - (right.unlockedAt.startOffset ?? 0)
      );
    })
    .map((claim) => ({
      id: claim.id,
      text: formatVisibleClaim(claim, personasById),
      sourceType: claim.sourceType,
      sectionIndex: claim.evidence.anchor.sectionIndex,
      excerpt: claim.evidence.anchor.excerpt ?? claim.evidence.quote,
      claim,
    }));
  const aliases = Array.from(
    new Set(
      clues
        .filter(({ claim }) => claim.kind === "alias")
        .map(({ claim }) => (claim.value ?? claim.text).trim())
        .filter(Boolean),
    ),
  );
  const withoutClaim = <T extends { claim: CharacterClaim }>(item: T) => {
    const { claim: _claim, ...clue } = item;
    return clue;
  };
  return {
    aliases,
    identityClues: clues
      .filter(({ claim }) => ["identity", "self-identification"].includes(claim.kind))
      .map(withoutClaim),
    relationClues: clues.filter(({ claim }) => claim.kind === "relation").map(withoutClaim),
    historyClues: clues
      .filter(
        ({ claim }) =>
          claim.kind === "correction" ||
          claim.kind === "testimony" ||
          Boolean(claim.supersededByClaimId),
      )
      .map(withoutClaim),
  };
}

function escapeChapterMarkdown(value: string): string {
  return value.replace(/[\\`*_{}[\]()#+\-.!|>]/g, "\\$&");
}

function chapterLink(sectionIndex: number): string {
  return `[第 ${sectionIndex + 1} 章](readany://section/${sectionIndex})`;
}

export function buildCharacterLensChapterDigest(
  knowledge: CharacterLensKnowledge,
  position: CharacterReadingPosition,
  sectionIndex: number,
  chapterTitle: string,
): CharacterLensChapterDigest {
  const view = getVisibleCharacterLensView(knowledge, position);
  const chapterMentions = view.mentions.filter(
    (mention) => mention.anchor.sectionIndex === sectionIndex,
  );
  const personasById = Object.fromEntries(view.personas.map((persona) => [persona.id, persona]));
  const firstMentionSectionByPersona = new Map<string, number>();
  for (const mention of view.mentions) {
    const personaId = mention.resolution.personaId;
    if (!personaId || mention.resolution.status !== "confirmed") continue;
    const existing = firstMentionSectionByPersona.get(personaId);
    if (existing === undefined || mention.anchor.sectionIndex < existing) {
      firstMentionSectionByPersona.set(personaId, mention.anchor.sectionIndex);
    }
  }
  const appearanceGroups = new Map<string, { name: string; count: number; excerpt: string }>();
  for (const mention of chapterMentions) {
    const personaId = mention.resolution.personaId;
    if (mention.resolution.status !== "confirmed" || !personaId) continue;
    const persona = personasById[personaId];
    if (!persona) continue;
    const current = appearanceGroups.get(personaId);
    if (current) {
      current.count += 1;
    } else {
      appearanceGroups.set(personaId, {
        name: persona.displayName,
        count: 1,
        excerpt: mention.anchor.excerpt ?? mention.text,
      });
    }
  }

  const newClaims = view.claims
    .filter((claim) => claim.unlockedAt.sectionIndex === sectionIndex)
    .sort((left, right) => left.unlockedAt.sectionIndex - right.unlockedAt.sectionIndex);
  if (!appearanceGroups.size && !newClaims.length) {
    return {
      sectionIndex,
      chapterTitle,
      markdown: "",
      personaIds: [],
      claimIds: [],
    };
  }

  const sections: string[] = [`> 人物透镜 · ${chapterTitle || `第 ${sectionIndex + 1} 章`}`];
  if (appearanceGroups.size) {
    sections.push(
      [
        "**本章出场**",
        "",
        ...Array.from(appearanceGroups.values()).map(
          (item) => `- ${escapeChapterMarkdown(item.name)}（${item.count} 处）：${item.excerpt}`,
        ),
      ].join("\n"),
    );
  }
  if (newClaims.length) {
    sections.push(
      [
        "**本章新增与更正**",
        "",
        ...newClaims.map((claim) => {
          const kindLabel =
            claim.kind === "identity"
              ? "身份"
              : claim.kind === "self-identification"
                ? "自称"
                : claim.kind === "relation"
                  ? "关系"
                  : claim.kind === "correction"
                    ? "更正"
                    : claim.kind === "testimony"
                      ? "证词"
                      : claim.kind === "alias"
                        ? "称呼"
                        : "线索";
          const linkedPersonaId = claim.subjectPersonaId ?? claim.objectPersonaId;
          const priorSection = linkedPersonaId
            ? firstMentionSectionByPersona.get(linkedPersonaId)
            : undefined;
          const linkedSection =
            claim.evidence.anchor.sectionIndex !== sectionIndex
              ? claim.evidence.anchor.sectionIndex
              : priorSection !== undefined && priorSection < sectionIndex
                ? priorSection
                : undefined;
          const evidenceChapter =
            linkedSection !== undefined ? ` · 原文见 ${chapterLink(linkedSection)}` : "";
          return `- **${kindLabel}**：${formatVisibleClaim(claim, personasById)}（${claimSourceLabel(claim.sourceType)}${evidenceChapter}）`;
        }),
      ].join("\n"),
    );
  }

  return {
    sectionIndex,
    chapterTitle,
    markdown: sections.join("\n\n"),
    personaIds: Array.from(appearanceGroups.keys()),
    claimIds: newClaims.map((claim) => claim.id),
  };
}

export function isCharacterKnowledgeForBookVersion(
  knowledge: CharacterLensKnowledge | undefined,
  bookId: string,
  bookVersion: string,
): knowledge is CharacterLensKnowledge {
  return Boolean(
    knowledge &&
      knowledge.schemaVersion === 2 &&
      knowledge.bookId === bookId &&
      knowledge.bookVersion === bookVersion,
  );
}
