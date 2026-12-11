import type { DocDocument, RenderEnginesStatus } from "../../types/document";
import type {
  StudioAnchorMapping,
  StudioPreviewScope,
} from "../../types/studioCompare";
import type { LayoutMap } from "./layoutMap";

export const COMPACT_SINGLE_PANE_WIDTH_PX = 1280;
const PRIORITY_VIEWPORT_MIN_BLOCKS = 32;

export function isCompactDualViewport(width: number): boolean {
  return width < COMPACT_SINGLE_PANE_WIDTH_PX;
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

export function buildViewportPriorityScope(
  doc: DocDocument | null | undefined,
  anchorMappings?: readonly StudioAnchorMapping[],
  leftLayoutMap?: LayoutMap | null,
  visiblePage = 1,
  windowBlocks = 16
): StudioPreviewScope | null {
  if (!doc || doc.blocks.length <= PRIORITY_VIEWPORT_MIN_BLOCKS) {
    return null;
  }

  const total = doc.blocks.length;
  const clampedWindow = Math.max(4, Math.min(64, Math.floor(windowBlocks)));
  const blockIdxById = new Map<string, number>();
  for (let i = 0; i < total; i += 1) {
    blockIdxById.set(doc.blocks[i].id, i);
  }

  const safePage = Math.max(1, Math.floor(visiblePage || 1));
  let focusBlockIdx: number | null = null;

  if (leftLayoutMap?.byBlockId && anchorMappings && anchorMappings.length > 0) {
    let bestDiff = Infinity;
    for (const mapping of anchorMappings) {
      const anchor = leftLayoutMap.byBlockId?.get(mapping.sourceAnchorId);
      const idx = blockIdxById.get(mapping.draftBlockId);
      if (!anchor || idx === undefined) continue;
      const diff = Math.abs(anchor.page - safePage);
      if (diff < bestDiff) {
        bestDiff = diff;
        focusBlockIdx = idx;
      }
    }
  }

  if (focusBlockIdx === null) {
    const totalLeftPages = leftLayoutMap?.totalPages ?? 0;
    if (safePage <= 1 || totalLeftPages <= 1) {
      focusBlockIdx = 0;
    } else {
      const ratio = Math.min(1, Math.max(0, (safePage - 1) / (totalLeftPages - 1)));
      focusBlockIdx = Math.round(ratio * (total - 1));
    }
  }

  const half = Math.floor(clampedWindow / 2);
  const start = Math.max(
    0,
    Math.min(total - clampedWindow, focusBlockIdx - half)
  );
  const end = Math.min(total, start + clampedWindow);

  return {
    startBlockIndex: start,
    endBlockIndexExclusive: end,
    label: `视口邻近片段预览（第 ${start + 1}-${end} 块）`,
  };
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
