import type { Highlight, HighlightColor } from "../types";

export const STYLUS_ANNOTATION_COLOR: HighlightColor = "blue";

export interface StylusAnnotationInput {
  id: string;
  bookId: string;
  cfi: string;
  chapterTitle?: string;
  comment?: string;
  imageDataUrl: string;
  label: string;
  createdAt?: number;
}

export function buildStylusNoteContent(
  comment: string | undefined,
  imageDataUrl: string,
  label: string,
): string {
  const parts: string[] = [];
  const normalizedComment = comment?.trim();
  if (normalizedComment) parts.push(normalizedComment);
  parts.push(`![${label}](${imageDataUrl})`);
  return parts.join("\n\n");
}

export function createStylusAnnotation(input: StylusAnnotationInput): Highlight {
  const timestamp = input.createdAt ?? Date.now();
  return {
    id: input.id,
    bookId: input.bookId,
    cfi: input.cfi,
    text: input.label,
    color: STYLUS_ANNOTATION_COLOR,
    note: buildStylusNoteContent(input.comment, input.imageDataUrl, input.label),
    chapterTitle: input.chapterTitle,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
}
