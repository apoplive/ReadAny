import type { SavedOpdsSource } from "../stores/opds-source-store";
import { useOpdsSourceStore } from "../stores/opds-source-store";
import type { ISyncBackend } from "./sync-backend";

const REMOTE_PATH = "/readany/sync/opds-sources.json";

interface OpdsSourceSyncFile {
  schemaVersion: 1;
  updatedAt: number;
  sources: SavedOpdsSource[];
  deletedSources: Record<string, number>;
}

function isSavedSource(value: unknown): value is SavedOpdsSource {
  if (!value || typeof value !== "object") return false;
  const source = value as Partial<SavedOpdsSource>;
  return (
    typeof source.id === "string" &&
    typeof source.name === "string" &&
    typeof source.url === "string" &&
    (source.kind === "opds" || source.kind === "light-novel") &&
    typeof source.updatedAt === "number"
  );
}

export function mergeSources(
  local: SavedOpdsSource[],
  localDeleted: Record<string, number>,
  remote: SavedOpdsSource[],
  remoteDeleted: Record<string, number>,
): Pick<OpdsSourceSyncFile, "sources" | "deletedSources"> {
  const sources = new Map<string, SavedOpdsSource>();
  const deletedSources = new Map<string, number>();
  for (const source of [...local, ...remote]) {
    const existing = sources.get(source.id);
    if (!existing || source.updatedAt > existing.updatedAt) sources.set(source.id, source);
  }
  for (const deleted of [localDeleted, remoteDeleted]) {
    for (const [id, timestamp] of Object.entries(deleted)) {
      if (Number.isFinite(timestamp)) {
        deletedSources.set(id, Math.max(deletedSources.get(id) ?? 0, timestamp));
      }
    }
  }
  for (const [id, deletedAt] of deletedSources) {
    const source = sources.get(id);
    if (source && source.updatedAt > deletedAt) deletedSources.delete(id);
    else sources.delete(id);
  }
  return {
    sources: Array.from(sources.values()).sort((a, b) => a.name.localeCompare(b.name)),
    deletedSources: Object.fromEntries(deletedSources),
  };
}

export async function syncOpdsSources(
  backend: ISyncBackend,
  options: { receiveOnly?: boolean } = {},
): Promise<{ uploaded: number; downloaded: number; failed: number }> {
  let remote: OpdsSourceSyncFile | null = null;
  try {
    const raw = await backend.getJSON<unknown>(REMOTE_PATH);
    if (raw && typeof raw === "object") {
      const candidate = raw as Partial<OpdsSourceSyncFile>;
      remote = {
        schemaVersion: 1,
        updatedAt: typeof candidate.updatedAt === "number" ? candidate.updatedAt : 0,
        sources: Array.isArray(candidate.sources)
          ? candidate.sources.filter(isSavedSource)
          : [],
        deletedSources:
          candidate.deletedSources && typeof candidate.deletedSources === "object"
            ? (candidate.deletedSources as Record<string, number>)
            : {},
      };
    }
  } catch (error) {
    console.warn("[OpdsSourceSync] Failed to read remote OPDS sources:", error);
    return { uploaded: 0, downloaded: 0, failed: 1 };
  }

  const local = useOpdsSourceStore.getState();
  const merged = mergeSources(
    local.sources,
    local.deletedSources,
    remote?.sources ?? [],
    remote?.deletedSources ?? {},
  );
  const localSignature = JSON.stringify({
    sources: local.sources,
    deletedSources: local.deletedSources,
  });
  const mergedSignature = JSON.stringify(merged);
  const changedLocally = localSignature !== mergedSignature;
  if (changedLocally) local.replaceSources(merged.sources, merged.deletedSources);

  let uploaded = 0;
  if (!options.receiveOnly) {
    const payload: OpdsSourceSyncFile = {
      schemaVersion: 1,
      updatedAt: Date.now(),
      ...merged,
    };
    await backend.putJSON(REMOTE_PATH, payload);
    uploaded = 1;
  }
  return { uploaded, downloaded: changedLocally ? 1 : 0, failed: 0 };
}
