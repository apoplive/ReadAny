export interface CharacterAppearance {
  chapterIndex: number;
  chapterTitle: string;
  cfi?: string;
  excerpt?: string;
  mentionId?: string;
  personaId?: string;
}

export interface CharacterLensProfile {
  personaId?: string;
  name: string;
  aliases: string[];
  identity: string;
  appearances: CharacterAppearance[];
  updatedAt: number;
}

export interface CharacterLensBookState {
  profiles: Record<string, CharacterLensProfile>;
  scannedSections: Record<string, number>;
  knowledge?: CharacterLensKnowledge;
}

export interface CharacterLensSectionText {
  index: number;
  title: string;
  text: string;
}

export type CharacterResolutionStatus = "confirmed" | "ambiguous" | "unknown";
export type CharacterClaimKind =
  | "identity"
  | "alias"
  | "relation"
  | "self-identification"
  | "testimony"
  | "correction"
  | "other";
export type CharacterClaimSource = "narrator" | "character" | "document" | "unknown";
export type CharacterSceneKind = "present" | "flashback" | "recollection" | "quoted" | "unknown";
export type CharacterLensDataOrigin = "auto" | "manual" | "legacy";

export interface CharacterAnchor {
  bookVersion: string;
  sectionIndex: number;
  blockIndex?: number;
  blockId?: string;
  startOffset: number;
  endOffset: number;
  cfi?: string;
  excerpt?: string;
}

export interface CharacterUnlockPoint {
  sectionIndex: number;
  blockIndex?: number;
  blockId?: string;
  startOffset?: number;
  cfi?: string;
}

export interface CharacterEvidence {
  quote: string;
  anchor: CharacterAnchor;
}

export interface CharacterStoryTime {
  order?: number;
  label?: string;
  relativeToEventId?: string;
  relation?: "before" | "after" | "during";
  uncertain?: boolean;
}

export interface CharacterPersona {
  id: string;
  displayName: string;
  firstEvidence: CharacterEvidence;
  createdAt: number;
  updatedAt: number;
  origin?: CharacterLensDataOrigin;
  autoRunId?: string;
}

export interface CharacterCandidate {
  personaId: string;
  unlockedAt: CharacterUnlockPoint;
  rationale?: string;
}

export interface CharacterResolution {
  id: string;
  mentionId: string;
  status: CharacterResolutionStatus;
  personaId?: string;
  candidates: CharacterCandidate[];
  basis: string;
  unlockedAt: CharacterUnlockPoint;
  supersedesResolutionId?: string;
  updatedAt: number;
  origin?: CharacterLensDataOrigin;
  autoRunId?: string;
}

export interface CharacterMention {
  id: string;
  text: string;
  anchor: CharacterAnchor;
  sceneId?: string;
  resolutionId?: string;
  speakerPersonaId?: string;
  updatedAt: number;
  origin?: CharacterLensDataOrigin;
  autoRunId?: string;
}

export interface CharacterClaim {
  id: string;
  subjectPersonaId?: string;
  objectPersonaId?: string;
  kind: CharacterClaimKind;
  text: string;
  value?: string;
  sceneId?: string;
  sourceType: CharacterClaimSource;
  sourcePersonaId?: string;
  evidence: CharacterEvidence;
  unlockedAt: CharacterUnlockPoint;
  storyTime?: CharacterStoryTime;
  supersededByClaimId?: string;
  updatedAt: number;
  origin?: CharacterLensDataOrigin;
  autoRunId?: string;
}

export interface CharacterScene {
  id: string;
  anchor: CharacterAnchor;
  endAnchor?: CharacterAnchor;
  kind: CharacterSceneKind;
  participantPersonaIds: string[];
  summary?: string;
  storyTime?: CharacterStoryTime;
  updatedAt: number;
  origin?: CharacterLensDataOrigin;
  autoRunId?: string;
}

export interface CharacterEvent {
  id: string;
  sceneIds: string[];
  participantPersonaIds: string[];
  description: string;
  storyTime?: CharacterStoryTime;
  evidence: CharacterEvidence;
  updatedAt: number;
  origin?: CharacterLensDataOrigin;
  autoRunId?: string;
}

export interface CharacterAnalysisRange {
  sectionIndex: number;
  startBlockIndex?: number;
  endBlockIndex?: number;
}

export type CharacterAnalysisStatus = "queued" | "running" | "succeeded" | "failed" | "superseded";

export interface CharacterAnalysisRun {
  id: string;
  bookId: string;
  bookVersion: string;
  range: CharacterAnalysisRange;
  configVersion: string;
  status: CharacterAnalysisStatus;
  failureReason?: string;
  resultBatchId?: string;
  startedAt?: number;
  finishedAt?: number;
  updatedAt: number;
}

export interface CharacterLensKnowledge {
  schemaVersion: 2;
  bookId: string;
  bookVersion: string;
  personas: Record<string, CharacterPersona>;
  mentions: Record<string, CharacterMention>;
  resolutions: Record<string, CharacterResolution>;
  claims: Record<string, CharacterClaim>;
  scenes: Record<string, CharacterScene>;
  events: Record<string, CharacterEvent>;
  runs: Record<string, CharacterAnalysisRun>;
  updatedAt: number;
}

export interface CharacterAnalysisBatch {
  id: string;
  bookId: string;
  bookVersion: string;
  range: CharacterAnalysisRange;
  configVersion: string;
  personas: CharacterPersona[];
  mentions: CharacterMention[];
  resolutions: CharacterResolution[];
  claims: CharacterClaim[];
  scenes: CharacterScene[];
  events: CharacterEvent[];
  createdAt: number;
}

export interface CharacterReadingPosition {
  bookVersion: string;
  sectionIndex: number;
  blockIndex?: number;
  textOffset?: number;
  chapterCompleted?: boolean;
  cfi?: string;
}

export interface CharacterLensVisibleCandidate {
  personaId: string;
  name: string;
  identity?: string;
  rationale?: string;
}

export interface CharacterLensVisibleResolution {
  id?: string;
  status: CharacterResolutionStatus;
  personaId?: string;
  candidates: CharacterLensVisibleCandidate[];
  basis?: string;
}

export interface CharacterLensVisibleMention {
  id: string;
  text: string;
  anchor: CharacterAnchor;
  sceneId?: string;
  resolution: CharacterLensVisibleResolution;
}

export interface CharacterLensVisibleIdentityLink {
  claimId: string;
  personaIds: [string, string];
  text: string;
  sourceType: CharacterClaimSource;
}

export interface CharacterLensVisibleView {
  bookId: string;
  bookVersion: string;
  personas: CharacterPersona[];
  mentions: CharacterLensVisibleMention[];
  claims: CharacterClaim[];
  scenes: CharacterScene[];
  events: CharacterEvent[];
  identityLinks: CharacterLensVisibleIdentityLink[];
}

export interface CharacterLensCardClue {
  id: string;
  text: string;
  sourceType: CharacterClaimSource;
  sectionIndex: number;
  excerpt: string;
}

export interface CharacterLensCardSummary {
  status: CharacterResolutionStatus;
  name: string;
  resolutionLine: string;
  identityLine?: string;
  relationLine?: string;
  oldClues: CharacterLensCardClue[];
  candidates: CharacterLensVisibleCandidate[];
}

export interface CharacterLensCardDetails {
  aliases: string[];
  identityClues: CharacterLensCardClue[];
  relationClues: CharacterLensCardClue[];
  historyClues: CharacterLensCardClue[];
}

export interface CharacterLensChapterDigest {
  sectionIndex: number;
  chapterTitle: string;
  markdown: string;
  personaIds: string[];
  claimIds: string[];
}
