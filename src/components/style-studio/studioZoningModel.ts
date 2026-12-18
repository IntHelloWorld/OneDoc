import type {
  BodyChildRange,
  DocxBodyStructureReport,
  DocxCutBoundary,
  StudioZoneSelection,
} from "../../types/studioCompare";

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
  snappedTo?: number;
}

export interface DragCutPreviewResult {
  effectiveCutIdx: number;
  snappedFromIllegal: boolean;
  illegalReason?: string;
  crossedSectionBreak: boolean;
  landedOnSectionBreak: boolean;
  sectionWarning?: string;
}

function rangesOverlap(a: BodyChildRange, b: BodyChildRange): boolean {
  return (
    a.startChildIdx < b.endChildIdxExclusive &&
    b.startChildIdx < a.endChildIdxExclusive
  );
}

function formatDisabledBoundaryReason(boundary: DocxCutBoundary): string {
  const base = boundary.disabledReason ?? `边界 #${boundary.cutIdx} 不允许切分`;
  if (boundary.nearestLegalCutIndex !== undefined) {
    return `${base}（最近合法切点 #${boundary.nearestLegalCutIndex}）`;
  }
  return base;
}

export function validateZoneRangeAgainstReport(
  report: DocxBodyStructureReport,
  range: BodyChildRange
): { ok: boolean; reason?: string } {
  if (
    !Number.isSafeInteger(range.startChildIdx) ||
    !Number.isSafeInteger(range.endChildIdxExclusive) ||
    range.startChildIdx < 0 ||
    range.startChildIdx >= range.endChildIdxExclusive ||
    range.endChildIdxExclusive > report.totalTopLevelChildren
  ) {
    return {
      ok: false,
      reason: `正文选区范围无效：[${range.startChildIdx}, ${range.endChildIdxExclusive})`,
    };
  }
  const startBoundary = report.cutBoundaries[range.startChildIdx];
  if (startBoundary?.cutIdx !== range.startChildIdx) return { ok: false, reason: "缺少起点边界信息" };
  if (!startBoundary.allowed) {
    return { ok: false, reason: formatDisabledBoundaryReason(startBoundary) };
  }
  const endBoundary = report.cutBoundaries[range.endChildIdxExclusive];
  if (endBoundary?.cutIdx !== range.endChildIdxExclusive) return { ok: false, reason: "缺少终点边界信息" };
  if (!endBoundary.allowed) {
    return { ok: false, reason: formatDisabledBoundaryReason(endBoundary) };
  }
  const excludedSlot = report.existingSlotChildIndices.find(
    (idx) => idx < range.startChildIdx || idx >= range.endChildIdxExclusive
  );
  if (excludedSlot !== undefined) {
    return {
      ok: false,
      reason: "固定区不能包含未选中的正文插槽标记 ({{body}} / od:body)",
    };
  }
  return { ok: true };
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
  const bodyIndices: number[] = [];
  for (let i = 0; i < segments.length; i++) {
    if (segments[i].zoneState === "body") bodyIndices.push(i);
  }
  if (report) {
    for (const seg of segments) {
      if (seg.zoneState !== "excluded") continue;
      const start = report.cutBoundaries[seg.range.startChildIdx];
      const end = report.cutBoundaries[seg.range.endChildIdxExclusive];
      if (!start || !end) return { ok: false, reason: "缺少排除边界信息" };
      if (!start.allowed) return { ok: false, reason: formatDisabledBoundaryReason(start) };
      if (!end.allowed) return { ok: false, reason: formatDisabledBoundaryReason(end) };
    }
  }
  if (!bodyIndices.length) {
    return allowUnassigned ? { ok: true } : { ok: false, reason: REQUIRE_ONE_BODY_MSG };
  }
  const firstBodyIdx = bodyIndices[0];
  const lastBodyIdx = bodyIndices[bodyIndices.length - 1];
  for (let i = firstBodyIdx + 1; i < lastBodyIdx; i++) {
    if (segments[i].zoneState !== "body") {
      return { ok: false, reason: SINGLE_BODY_DISCONTINUITY_MSG };
    }
  }
  const bodyRange: BodyChildRange = {
    startChildIdx: segments[firstBodyIdx].range.startChildIdx,
    endChildIdxExclusive: segments[lastBodyIdx].range.endChildIdxExclusive,
  };
  if (!report) return { ok: true };
  return validateZoneRangeAgainstReport(report, bodyRange);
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

function buildSectionCrossingWarning(
  report: DocxBodyStructureReport | null,
  prevBody: BodyChildRange | null,
  nextBody: BodyChildRange | null
): string | null {
  if (!report || !nextBody) return null;
  const crossed: DocxCutBoundary[] = [];
  const checkSpan = (a: number, b: number) => {
    const lo = Math.min(a, b);
    const hi = Math.max(a, b);
    for (let idx = lo + 1; idx < hi; idx++) {
      const bound = report.cutBoundaries[idx];
      if (bound?.sectionBreakAtBoundary) crossed.push(bound);
    }
    const landing = report.cutBoundaries[b];
    if (a !== b && landing?.sectionBreakAtBoundary) {
      crossed.push(landing);
    }
  };
  if (prevBody) {
    checkSpan(prevBody.startChildIdx, nextBody.startChildIdx);
    checkSpan(prevBody.endChildIdxExclusive, nextBody.endChildIdxExclusive);
  } else {
    checkSpan(nextBody.startChildIdx, nextBody.endChildIdxExclusive);
  }
  if (crossed.length === 0) return null;
  const sample = crossed[0];
  const summary =
    sample.sectionChangeSummary ??
    `第 ${sample.sectionIndexAfter ?? 2} 节 分节边界`;
  return `已跨越分节符边界 (${summary})，请注意页码与独立页眉页脚变化`;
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
    title: `${seg.title} (分段 #${cutIdx})`,
    range: rightRange,
    anchorBlockId: boundaryMeta?.anchorBlockId ?? seg.anchorBlockId,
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
  opts?: { snapToNearestLegal?: boolean }
): ZoningActionResult {
  const boundary = state.report?.cutBoundaries[cutIdx];
  if (!boundary || boundary.cutIdx !== cutIdx) return { state, ok: false, reason: "缺少切分边界信息" };
  let effectiveCut = cutIdx;
  let snappedNotice: string | null = null;
  let snappedTo: number | undefined;

  if (!boundary.allowed) {
    if (opts?.snapToNearestLegal && boundary.nearestLegalCutIndex !== undefined &&
        state.report?.cutBoundaries[boundary.nearestLegalCutIndex]?.allowed) {
      effectiveCut = boundary.nearestLegalCutIndex;
      snappedTo = effectiveCut;
      snappedNotice = `${boundary.disabledReason ?? "受保护边界"}，已吸附到最近合法切点 (#${effectiveCut})`;
    } else {
      const reason = formatDisabledBoundaryReason(boundary);
      return {
        state: { ...state, boundaryNotice: reason },
        ok: false,
        reason,
      };
    }
  }

  const splitOut = splitSegmentsListAtCut(
    state.report,
    state.segments,
    effectiveCut
  );
  if (!splitOut) {
    const reason = snappedNotice ?? "该位置已是片段边界，无需重复拆分";
    return {
      state: { ...state, boundaryNotice: snappedNotice },
      ok: false,
      reason,
      ...(snappedTo !== undefined ? { snappedTo } : {}),
    };
  }

  const cutBoundary = state.report?.cutBoundaries[effectiveCut];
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
      boundaryNotice: snappedNotice,
      sectionWarning,
    },
    ok: true,
    ...(snappedTo !== undefined ? { snappedTo } : {}),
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

  const candidates: StudioZoneKind[] =
    state.segments[idx].zoneState === state.segments[nIdx].zoneState
      ? [state.segments[idx].zoneState]
      : [state.segments[nIdx].zoneState, state.segments[idx].zoneState];

  for (const chosenZone of candidates) {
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
  const check = validateZoneRangeAgainstReport(state.report, nextRange);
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
  if (!report || report.cutBoundaries.length === 0) {
    return {
      effectiveCutIdx: targetCutIdx,
      snappedFromIllegal: false,
      crossedSectionBreak: false,
      landedOnSectionBreak: false,
    };
  }
  const minCut = Math.max(0, bounds?.minCut ?? 0);
  const maxCut = Math.min(report.totalTopLevelChildren, bounds?.maxCut ?? report.totalTopLevelChildren);
  const loBound = Math.min(minCut, maxCut);
  const hiBound = Math.max(minCut, maxCut);
  const clamped = Math.max(loBound, Math.min(hiBound, Math.round(targetCutIdx)));
  const rawBoundary = report.cutBoundaries[clamped];
  let effectiveCutIdx = clamped;
  let snappedFromIllegal = false;
  let illegalReason: string | undefined;
  if (rawBoundary && !rawBoundary.allowed) {
    const suggested = rawBoundary.nearestLegalCutIndex;
    if (suggested !== undefined && suggested >= loBound && suggested <= hiBound) {
      effectiveCutIdx = suggested;
    } else {
      let bestLegal = clamped;
      let bestDist = Infinity;
      for (let c = loBound; c <= hiBound; c++) {
        if (report.cutBoundaries[c]?.allowed && Math.abs(c - clamped) < bestDist) {
          bestDist = Math.abs(c - clamped);
          bestLegal = c;
        }
      }
      effectiveCutIdx = bestLegal;
    }
    snappedFromIllegal = true;
    illegalReason = `${rawBoundary.disabledReason ?? "受保护边界不可拆"}，已吸附到最近合法切点`;
  }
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
    snappedFromIllegal,
    illegalReason,
    crossedSectionBreak,
    landedOnSectionBreak,
    sectionWarning,
  };
}
