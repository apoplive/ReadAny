import { describe, expect, it } from "vitest";
import { buildStylusNoteContent, createStylusAnnotation } from "./stylus-annotation";

describe("stylus annotations", () => {
  it("builds markdown with an optional comment and drawing image", () => {
    expect(buildStylusNoteContent("  Key idea  ", "data:image/png;base64,abc", "Ink")).toBe(
      "Key idea\n\n![Ink](data:image/png;base64,abc)",
    );
    expect(buildStylusNoteContent("   ", "data:image/png;base64,abc", "Ink")).toBe(
      "![Ink](data:image/png;base64,abc)",
    );
  });

  it("creates a blue highlight-backed note linked to the page", () => {
    expect(
      createStylusAnnotation({
        id: "stylus-1",
        bookId: "book-1",
        cfi: "epubcfi(/6/4)",
        chapterTitle: "Chapter 1",
        comment: "Remember this",
        imageDataUrl: "data:image/png;base64,abc",
        label: "Handwritten annotation",
        createdAt: 123,
      }),
    ).toEqual({
      id: "stylus-1",
      bookId: "book-1",
      cfi: "epubcfi(/6/4)",
      text: "Handwritten annotation",
      color: "blue",
      note: "Remember this\n\n![Handwritten annotation](data:image/png;base64,abc)",
      chapterTitle: "Chapter 1",
      createdAt: 123,
      updatedAt: 123,
    });
  });
});
