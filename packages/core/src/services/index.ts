export type {
  BrowserSession,
  DirectoryEntry,
  FileRangeReader,
  IPlatformService,
  IDatabase,
  IWebSocket,
  FetchOptions,
  FileTransferOptions,
  FilePickerOptions,
  WebSocketOptions,
  UpdateInfo,
} from "./platform";
export { setPlatformService, getPlatformService, waitForPlatformService } from "./platform";
export {
  buildBookExternalSearchUrl,
  fetchBookExternalInfo,
  parseDoubanSearchHtml,
  parseGoodreadsSearchJson,
  parseWereadSearchJson,
} from "./book-external-info";
export type {
  BookExternalInfo,
  BookExternalRating,
  BookExternalReview,
  BookExternalSource,
  FetchBookExternalInfoOptions,
} from "./book-external-info";
export {
  getLemmaCandidates,
  filterWordLensGlossary,
  getWordLensGlossary,
  getWordLensMinLength,
  installDictionaryDirectory,
  installDictionaryFiles,
  installDictionaryPaths,
  lookupDictionary,
  lookupDictionaryWords,
  removeInstalledDictionary,
  scanWordLensText,
  serializeWordLensGlossary,
  syncDictionaryPacks,
} from "./dictionary-service";
export {
  analyzeCharactersWithAI,
  detectCharactersWithVectorIndex,
  characterNameMatchesText,
  findCharacterAppearances,
  getCharacterNameTerms,
  mergeCharacterDetections,
} from "./character-lens-service";
export type {
  AnalyzeCharactersInput,
  CharacterDetection,
} from "./character-lens-service";
export {
  buildCharacterLensChapterDigest,
  buildVisibleCharacterLensProfiles,
  createCharacterEntityId,
  createCharacterLensKnowledge,
  getCharacterLensAnalysisContext,
  getCharacterLensCardDetails,
  getCharacterLensCardSummary,
  getVisibleCharacterLensView,
  isCharacterAnchorVisible,
  isCharacterKnowledgeForBookVersion,
  isCharacterLocationVisible,
  replaceCharacterAnalysisRange,
  validateCharacterAnalysisBatch,
} from "./character-lens-knowledge";
export type {
  CharacterBatchValidationResult,
  CharacterBatchValidationSource,
} from "./character-lens-knowledge";
export { analyzeCharacterKnowledgeWithAI } from "./character-lens-knowledge-ai";
export type { AnalyzeCharacterKnowledgeInput } from "./character-lens-knowledge-ai";
export {
  CHARACTER_LENS_NOTE_COLOR,
  WORD_LENS_NOTE_COLOR,
  buildCharacterLensChapterHighlight,
  buildCharacterLensHighlight,
  buildCharacterLensNoteContent,
  buildWordLensHighlight,
  buildWordLensNoteContent,
  mergeCharacterLensChapterNote,
  saveCharacterLensChapterNote,
  saveCharacterLensNote,
  saveWordLensNote,
} from "./lens-note-service";
export type {
  CharacterLensChapterNoteInput,
  CharacterLensNoteInput,
  WordLensNoteInput,
} from "./lens-note-service";
