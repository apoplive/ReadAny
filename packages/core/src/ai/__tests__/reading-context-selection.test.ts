import { describe, expect, it, vi } from "vitest";

// updateContext() awaits getHighlights(); stub it so the test does not need a
// real platform/database initialised.
vi.mock("../../db/database", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../db/database")>();
  return { ...actual, getHighlights: vi.fn(async () => []) };
});

import { readingContextService } from "../reading-context-service";

/**
 * Regression: a selection can arrive before updateContext() finishes its async
 * setup (it awaits getHighlights). That selection used to be dropped, so the AI
 * tools reported "No text selected" even though the reader showed a selection.
 */
describe("readingContextService selection race", () => {
  it("keeps a selection that arrives before the context is established", async () => {
    readingContextService.clearContext();

    // fire updateContext without awaiting (exactly as ReaderScreen does) and set
    // a selection immediately — it must not be lost.
    const contextPromise = readingContextService.updateContext({
      bookId: "book-1",
      bookTitle: "Test",
      currentChapter: { index: 0, title: "Ch", href: "" },
      currentPosition: { cfi: "", percentage: 0 },
    });
    readingContextService.updateSelection({
      text: "益田",
      cfi: "",
      chapterIndex: 0,
      chapterTitle: "",
    });

    await contextPromise;

    expect(readingContextService.getContext()?.selection?.text).toBe("益田");
  });
});
