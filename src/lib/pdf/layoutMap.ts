import { sha256BytesUtf8 } from "../crypto/canonicalHash";

export const TABLE_ANCHOR_ROW_STRIDE = 10;

const BASE32_LOWER = "abcdefghijklmnopqrstuvwxyz234567";
const OD_PRIMARY_BOOKMARK_RE = /^od[a-z2-7]{24}$/;
const OD_SUB_BOOKMARK_RE = /^(od[a-z2-7]{24})r([0-9]+)$/;
const EXTERNAL_PARAGRAPH_BOOKMARK_RE = /^odp([0-9]+)$/;
const POSITION_TIE_EPS = 1e-6;

export interface PdfOutlineNodeLike {
  title?: string;
  dest?: string | unknown[] | null;
  items?: PdfOutlineNodeLike[];
}

export interface PdfPageLike {
  view?: number[];
  getViewport?(params: { scale: number }): {
    height: number;
    convertToViewportPoint(x: number, y: number): [number, number] | number[];
  };
}

export interface PdfDocumentLike {
  numPages: number;
  getOutline?(): Promise<PdfOutlineNodeLike[] | null>;
  getDestinations?(): Promise<
    Map<string, unknown[]> | Record<string, unknown[]> | null
  >;
  getDestination?(id: string): Promise<unknown[] | null>;
  getPageIndex?(ref: unknown): Promise<number>;
  getPage?(pageNumber: number): Promise<PdfPageLike>;
}

export interface LayoutSubAnchor {
  rowIndex: number;
  page: number;
  yRatio: number;
  dest?: string;
}

export interface LayoutAnchor {
  blockId: string;
  page: number;
  yRatio: number;
  interpolated: boolean;
  dest?: string;
  subAnchors?: LayoutSubAnchor[];
}

export interface LayoutMap {
  mode: "od" | "external";
  totalPages: number;
  anchors: LayoutAnchor[];
  byBlockId: ReadonlyMap<string, LayoutAnchor>;
}

export interface ExtractLayoutMapOptions {
  mode?: "od" | "external";
  blockIds?: readonly string[];
}

export interface ResolvedPdfPosition {
  blockId: string;
  rowIndex?: number;
  page: number;
  yRatio: number;
  interpolated: boolean;
}

export interface PageBreakBoundary {
  page: number;
  blockId: string;
  yRatio: number;
  interpolated: boolean;
}

function encodeBase32First15(digest: Uint8Array): string {
  let out = "";
  for (let i = 0; i < 15; i += 5) {
    const b0 = digest[i];
    const b1 = digest[i + 1];
    const b2 = digest[i + 2];
    const b3 = digest[i + 3];
    const b4 = digest[i + 4];
    out += BASE32_LOWER[b0 >> 3];
    out += BASE32_LOWER[((b0 & 0x07) << 2) | (b1 >> 6)];
    out += BASE32_LOWER[(b1 >> 1) & 0x1f];
    out += BASE32_LOWER[((b1 & 0x01) << 4) | (b2 >> 4)];
    out += BASE32_LOWER[((b2 & 0x0f) << 1) | (b3 >> 7)];
    out += BASE32_LOWER[(b3 >> 2) & 0x1f];
    out += BASE32_LOWER[((b3 & 0x03) << 3) | (b4 >> 5)];
    out += BASE32_LOWER[b4 & 0x1f];
  }
  return out;
}

/** Computes the deterministic 26-char OneDoc block bookmark name (`"od" + base32_24`). */
export function blockBookmarkName(blockId: string): string {
  const digest = sha256BytesUtf8(blockId);
  return `od${encodeBase32First15(digest)}`;
}

/** Computes the deterministic table stride bookmark name (`"od" + base32_24 + "r" + rowIndex`). */
export function tableRowBookmarkName(
  blockId: string,
  rowIndex: number
): string {
  return `${blockBookmarkName(blockId)}r${rowIndex}`;
}

export function isOneDocBlockBookmarkName(name: string): boolean {
  return OD_PRIMARY_BOOKMARK_RE.test(name) || OD_SUB_BOOKMARK_RE.test(name);
}

function isTargetBookmarkForMode(
  name: string,
  mode: "od" | "external"
): boolean {
  return mode === "od"
    ? isOneDocBlockBookmarkName(name)
    : EXTERNAL_PARAGRAPH_BOOKMARK_RE.test(name);
}

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(1, v));
}

function flattenOutlineItems(
  nodes: readonly PdfOutlineNodeLike[] | null | undefined
): PdfOutlineNodeLike[] {
  if (!Array.isArray(nodes) || nodes.length === 0) return [];
  const out: PdfOutlineNodeLike[] = [];
  const visited = new WeakSet<object>();
  const walk = (list: readonly PdfOutlineNodeLike[], depth: number) => {
    if (depth > 32) return;
    for (const item of list) {
      if (!item || typeof item !== "object" || visited.has(item)) continue;
      visited.add(item);
      out.push(item);
      if (Array.isArray(item.items) && item.items.length > 0) {
        walk(item.items, depth + 1);
      }
    }
  };
  walk(nodes, 0);
  return out;
}

function normalizeDestinationsMap(
  raw: Map<string, unknown[]> | Record<string, unknown[]> | null | undefined
): Map<string, unknown[]> {
  const out = new Map<string, unknown[]>();
  if (!raw) return out;
  if (raw instanceof Map) {
    for (const [k, v] of raw.entries()) {
      if (typeof k === "string" && Array.isArray(v)) {
        out.set(k, v);
      }
    }
    return out;
  }
  if (typeof raw === "object") {
    for (const [k, v] of Object.entries(raw)) {
      if (Array.isArray(v)) {
        out.set(k, v);
      }
    }
  }
  return out;
}

function extractDestOpName(rawOp: unknown): string {
  if (typeof rawOp === "string") return rawOp;
  if (rawOp && typeof rawOp === "object" && "name" in rawOp) {
    const n = (rawOp as { name?: unknown }).name;
    return typeof n === "string" ? n : "";
  }
  return "";
}

function extractRawPdfY(explicitDest: readonly unknown[]): number | null {
  const op = extractDestOpName(explicitDest[1]);
  if (op === "XYZ") {
    const y = explicitDest[3];
    return typeof y === "number" && Number.isFinite(y) ? y : null;
  }
  if (op === "FitH" || op === "FitBH") {
    const y = explicitDest[2];
    return typeof y === "number" && Number.isFinite(y) ? y : null;
  }
  if (op === "FitR") {
    const yTop = explicitDest[5] ?? explicitDest[3];
    return typeof yTop === "number" && Number.isFinite(yTop) ? yTop : null;
  }
  return null;
}

interface ResolvedDestLocation {
  page: number;
  yRatio: number;
  hasExplicitY: boolean;
  dest?: string;
}

function buildPageRefCacheKey(ref: unknown): string | null {
  if (!ref || typeof ref !== "object") return null;
  const rec = ref as { num?: unknown; gen?: unknown };
  if (typeof rec.num === "number" && typeof rec.gen === "number") {
    return `${rec.num}:${rec.gen}`;
  }
  return null;
}

function computeNormalizedYRatio(
  pageProxy: PdfPageLike | null,
  rawY: number | null
): { yRatio: number; hasExplicitY: boolean } {
  if (rawY === null) {
    return { yRatio: 0, hasExplicitY: false };
  }
  if (!pageProxy) {
    return { yRatio: 0, hasExplicitY: false };
  }
  const view = Array.isArray(pageProxy.view) ? pageProxy.view : null;
  if (typeof pageProxy.getViewport === "function") {
    try {
      const vp = pageProxy.getViewport({ scale: 1 });
      if (vp && vp.height > 0 && typeof vp.convertToViewportPoint === "function") {
        const xProbe =
          view && view.length >= 4 && Number.isFinite(view[0]) ? view[0] : 0;
        const pt = vp.convertToViewportPoint(xProbe, rawY);
        if (Array.isArray(pt) && typeof pt[1] === "number" && Number.isFinite(pt[1])) {
          return { yRatio: clamp01(pt[1] / vp.height), hasExplicitY: pt[1] >= 0 && pt[1] <= vp.height };
        }
      }
    } catch {
      // Fallback to raw view box calculation when mock getViewport throws.
    }
  }
  if (view && view.length >= 4) {
    const yMin = view[1];
    const yMax = view[3];
    if (Number.isFinite(yMin) && Number.isFinite(yMax) && yMax > yMin) {
      return {
        yRatio: clamp01((yMax - rawY) / (yMax - yMin)),
        hasExplicitY: rawY >= yMin && rawY <= yMax,
      };
    }
  }
  return { yRatio: 0, hasExplicitY: false };
}

function scalarFromAnchor(page: number, yRatio: number): number {
  return Math.max(0, page - 1) + clamp01(yRatio);
}

function anchorFromScalar(
  scalar: number,
  totalPages: number
): { page: number; yRatio: number } {
  const safeTotal = Math.max(1, totalPages);
  const clamped = Math.max(0, Math.min(safeTotal, scalar));
  if (clamped >= safeTotal) {
    return { page: safeTotal, yRatio: 1 };
  }
  const page = Math.min(safeTotal, Math.max(1, Math.floor(clamped) + 1));
  const yRatio = clamp01(clamped - (page - 1));
  return { page, yRatio };
}

/**
 * Extracts a deterministic `LayoutMap` from a loaded PDF.js document by merging
 * flattened `/Outlines` (`pdfDoc.getOutline()`) and named `/Dests` (`pdfDoc.getDestinations()`).
 */
export async function extractLayoutMap(
  pdfDoc: PdfDocumentLike,
  options: ExtractLayoutMapOptions = {}
): Promise<LayoutMap> {
  const mode: "od" | "external" =
    options.mode ?? (options.blockIds !== undefined ? "od" : "external");
  const totalPages = Math.max(0, Math.floor(pdfDoc.numPages || 0));

  const [rawOutline, rawDestinations] = await Promise.all([
    pdfDoc.getOutline?.().catch(() => null) ?? Promise.resolve(null),
    pdfDoc.getDestinations?.().catch(() => null) ?? Promise.resolve(null),
  ]);
  const destinationsMap = normalizeDestinationsMap(rawDestinations);

  const pageIndexCache = new Map<string, number>();
  const pageProxyCache = new Map<number, PdfPageLike | null>();

  const getCachedPage = async (page: number): Promise<PdfPageLike | null> => {
    if (pageProxyCache.has(page)) {
      return pageProxyCache.get(page) ?? null;
    }
    const proxy = pdfDoc.getPage
      ? await pdfDoc.getPage(page).catch(() => null)
      : null;
    pageProxyCache.set(page, proxy);
    return proxy;
  };

  const resolvePageNumber = async (pageRef: unknown): Promise<number | null> => {
    let pageIdx: number | null = null;
    if (typeof pageRef === "number" && Number.isInteger(pageRef)) {
      pageIdx = pageRef;
    } else if (pageRef && typeof pageRef === "object" && pdfDoc.getPageIndex) {
      const cacheKey = buildPageRefCacheKey(pageRef);
      if (cacheKey && pageIndexCache.has(cacheKey)) {
        pageIdx = pageIndexCache.get(cacheKey)!;
      } else {
        const resolved = await pdfDoc.getPageIndex(pageRef).catch(() => -1);
        if (Number.isInteger(resolved) && resolved >= 0) {
          pageIdx = resolved;
          if (cacheKey) {
            pageIndexCache.set(cacheKey, resolved);
          }
        }
      }
    }
    if (pageIdx === null || pageIdx < 0) return null;
    const page = pageIdx + 1;
    if (totalPages > 0 && page > totalPages) return null;
    return page;
  };

  const resolveDestValue = async (
    destNameHint: string,
    destVal: unknown
  ): Promise<ResolvedDestLocation | null> => {
    let explicitDest: unknown[] | null = null;
    let resolvedDestName: string | undefined =
      destNameHint || (typeof destVal === "string" ? destVal : undefined);

    if (typeof destVal === "string") {
      explicitDest = destinationsMap.get(destVal) ?? null;
      if (!explicitDest && pdfDoc.getDestination) {
        explicitDest = await pdfDoc.getDestination(destVal).catch(() => null);
      }
      resolvedDestName = destVal;
    } else if (Array.isArray(destVal)) {
      explicitDest = destVal;
    } else if (destNameHint && destinationsMap.has(destNameHint)) {
      explicitDest = destinationsMap.get(destNameHint) ?? null;
      resolvedDestName = destNameHint;
    } else if (destNameHint && pdfDoc.getDestination) {
      explicitDest = await pdfDoc.getDestination(destNameHint).catch(() => null);
      resolvedDestName = destNameHint;
    }

    if (!Array.isArray(explicitDest) || explicitDest.length === 0) {
      return null;
    }
    const page = await resolvePageNumber(explicitDest[0]);
    if (page === null) return null;

    const rawY = extractRawPdfY(explicitDest);
    const pageProxy = rawY !== null ? await getCachedPage(page) : null;
    const { yRatio, hasExplicitY } = computeNormalizedYRatio(pageProxy, rawY);

    return {
      page,
      yRatio,
      hasExplicitY,
      ...(resolvedDestName ? { dest: resolvedDestName } : {}),
    };
  };

  const resolvedByName = new Map<string, ResolvedDestLocation>();
  const conflictingDestinations = new Set<string>();
  const recordResolved = (name: string, loc: ResolvedDestLocation | null) => {
    if (!loc) return;
    const prev = resolvedByName.get(name);
    if (
      mode === "external" && prev &&
      (prev.page !== loc.page ||
        (prev.hasExplicitY && loc.hasExplicitY && Math.abs(prev.yRatio - loc.yRatio) > POSITION_TIE_EPS))
    ) conflictingDestinations.add(name);
    if (!prev || (!prev.hasExplicitY && loc.hasExplicitY)) {
      resolvedByName.set(name, loc);
    }
  };

  const flatOutline = flattenOutlineItems(rawOutline);
  for (const node of flatOutline) {
    const title = typeof node.title === "string" ? node.title.trim() : "";
    const destStr = typeof node.dest === "string" ? node.dest.trim() : "";

    if (title && isTargetBookmarkForMode(title, mode)) {
      const hint = destStr || (destinationsMap.has(title) ? title : "");
      const loc = await resolveDestValue(hint, node.dest ?? title);
      recordResolved(title, loc);
    } else if (destStr && isTargetBookmarkForMode(destStr, mode)) {
      const loc = await resolveDestValue(destStr, destStr);
      recordResolved(destStr, loc);
    }
  }

  for (const [destName, destArray] of destinationsMap.entries()) {
    if (!isTargetBookmarkForMode(destName, mode)) continue;
    const loc = await resolveDestValue(destName, destArray);
    recordResolved(destName, loc);
  }

  if (mode === "external") {
    const items: Array<{ idx: number; anchor: LayoutAnchor }> = [];
    for (const [name, loc] of resolvedByName.entries()) {
      const m = EXTERNAL_PARAGRAPH_BOOKMARK_RE.exec(name);
      if (!m) continue;
      const idx = Number.parseInt(m[1], 10);
      items.push({
        idx,
        anchor: {
          blockId: name,
          page: loc.page,
          yRatio: loc.yRatio,
          // A page-only or conflicting destination is a navigation hint, never a cut.
          interpolated: !loc.hasExplicitY || conflictingDestinations.has(name),
          ...(loc.dest ? { dest: loc.dest } : { dest: name }),
        },
      });
    }
    items.sort((a, b) => a.idx - b.idx);
    const anchors = items.map((it) => it.anchor);
    const byBlockId = new Map<string, LayoutAnchor>(
      anchors.map((a) => [a.blockId, a])
    );
    return { mode: "external", totalPages, anchors, byBlockId };
  }

  // "od" mode: map ordered blockIds + attach table subAnchors + monotonically interpolate gaps.
  const subAnchorsByBase = new Map<string, LayoutSubAnchor[]>();
  for (const [name, loc] of resolvedByName.entries()) {
    const m = OD_SUB_BOOKMARK_RE.exec(name);
    if (!m) continue;
    const baseName = m[1];
    const rowIndex = Number.parseInt(m[2], 10);
    const list = subAnchorsByBase.get(baseName) ?? [];
    list.push({
      rowIndex,
      page: loc.page,
      yRatio: loc.yRatio,
      ...(loc.dest ? { dest: loc.dest } : { dest: name }),
    });
    subAnchorsByBase.set(baseName, list);
  }
  for (const list of subAnchorsByBase.values()) {
    list.sort((a, b) => a.rowIndex - b.rowIndex);
  }

  const orderedBlockIds: string[] = [];
  const seenIds = new Set<string>();
  for (const id of options.blockIds ?? []) {
    if (!seenIds.has(id)) {
      seenIds.add(id);
      orderedBlockIds.push(id);
    }
  }

  if (orderedBlockIds.length === 0) {
    return { mode: "od", totalPages, anchors: [], byBlockId: new Map() };
  }

  const measuredPositions: Array<ResolvedDestLocation | null> =
    orderedBlockIds.map((id) => {
      const primary = blockBookmarkName(id);
      return resolvedByName.get(primary) ?? null;
    });

  const measuredIndices: number[] = [];
  for (let i = 0; i < measuredPositions.length; i++) {
    if (measuredPositions[i] !== null) {
      measuredIndices.push(i);
    }
  }

  if (measuredIndices.length === 0) {
    return { mode: "od", totalPages, anchors: [], byBlockId: new Map() };
  }

  const anchors: Array<LayoutAnchor | null> = orderedBlockIds.map((id, i) => {
    const loc = measuredPositions[i];
    if (!loc) return null;
    const primary = blockBookmarkName(id);
    const subs = subAnchorsByBase.get(primary);
    return {
      blockId: id,
      page: loc.page,
      yRatio: loc.yRatio,
      interpolated: false,
      ...(loc.dest ? { dest: loc.dest } : { dest: primary }),
      ...(subs && subs.length > 0 ? { subAnchors: subs } : {}),
    };
  });

  // Fill leading missing blocks (before first measured anchor).
  const firstIdx = measuredIndices[0];
  const firstScalar = scalarFromAnchor(
    measuredPositions[firstIdx]!.page,
    measuredPositions[firstIdx]!.yRatio
  );
  for (let i = 0; i < firstIdx; i++) {
    const t = i / firstIdx;
    const { page, yRatio } = anchorFromScalar(firstScalar * t, totalPages);
    const subs = subAnchorsByBase.get(blockBookmarkName(orderedBlockIds[i]));
    anchors[i] = {
      blockId: orderedBlockIds[i],
      page,
      yRatio,
      interpolated: true,
      ...(subs && subs.length > 0 ? { subAnchors: subs } : {}),
    };
  }

  // Fill interior gaps monotonically between consecutive measured anchors.
  for (let m = 0; m + 1 < measuredIndices.length; m++) {
    const leftIdx = measuredIndices[m];
    const rightIdx = measuredIndices[m + 1];
    if (rightIdx - leftIdx <= 1) continue;
    const leftS = scalarFromAnchor(
      measuredPositions[leftIdx]!.page,
      measuredPositions[leftIdx]!.yRatio
    );
    const rightS = Math.max(
      leftS,
      scalarFromAnchor(
        measuredPositions[rightIdx]!.page,
        measuredPositions[rightIdx]!.yRatio
      )
    );
    const span = rightIdx - leftIdx;
    for (let i = leftIdx + 1; i < rightIdx; i++) {
      const t = (i - leftIdx) / span;
      const { page, yRatio } = anchorFromScalar(
        leftS + (rightS - leftS) * t,
        totalPages
      );
      const subs = subAnchorsByBase.get(blockBookmarkName(orderedBlockIds[i]));
      anchors[i] = {
        blockId: orderedBlockIds[i],
        page,
        yRatio,
        interpolated: true,
        ...(subs && subs.length > 0 ? { subAnchors: subs } : {}),
      };
    }
  }

  // Fill trailing missing blocks (after last measured anchor).
  const lastIdx = measuredIndices[measuredIndices.length - 1];
  const lastS = scalarFromAnchor(
    measuredPositions[lastIdx]!.page,
    measuredPositions[lastIdx]!.yRatio
  );
  const endS = Math.max(lastS, Math.max(1, totalPages));
  const tailSpan = orderedBlockIds.length - lastIdx;
  for (let i = lastIdx + 1; i < orderedBlockIds.length; i++) {
    const t = (i - lastIdx) / tailSpan;
    const { page, yRatio } = anchorFromScalar(
      lastS + (endS - lastS) * t,
      totalPages
    );
    const subs = subAnchorsByBase.get(blockBookmarkName(orderedBlockIds[i]));
    anchors[i] = {
      blockId: orderedBlockIds[i],
      page,
      yRatio,
      interpolated: true,
      ...(subs && subs.length > 0 ? { subAnchors: subs } : {}),
    };
  }

  const finalAnchors = anchors.filter(
    (a): a is LayoutAnchor => a !== null
  );
  const byBlockId = new Map<string, LayoutAnchor>(
    finalAnchors.map((a) => [a.blockId, a])
  );
  return { mode: "od", totalPages, anchors: finalAnchors, byBlockId };
}

/**
 * Resolves a `(page, yRatio)` PDF viewport position to the owning block (and optional
 * table `rowIndex` when hitting inside a long-table stride sub-anchor).
 */
export function resolveBlockAtPdfPosition(
  layoutMap: LayoutMap,
  page: number,
  yRatio: number
): ResolvedPdfPosition | null {
  if (layoutMap.anchors.length === 0) return null;
  const maxPage = Math.max(1, layoutMap.totalPages);
  const clampedPage = Math.max(1, Math.min(maxPage, Math.floor(page || 1)));
  const targetScalar = scalarFromAnchor(clampedPage, clamp01(yRatio));

  const timeline: Array<{
    scalar: number;
    entry: ResolvedPdfPosition;
  }> = [];

  for (const anchor of layoutMap.anchors) {
    timeline.push({
      scalar: scalarFromAnchor(anchor.page, anchor.yRatio),
      entry: {
        blockId: anchor.blockId,
        page: anchor.page,
        yRatio: anchor.yRatio,
        interpolated: anchor.interpolated,
      },
    });
    if (anchor.subAnchors) {
      for (const sub of anchor.subAnchors) {
        timeline.push({
          scalar: scalarFromAnchor(sub.page, sub.yRatio),
          entry: {
            blockId: anchor.blockId,
            rowIndex: sub.rowIndex,
            page: sub.page,
            yRatio: sub.yRatio,
            interpolated: false,
          },
        });
      }
    }
  }

  if (timeline.length === 0) return null;
  timeline.sort((a, b) => a.scalar - b.scalar);

  let chosen = timeline[0].entry;
  for (const item of timeline) {
    if (item.scalar <= targetScalar + POSITION_TIE_EPS) {
      chosen = item.entry;
    } else {
      break;
    }
  }
  return chosen;
}

/**
 * Computes first-block page transition boundaries starting from page 2 (`page >= 2`)
 * for rendering non-printable Word page-break lines in the semantic editor.
 */
export function computePageBreakBoundaries(
  layoutMap: LayoutMap,
  blockIds?: readonly string[]
): PageBreakBoundary[] {
  if (layoutMap.anchors.length === 0) return [];
  const orderedAnchors: LayoutAnchor[] = blockIds
    ? blockIds
        .map((id) => layoutMap.byBlockId.get(id))
        .filter((a): a is LayoutAnchor => a !== undefined)
    : layoutMap.anchors;

  const boundaries: PageBreakBoundary[] = [];
  let highestPage = 1;
  for (const anchor of orderedAnchors) {
    if (anchor.page > highestPage && anchor.page >= 2) {
      boundaries.push({
        page: anchor.page,
        blockId: anchor.blockId,
        yRatio: anchor.yRatio,
        interpolated: anchor.interpolated,
      });
      highestPage = anchor.page;
    }
  }
  return boundaries;
}
