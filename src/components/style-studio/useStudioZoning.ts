import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
  snappedTo?: number;
}

export interface UseStudioZoningOptions {
  initialStyleOnly?: boolean;
  identity?: string;
}

export type ZoningSnapshot = Pick<ZoningState, "segments" | "styleOnly">;

function toZoneChangeResult(res: ZoningActionResult): ZoneChangeResult {
  return {
    ok: res.ok,
    ...(res.reason !== undefined ? { reason: res.reason } : {}),
    ...(res.snappedTo !== undefined ? { snappedTo: res.snappedTo } : {}),
  };
}

export function useStudioZoning(
  sourceFilePath?: string | null,
  options?: UseStudioZoningOptions
) {
  const initialStyleOnlyRef = useRef(Boolean(options?.initialStyleOnly));
  const identity = options?.identity;
  const [loaded, setLoaded] = useState({ sourceFilePath, identity });
  const [zoning, setZoning] = useState<ZoningState>(() => createInitialZoningState(null));
  const [pendingStart, setPendingStart] = useState<number | null>(null);
  // The previous document's range must never enter a new source request.
  if (loaded.sourceFilePath !== sourceFilePath || loaded.identity !== identity) {
    initialStyleOnlyRef.current = Boolean(options?.initialStyleOnly);
    setLoaded({ sourceFilePath, identity });
    setZoning(createInitialZoningState(null));
    setPendingStart(null);
  }
  const zoningRef = useRef<ZoningState>(zoning);
  zoningRef.current = zoning;

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  const commitResult = useCallback(
    (res: ZoningActionResult): ZoneChangeResult => {
      if (res.ok && res.state.segments.some((seg) => seg.zoneState === "body")) {
        setPendingStart(null);
      }
      zoningRef.current = res.state;
      setZoning(res.state);
      return toZoneChangeResult(res);
    },
    []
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
    () => zoning.segments.some((s) => s.containsToc && s.zoneState === "fixed"),
    [zoning.segments]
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

  const setStartCut = useCallback(
    (cutIdx: number): ZoneChangeResult => {
      const { report, segments } = zoningRef.current;
      const boundary = report?.cutBoundaries[cutIdx];
      if (!report || !boundary?.allowed || boundary.cutIdx !== cutIdx || cutIdx >= report.totalTopLevelChildren) {
        const reason = boundary?.disabledReason ?? "请选择合法的正文起点";
        updateZoningState((prev) => ({ ...prev, boundaryNotice: reason }));
        return { ok: false, reason };
      }
      const { bodyRange } = deriveBodyAndExcludedRanges(segments);
      if (!bodyRange) {
        // A first endpoint is a transient pick, never a range extending to EOF.
        setPendingStart(cutIdx);
        updateZoningState((prev) => ({ ...prev, boundaryNotice: null }));
        return { ok: true };
      }
      return applyRange({ ...bodyRange, startChildIdx: cutIdx });
    },
    [applyRange, updateZoningState]
  );

  const setEndCut = useCallback(
    (cutIdx: number): ZoneChangeResult => {
      const { bodyRange } = deriveBodyAndExcludedRanges(zoningRef.current.segments);
      const start = bodyRange?.startChildIdx ?? pendingStart;
      if (start === null) {
        const reason = "请先选择正文起点";
        updateZoningState((prev) => ({ ...prev, boundaryNotice: reason }));
        return { ok: false, reason };
      }
      return applyRange({ startChildIdx: start, endChildIdxExclusive: cutIdx });
    },
    [applyRange, pendingStart, updateZoningState]
  );

  const toggleStyleOnly = useCallback(
    (next?: boolean) => {
      setPendingStart(null);
      updateZoningState((prev) => ({
        ...prev,
        styleOnly: next !== undefined ? next : !prev.styleOnly,
        boundaryNotice: null,
        sectionWarning: null,
      }));
    },
    [updateZoningState]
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
      updateZoningState((prev) =>
        selectZoningClip(prev, clipId, modifiers, visibleClipOrder)
      );
    },
    [updateZoningState]
  );

  const setClipZoneState = useCallback(
    (clipIds: readonly string[], targetZone: StudioZoneKind): ZoneChangeResult =>
      commitResult(
        assignSegmentsZoneState(zoningRef.current, clipIds, targetZone)
      ),
    [commitResult]
  );

  const splitAtCut = useCallback(
    (
      cutIdx: number,
      opts?: { snapToNearestLegal?: boolean }
    ): ZoneChangeResult =>
      commitResult(splitSegmentAtCut(zoningRef.current, cutIdx, opts)),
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
    setPendingStart(null);
    updateZoningState((prev) => ({
      ...createInitialZoningState(prev.report),
      ...saved,
    }));
  }, [updateZoningState]);

  const resetToUnassigned = useCallback(() => {
    setPendingStart(null);
    initialStyleOnlyRef.current = false;
    if (!zoningRef.current.report) setReloadNonce((n) => n + 1);
    updateZoningState((prev) => createInitialZoningState(prev.report));
  }, [updateZoningState]);

  return {
    pendingStart,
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
  resolveSegmentIdsForClip: (clipId: string) => string[];
}) {
  const { enabled, zoning, resolveSegmentIdsForClip } = params;

  useEffect(() => {
    if (!enabled || !zoning) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || getModalStackDepth() > 0) return;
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
  }, [enabled, resolveSegmentIdsForClip, zoning]);
}
