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
  HfSectionScope,
  TemplateHeaderFooterLockInfo,
} from "../../types/style";
import type { ZoningSegment } from "./studioZoningModel";

export const RAIL_EXPANDED_MIN_WIDTH = 1420;

export type StudioZoneKind = "fixed" | "body" | "excluded";

export interface StudioTrackSubHeading {
  id: string;
  title: string;
  level: number;
  anchorBlockId?: string;
  range?: BodyChildRange;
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
  range?: BodyChildRange;
  anchorBlockId?: string;
  containsToc?: boolean;
  tocIncluded?: boolean;
  hasSectionBreak?: boolean;
  sectionBreakAfter?: boolean;
  pageNumberFormat?: string;
  pageNumberRestart?: number;
  headerFooterChanged?: boolean;
  sectionChangeSummary?: string;
  segmentIds?: string[];
  canSplit?: boolean;
  manualSplit?: boolean;
  markedCount: number;
  subHeadings: StudioTrackSubHeading[];
  isSyntheticSaved?: boolean;
}

export interface StudioHeaderFooterSectionSummary {
  sectionIndex: number;
  label: string;
  statusLabel: string;
  hasHeader: boolean;
  hasFooter: boolean;
  pageNumberFormat?: string;
  pageNumberRestart?: number;
  headerFooterChanged?: boolean;
  changeSummary?: string;
  markedCount: number;
  locked: boolean;
  anchorBlockId?: string;
  hfScopes?: HfSectionScope[];
}

export interface StudioTrackModel {
  clips: StudioTrackClipItem[];
  sections: StudioHeaderFooterSectionSummary[];
  totalPages: number;
  totalMarkedCount: number;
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

export function canFoldIntoPrevBodyChapter(
  prev: {
    zoneState: StudioZoneKind;
    kind: string;
    hasSectionBreak?: boolean;
    manualSplit?: boolean;
    sectionIndex: number;
  },
  curr: {
    zoneState: StudioZoneKind;
    kind: string;
    headingLevel?: number;
    manualSplit?: boolean;
    containsToc?: boolean;
    sectionIndex: number;
  }
): boolean {
  const isBodyChapter =
    curr.zoneState === "body" &&
    curr.kind === "heading_section" &&
    (curr.headingLevel ?? 1) === 1;
  const prevIsBodyChapter =
    prev.zoneState === "body" &&
    prev.kind === "heading_section" &&
    !prev.hasSectionBreak &&
    !prev.manualSplit &&
    prev.sectionIndex === curr.sectionIndex;
  return (
    !isBodyChapter &&
    !curr.manualSplit &&
    prevIsBodyChapter &&
    curr.zoneState === "body" &&
    !curr.containsToc &&
    (curr.kind === "heading_section" ||
      curr.kind === "content" ||
      curr.kind === "table")
  );
}

export function expandSelectedClipSegmentIds(
  segments: readonly ZoningSegment[],
  clipIds: readonly string[],
  styleOnly = false
): string[] {
  const selectedSet = new Set(clipIds);
  const effective = segments.map((s) => ({
    ...s,
    effectiveZone: styleOnly ? ("excluded" as const) : s.zoneState,
  }));
  const groups: Array<{ rootId: string; memberIds: string[] }> = [];
  for (const seg of effective) {
    const prev = groups[groups.length - 1];
    const prevSeg = prev ? effective.find((s) => s.id === prev.memberIds[prev.memberIds.length - 1]) : undefined;
    const prevRoot = prev ? effective.find((s) => s.id === prev.rootId) : undefined;
    if (
      prev &&
      prevRoot &&
      prevSeg &&
      canFoldIntoPrevBodyChapter(
        {
          zoneState: prevRoot.effectiveZone,
          kind: prevRoot.kind,
          hasSectionBreak: prevSeg.hasSectionBreak,
          manualSplit: prevRoot.manualSplit,
          sectionIndex: prevRoot.sectionIndex,
        },
        {
          zoneState: seg.effectiveZone,
          kind: seg.kind,
          headingLevel: seg.headingLevel,
          manualSplit: seg.manualSplit,
          containsToc: seg.containsToc,
          sectionIndex: seg.sectionIndex,
        }
      )
    ) {
      prev.memberIds.push(seg.id);
    } else {
      groups.push({ rootId: seg.id, memberIds: [seg.id] });
    }
  }
  const out: string[] = [];
  for (const g of groups) {
    if (selectedSet.has(g.rootId) || g.memberIds.some((m) => selectedSet.has(m))) {
      out.push(...g.memberIds);
    }
  }
  return out.length > 0 ? out : [...clipIds];
}

function parsePartSectionNumber(part: string): number {
  const m = part.match(/(?:header|footer)(\d+)\.xml$/i);
  if (m) {
    const n = Number(m[1]);
    if (Number.isFinite(n) && n >= 1) return n;
  }
  return 1;
}

function resolveSectionIndicesForPart(
  part: string,
  hfScopes?: readonly HfSectionScope[]
): number[] {
  const matched =
    hfScopes?.filter((s) => s.part === part).map((s) => s.sectionIndex) ?? [];
  if (matched.length > 0) {
    return Array.from(new Set(matched));
  }
  return [parsePartSectionNumber(part)];
}

function countFieldViewByZone(
  view: FixedZoneTextView | null | undefined,
) {
  const counts = {
    prefixMarked: 0,
    suffixMarked: 0,
    headerBySection: new Map<number, { marked: number }>(),
  };
  if (!view) return counts;

  const ensureSec = (sec: number) => {
    let cur = counts.headerBySection.get(sec);
    if (!cur) {
      cur = { marked: 0 };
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
      for (const sec of resolveSectionIndicesForPart(para.part, view.hfScopes)) {
        ensureSec(sec).marked += tokenCount;
      }
    }
  }

  return counts;
}

function resolveGroupStartPages(
  items: readonly { range: BodyChildRange; anchorBlockId?: string }[],
  totalTopLevelChildren: number,
  leftLayoutMap?: LayoutMap | null,
  leftPages = 0
): { startPages: number[]; totalPages: number } {
  const estimatedPages = Math.max(
    1,
    leftPages || leftLayoutMap?.totalPages || Math.max(1, items.length)
  );
  const denom = Math.max(1, totalTopLevelChildren);
  const startPages: number[] = [];
  let maxSeenPage = 1;

  for (const item of items) {
    const mappedPage = item.anchorBlockId
      ? leftLayoutMap?.byBlockId?.get(item.anchorBlockId)?.page
      : undefined;
    const rawPage =
      mappedPage ??
      Math.max(
        1,
        Math.min(
          estimatedPages,
          1 + Math.floor((item.range.startChildIdx / denom) * estimatedPages)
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
  fieldCounts: ReturnType<typeof countFieldViewByZone>,
  hfScopes?: readonly HfSectionScope[]
): StudioHeaderFooterSectionSummary[] {
  const sectionAnchors = new Map<number, string | undefined>();
  const sectionMeta = new Map<
    number,
    {
      pageNumberFormat?: string;
      pageNumberRestart?: number;
      headerFooterChanged?: boolean;
      changeSummary?: string;
    }
  >();
  let sec = 1;
  sectionAnchors.set(1, groups[0]?.anchorBlockId);
  for (let i = 0; i < groups.length; i++) {
    const g = groups[i];
    if (g.hasSectionBreak) {
      sec += 1;
      const next = groups[i + 1];
      sectionAnchors.set(sec, next?.anchorBlockId ?? g.anchorBlockId);
      sectionMeta.set(sec, {
        pageNumberFormat: next?.pageNumberFormat ?? g.pageNumberFormat,
        pageNumberRestart: next?.pageNumberRestart ?? g.pageNumberRestart,
        headerFooterChanged: next?.headerFooterChanged ?? g.headerFooterChanged,
        changeSummary: next?.sectionChangeSummary ?? g.sectionChangeSummary,
      });
    }
  }
  const maxScopeSec =
    hfScopes && hfScopes.length > 0
      ? Math.max(...hfScopes.map((s) => s.sectionIndex))
      : 1;
  const sectionCount = Math.max(1, sec, maxScopeSec);
  const globalLocked = Boolean(headerFooterLock?.locked);
  const result: StudioHeaderFooterSectionSummary[] = [];

  for (let sIdx = 1; sIdx <= sectionCount; sIdx++) {
    const counts = fieldCounts.headerBySection.get(sIdx) ?? { marked: 0 };
    const meta = sectionMeta.get(sIdx);
    const secScopes = hfScopes?.filter((s) => s.sectionIndex === sIdx) ?? [];
    const secHeaderScopes = secScopes.filter((s) => s.zone === "header");
    const secFooterScopes = secScopes.filter((s) => s.zone === "footer");
    const locked =
      secScopes.length > 0 ? secScopes.some((s) => s.locked) : globalLocked;
    const hasHeader =
      secHeaderScopes.length > 0 ||
      (sIdx === 1
        ? headerFooter.showHeader && !headerFooter.differentFirstPage
        : headerFooter.showHeader);
    const primaryScope = secHeaderScopes[0] ?? secScopes[0];
    const statusLabel = locked
      ? "锁定保护"
      : primaryScope?.linkToPrevious && primaryScope.syncSectionIndices.length > 1
        ? `沿用上节（同步第 ${primaryScope.syncSectionIndices.join("、")} 节）`
        : meta?.changeSummary
          ? meta.changeSummary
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
      hasFooter: secFooterScopes.length > 0 || headerFooter.showFooter,
      pageNumberFormat: meta?.pageNumberFormat,
      pageNumberRestart: meta?.pageNumberRestart,
      headerFooterChanged: meta?.headerFooterChanged,
      changeSummary: meta?.changeSummary,
      markedCount: counts.marked,
      locked,
      anchorBlockId: primaryScope?.anchorBlockId ?? sectionAnchors.get(sIdx),
      hfScopes: secScopes.length > 0 ? secScopes : undefined,
    });
  }
  return result;
}

export function buildStudioTrackModel(params: {
  report: DocxBodyStructureReport | null;
  styleOnly: boolean;
  segments: readonly ZoningSegment[];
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
    segments,
    leftLayoutMap,
    leftPages = 0,
    fixedZoneView,
    headerFooter,
    headerFooterLock,
    matchedTemplate,
    skeletonBlocks = [],
  } = params;

  const fieldCounts = countFieldViewByZone(fixedZoneView);

  if (report) {
    const sourceItems = segments.map((segment) => ({
      ...segment,
      zoneState: styleOnly ? "excluded" as const : segment.zoneState,
    }));

    const { startPages, totalPages } = resolveGroupStartPages(
      sourceItems,
      report.totalTopLevelChildren,
      leftLayoutMap,
      leftPages
    );

    const rawClips: StudioTrackClipItem[] = sourceItems.map((item, i) => {
      const startPage = startPages[i];
      const nextStart = startPages[i + 1];
      const endPage =
        nextStart !== undefined
          ? Math.max(startPage, nextStart > startPage ? nextStart - 1 : startPage)
          : Math.max(startPage, totalPages);
      const pageSpan = Math.max(1, endPage - startPage + 1);
      return {
        id: item.id,
        title: item.title,
        previewText: item.previewText,
        kind: item.kind,
        zoneState: item.zoneState,
        sectionIndex: item.sectionIndex,
        startPage,
        endPage,
        pageSpan,
        range: item.range,
        anchorBlockId: item.anchorBlockId,
        containsToc: item.containsToc,
        tocIncluded: item.containsToc ? !styleOnly && item.zoneState === "body" : undefined,
        hasSectionBreak: item.hasSectionBreak,
        sectionBreakAfter: item.sectionBreakAfter ?? item.hasSectionBreak,
        pageNumberFormat: item.pageNumberFormat,
        pageNumberRestart: item.pageNumberRestart,
        headerFooterChanged: item.headerFooterChanged,
        sectionChangeSummary: item.sectionChangeSummary,
        segmentIds: [item.id],
        canSplit: item.range.endChildIdxExclusive - item.range.startChildIdx > 1,
        manualSplit: item.manualSplit,
        markedCount: 0,
        subHeadings: [],
      };
    });

    // Group contiguous sub-heading / body children into their H1 body chapter clip unless manually split
    const mergedClips: StudioTrackClipItem[] = [];
    for (let i = 0; i < rawClips.length; i++) {
      const clip = rawClips[i];
      const src = sourceItems[i];
      const prev = mergedClips[mergedClips.length - 1];
      const canFoldIntoPrevChapter =
        prev !== undefined &&
        canFoldIntoPrevBodyChapter(
          {
            zoneState: prev.zoneState,
            kind: prev.kind,
            hasSectionBreak: prev.hasSectionBreak,
            manualSplit: prev.manualSplit,
            sectionIndex: prev.sectionIndex,
          },
          {
            zoneState: clip.zoneState,
            kind: clip.kind,
            headingLevel: src?.headingLevel,
            manualSplit: clip.manualSplit,
            containsToc: clip.containsToc,
            sectionIndex: clip.sectionIndex,
          }
        );

      if (canFoldIntoPrevChapter && prev && prev.range && clip.range) {
        prev.range = {
          startChildIdx: prev.range.startChildIdx,
          endChildIdxExclusive: clip.range.endChildIdxExclusive,
        };
        prev.endPage = Math.max(prev.endPage, clip.endPage);
        prev.pageSpan = Math.max(1, prev.endPage - prev.startPage + 1);
        prev.hasSectionBreak = clip.hasSectionBreak;
        prev.sectionBreakAfter = clip.sectionBreakAfter;
        prev.segmentIds = [...(prev.segmentIds ?? [prev.id]), clip.id];
        prev.canSplit = prev.range.endChildIdxExclusive - prev.range.startChildIdx > 1;
        if (clip.kind === "heading_section") {
          prev.subHeadings.push({
            id: clip.id,
            title: clip.title,
            level: src?.headingLevel ?? 2,
            anchorBlockId: clip.anchorBlockId,
            range: clip.range,
          });
        }
      } else {
        mergedClips.push(clip);
      }
    }

    const bodyIdx = mergedClips.findIndex((clip) => clip.zoneState === "body");
    if (bodyIdx !== -1) {
      const prefix = mergedClips.slice(0, bodyIdx).find((clip) => clip.zoneState === "fixed");
      const suffix = mergedClips.slice(bodyIdx + 1).reverse().find((clip) => clip.zoneState === "fixed");
      if (prefix) prefix.markedCount = fieldCounts.prefixMarked;
      if (suffix) suffix.markedCount = fieldCounts.suffixMarked;
    }

    const sections = buildSectionSummariesFromReport(
      report.groups,
      headerFooter,
      headerFooterLock,
      fieldCounts,
      fixedZoneView?.hfScopes
    );
    const totalMarkedCount =
      fixedZoneView ? fixedZoneView.fields.length : report.fieldsSummary.totalCount;
    return {
      clips: mergedClips,
      sections,
      totalPages,
      totalMarkedCount,
    };
  }

  // Only saved templates with explicit shell metadata have a known slot.
  const slot = matchedTemplate?.slotMeta;
  const hasPrefix = slot?.hasPrefix;
  const hasSuffix = slot?.hasSuffix;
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
      markedCount: fieldCounts.prefixMarked,
      hasSectionBreak: true,
      subHeadings: [],
      isSyntheticSaved: true,
    });
    pageCursor += 1;
  }

  if (slot) {
    savedClips.push({
      id: "saved-body-slot",
      title: "正文插槽",
      previewText:
        headingItems.length > 0
          ? `包含 ${headingItems.length} 个预设标题`
          : "新建文档的可编辑正文区",
      kind: "body_slot",
      zoneState: "body",
      sectionIndex: slot.slotSectionIndex,
      startPage: pageCursor,
      endPage: pageCursor,
      pageSpan: 1,
      markedCount: 0,
      hasSectionBreak: hasSuffix,
      subHeadings: headingItems,
      isSyntheticSaved: true,
    });
  }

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
      markedCount: fieldCounts.suffixMarked,
      subHeadings: [],
      isSyntheticSaved: true,
    });
  }

  const headerSecCounts = fieldCounts.headerBySection.get(1) ?? {
    marked: 0,
  };
  const fallbackScopes = fixedZoneView?.hfScopes;
  const sections: StudioHeaderFooterSectionSummary[] =
    fallbackScopes && fallbackScopes.length > 0
      ? Array.from(new Set(fallbackScopes.map((s) => s.sectionIndex)))
          .sort((a, b) => a - b)
          .map((secIdx) => {
            const secScopes = fallbackScopes.filter((s) => s.sectionIndex === secIdx);
            const secCounts = fieldCounts.headerBySection.get(secIdx) ?? {
              marked: 0,
            };
            const locked = secScopes.some((s) => s.locked);
            const primary = secScopes.find((s) => s.zone === "header") ?? secScopes[0];
            return {
              sectionIndex: secIdx,
              label: `第 ${secIdx} 节`,
              statusLabel: locked
                ? "锁定保护"
                : primary?.linkToPrevious && primary.syncSectionIndices.length > 1
                  ? `沿用上节（同步第 ${primary.syncSectionIndices.join("、")} 节）`
                  : secCounts.marked > 0
                    ? `已标 ${secCounts.marked}`
                    : primary?.scopeLabel ?? "已启用页眉",
              hasHeader: secScopes.some((s) => s.zone === "header") || headerFooter.showHeader,
              hasFooter: secScopes.some((s) => s.zone === "footer") || headerFooter.showFooter,
              markedCount: secCounts.marked,
              locked,
              anchorBlockId: primary?.anchorBlockId,
              hfScopes: secScopes,
            };
          })
      : [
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
  };
}
