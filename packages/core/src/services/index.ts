export type {
  BrowserSession,
  DirectoryEntry,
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
  lookupDictionary,
  removeInstalledDictionary,
  scanWordLensText,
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
  CHARACTER_LENS_NOTE_COLOR,
  WORD_LENS_NOTE_COLOR,
  buildCharacterLensHighlight,
  buildCharacterLensNoteContent,
  buildWordLensHighlight,
  buildWordLensNoteContent,
  saveCharacterLensNote,
  saveWordLensNote,
} from "./lens-note-service";
export type { CharacterLensNoteInput, WordLensNoteInput } from "./lens-note-service";
