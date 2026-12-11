import type { LayoutMap } from "../../lib/pdf/layoutMap";
import type { StudioActiveSegment } from "../../lib/pdf/dualCompareSync";
import type { DocBlock } from "../../types/document";
import type {
  BodyChildRange,
  DocxBodyGroup,
  DocxBodyStructureReport,
} from "../../types/studioCompare";
import type {
  DotxTemplateEntry,
  FixedZoneTextView,
  HeaderFooterConfig,
  TemplateHeaderFooterLockInfo,
} from "../../types/style";

export const RAIL_EXPANDED_MIN_WIDTH = 1680;

export type StudioZoneKind = "fixed" | "body" | "excluded";

export interface StudioTrackSubHeading {
  id: string;
  title: string;
  level: number;
  anchorBlockId?: string;
}

export interface StudioTrackClipItem {
  id: string;
  title: string;
  previewText: string;
  kind: string;
  zoneState: StudioZoneKind;
  sectionIndex: number;
  startPage: number;
  endPage: number;
  pageSpan: number;
  heightPx: number;
  range?: BodyChildRange;
  anchorBlockId?: string;
  containsToc?: boolean;
  tocIncluded?: boolean;
  hasSectionBreak?: boolean;
  markedCount: number;
  pendingCount: number;
  subHeadings: StudioTrackSubHeading[];
  isSyntheticSaved?: boolean;
}

export interface StudioHeaderFooterSectionSummary {
  sectionIndex: number;
  label: string;
  statusLabel: string;
  hasHeader: boolean;
  hasFooter: boolean;
  markedCount: number;
  pendingCount: number;
  locked: boolean;
  anchorBlockId?: string;
}

export interface StudioTrackModel {
  clips: StudioTrackClipItem[];
  sections: StudioHeaderFooterSectionSummary[];
  totalPages: number;
  totalMarkedCount: number;
  totalPendingCount: number;
  pageTicks: number[];
}

export function clipToActiveSegment(
  clip: StudioTrackClipItem
): StudioActiveSegment {
  return {
    id: clip.id,
    label: clip.title,
    excluded: clip.zoneState === "excluded",
    sourceAnchorId: clip.anchorBlockId,
    startPage: clip.startPage,
    endPage: clip.endPage,
  };
}

function clampClipHeight(pageSpan: number): number {
  return Math.max(54, Math.min(168, 40 + pageSpan * 24));
}

function parsePartSectionNumber(part: string): number {
  const m = part.match(/(?:header|footer)(\d+)\.xml$/i);
  if (m) {
    const n = Number(m[1]);
    if (Number.isFinite(n) && n >= 1) return n;
  }
  return 1;
}

function countFieldViewByZone(view: FixedZoneTextView | null | undefined) {
  const counts = {
    prefixMarked: 0,
    prefixPending: 0,
    suffixMarked: 0,
    suffixPending: 0,
    headerBySection: new Map<number, { marked: number; pending: number }>(),
  };
  if (!view) return counts;

  const ensureSec = (sec: number) => {
    let cur = counts.headerBySection.get(sec);
    if (!cur) {
      cur = { marked: 0, pending: 0 };
      counts.headerBySection.set(sec, cur);
    }
    return cur;
  };

  for (const para of view.paragraphs) {
    const tokenCount = para.existingTokens.length;
    if (tokenCount === 0) continue;
    if (para.zone === "prefix") {
      counts.prefixMarked += tokenCount;
    } else if (para.zone === "suffix") {
      counts.suffixMarked += tokenCount;
    } else {
      ensureSec(parsePartSectionNumber(para.part)).marked += tokenCount;
    }
  }

  for (const cand of view.candidates) {
    if (cand.zone === "prefix") {
      counts.prefixPending += 1;
    } else if (cand.zone === "suffix") {
      counts.suffixPending += 1;
    } else {
      ensureSec(parsePartSectionNumber(cand.part)).pending += 1;
    }
  }

  return counts;
}

function classifyReportGroupZone(
  group: DocxBodyGroup,
  styleOnly: boolean,
  selectedRange: BodyChildRange | null,
  isTocIncluded: (r: BodyChildRange) => boolean
): StudioZoneKind {
  if (styleOnly) {
    return "excluded";
  }
  if (group.kind === "toc" && !isTocIncluded(group.range)) {
    return "excluded";
  }
  if (!selectedRange) {
    return "body";
  }
  if (
    group.range.endChildIdxExclusive <= selectedRange.startChildIdx ||
    group.range.startChildIdx >= selectedRange.endChildIdxExclusive
  ) {
    return "fixed";
  }
  return "body";
}

function resolveGroupStartPages(
  groups: readonly DocxBodyGroup[],
  totalTopLevelChildren: number,
  leftLayoutMap?: LayoutMap | null,
  leftPages = 0
): { startPages: number[]; totalPages: number } {
  const estimatedPages = Math.max(
    1,
    leftPages || leftLayoutMap?.totalPages || Math.max(1, groups.length)
  );
  const denom = Math.max(1, totalTopLevelChildren);
  const startPages: number[] = [];
  let maxSeenPage = 1;

  for (const group of groups) {
    const mappedPage = group.anchorBlockId
      ? leftLayoutMap?.byBlockId?.get(group.anchorBlockId)?.page
      : undefined;
    const rawPage =
      mappedPage ??
      Math.max(
        1,
        Math.min(
          estimatedPages,
          1 + Math.floor((group.range.startChildIdx / denom) * estimatedPages)
        )
      );
    const monotonic = Math.max(maxSeenPage, rawPage);
    maxSeenPage = monotonic;
    startPages.push(monotonic);
  }

  const totalPages = Math.max(estimatedPages, maxSeenPage);
  return { startPages, totalPages };
}

function buildSectionSummariesFromReport(
  groups: readonly DocxBodyGroup[],
  headerFooter: HeaderFooterConfig,
  headerFooterLock: TemplateHeaderFooterLockInfo | undefined,
  fieldCounts: ReturnType<typeof countFieldViewByZone>
): StudioHeaderFooterSectionSummary[] {
  const sectionAnchors = new Map<number, string | undefined>();
  let sec = 1;
  sectionAnchors.set(1, groups[0]?.anchorBlockId);
  for (let i = 0; i < groups.length; i++) {
    if (groups[i].hasSectionBreak) {
      sec += 1;
      sectionAnchors.set(sec, groups[i + 1]?.anchorBlockId ?? groups[i]?.anchorBlockId);
    }
  }
  const sectionCount = Math.max(1, sec);
  const locked = Boolean(headerFooterLock?.locked);
  const result: StudioHeaderFooterSectionSummary[] = [];

  for (let sIdx = 1; sIdx <= sectionCount; sIdx++) {
    const counts = fieldCounts.headerBySection.get(sIdx) ?? { marked: 0, pending: 0 };
    const hasHeader =
      sIdx === 1
        ? headerFooter.showHeader && !headerFooter.differentFirstPage
        : headerFooter.showHeader;
    const statusLabel = locked
      ? "锁定保护"
      : counts.marked > 0
        ? `已标 ${counts.marked}`
        : hasHeader
          ? sIdx > 1
            ? "独立页眉"
            : "已启用页眉"
          : "无页眉";
    result.push({
      sectionIndex: sIdx,
      label: `第 ${sIdx} 节`,
      statusLabel,
      hasHeader,
      hasFooter: headerFooter.showFooter,
      markedCount: counts.marked,
      pendingCount: counts.pending,
      locked,
      anchorBlockId: sectionAnchors.get(sIdx),
    });
  }
  return result;
}

export function buildStudioTrackModel(params: {
  report: DocxBodyStructureReport | null;
  styleOnly: boolean;
  selectedRange: BodyChildRange | null;
  isTocIncluded: (range: BodyChildRange) => boolean;
  leftLayoutMap?: LayoutMap | null;
  leftPages?: number;
  fixedZoneView?: FixedZoneTextView | null;
  headerFooter: HeaderFooterConfig;
  headerFooterLock?: TemplateHeaderFooterLockInfo;
  matchedTemplate?: DotxTemplateEntry | null;
  skeletonBlocks?: readonly DocBlock[];
}): StudioTrackModel {
  const {
    report,
    styleOnly,
    selectedRange,
    isTocIncluded,
    leftLayoutMap,
    leftPages = 0,
    fixedZoneView,
    headerFooter,
    headerFooterLock,
    matchedTemplate,
    skeletonBlocks = [],
  } = params;

  const fieldCounts = countFieldViewByZone(fixedZoneView);

  if (report && report.groups.length > 0) {
    const { startPages, totalPages } = resolveGroupStartPages(
      report.groups,
      report.totalTopLevelChildren,
      leftLayoutMap,
      leftPages
    );

    const rawClips: StudioTrackClipItem[] = [];
    let currentSection = 1;
    for (let i = 0; i < report.groups.length; i++) {
      const group = report.groups[i];
      const zoneState = classifyReportGroupZone(
        group,
        styleOnly,
        selectedRange,
        isTocIncluded
      );
      const startPage = startPages[i];
      const nextStart = startPages[i + 1];
      const endPage =
        nextStart !== undefined
          ? Math.max(startPage, nextStart > startPage ? nextStart - 1 : startPage)
          : Math.max(startPage, totalPages);
      const pageSpan = Math.max(1, endPage - startPage + 1);

      rawClips.push({
        id: group.groupId,
        title: group.title,
        previewText: group.previewText,
        kind: group.kind,
        zoneState,
        sectionIndex: currentSection,
        startPage,
        endPage,
        pageSpan,
        heightPx: clampClipHeight(pageSpan),
        range: group.range,
        anchorBlockId: group.anchorBlockId,
        containsToc: group.containsToc,
        tocIncluded: group.containsToc ? isTocIncluded(group.range) : undefined,
        hasSectionBreak: group.hasSectionBreak,
        markedCount: 0,
        pendingCount: 0,
        subHeadings: [],
      });

      if (group.hasSectionBreak) {
        currentSection += 1;
      }
    }

    // Group contiguous sub-heading / body children into their H1 body chapter clip
    const mergedClips: StudioTrackClipItem[] = [];
    for (let i = 0; i < rawClips.length; i++) {
      const clip = rawClips[i];
      const prev = mergedClips[mergedClips.length - 1];
      const isBodyChapter =
        clip.zoneState === "body" &&
        clip.kind === "heading_section" &&
        (report.groups[i]?.headingLevel ?? 1) === 1;
      const prevIsBodyChapter =
        prev &&
        prev.zoneState === "body" &&
        prev.kind === "heading_section" &&
        !prev.hasSectionBreak &&
        prev.sectionIndex === clip.sectionIndex;
      const canFoldIntoPrevChapter =
        !isBodyChapter &&
        prevIsBodyChapter &&
        clip.zoneState === "body" &&
        !clip.containsToc &&
        (clip.kind === "heading_section" ||
          clip.kind === "content" ||
          clip.kind === "table");

      if (canFoldIntoPrevChapter && prev && prev.range && clip.range) {
        prev.range = {
          startChildIdx: prev.range.startChildIdx,
          endChildIdxExclusive: clip.range.endChildIdxExclusive,
        };
        prev.endPage = Math.max(prev.endPage, clip.endPage);
        prev.pageSpan = Math.max(1, prev.endPage - prev.startPage + 1);
        prev.heightPx = clampClipHeight(prev.pageSpan);
        prev.hasSectionBreak = clip.hasSectionBreak;
        if (clip.kind === "heading_section") {
          prev.subHeadings.push({
            id: clip.id,
            title: clip.title,
            level: report.groups[i]?.headingLevel ?? 2,
            anchorBlockId: clip.anchorBlockId,
          });
        }
      } else {
        mergedClips.push(clip);
      }
    }

    // Attribute fixed-zone marked/pending field counters
    const firstFixed = mergedClips.find((c) => c.zoneState === "fixed");
    const lastFixed = [...mergedClips]
      .reverse()
      .find((c) => c.zoneState === "fixed" && c.id !== firstFixed?.id);
    if (firstFixed) {
      firstFixed.markedCount =
        fieldCounts.prefixMarked || report.fieldsSummary.totalCount;
      firstFixed.pendingCount = fieldCounts.prefixPending;
    }
    if (lastFixed) {
      lastFixed.markedCount = fieldCounts.suffixMarked;
      lastFixed.pendingCount = fieldCounts.suffixPending;
    }

    const sections = buildSectionSummariesFromReport(
      report.groups,
      headerFooter,
      headerFooterLock,
      fieldCounts
    );
    const totalMarkedCount =
      (fixedZoneView ? fixedZoneView.fields.length : report.fieldsSummary.totalCount);
    const totalPendingCount = fixedZoneView ? fixedZoneView.candidates.length : 0;
    const pageTicks = Array.from({ length: totalPages }, (_, idx) => idx + 1);

    return {
      clips: mergedClips,
      sections,
      totalPages,
      totalMarkedCount,
      totalPendingCount,
      pageTicks,
    };
  }

  // Fallback for edit_saved_template / browse_builtin without exemplar report
  const hasPrefix = Boolean(
    matchedTemplate?.slotMeta?.hasPrefix || matchedTemplate?.sourceKind === "external_dotx"
  );
  const hasSuffix = Boolean(matchedTemplate?.slotMeta?.hasSuffix);
  const headingItems: StudioTrackSubHeading[] = skeletonBlocks
    .filter((b): b is Extract<DocBlock, { type: "heading" }> => b.type === "heading")
    .map((h) => ({ id: h.id, title: h.text, level: h.level, anchorBlockId: h.id }));

  const savedClips: StudioTrackClipItem[] = [];
  let pageCursor = 1;
  if (hasPrefix) {
    savedClips.push({
      id: "saved-prefix",
      title: "前置固定区",
      previewText: "封面与前置固定版面",
      kind: "fixed_prefix",
      zoneState: "fixed",
      sectionIndex: 1,
      startPage: pageCursor,
      endPage: pageCursor,
      pageSpan: 1,
      heightPx: clampClipHeight(1),
      markedCount:
        fieldCounts.prefixMarked || (matchedTemplate?.fields?.length ?? 0),
      pendingCount: fieldCounts.prefixPending,
      hasSectionBreak: true,
      subHeadings: [],
      isSyntheticSaved: true,
    });
    pageCursor += 1;
  }

  savedClips.push({
    id: "saved-body-slot",
    title: "正文插槽",
    previewText:
      headingItems.length > 0
        ? `包含 ${headingItems.length} 个预设标题`
        : "新建文档的可编辑正文区",
    kind: "body_slot",
    zoneState: "body",
    sectionIndex: hasPrefix ? 2 : 1,
    startPage: pageCursor,
    endPage: pageCursor,
    pageSpan: 1,
    heightPx: clampClipHeight(2),
    markedCount: 0,
    pendingCount: 0,
    hasSectionBreak: hasSuffix,
    subHeadings: headingItems,
    isSyntheticSaved: true,
  });

  if (hasSuffix) {
    pageCursor += 1;
    savedClips.push({
      id: "saved-suffix",
      title: "后置固定区",
      previewText: "结尾与落款固定版面",
      kind: "fixed_suffix",
      zoneState: "fixed",
      sectionIndex: hasPrefix ? 3 : 2,
      startPage: pageCursor,
      endPage: pageCursor,
      pageSpan: 1,
      heightPx: clampClipHeight(1),
      markedCount: fieldCounts.suffixMarked,
      pendingCount: fieldCounts.suffixPending,
      subHeadings: [],
      isSyntheticSaved: true,
    });
  }

  const headerSecCounts = fieldCounts.headerBySection.get(1) ?? {
    marked: 0,
    pending: 0,
  };
  const sections: StudioHeaderFooterSectionSummary[] = [
    {
      sectionIndex: 1,
      label: "第 1 节",
      statusLabel: headerFooterLock?.locked
        ? "锁定保护"
        : headerSecCounts.marked > 0
          ? `已标 ${headerSecCounts.marked}`
          : headerFooter.showHeader
            ? "已启用页眉"
            : "无页眉",
      hasHeader: headerFooter.showHeader,
      hasFooter: headerFooter.showFooter,
      markedCount: headerSecCounts.marked,
      pendingCount: headerSecCounts.pending,
      locked: Boolean(headerFooterLock?.locked),
    },
  ];

  const totalPages = Math.max(1, pageCursor);
  return {
    clips: savedClips,
    sections,
    totalPages,
    totalMarkedCount:
      fixedZoneView?.fields.length ?? matchedTemplate?.fields?.length ?? 0,
    totalPendingCount: fixedZoneView?.candidates.length ?? 0,
    pageTicks: Array.from({ length: totalPages }, (_, idx) => idx + 1),
  };
}
