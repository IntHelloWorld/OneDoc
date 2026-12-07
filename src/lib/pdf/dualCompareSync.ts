import type { DocDocument, RenderEnginesStatus } from "../../types/document";
import type { TemplateSlotMeta } from "../../types/style";
import type {
  StudioAnchorMapping,
  StudioPreviewScope,
} from "../../types/studioCompare";
import type { LayoutAnchor, LayoutMap } from "./layoutMap";

export const SLOW_DOC_DURATION_MS = 3500;
export const SLOW_DOC_PAGE_THRESHOLD = 25;
export const COMPACT_SINGLE_PANE_WIDTH_PX = 1280;

export type DualBodySyncMode = "unbound" | "manual_pair" | "anchor_sync";

export interface DualPagePairOffset {
  leftPage: number;
  rightPage: number;
}

export interface DualSyncTarget {
  page: number;
  yRatio: number;
  isApproximate: boolean;
  reason:
    | "equal_lock"
    | "prefix_locked"
    | "manual_pair"
    | "anchor_sync";
  matchedAnchorId?: string;
  matchedBlockId?: string;
}

export interface DualCompareSyncStateDescriptor {
  kind:
    | "unavailable"
    | "scoped_preview"
    | "equal_lock"
    | "unequal_delta";
  leftPages: number;
  rightPages: number;
  pageDelta: number | null;
  prefixLockedPages: number;
  bodySyncMode: DualBodySyncMode;
  showPageDeltaBadge: boolean;
}

export interface SlowDocMetricsInput {
  cached: boolean;
  durationMs: number;
  pages?: number;
}

export interface SlowDocDowngradeDecision {
  shouldDowngrade: boolean;
  reason?: "duration" | "pages";
  durationMs: number;
  pages: number;
}

export type DualEngineTier =
  | "word_truth"
  | "libreoffice_approx"
  | "html_approx"
  | "ole2_needs_docx";

export interface DualEngineTierStatus {
  tier: DualEngineTier;
  badgeLabel: string;
  notice?: string;
  isTruthGrade: boolean;
}

export function computePrefixLockedPages(
  slotMeta?: TemplateSlotMeta | null,
  anchorMappings?: StudioAnchorMapping[],
  leftLayoutMap?: LayoutMap | null
): number {
  if (!slotMeta?.hasPrefix || slotMeta.prefixFlow !== "independentPage") {
    return 0;
  }
  let maxFixedPage = 1;
  if (anchorMappings && leftLayoutMap) {
    for (const mapping of anchorMappings) {
      if (!mapping.isPrefixFixed) continue;
      const anchor = leftLayoutMap.byBlockId.get(mapping.sourceAnchorId);
      if (anchor && anchor.page > maxFixedPage) {
        maxFixedPage = anchor.page;
      }
    }
  }
  return maxFixedPage;
}

export function shouldShowPageDeltaBadge(params: {
  scopedPreview: boolean;
  leftPages: number;
  rightPages: number;
}): boolean {
  if (params.scopedPreview) return false;
  return (
    params.leftPages > 0 &&
    params.rightPages > 0 &&
    params.leftPages !== params.rightPages
  );
}

export function describeDualCompareSyncState(params: {
  leftPages: number;
  rightPages: number;
  scopedPreview: boolean;
  prefixLockedPages: number;
  bodySyncMode: DualBodySyncMode;
}): DualCompareSyncStateDescriptor {
  const {
    leftPages,
    rightPages,
    scopedPreview,
    prefixLockedPages,
    bodySyncMode,
  } = params;
  if (scopedPreview) {
    return {
      kind: "scoped_preview",
      leftPages,
      rightPages,
      pageDelta: null,
      prefixLockedPages,
      bodySyncMode,
      showPageDeltaBadge: false,
    };
  }
  if (leftPages <= 0 || rightPages <= 0) {
    return {
      kind: "unavailable",
      leftPages,
      rightPages,
      pageDelta: null,
      prefixLockedPages,
      bodySyncMode,
      showPageDeltaBadge: false,
    };
  }
  if (leftPages === rightPages) {
    return {
      kind: "equal_lock",
      leftPages,
      rightPages,
      pageDelta: 0,
      prefixLockedPages,
      bodySyncMode,
      showPageDeltaBadge: false,
    };
  }
  return {
    kind: "unequal_delta",
    leftPages,
    rightPages,
    pageDelta: rightPages - leftPages,
    prefixLockedPages,
    bodySyncMode,
    showPageDeltaBadge: true,
  };
}

function clampPage(page: number, maxPages: number): number {
  if (maxPages <= 1) return 1;
  return Math.max(1, Math.min(maxPages, Math.round(page)));
}

function clampRatio(yRatio: number): number {
  if (!Number.isFinite(yRatio)) return 0;
  return Math.round(Math.max(0, Math.min(1, yRatio)) * 10_000) / 10_000;
}

function findNearestAnchorAtPosition(
  layoutMap: LayoutMap,
  page: number,
  yRatio: number
): LayoutAnchor | null {
  if (layoutMap.anchors.length === 0) return null;
  let best = layoutMap.anchors[0];
  let bestDist = Infinity;
  const cursorScore = page + clampRatio(yRatio);
  for (const anchor of layoutMap.anchors) {
    const anchorScore = anchor.page + anchor.yRatio;
    const dist = Math.abs(anchorScore - cursorScore);
    if (dist < bestDist) {
      bestDist = dist;
      best = anchor;
    }
  }
  return best;
}

/**
 * Computes the counterpart viewport position for dual-truth Studio comparison:
 * - Equal total pages (and non-scoped): 1:1 exact page & yRatio lock (`isApproximate: false`)
 * - Unequal total pages inside independent-page fixed prefix: 1:1 exact lock (`isApproximate: false`)
 * - Unequal total pages inside body:
 *   - `"unbound"` -> returns `null` (no blind scroll sync)
 *   - `"manual_pair"` -> user-paired page offset (`isApproximate: true`)
 *   - `"anchor_sync"` -> `LayoutMap` anchor correspondence via `odp<n> -> draftBlockId` (`isApproximate: true`)
 * - Scoped quick preview -> disables cross-scroll sync (`null`) so partial page counts never mislead.
 */
export function computeCounterpartScrollTarget(params: {
  sourceSide: "left" | "right";
  sourcePos: { page: number; yRatio: number };
  leftPages: number;
  rightPages: number;
  scopedPreview: boolean;
  prefixLockedPages: number;
  bodySyncMode: DualBodySyncMode;
  manualPair?: DualPagePairOffset | null;
  anchorMappings?: StudioAnchorMapping[];
  leftLayoutMap?: LayoutMap | null;
  rightLayoutMap?: LayoutMap | null;
}): DualSyncTarget | null {
  const {
    sourceSide,
    sourcePos,
    leftPages,
    rightPages,
    scopedPreview,
    prefixLockedPages,
    bodySyncMode,
    manualPair,
    anchorMappings,
    leftLayoutMap,
    rightLayoutMap,
  } = params;

  if (scopedPreview || leftPages <= 0 || rightPages <= 0) {
    return null;
  }

  const targetMaxPages = sourceSide === "left" ? rightPages : leftPages;
  const yRatio = clampRatio(sourcePos.yRatio);

  if (leftPages === rightPages) {
    return {
      page: clampPage(sourcePos.page, targetMaxPages),
      yRatio,
      isApproximate: false,
      reason: "equal_lock",
    };
  }

  if (
    prefixLockedPages > 0 &&
    sourcePos.page <= prefixLockedPages &&
    sourcePos.page <= targetMaxPages
  ) {
    return {
      page: clampPage(sourcePos.page, targetMaxPages),
      yRatio,
      isApproximate: false,
      reason: "prefix_locked",
    };
  }

  if (bodySyncMode === "unbound") {
    return null;
  }

  if (bodySyncMode === "manual_pair") {
    const baseLeft = manualPair?.leftPage ?? prefixLockedPages + 1;
    const baseRight = manualPair?.rightPage ?? prefixLockedPages + 1;
    const delta = baseRight - baseLeft;
    const targetPage =
      sourceSide === "left"
        ? sourcePos.page + delta
        : sourcePos.page - delta;
    return {
      page: clampPage(targetPage, targetMaxPages),
      yRatio,
      isApproximate: true,
      reason: "manual_pair",
    };
  }

  // anchor_sync via E03 LayoutMap + odp<n> <-> draftBlockId correspondence.
  if (anchorMappings && anchorMappings.length > 0 && leftLayoutMap && rightLayoutMap) {
    const sourceMap = sourceSide === "left" ? leftLayoutMap : rightLayoutMap;
    const targetMap = sourceSide === "left" ? rightLayoutMap : leftLayoutMap;
    const nearest = findNearestAnchorAtPosition(sourceMap, sourcePos.page, yRatio);
    if (nearest) {
      const mapping =
        sourceSide === "left"
          ? anchorMappings.find((m) => m.sourceAnchorId === nearest.blockId)
          : anchorMappings.find((m) => m.draftBlockId === nearest.blockId);
      if (mapping) {
        const targetId =
          sourceSide === "left"
            ? mapping.draftBlockId
            : mapping.sourceAnchorId;
        const targetAnchor = targetMap.byBlockId.get(targetId);
        if (targetAnchor) {
          const offsetWithinAnchor = yRatio - nearest.yRatio;
          const nextRatio = clampRatio(targetAnchor.yRatio + offsetWithinAnchor);
          return {
            page: clampPage(targetAnchor.page, targetMaxPages),
            yRatio: nextRatio,
            isApproximate: true,
            reason: "anchor_sync",
            matchedAnchorId: mapping.sourceAnchorId,
            matchedBlockId: mapping.draftBlockId,
          };
        }
      }
    }
  }

  // Conservative approximate fallback when anchor_sync is enabled before anchors populate.
  const bodySrcSpan = Math.max(
    1,
    (sourceSide === "left" ? leftPages : rightPages) - prefixLockedPages
  );
  const bodyDstSpan = Math.max(1, targetMaxPages - prefixLockedPages);
  const relIdx = Math.max(0, sourcePos.page - prefixLockedPages - 1);
  const mappedBodyOffset = Math.round((relIdx / bodySrcSpan) * bodyDstSpan);
  return {
    page: clampPage(prefixLockedPages + 1 + mappedBodyOffset, targetMaxPages),
    yRatio,
    isApproximate: true,
    reason: "anchor_sync",
  };
}

export function shouldAutoDowngradeSlowDoc(
  metrics: SlowDocMetricsInput
): SlowDocDowngradeDecision {
  const pages = metrics.pages ?? 0;
  if (pages >= SLOW_DOC_PAGE_THRESHOLD) {
    return {
      shouldDowngrade: true,
      reason: "pages",
      durationMs: metrics.durationMs,
      pages,
    };
  }
  if (!metrics.cached && metrics.durationMs > SLOW_DOC_DURATION_MS) {
    return {
      shouldDowngrade: true,
      reason: "duration",
      durationMs: metrics.durationMs,
      pages,
    };
  }
  return {
    shouldDowngrade: false,
    durationMs: metrics.durationMs,
    pages,
  };
}

export function buildScopedPreviewCandidates(
  doc: DocDocument | null,
  windowSize = 16
): StudioPreviewScope[] {
  if (!doc || doc.blocks.length === 0) return [];
  const total = doc.blocks.length;
  const clampedWindow = Math.max(4, Math.min(32, windowSize));
  const scopes: StudioPreviewScope[] = [];

  for (let start = 0; start < total; start += clampedWindow) {
    const end = Math.min(total, start + clampedWindow);
    const firstHeading = doc.blocks
      .slice(start, end)
      .find((b) => b.type === "heading" || b.type === "title");
    const headingTag =
      firstHeading && (firstHeading.type === "heading" || firstHeading.type === "title")
        ? ` · ${firstHeading.text.slice(0, 14)}`
        : "";
    scopes.push({
      startBlockIndex: start,
      endBlockIndexExclusive: end,
      label: `局部快速预览（第 ${start + 1}-${end} 块${headingTag}）`,
    });
    if (scopes.length >= 12) break;
  }
  return scopes;
}

export function resolveDualEngineTierStatus(params: {
  enginesStatus: RenderEnginesStatus | null;
  activeEngineId?: string;
  isTruthGrade?: boolean;
  degradedToApprox?: boolean;
  ole2MissingEngineError?: string | null;
}): DualEngineTierStatus {
  const {
    enginesStatus,
    activeEngineId,
    isTruthGrade,
    degradedToApprox,
    ole2MissingEngineError,
  } = params;

  if (ole2MissingEngineError) {
    return {
      tier: "ole2_needs_docx",
      badgeLabel: "旧版 .doc/.dot 需转换",
      notice: ole2MissingEngineError,
      isTruthGrade: false,
    };
  }

  if (
    degradedToApprox ||
    enginesStatus?.circuitBroken ||
    (enginesStatus && !enginesStatus.available)
  ) {
    return {
      tier: "html_approx",
      badgeLabel: "HTML 近似排版",
      notice:
        enginesStatus?.fallbackHint ??
        "未检测到 Word / WPS / LibreOffice 真值引擎，已自动降级为 HTML 近似预览。",
      isTruthGrade: false,
    };
  }

  const effectiveKind = (
    activeEngineId ?? enginesStatus?.activeEngine?.kind
  )?.toLowerCase();
  if (effectiveKind === "libreoffice") {
    return {
      tier: "libreoffice_approx",
      badgeLabel: "LibreOffice 渲染（非 Word）",
      notice:
        "当前通过 LibreOffice 渲染 PDF，断行与中文字距可能与 Word/WPS 存在细微偏差。",
      isTruthGrade: false,
    };
  }

  if (
    isTruthGrade ||
    effectiveKind === "word" ||
    effectiveKind === "wps" ||
    enginesStatus?.truthPreviewSupported
  ) {
    const label =
      effectiveKind === "wps" ? "WPS 真值引擎" : "Word 真值引擎";
    return {
      tier: "word_truth",
      badgeLabel: label,
      isTruthGrade: true,
    };
  }

  return {
    tier: "html_approx",
    badgeLabel: "HTML 近似排版",
    notice: "当前环境未启用桌面 PDF 真值引擎，显示近似排版预览。",
    isTruthGrade: false,
  };
}
