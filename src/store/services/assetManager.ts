import type { DocBlock } from "../../types/document";

export const EMPTY_OD_ASSETS: Record<string, string> = Object.freeze({});

export function areAssetMapsEqual(
  a: Record<string, string>,
  b: Record<string, string>
): boolean {
  if (a === b) return true;
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (const key of keysA) {
    if (!Object.prototype.hasOwnProperty.call(b, key) || a[key] !== b[key]) {
      return false;
    }
  }
  return true;
}

export function revokeUnusedBlobUrls(
  prevAssets: Record<string, string>,
  nextAssets: Record<string, string>
): void {
  if (typeof URL === "undefined" || typeof URL.revokeObjectURL !== "function") {
    return;
  }
  const activeValues = new Set(Object.values(nextAssets));
  for (const value of Object.values(prevAssets)) {
    if (value.startsWith("blob:") && !activeValues.has(value)) {
      try {
        URL.revokeObjectURL(value);
      } catch {
        // Ignore already-revoked or invalid blob URLs
      }
    }
  }
}

export interface LiveAssetContext {
  document: { blocks: readonly DocBlock[] };
  pendingDiff?: {
    baseBlocks: readonly DocBlock[];
    proposedBlocks: readonly DocBlock[];
  } | null;
  undoStack?: readonly { blocks: readonly DocBlock[] }[];
  redoStack?: readonly { blocks: readonly DocBlock[] }[];
}

export function collectLiveDocumentBlockLists(
  ctx: LiveAssetContext,
  docBlocksOverride?: readonly DocBlock[]
): (readonly DocBlock[])[] {
  const lists: (readonly DocBlock[])[] = [
    docBlocksOverride ?? ctx.document.blocks,
  ];
  if (ctx.pendingDiff) {
    lists.push(ctx.pendingDiff.baseBlocks, ctx.pendingDiff.proposedBlocks);
  }
  if (ctx.undoStack) {
    for (const entry of ctx.undoStack) {
      lists.push(entry.blocks);
    }
  }
  if (ctx.redoStack) {
    for (const entry of ctx.redoStack) {
      lists.push(entry.blocks);
    }
  }
  return lists;
}

export function collectReferencedAssetPaths(
  blockLists: Iterable<readonly DocBlock[]>
): Set<string> {
  const referenced = new Set<string>();
  for (const blocks of blockLists) {
    for (const block of blocks) {
      if (block.type === "image") {
        const src = block.src.trim();
        if (src.startsWith("assets/")) {
          referenced.add(src);
        }
      }
    }
  }
  return referenced;
}

/**
 * Transitions `odAssets` cleanly when switching/opening/creating documents:
 * - Reuses frozen `EMPTY_OD_ASSETS` when empty (zero reference churn).
 * - Preserves `prevAssets` reference when contents are unchanged.
 * - Revokes any `blob:` URLs dropped during transition.
 */
export function transitionOdAssets(
  prevAssets: Record<string, string>,
  incomingAssets?: Record<string, string> | null
): Record<string, string> {
  const hasIncoming =
    Boolean(incomingAssets) && Object.keys(incomingAssets!).length > 0;
  if (!hasIncoming) {
    revokeUnusedBlobUrls(prevAssets, EMPTY_OD_ASSETS);
    return EMPTY_OD_ASSETS;
  }
  const next = incomingAssets!;
  if (areAssetMapsEqual(prevAssets, next)) {
    return prevAssets;
  }
  revokeUnusedBlobUrls(prevAssets, next);
  return { ...next };
}

/**
 * Reconciles `odAssets` returned from disk save with in-memory assets:
 * - Keys in `savedAssets` always take `savedAssets[k]`.
 * - When `mergeWithLatest === false`, keys absent from `savedAssets` (GC'd on disk)
 *   are still retained in memory if referenced by any live stack (`liveBlockLists`,
 *   i.e. active document, `pendingDiff`, `undoStack`, or `redoStack`), so Undo + Save
 *   can restore and re-persist the image via `fallbackAssets`.
 * - Preserves object reference if unchanged (prevents preview memo churn).
 * - Revokes any `blob:` URLs dropped during reconciliation.
 */
export function reconcileSavedOdAssets(
  prevAssets: Record<string, string>,
  savedAssets: Record<string, string>,
  mergeWithLatest: boolean,
  liveBlockLists?: Iterable<readonly DocBlock[]>
): Record<string, string> {
  if (mergeWithLatest) {
    return transitionOdAssets(prevAssets, { ...prevAssets, ...savedAssets });
  }
  const candidate: Record<string, string> = { ...savedAssets };
  if (liveBlockLists) {
    const referenced = collectReferencedAssetPaths(liveBlockLists);
    for (const [key, value] of Object.entries(prevAssets)) {
      if (
        !Object.prototype.hasOwnProperty.call(candidate, key) &&
        referenced.has(key)
      ) {
        candidate[key] = value;
      }
    }
  }
  return transitionOdAssets(prevAssets, candidate);
}

/**
 * Prunes unreferenced `assets/*` entries no longer pointed to by any live
 * document blocks (active doc, pending diff, or undo/redo snapshots).
 */
export function pruneUnreferencedOdAssets(
  prevAssets: Record<string, string>,
  liveBlockLists: Iterable<readonly DocBlock[]>
): Record<string, string> {
  const keys = Object.keys(prevAssets);
  if (keys.length === 0) return EMPTY_OD_ASSETS;
  const referenced = collectReferencedAssetPaths(liveBlockLists);
  let removedAny = false;
  const next: Record<string, string> = {};
  for (const key of keys) {
    if (referenced.has(key)) {
      next[key] = prevAssets[key];
    } else {
      removedAny = true;
    }
  }
  if (!removedAny) return prevAssets;
  return transitionOdAssets(prevAssets, next);
}
