export interface CharacterAppearance {
  chapterIndex: number;
  chapterTitle: string;
  cfi?: string;
  excerpt?: string;
}

export interface CharacterLensProfile {
  name: string;
  aliases: string[];
  identity: string;
  appearances: CharacterAppearance[];
  updatedAt: number;
}

export interface CharacterLensBookState {
  profiles: Record<string, CharacterLensProfile>;
  scannedSections: Record<string, number>;
}

export interface CharacterLensSectionText {
  index: number;
  title: string;
  text: string;
}
