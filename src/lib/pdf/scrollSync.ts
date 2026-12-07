import type { DocBlock } from "../../types/document";
import { computeBlockDiff } from "../docDiff";

export interface ScrollAnchorPoint {
  blockId: string;
  y: number;
  page?: number;
  yRatio?: number;
}

export interface SyncKnot {
  editorY: number;
  pdfY: number;
  blockId?: string;
}

export interface SyncScrollBounds {
  editorMaxScrollY?: number;
  pdfMaxScrollY?: number;
}

function clampNonNegativeFinite(value: number | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return 0;
  return Math.max(0, value);
}

/**
 * Builds a monotonically non-decreasing piecewise-linear knot table pairing
 * editor `[data-block-id]` pixel offsets with PDF `LayoutMap` pixel offsets.
 * Always starts at `(0, 0)` and optionally terminates at `(editorMaxScrollY, pdfMaxScrollY)`
 * so unmapped or unmatched regions fall back cleanly to proportional linear scrolling.
 */
export function buildSyncKnots(
  editorAnchors: readonly ScrollAnchorPoint[],
  pdfAnchors: readonly ScrollAnchorPoint[],
  bounds?: SyncScrollBounds
): SyncKnot[] {
  const pdfYByBlockId = new Map<string, number>();
  for (const anchor of pdfAnchors) {
    if (!anchor.blockId || !Number.isFinite(anchor.y)) continue;
    if (!pdfYByBlockId.has(anchor.blockId)) {
      pdfYByBlockId.set(anchor.blockId, Math.max(0, anchor.y));
    }
  }

  const knots: SyncKnot[] = [{ editorY: 0, pdfY: 0 }];
  let prevEditorY = 0;
  let prevPdfY = 0;

  for (const editorAnchor of editorAnchors) {
    if (!editorAnchor.blockId || !Number.isFinite(editorAnchor.y)) continue;
    const matchedPdfY = pdfYByBlockId.get(editorAnchor.blockId);
    if (matchedPdfY === undefined) continue;

    const eY = Math.max(prevEditorY, Math.max(0, editorAnchor.y));
    const pY = Math.max(prevPdfY, matchedPdfY);
    if (eY === prevEditorY && pY === prevPdfY) {
      if (knots.length === 1 && knots[0].blockId === undefined) {
        knots[0].blockId = editorAnchor.blockId;
      }
      continue;
    }

    knots.push({
      editorY: eY,
      pdfY: pY,
      blockId: editorAnchor.blockId,
    });
    prevEditorY = eY;
    prevPdfY = pY;
  }

  if (bounds) {
    const endE =
      typeof bounds.editorMaxScrollY === "number" &&
      Number.isFinite(bounds.editorMaxScrollY)
        ? Math.max(prevEditorY, clampNonNegativeFinite(bounds.editorMaxScrollY))
        : prevEditorY;
    const endP =
      typeof bounds.pdfMaxScrollY === "number" &&
      Number.isFinite(bounds.pdfMaxScrollY)
        ? Math.max(prevPdfY, clampNonNegativeFinite(bounds.pdfMaxScrollY))
        : prevPdfY;
    if (endE > prevEditorY || endP > prevPdfY) {
      knots.push({ editorY: endE, pdfY: endP });
    }
  }

  return knots;
}

function interpolateKnots(
  knots: readonly SyncKnot[],
  value: number,
  fromAxis: "editorY" | "pdfY",
  toAxis: "editorY" | "pdfY"
): number {
  if (knots.length === 0 || !Number.isFinite(value)) return 0;
  if (knots.length === 1 || value <= knots[0][fromAxis]) {
    return knots[0][toAxis];
  }
  const last = knots[knots.length - 1];
  if (value >= last[fromAxis]) {
    return last[toAxis];
  }

  let lo = 0;
  let hi = knots.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (knots[mid][fromAxis] <= value) {
      lo = mid;
    } else {
      hi = mid;
    }
  }

  const k0 = knots[lo];
  const k1 = knots[lo + 1];
  const span = k1[fromAxis] - k0[fromAxis];
  if (span <= 0) {
    return k0[toAxis];
  }
  const t = (value - k0[fromAxis]) / span;
  return k0[toAxis] + (k1[toAxis] - k0[toAxis]) * t;
}

/** Maps an editor scrollTop offset to the corresponding PDF scrollTop offset. */
export function mapEditorYToPdfY(
  knots: readonly SyncKnot[],
  editorY: number
): number {
  return interpolateKnots(knots, editorY, "editorY", "pdfY");
}

/** Maps a PDF scrollTop offset to the corresponding editor scrollTop offset. */
export function mapPdfYToEditorY(
  knots: readonly SyncKnot[],
  pdfY: number
): number {
  return interpolateKnots(knots, pdfY, "pdfY", "editorY");
}

/**
 * Computes the set of `currentBlocks` IDs that were added or modified since
 * `renderedBlocks` (the block snapshot used for the currently displayed truth PDF),
 * leveraging `computeBlockDiff` from `docDiff.ts` while preserving live `currentBlocks` IDs.
 */
export function computeStaleTruthBlockIds(
  renderedBlocks: readonly DocBlock[] | null | undefined,
  currentBlocks: readonly DocBlock[]
): ReadonlySet<string> {
  if (!renderedBlocks || currentBlocks.length === 0) {
    return new Set<string>();
  }
  if (renderedBlocks === currentBlocks) {
    return new Set<string>();
  }

  const entries = computeBlockDiff([...renderedBlocks], [...currentBlocks]);
  const staleIds = new Set<string>();
  let currentIdx = 0;

  for (const entry of entries) {
    if (entry.kind === "deleted" || entry.kind === "numbering_batch") {
      continue;
    }
    const currentBlock = currentBlocks[currentIdx];
    currentIdx += 1;
    if (!currentBlock?.id) continue;

    if (
      entry.kind === "added" ||
      entry.kind === "modified" ||
      Boolean(entry.foldedByBatchKey)
    ) {
      staleIds.add(currentBlock.id);
    }
  }

  return staleIds;
}
