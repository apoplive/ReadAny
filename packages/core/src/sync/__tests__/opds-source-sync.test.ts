import { describe, expect, it } from "vitest";
import type { SavedOpdsSource } from "../../stores/opds-source-store";
import { mergeSources } from "../opds-source-sync";

function source(id: string, updatedAt: number, name = id): SavedOpdsSource {
  return {
    id,
    name,
    url: `https://example.org/${id}`,
    kind: "opds",
    updatedAt,
  };
}

describe("mergeSources", () => {
  it("keeps the newest version of each OPDS source", () => {
    const result = mergeSources(
      [source("library", 100, "Old")],
      {},
      [source("library", 200, "New"), source("school", 50)],
      {},
    );

    expect(result.sources).toEqual([source("library", 200, "New"), source("school", 50)]);
  });

  it("propagates deletions without letting older records resurrect them", () => {
    const result = mergeSources(
      [],
      { deleted: 300 },
      [source("deleted", 100)],
      { deleted: 250 },
    );

    expect(result.sources).toEqual([]);
    expect(result.deletedSources).toEqual({ deleted: 300 });
  });
});
