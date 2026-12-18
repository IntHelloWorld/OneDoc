import type {
  BodyChildRange,
  DocxBodyStructureReport,
  DocxCutBoundary,
  StudioZoneSelection,
} from "../../types/studioCompare";

import {
  buildSectionCrossingWarning,
  containsChild,
  describeIllegalCut,
  partitionError,
  rangesOverlap,
} from "./studioRangeRules";

export type StudioZoneKind = "fixed" | "body" | "excluded";

export const SINGLE_BODY_DISCONTINUITY_MSG =
  "当前版本支持单一连续正文区，多正文区将在后续版本开放";
export const STATIC_TOC_WARNING_MSG = "静态目录页码不会随新文档更新";
export const REQUIRE_ONE_BODY_MSG =
  "模板至少需保留一个连续正文区，若不需要正文请使用「仅提取样式 (StyleOnly)」";

export interface ZoningSegment {
  id: string;
  kind: string;
  title: string;
  previewText: string;
  range: BodyChildRange;
  zoneState: StudioZoneKind;
  anchorBlockId?: string;
  headingLevel?: number;
  containsToc: boolean;
  hasSectionBreak: boolean;
  hasPageBreak: boolean;
  sectionIndex: number;
  sectionBreakAfter?: boolean;
  pageNumberFormat?: string;
  pageNumberRestart?: number;
  headerFooterChanged?: boolean;
  sectionChangeSummary?: string;
  manualSplit?: boolean;
}

export interface ZoningState {
  report: DocxBodyStructureReport | null;
  styleOnly: boolean;
  segments: ZoningSegment[];
  selectedClipIds: string[];
  primarySelectedClipId: string | null;
  lastClickedClipId: string | null;
  boundaryNotice: string | null;
  sectionWarning: string | null;
}

export interface ZoningActionResult {
  state: ZoningState;
  ok: boolean;
  reason?: string;
}

export interface DragCutPreviewResult {
  effectiveCutIdx: number;
  illegalReason?: string;
  crossedSectionBreak: boolean;
  landedOnSectionBreak: boolean;
  sectionWarning?: string;
}

export function validateZoneRangeAgainstReport(
  report: DocxBodyStructureReport,
  range: BodyChildRange,
  excludedRanges: readonly BodyChildRange[] = []
): { ok: boolean; reason?: string } {
  const reason = partitionError(report, range, excludedRanges);
  return reason ? { ok: false, reason } : { ok: true };
}

export function createInitialZoningState(
  report: DocxBodyStructureReport | null,
  initialStyleOnly = false
): ZoningState {
  if (!report) {
    return {
      report: null,
      styleOnly: false,
      segments: [],
      selectedClipIds: [],
      primarySelectedClipId: null,
      lastClickedClipId: null,
      boundaryNotice: null,
      sectionWarning: null,
    };
  }
  let sectionCursor = 1;
  const segments: ZoningSegment[] =
    report.groups.length > 0
      ? report.groups.map((g) => {
          const secIdx = g.sectionIndex ?? sectionCursor;
          if (g.hasSectionBreak) sectionCursor = secIdx + 1;
          return {
            id: g.groupId,
            kind: g.kind,
            title: g.title,
            previewText: g.previewText,
            range: { ...g.range },
            zoneState: "fixed",
            anchorBlockId: g.anchorBlockId,
            headingLevel: g.headingLevel,
            containsToc: g.containsToc,
            hasSectionBreak: g.hasSectionBreak,
            hasPageBreak: g.hasPageBreak,
            sectionIndex: secIdx,
            sectionBreakAfter: g.sectionBreakAfter,
            pageNumberFormat: g.pageNumberFormat,
            pageNumberRestart: g.pageNumberRestart,
            headerFooterChanged: g.headerFooterChanged,
            sectionChangeSummary: g.sectionChangeSummary,
          };
        })
      : report.totalTopLevelChildren > 0
        ? [{
            id: "g0",
            kind: "content",
            title: "文档内容",
            previewText: "",
            range: { startChildIdx: 0, endChildIdxExclusive: report.totalTopLevelChildren },
            zoneState: "fixed",
            containsToc: false,
            hasSectionBreak: false,
            hasPageBreak: false,
            sectionIndex: 1,
          }]
        : [];
  return {
    report,
    styleOnly: initialStyleOnly,
    segments,
    selectedClipIds: [],
    primarySelectedClipId: null,
    lastClickedClipId: null,
    boundaryNotice: null,
    sectionWarning: null,
  };
}

export function deriveBodyAndExcludedRanges(segments: readonly ZoningSegment[]): {
  bodyRange: BodyChildRange | null;
  excludedRanges: BodyChildRange[];
} {
  const bodySegments = segments.filter((s) => s.zoneState === "body");
  const bodyRange =
    bodySegments.length > 0
      ? {
          startChildIdx: bodySegments[0].range.startChildIdx,
          endChildIdxExclusive:
            bodySegments[bodySegments.length - 1].range.endChildIdxExclusive,
        }
      : null;

  const excludedRanges: BodyChildRange[] = [];
  for (const seg of segments) {
    if (seg.zoneState !== "excluded") continue;
    const prev = excludedRanges[excludedRanges.length - 1];
    if (prev && prev.endChildIdxExclusive === seg.range.startChildIdx) {
      prev.endChildIdxExclusive = seg.range.endChildIdxExclusive;
    } else {
      excludedRanges.push({ ...seg.range });
    }
  }
  return { bodyRange, excludedRanges };
}

export function deriveZoneSelection(
  state: ZoningState
): StudioZoneSelection | undefined {
  if (!state.report) return undefined;
  if (state.styleOnly) {
    return { mode: "styleOnly" };
  }
  const { bodyRange, excludedRanges } = deriveBodyAndExcludedRanges(state.segments);
  if (!bodyRange) return undefined;
  return {
    mode: "userTopLevelRange",
    startChildIdx: bodyRange.startChildIdx,
    endChildIdxExclusive: bodyRange.endChildIdxExclusive,
    ...(excludedRanges.length > 0 ? { excludedRanges } : {}),
  };
}

export function isRangeIncludedInZoning(
  state: ZoningState,
  targetRange: BodyChildRange
): boolean {
  if (state.styleOnly) return false;
  const { bodyRange } = deriveBodyAndExcludedRanges(state.segments);
  if (!bodyRange) return false;
  return (
    bodyRange.startChildIdx <= targetRange.startChildIdx &&
    bodyRange.endChildIdxExclusive >= targetRange.endChildIdxExclusive
  );
}

function validatePartition(
  report: DocxBodyStructureReport | null,
  segments: readonly ZoningSegment[],
  allowUnassigned = false
): { ok: boolean; reason?: string } {
  const { bodyRange, excludedRanges } = deriveBodyAndExcludedRanges(segments);
  if (!bodyRange && !allowUnassigned) return { ok: false, reason: REQUIRE_ONE_BODY_MSG };
  if (bodyRange && segments.some((s) => s.zoneState !== "body" && rangesOverlap(bodyRange, s.range))) {
    return { ok: false, reason: SINGLE_BODY_DISCONTINUITY_MSG };
  }
  if (!report) return { ok: false, reason: "请先载入范文结构" };
  const reason = partitionError(report, bodyRange, excludedRanges);
  return reason ? { ok: false, reason } : { ok: true };
}

export function selectZoningClip(
  state: ZoningState,
  clipId: string,
  modifiers?: { shiftKey?: boolean; ctrlOrMetaKey?: boolean },
  visibleClipOrder?: readonly string[]
): ZoningState {
  const order =
    visibleClipOrder && visibleClipOrder.length > 0
      ? visibleClipOrder
      : state.segments.map((s) => s.id);
  const shiftKey = Boolean(modifiers?.shiftKey);
  const ctrlKey = Boolean(modifiers?.ctrlOrMetaKey);

  if (shiftKey && order.includes(clipId)) {
    const anchorId =
      state.lastClickedClipId && order.includes(state.lastClickedClipId)
        ? state.lastClickedClipId
        : state.primarySelectedClipId && order.includes(state.primarySelectedClipId)
          ? state.primarySelectedClipId
          : clipId;
    const i1 = order.indexOf(anchorId);
    const i2 = order.indexOf(clipId);
    const lo = Math.min(i1, i2);
    const hi = Math.max(i1, i2);
    const rangeIds = order.slice(lo, hi + 1);
    return {
      ...state,
      selectedClipIds: rangeIds,
      primarySelectedClipId: clipId,
      lastClickedClipId: anchorId,
    };
  }

  if (ctrlKey) {
    const exists = state.selectedClipIds.includes(clipId);
    const nextSelected = exists
      ? state.selectedClipIds.length > 1
        ? state.selectedClipIds.filter((id) => id !== clipId)
        : state.selectedClipIds
      : [...state.selectedClipIds, clipId];
    return {
      ...state,
      selectedClipIds: nextSelected,
      primarySelectedClipId: exists
        ? nextSelected[nextSelected.length - 1] ?? clipId
        : clipId,
      lastClickedClipId: clipId,
    };
  }

  return {
    ...state,
    selectedClipIds: [clipId],
    primarySelectedClipId: clipId,
    lastClickedClipId: clipId,
  };
}

export function assignSegmentsZoneState(
  state: ZoningState,
  targetSegmentIds: readonly string[],
  targetZone: StudioZoneKind
): ZoningActionResult {
  if (targetSegmentIds.length === 0) {
    return { state, ok: false, reason: "请先选择至少一个结构片段" };
  }
  const targetSet = new Set(targetSegmentIds);
  const knownIds = new Set(state.segments.map((segment) => segment.id));
  if (targetSegmentIds.some((id) => !knownIds.has(id))) {
    return { state, ok: false, reason: "未找到目标片段" };
  }
  const { bodyRange: prevBody } = deriveBodyAndExcludedRanges(state.segments);
  if (targetZone === "body" && state.segments.some(s => targetSet.has(s.id) && s.zoneState === "excluded")) {
    return { state, ok: false, reason: "请先恢复已剔除片段，再将其设为正文。" };
  }

  let nextSegments: ZoningSegment[];
  if (state.styleOnly) {
    if (targetZone === "excluded") {
      return { state, ok: true };
    }
    if (targetZone === "body") {
      nextSegments = state.segments.map((seg) => ({
        ...seg,
        zoneState: targetSet.has(seg.id) ? "body" : "fixed",
      }));
    } else {
      nextSegments = state.segments.map((seg) =>
        targetSet.has(seg.id) ? { ...seg, zoneState: "fixed" } : seg
      );
    }
  } else {
    nextSegments = state.segments.map((seg) =>
      targetSet.has(seg.id) ? { ...seg, zoneState: targetZone } : seg
    );
  }

  const check = validatePartition(state.report, nextSegments, !prevBody);
  if (!check.ok) {
    return {
      state: { ...state, boundaryNotice: check.reason ?? "选区状态变更无效" },
      ok: false,
      reason: check.reason,
    };
  }

  const { bodyRange: nextBody } = deriveBodyAndExcludedRanges(nextSegments);
  const sectionWarning = buildSectionCrossingWarning(
    state.report,
    prevBody,
    nextBody
  );
  return {
    state: {
      ...state,
      styleOnly: false,
      segments: nextSegments,
      boundaryNotice: null,
      sectionWarning,
    },
    ok: true,
  };
}

function splitSegmentsListAtCut(
  report: DocxBodyStructureReport | null,
  segments: readonly ZoningSegment[],
  cutIdx: number
): { segments: ZoningSegment[]; createdRightId: string } | null {
  const segIdx = segments.findIndex(
    (s) => s.range.startChildIdx < cutIdx && cutIdx < s.range.endChildIdxExclusive
  );
  if (segIdx < 0) {
    // Allow unfolding two adjacent segments that were visually folded unless both are already manual splits.
    const leftIdx = segments.findIndex((s) => s.range.endChildIdxExclusive === cutIdx);
    const rightIdx = leftIdx >= 0 ? leftIdx + 1 : -1;
    if (
      leftIdx >= 0 &&
      rightIdx < segments.length &&
      segments[rightIdx].range.startChildIdx === cutIdx &&
      (!segments[leftIdx].manualSplit || !segments[rightIdx].manualSplit)
    ) {
      const next = segments.map((s, idx) =>
        idx === leftIdx || idx === rightIdx ? { ...s, manualSplit: true } : s
      );
      return { segments: next, createdRightId: next[rightIdx].id };
    }
    return null;
  }

  const seg = segments[segIdx];
  const boundaryMeta = report?.cutBoundaries[cutIdx];
  const tocSpans = report?.tocNotices.map((n) => n.range) ?? [];
  const leftRange: BodyChildRange = {
    startChildIdx: seg.range.startChildIdx,
    endChildIdxExclusive: cutIdx,
  };
  const rightRange: BodyChildRange = {
    startChildIdx: cutIdx,
    endChildIdxExclusive: seg.range.endChildIdxExclusive,
  };

  const leftHasBreak = Boolean(boundaryMeta?.sectionBreakAtBoundary);
  const leftSecIdx = seg.sectionIndex;
  const rightSecIdx =
    boundaryMeta?.sectionIndexAfter ??
    (leftHasBreak ? leftSecIdx + 1 : leftSecIdx);

  const leftSeg: ZoningSegment = {
    ...seg,
    range: leftRange,
    containsToc:
      tocSpans.length > 0
        ? tocSpans.some((t) => rangesOverlap(t, leftRange))
        : seg.containsToc,
    hasSectionBreak: leftHasBreak,
    sectionBreakAfter: leftHasBreak ? true : undefined,
    manualSplit: true,
  };

  const rightId = `${seg.id}__split_${cutIdx}`;
  const rightSeg: ZoningSegment = {
    ...seg,
    id: rightId,
    title: report?.children[cutIdx]?.previewText || `第 ${cutIdx + 1} 块`,
    range: rightRange,
    anchorBlockId: report?.children[cutIdx]?.anchorBlockId,
    headingLevel: undefined,
    containsToc:
      tocSpans.length > 0
        ? tocSpans.some((t) => rangesOverlap(t, rightRange))
        : seg.containsToc,
    sectionIndex: rightSecIdx,
    pageNumberFormat: boundaryMeta?.pageNumberFormat ?? seg.pageNumberFormat,
    pageNumberRestart: boundaryMeta?.pageNumberRestart ?? seg.pageNumberRestart,
    headerFooterChanged:
      boundaryMeta?.headerFooterChanged ?? seg.headerFooterChanged,
    sectionChangeSummary:
      boundaryMeta?.sectionChangeSummary ?? seg.sectionChangeSummary,
    manualSplit: true,
  };

  const nextSegments = [
    ...segments.slice(0, segIdx),
    leftSeg,
    rightSeg,
    ...segments.slice(segIdx + 1),
  ];
  return { segments: nextSegments, createdRightId: rightId };
}

export function splitSegmentAtCut(
  state: ZoningState,
  cutIdx: number,
): ZoningActionResult {
  const boundary = state.report?.cutBoundaries[cutIdx];
  if (!state.report || !boundary || boundary.cutIdx !== cutIdx) {
    return { state, ok: false, reason: "缺少切分边界信息" };
  }
  if (!boundary.allowed) return { state, ok: false, reason: describeIllegalCut(state.report, cutIdx) };

  const splitOut = splitSegmentsListAtCut(
    state.report,
    state.segments,
    cutIdx
  );
  if (!splitOut) {
    const reason = "该位置已是片段边界，无需重复拆分";
    return {
      state: { ...state, boundaryNotice: null },
      ok: false,
      reason,
    };
  }

  const cutBoundary = state.report?.cutBoundaries[cutIdx];
  const sectionWarning = cutBoundary?.sectionBreakAtBoundary
    ? `在分节符边界拆分 (${cutBoundary.sectionChangeSummary ?? `第 ${cutBoundary.sectionIndexAfter ?? 2} 节`})`
    : null;

  return {
    state: {
      ...state,
      segments: splitOut.segments,
      selectedClipIds: [splitOut.createdRightId],
      primarySelectedClipId: splitOut.createdRightId,
      lastClickedClipId: splitOut.createdRightId,
      boundaryNotice: null,
      sectionWarning,
    },
    ok: true,
  };
}

export function mergeSegmentWithNeighbor(
  state: ZoningState,
  segId: string,
  direction: "prev" | "next"
): ZoningActionResult {
  const idx = state.segments.findIndex((s) => s.id === segId);
  if (idx < 0) {
    return { state, ok: false, reason: "未找到目标片段" };
  }
  const nIdx = direction === "prev" ? idx - 1 : idx + 1;
  if (nIdx < 0 || nIdx >= state.segments.length) {
    return {
      state,
      ok: false,
      reason: direction === "prev" ? "已是首个片段" : "已是末尾片段",
    };
  }

  const firstIdx = Math.min(idx, nIdx);
  const secondIdx = Math.max(idx, nIdx);
  const first = state.segments[firstIdx];
  const second = state.segments[secondIdx];

  if (first.zoneState !== second.zoneState) {
    return { state, ok: false, reason: "请先将两个片段设为同一分区，再合并。" };
  }
  const chosenZone = first.zoneState;
  const merged: ZoningSegment = {
    ...first,
    range: {
      startChildIdx: first.range.startChildIdx,
      endChildIdxExclusive: second.range.endChildIdxExclusive,
    },
    zoneState: chosenZone,
    containsToc: first.containsToc || second.containsToc,
    hasSectionBreak: second.hasSectionBreak,
    sectionBreakAfter: second.sectionBreakAfter,
    hasPageBreak: first.hasPageBreak || second.hasPageBreak,
    manualSplit: Boolean(first.manualSplit && first.id.includes("__split_")),
  };
  const nextSegments = [
    ...state.segments.slice(0, firstIdx),
    merged,
    ...state.segments.slice(secondIdx + 1),
  ];
  const unassigned = !state.segments.some(s => s.zoneState === "body");
  if (state.styleOnly || validatePartition(state.report, nextSegments, unassigned).ok) {
    return {
      state: {
        ...state,
        segments: nextSegments,
        selectedClipIds: [merged.id],
        primarySelectedClipId: merged.id,
        lastClickedClipId: merged.id,
        boundaryNotice: null,
      },
      ok: true,
    };
  }

  return {
    state: { ...state, boundaryNotice: SINGLE_BODY_DISCONTINUITY_MSG },
    ok: false,
    reason: SINGLE_BODY_DISCONTINUITY_MSG,
  };
}

export function applyBodyRangeDirect(
  state: ZoningState,
  nextRange: BodyChildRange
): ZoningActionResult {
  if (!state.report) return { state, ok: false, reason: "请先载入范文结构" };
  const { excludedRanges } = deriveBodyAndExcludedRanges(state.segments);
  const check = validateZoneRangeAgainstReport(state.report, nextRange, excludedRanges);
  if (!check.ok) {
    return {
      state: { ...state, boundaryNotice: check.reason ?? "选区边界无效" },
      ok: false,
      reason: check.reason,
    };
  }
  const { bodyRange: prevBody } = deriveBodyAndExcludedRanges(state.segments);
  let working = [...state.segments];
  const splitStart = working.some(s => s.range.startChildIdx === nextRange.startChildIdx)
    ? null : splitSegmentsListAtCut(state.report, working, nextRange.startChildIdx);
  if (splitStart) working = splitStart.segments;
  const splitEnd = working.some(s => s.range.endChildIdxExclusive === nextRange.endChildIdxExclusive)
    ? null : splitSegmentsListAtCut(state.report, working, nextRange.endChildIdxExclusive);
  if (splitEnd) working = splitEnd.segments;
  const nextSegments: ZoningSegment[] = working.map((seg) =>
    rangesOverlap(seg.range, nextRange)
      ? { ...seg, zoneState: "body" }
      : { ...seg, zoneState: seg.zoneState === "excluded" ? "excluded" : "fixed" }
  );
  const sectionWarning = buildSectionCrossingWarning(state.report, prevBody, nextRange);
  return {
    state: { ...state, styleOnly: false, segments: nextSegments, boundaryNotice: null, sectionWarning },
    ok: true,
  };
}

export function changeChildZone(
  state: ZoningState, childIdx: number, zone: StudioZoneKind
): ZoningActionResult {
  const report = state.report;
  if (!report || report.children[childIdx]?.childIdx !== childIdx) {
    return { state, ok: false, reason: "未找到原文块" };
  }
  const original = state.segments.find(seg => containsChild(seg.range, childIdx));
  if (original?.zoneState === zone) return { state, ok: true };
  let parts = state.segments;
  for (const cut of [childIdx, childIdx + 1]) {
    if (!report.cutBoundaries[cut]?.allowed) {
      return { state, ok: false, reason: describeIllegalCut(report, cut) };
    }
    if (parts.some(seg => seg.range.startChildIdx === cut || seg.range.endChildIdxExclusive === cut)) continue;
    const split = splitSegmentsListAtCut(report, parts, cut);
    if (!split) return { state, ok: false, reason: "该位置不能切分" };
    parts = split.segments;
  }
  const part = parts.find(seg => seg.range.startChildIdx === childIdx);
  if (!part) return { state, ok: false, reason: "未找到原文块" };
  const result = assignSegmentsZoneState({ ...state, segments: parts }, [part.id], zone);
  if (!result.ok) return { ...result, state };
  return { ...result, state: selectZoningClip(result.state, part.id) };
}

export function clearBodyRange(state: ZoningState): ZoningActionResult {
  const segments = state.segments.map((seg) =>
    seg.zoneState === "body" ? { ...seg, zoneState: "fixed" as const } : seg
  );
  const check = validatePartition(state.report, segments, true);
  if (!check.ok) return { state, ...check };
  return {
    state: { ...state, segments, styleOnly: false, boundaryNotice: null, sectionWarning: null },
    ok: true,
  };
}

export function makeBodyFromClip(
  state: ZoningState,
  clipId: string
): ZoningActionResult {
  const seg = state.segments.find((s) => s.id === clipId);
  if (!seg) return { state, ok: false, reason: "未找到目标片段" };
  const { bodyRange } = deriveBodyAndExcludedRanges(state.segments);
  const nextRange: BodyChildRange =
    bodyRange && seg.range.startChildIdx < bodyRange.endChildIdxExclusive
      ? {
          startChildIdx: seg.range.startChildIdx,
          endChildIdxExclusive: bodyRange.endChildIdxExclusive,
        }
      : { ...seg.range };
  return applyBodyRangeDirect(state, nextRange);
}

export function restoreExcludedClip(
  state: ZoningState,
  clipIds: readonly string[]
): ZoningActionResult {
  if (state.styleOnly) {
    const initial = createInitialZoningState(state.report, false);
    return { state: initial, ok: true };
  }
  return assignSegmentsZoneState(state, clipIds, "fixed");
}

export function resolveDragCutPreview(
  report: DocxBodyStructureReport | null,
  targetCutIdx: number,
  originCutIdx?: number,
  bounds?: { minCut?: number; maxCut?: number }
): DragCutPreviewResult {
  if (!report || !report.cutBoundaries.length) {
    return {
      effectiveCutIdx: targetCutIdx,
      illegalReason: "暂无合法切点",
      crossedSectionBreak: false,
      landedOnSectionBreak: false,
    };
  }
  const minCut = Math.max(0, bounds?.minCut ?? 0);
  const maxCut = Math.min(report.totalTopLevelChildren, bounds?.maxCut ?? report.totalTopLevelChildren);
  const effectiveCutIdx = Math.max(minCut, Math.min(maxCut, Math.round(targetCutIdx)));
  const rawBoundary = report.cutBoundaries[effectiveCutIdx];
  const illegalReason = rawBoundary?.allowed && rawBoundary.cutIdx === effectiveCutIdx
    ? undefined : describeIllegalCut(report, effectiveCutIdx, minCut, maxCut);
  const landedBound = report.cutBoundaries[effectiveCutIdx];
  let crossedSectionBreak = false;
  let sectionBoundInfo: DocxCutBoundary | undefined;
  if (originCutIdx !== undefined && originCutIdx !== effectiveCutIdx) {
    const lo = Math.min(originCutIdx, effectiveCutIdx);
    const hi = Math.max(originCutIdx, effectiveCutIdx);
    for (let idx = lo + 1; idx <= hi; idx++) {
      const b = report.cutBoundaries[idx];
      if (b?.sectionBreakAtBoundary) {
        crossedSectionBreak = true;
        sectionBoundInfo = b;
        break;
      }
    }
  }
  const landedOnSectionBreak = Boolean(landedBound?.sectionBreakAtBoundary);
  if (landedOnSectionBreak) sectionBoundInfo = landedBound;
  const sectionWarning = sectionBoundInfo
    ? `跨分节符边界 (${sectionBoundInfo.sectionChangeSummary ?? `第 ${sectionBoundInfo.sectionIndexAfter ?? 2} 节`})，请注意页码重启与独立页眉页脚`
    : undefined;
  return {
    effectiveCutIdx,
    illegalReason,
    crossedSectionBreak,
    landedOnSectionBreak,
    sectionWarning,
  };
}
