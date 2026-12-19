import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { affectedFieldKeys, containsChild, describeIllegalCut, rangesOverlap, rebuiltToc } from "./studioRangeRules";
import { getModalStackDepth } from "../common/ModalDialog";
import { inspectDocxBodyStructure, isTauriRuntime } from "../../lib/tauri";
import type {
  BodyChildRange,
  StudioZoneSelection,
} from "../../types/studioCompare";
import {
  STATIC_TOC_WARNING_MSG,
  applyBodyRangeDirect,
  assignSegmentsZoneState,
  changeChildZone,
  clearBodyRange,
  createInitialZoningState,
  deriveBodyAndExcludedRanges,
  deriveZoneSelection,
  isRangeIncludedInZoning,
  makeBodyFromClip as modelMakeBodyFromClip,
  mergeSegmentWithNeighbor,
  resolveDragCutPreview,
  restoreExcludedClip,
  selectZoningClip,
  splitSegmentAtCut,
  type StudioZoneKind,
  type ZoningActionResult,
  type ZoningSegment,
  type ZoningState,
  validateZoneRangeAgainstReport,
} from "./studioZoningModel";

export type { StudioZoneKind, ZoningSegment };
export {
  STATIC_TOC_WARNING_MSG,
  resolveDragCutPreview,
  validateZoneRangeAgainstReport,
};

export interface ZoneChangeResult {
  ok: boolean;
  reason?: string;
  pending?: boolean;
}

export type ZoningSnapshot = Pick<ZoningState, "segments" | "styleOnly">;

export interface ZoningChange {
  previous: ZoningSnapshot;
  next: ZoningSnapshot;
  previousSelection?: StudioZoneSelection;
  nextSelection?: StudioZoneSelection;
  disjoint: boolean;
  affectedFieldKeys: string[];
  commit: () => boolean;
}

export interface UseStudioZoningOptions {
  initialStyleOnly?: boolean;
  identity?: string;
  beforeChange?: (change: ZoningChange) => boolean;
}

type PendingEndpoint = { edge: "start" | "end"; cut: number };

function snapshotOf({ segments, styleOnly }: ZoningState): ZoningSnapshot {
  return { segments, styleOnly };
}

export function useStudioZoning(
  sourceFilePath?: string | null,
  options?: UseStudioZoningOptions
) {
  const initialStyleOnlyRef = useRef(Boolean(options?.initialStyleOnly));
  const identity = options?.identity;
  const [loaded, setLoaded] = useState({ sourceFilePath, identity });
  const [zoning, setZoning] = useState<ZoningState>(() => createInitialZoningState(null));
  const [pending, setPending] = useState<PendingEndpoint | null>(null);
  const pendingRef = useRef<PendingEndpoint | null>(null);
  const setEndpoint = useCallback((next: PendingEndpoint | null) => {
    pendingRef.current = next;
    setPending(next);
  }, []);
  const [selectedChildIdx, setSelectedChildIdx] = useState<number | null>(null);
  const beforeChange = useRef(options?.beforeChange);
  beforeChange.current = options?.beforeChange;
  const revision = useRef(0);
  useEffect(() => () => { revision.current++; }, []);
  // The previous document's range must never enter a new source request.
  if (loaded.sourceFilePath !== sourceFilePath || loaded.identity !== identity) {
    initialStyleOnlyRef.current = Boolean(options?.initialStyleOnly);
    setLoaded({ sourceFilePath, identity });
    setZoning(createInitialZoningState(null));
    revision.current++;
    setSelectedChildIdx(null);
    setEndpoint(null);
  }
  const zoningRef = useRef<ZoningState>(zoning);
  zoningRef.current = zoning;

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  const commitResult = useCallback(
    (res: ZoningActionResult): ZoneChangeResult => {
      const previous = zoningRef.current;
      if (!res.ok) {
        const reason = res.reason ?? "此处不能划分正文。";
        const invalid = { ...previous, boundaryNotice: reason };
        zoningRef.current = invalid;
        setZoning(invalid);
        return { ok: false, reason };
      }
      const next = res.state;
      const prior = deriveBodyAndExcludedRanges(previous.segments);
      const proposed = deriveBodyAndExcludedRanges(next.segments);
      const expected = revision.current;
      const commit = (): boolean => {
        if (revision.current !== expected || zoningRef.current.report !== previous.report) return false;
        revision.current++;
        setEndpoint(null);
        zoningRef.current = next;
        setZoning(next);
        return true;
      };
      const disjoint = Boolean(prior.bodyRange && proposed.bodyRange &&
        !rangesOverlap(prior.bodyRange, proposed.bodyRange));
      if (beforeChange.current && previous.report && (
        previous.styleOnly !== next.styleOnly || JSON.stringify(prior) !== JSON.stringify(proposed)
      )) {
        const accepted = beforeChange.current({
          previous: snapshotOf(previous),
          next: snapshotOf(next),
          previousSelection: deriveZoneSelection(previous),
          nextSelection: deriveZoneSelection(next),
          disjoint,
          affectedFieldKeys: affectedFieldKeys(
            previous.report, prior.bodyRange, proposed.bodyRange,
            prior.excludedRanges, proposed.excludedRanges, previous.styleOnly, next.styleOnly
          ),
          commit,
        });
        if (!accepted) return { ok: false, pending: true };
      }
      return { ok: commit() };
    },
    [setEndpoint]
  );

  const updateZoningState = useCallback(
    (updater: (prev: ZoningState) => ZoningState) => {
      const next = updater(zoningRef.current);
      zoningRef.current = next;
      setZoning(next);
    },
    []
  );

  useEffect(() => {
    const trimmed = sourceFilePath?.trim() ?? "";
    if (!trimmed || !isTauriRuntime()) {
      const empty = createInitialZoningState(null);
      zoningRef.current = empty;
      setZoning(empty);
      setLoading(false);
      setError(null);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError(null);

    void inspectDocxBodyStructure(trimmed)
      .then((res) => {
        if (cancelled) return;
        const init = createInitialZoningState(res, initialStyleOnlyRef.current);
        zoningRef.current = init;
        setZoning(init);
      })
      .catch((err) => {
        if (cancelled) return;
        const msg = String(err);
        const empty = createInitialZoningState(null);
        zoningRef.current = empty;
        setZoning(empty);
        setError(msg);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [sourceFilePath, identity, reloadNonce]);

  const { bodyRange: selectedRange, excludedRanges } = useMemo(
    () => deriveBodyAndExcludedRanges(zoning.segments),
    [zoning.segments]
  );

  const zoneSelection: StudioZoneSelection | undefined = useMemo(
    () => deriveZoneSelection(zoning),
    [zoning.report, zoning.styleOnly, zoning.segments]
  );

  const hasStaticTocWarning = useMemo(
    () => {
      const rebuilt = zoning.report && rebuiltToc(zoning.report, selectedRange, excludedRanges);
      return zoning.segments.some((s) => s.containsToc && s.zoneState === "fixed"
        && !(rebuilt && rangesOverlap(s.range, rebuilt.range)));
    },
    [zoning.segments, zoning.report, selectedRange, excludedRanges]
  );

  const staticTocWarningText = useMemo(
    () =>
      zoning.report?.tocNotices.find((n) => n.staticWarning)?.staticWarning ??
      STATIC_TOC_WARNING_MSG,
    [zoning.report]
  );

  const applyRange = useCallback(
    (next: BodyChildRange): ZoneChangeResult =>
      commitResult(applyBodyRangeDirect(zoningRef.current, next)),
    [commitResult]
  );

  const chooseBoundary = useCallback(
    (edge: "start" | "end", cut: number): ZoneChangeResult => {
      const current = zoningRef.current;
      const { report, segments } = current;
      if (!report) return { ok: false, reason: "请先载入范文结构" };
      const min = edge === "start" ? 0 : 1;
      const max = edge === "start" ? report.totalTopLevelChildren - 1 : report.totalTopLevelChildren;
      const boundary = report.cutBoundaries[cut];
      if (!Number.isSafeInteger(cut) || cut < min || cut > max ||
          boundary?.cutIdx !== cut || !boundary.allowed) {
        return commitResult({ state: current, ok: false, reason: describeIllegalCut(report, cut, min, max) });
      }

      const first = pendingRef.current;
      const { bodyRange } = deriveBodyAndExcludedRanges(segments);
      // Crossing the previous endpoint starts a tentative replacement. The
      // original remains intact until the author supplies both boundaries.
      if (!first && bodyRange) {
        if (edge === "start" && cut < bodyRange.endChildIdxExclusive) {
          return applyRange({ ...bodyRange, startChildIdx: cut });
        }
        if (edge === "end" && cut > bodyRange.startChildIdx) {
          return applyRange({ ...bodyRange, endChildIdxExclusive: cut });
        }
      }
      if (!first || first.edge === edge) {
        setEndpoint({ edge, cut });
        updateZoningState(prev => ({ ...prev, boundaryNotice: null }));
        return { ok: true };
      }

      const start = edge === "start" ? cut : first.cut;
      const end = edge === "end" ? cut : first.cut;
      if (start >= end) {
        return commitResult({ state: current, ok: false, reason: "终点不能在起点之前，请重新选择。" });
      }
      return applyRange({ startChildIdx: start, endChildIdxExclusive: end });
    },
    [applyRange, commitResult, setEndpoint, updateZoningState]
  );
  const setStartCut = useCallback((cut: number) => chooseBoundary("start", cut), [chooseBoundary]);
  const setEndCut = useCallback((cut: number) => chooseBoundary("end", cut), [chooseBoundary]);
  const setStartChild = useCallback((idx: number) => setStartCut(idx), [setStartCut]);
  const setEndChild = useCallback((idx: number) => setEndCut(idx + 1), [setEndCut]);
  const clearRange = useCallback(() => commitResult(clearBodyRange(zoningRef.current)), [commitResult]);

  const toggleStyleOnly = useCallback(
    (next?: boolean) => {
      const prev = zoningRef.current;
      return commitResult({
        ok: true,
        state: { ...prev, styleOnly: next ?? !prev.styleOnly, boundaryNotice: null, sectionWarning: null },
      });
    },
    [commitResult]
  );

  const includeTocRange = useCallback(
    (tocRange: BodyChildRange): ZoneChangeResult => {
      const { bodyRange } = deriveBodyAndExcludedRanges(
        zoningRef.current.segments
      );
      const current = bodyRange ?? tocRange;
      return applyRange({
        startChildIdx: Math.min(current.startChildIdx, tocRange.startChildIdx),
        endChildIdxExclusive: Math.max(
          current.endChildIdxExclusive,
          tocRange.endChildIdxExclusive
        ),
      });
    },
    [applyRange]
  );

  const isTocIncluded = useCallback(
    (tocRange: BodyChildRange): boolean =>
      isRangeIncludedInZoning(zoningRef.current, tocRange),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [zoning.report, zoning.styleOnly, zoning.segments]
  );

  const selectClip = useCallback(
    (
      clipId: string,
      modifiers?: { shiftKey?: boolean; ctrlOrMetaKey?: boolean },
      visibleClipOrder?: readonly string[]
    ) => {
      setSelectedChildIdx(null);
      updateZoningState((prev) =>
        selectZoningClip(prev, clipId, modifiers, visibleClipOrder)
      );
    },
    [updateZoningState]
  );

  const selectChild = useCallback((idx: number) => {
    const current = zoningRef.current;
    const segment = current.segments.find(seg => containsChild(seg.range, idx));
    if (!segment || current.report?.children[idx]?.childIdx !== idx) return;
    setSelectedChildIdx(idx);
    updateZoningState(prev => selectZoningClip(prev, segment.id));
  }, [updateZoningState]);

  const setChildZoneState = useCallback((idx: number, target: StudioZoneKind) =>
    commitResult(changeChildZone(zoningRef.current, idx, target)), [commitResult]);

  const setClipZoneState = useCallback(
    (clipIds: readonly string[], targetZone: StudioZoneKind): ZoneChangeResult =>
      commitResult(
        assignSegmentsZoneState(zoningRef.current, clipIds, targetZone)
      ),
    [commitResult]
  );

  const splitAtCut = useCallback(
    (cutIdx: number): ZoneChangeResult =>
      commitResult(splitSegmentAtCut(zoningRef.current, cutIdx)),
    [commitResult]
  );

  const mergeWithNeighbor = useCallback(
    (segId: string, direction: "prev" | "next"): ZoneChangeResult =>
      commitResult(mergeSegmentWithNeighbor(zoningRef.current, segId, direction)),
    [commitResult]
  );

  const makeBodyFromClip = useCallback(
    (clipId: string): ZoneChangeResult =>
      commitResult(modelMakeBodyFromClip(zoningRef.current, clipId)),
    [commitResult]
  );

  const restoreClip = useCallback(
    (clipIds: readonly string[]): ZoneChangeResult =>
      commitResult(restoreExcludedClip(zoningRef.current, clipIds)),
    [commitResult]
  );

  const preserveStaticToc = useCallback(
    (clipIds: readonly string[]): ZoneChangeResult =>
      setClipZoneState(clipIds, "fixed"),
    [setClipZoneState]
  );

  const snapshot = useMemo<ZoningSnapshot>(
    () => ({ segments: zoning.segments, styleOnly: zoning.styleOnly }),
    [zoning.segments, zoning.styleOnly]
  );
  const restoreSnapshot = useCallback((saved: ZoningSnapshot) => {
    revision.current++;
    setSelectedChildIdx(null);
    setEndpoint(null);
    updateZoningState((prev) => ({
      ...createInitialZoningState(prev.report),
      ...saved,
    }));
  }, [setEndpoint, updateZoningState]);

  const resetToUnassigned = useCallback(() => {
    revision.current++;
    setSelectedChildIdx(null);
    setEndpoint(null);
    initialStyleOnlyRef.current = false;
    if (!zoningRef.current.report) setReloadNonce((n) => n + 1);
    updateZoningState((prev) => createInitialZoningState(prev.report));
  }, [setEndpoint, updateZoningState]);

  return {
    pendingStart: pending?.edge === "start" ? pending.cut : null,
    pendingEnd: pending?.edge === "end" ? pending.cut : null,
    selectedChildIdx,
    selectChild,
    setChildZoneState,
    setStartChild,
    setEndChild,
    clearRange,
    snapshot,
    restoreSnapshot,
    resetToUnassigned,
    report: zoning.report,
    loading,
    error,
    styleOnly: zoning.styleOnly,
    segments: zoning.segments,
    selectedClipIds: zoning.selectedClipIds,
    primarySelectedClipId: zoning.primarySelectedClipId,
    selectedRange,
    excludedRanges,
    zoneSelection,
    boundaryNotice: zoning.boundaryNotice,
    sectionWarning: zoning.sectionWarning,
    hasStaticTocWarning,
    staticTocWarningText,
    clearBoundaryNotice: () =>
      updateZoningState((prev) => ({ ...prev, boundaryNotice: null })),
    clearSectionWarning: () =>
      updateZoningState((prev) => ({ ...prev, sectionWarning: null })),
    toggleStyleOnly,
    applyRange,
    setStartCut,
    setEndCut,
    includeTocRange,
    preserveStaticToc,
    isTocIncluded,
    selectClip,
    setClipZoneState,
    splitAtCut,
    mergeWithNeighbor,
    makeBodyFromClip,
    restoreClip,
  };
}

export type StudioZoningController = ReturnType<typeof useStudioZoning>;

export function useStudioZoningShortcuts(params: {
  enabled: boolean;
  zoning?: StudioZoningController;
  isBlocked: () => boolean;
  resolveSegmentIdsForClip: (clipId: string) => string[];
}) {
  const { enabled, zoning, isBlocked, resolveSegmentIdsForClip } = params;

  useEffect(() => {
    if (!enabled || !zoning) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || isBlocked() || getModalStackDepth() > 0) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      const zoneMap: Record<string, StudioZoneKind | undefined> = {
        "1": "fixed",
        "2": "body",
        "3": "excluded",
      };
      const targetZone = zoneMap[e.key];
      if (!targetZone) return;
      if (zoning.selectedChildIdx !== null) {
        e.preventDefault();
        zoning.setChildZoneState(zoning.selectedChildIdx, targetZone);
        return;
      }
      const selectedClips =
        zoning.selectedClipIds.length > 0
          ? zoning.selectedClipIds
          : zoning.primarySelectedClipId
            ? [zoning.primarySelectedClipId]
            : [];
      if (selectedClips.length === 0) return;
      const segIds = selectedClips.flatMap((id) => resolveSegmentIdsForClip(id));
      if (segIds.length === 0) return;
      e.preventDefault();
      zoning.setClipZoneState(segIds, targetZone);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [enabled, isBlocked, resolveSegmentIdsForClip, zoning]);
}
