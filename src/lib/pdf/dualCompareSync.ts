import type { DocDocument, RenderEngineKind } from "../../types/document";
import type { StudioAnchorMapping } from "../../types/studioCompare";
import type { LayoutMap } from "./layoutMap";

export const COMPACT_SINGLE_PANE_WIDTH_PX = 1280;

export function isCompactDualViewport(width: number): boolean {
  return width < COMPACT_SINGLE_PANE_WIDTH_PX;
}

export type DualEngineTier =
  | "word_truth"
  | "libreoffice_approx"
  | "unavailable"
  | "ole2_needs_docx";

export interface DualEngineTierStatus {
  tier: DualEngineTier;
  badgeLabel: string;
  notice?: string;
  isTruthGrade: boolean;
}

export interface StudioActiveSegment {
  id: string;
  label: string;
  excluded?: boolean;
  sourceAnchorId?: string | null;
  draftBlockId?: string | null;
  startPage?: number;
  endPage?: number;
}

export interface SegmentAlignmentTarget {
  leftAnchorId: string | null;
  rightBlockId: string | null;
  leftPage: number | null;
  rightPage: number | null;
  excluded: boolean;
}

export function formatExcludedSegmentNotice(
  segment: Pick<StudioActiveSegment, "label" | "startPage" | "endPage">
): string {
  const cleanLabel = segment.label.trim() || "该片段";
  const hasStart =
    typeof segment.startPage === "number" &&
    Number.isFinite(segment.startPage) &&
    segment.startPage > 0;
  if (!hasStart) {
    return `「${cleanLabel}」已剔除，不会进入模板`;
  }
  const start = Math.floor(segment.startPage!);
  const hasEnd =
    typeof segment.endPage === "number" &&
    Number.isFinite(segment.endPage) &&
    segment.endPage > start;
  if (hasEnd) {
    return `「${cleanLabel}（原第 ${start}–${Math.floor(segment.endPage!)} 页）」已剔除，不会进入模板`;
  }
  return `「${cleanLabel}（原第 ${start} 页）」已剔除，不会进入模板`;
}

export function resolveSegmentAlignmentTarget(params: {
  segment: StudioActiveSegment | null;
  anchorMappings?: readonly StudioAnchorMapping[];
  leftLayoutMap?: LayoutMap | null;
  rightLayoutMap?: LayoutMap | null;
  importedDoc?: DocDocument | null;
  fallbackLeftPage?: number;
}): SegmentAlignmentTarget {
  const {
    segment,
    anchorMappings,
    leftLayoutMap,
    rightLayoutMap,
    importedDoc,
    fallbackLeftPage = 1,
  } = params;

  if (segment) {
    const mappingBySource = segment.sourceAnchorId
      ? anchorMappings?.find((m) => m.sourceAnchorId === segment.sourceAnchorId)
      : undefined;
    const mappingByDraft = segment.draftBlockId
      ? anchorMappings?.find((m) => m.draftBlockId === segment.draftBlockId)
      : undefined;

    const leftAnchorId =
      segment.sourceAnchorId ?? mappingByDraft?.sourceAnchorId ?? null;
    const leftPage =
      (leftAnchorId ? leftLayoutMap?.byBlockId?.get(leftAnchorId)?.page : undefined) ??
      segment.startPage ??
      null;

    if (segment.excluded) {
      return {
        leftAnchorId,
        rightBlockId: null,
        leftPage,
        rightPage: null,
        excluded: true,
      };
    }

    let rightBlockId =
      segment.draftBlockId ?? mappingBySource?.draftBlockId ?? null;
    if (
      !rightBlockId &&
      segment.sourceAnchorId &&
      importedDoc?.blocks.some((b) => b.id === segment.sourceAnchorId)
    ) {
      rightBlockId = segment.sourceAnchorId;
    }
    const rightPage = rightBlockId
      ? rightLayoutMap?.byBlockId?.get(rightBlockId)?.page ?? null
      : null;

    return {
      leftAnchorId,
      rightBlockId,
      leftPage,
      rightPage,
      excluded: false,
    };
  }

  // Fallback alignment when no segment was explicitly clicked yet.
  let chosenMapping: StudioAnchorMapping | undefined;
  const nonFixedMappings = anchorMappings?.filter((m) => !m.isPrefixFixed) ?? [];
  const preferredPool =
    nonFixedMappings.length > 0 ? nonFixedMappings : anchorMappings ?? [];
  const preferredSourceIds = new Set(preferredPool.map((m) => m.sourceAnchorId));

  if (leftLayoutMap && leftLayoutMap.anchors.length > 0 && preferredPool.length > 0) {
    const targetPage = Math.max(1, Math.floor(fallbackLeftPage || 1));
    const anchorAtOrAfter =
      leftLayoutMap.anchors.find(
        (a) => a.page >= targetPage && preferredSourceIds.has(a.blockId)
      ) ??
      leftLayoutMap.anchors.find((a) => preferredSourceIds.has(a.blockId));
    if (anchorAtOrAfter) {
      chosenMapping = preferredPool.find(
        (m) => m.sourceAnchorId === anchorAtOrAfter.blockId
      );
    }
  }
  if (!chosenMapping && preferredPool.length > 0) {
    chosenMapping = preferredPool[0];
  }

  const leftAnchorId = chosenMapping?.sourceAnchorId ?? null;
  const rightBlockId = chosenMapping?.draftBlockId ?? null;
  const leftPage = leftAnchorId
    ? leftLayoutMap?.byBlockId?.get(leftAnchorId)?.page ?? fallbackLeftPage ?? null
    : fallbackLeftPage ?? null;
  const rightPage = rightBlockId
    ? rightLayoutMap?.byBlockId?.get(rightBlockId)?.page ?? null
    : null;

  return {
    leftAnchorId,
    rightBlockId,
    leftPage,
    rightPage,
    excluded: false,
  };
}

export function resolveDualEngineTierStatus(
  engine: RenderEngineKind | null,
  ole2MissingEngineError?: string | null
): DualEngineTierStatus {
  if (ole2MissingEngineError) {
    return {
      tier: "ole2_needs_docx",
      badgeLabel: "旧版 .doc/.dot 需转换",
      notice: ole2MissingEngineError,
      isTruthGrade: false,
    };
  }
  if (!engine) {
    return { tier: "unavailable", badgeLabel: "暂无 PDF", isTruthGrade: false };
  }
  if (engine === "libreOffice") {
    return {
      tier: "libreoffice_approx",
      badgeLabel: "LibreOffice 渲染（非 Word）",
      notice:
        "当前通过 LibreOffice 渲染 PDF，断行与中文字距可能与 Word/WPS 存在细微偏差。",
      isTruthGrade: false,
    };
  }
  return {
    tier: "word_truth",
    badgeLabel: engine === "wps" ? "WPS 真值引擎" : "Word 真值引擎",
    isTruthGrade: true,
  };
}
