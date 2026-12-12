import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
  suggestedZoneSelection?: StudioZoneSelection | null;
}

function applySuggestedZoneToState(
  baseState: ZoningState,
  suggested: StudioZoneSelection | null | undefined
): ZoningState {
  if (!suggested || !baseState.report || baseState.report.totalTopLevelChildren <= 0) {
    return baseState;
  }
  if (suggested.mode === "styleOnly") {
    return {
      ...baseState,
      styleOnly: true,
      boundaryNotice: null,
      sectionWarning: null,
    };
  }
  if (suggested.mode === "userTopLevelRange") {
    const applied = applyBodyRangeDirect(baseState, {
      startChildIdx: suggested.startChildIdx,
      endChildIdxExclusive: suggested.endChildIdxExclusive,
    });
    if (!applied.ok) return baseState;
    let next = applied.state;
    if (suggested.excludedRanges && suggested.excludedRanges.length > 0) {
      const excludedIds = next.segments
        .filter((seg) =>
          suggested.excludedRanges!.some(
            (ex) =>
              seg.range.startChildIdx < ex.endChildIdxExclusive &&
              seg.range.endChildIdxExclusive > ex.startChildIdx
          )
        )
        .map((seg) => seg.id);
      if (excludedIds.length > 0) {
        const exRes = assignSegmentsZoneState(next, excludedIds, "excluded");
        if (exRes.ok) next = exRes.state;
      }
    }
    return next;
  }
  return baseState;
}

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
  initialStyleOnlyRef.current = Boolean(options?.initialStyleOnly);
  const suggestedZoneRef = useRef<StudioZoneSelection | null | undefined>(
    options?.suggestedZoneSelection
  );
  suggestedZoneRef.current = options?.suggestedZoneSelection;

  const [zoning, setZoning] = useState<ZoningState>(() =>
    createInitialZoningState(null)
  );
  const zoningRef = useRef<ZoningState>(zoning);
  zoningRef.current = zoning;

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  const commitResult = useCallback(
    (res: ZoningActionResult): ZoneChangeResult => {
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
        const init = applySuggestedZoneToState(
          createInitialZoningState(res, initialStyleOnlyRef.current),
          suggestedZoneRef.current
        );
        zoningRef.current = init;
        setZoning(init);
      })
      .catch((err) => {
        if (cancelled) return;
        const msg = String(err);
        const empty = createInitialZoningState(null);
        zoningRef.current = empty;
        setZoning(empty);
        // If Tauri mock runtime in isolated unit tests does not implement invoke, stay transparent.
        if (msg.includes("Cannot read properties of undefined")) {
          return;
        }
        setError(msg);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [sourceFilePath, reloadNonce]);

  const { bodyRange: selectedRange, excludedRanges } = useMemo(
    () => deriveBodyAndExcludedRanges(zoning.segments),
    [zoning.segments]
  );

  const zoneSelection: StudioZoneSelection | undefined = useMemo(
    () => deriveZoneSelection(zoning),
    [zoning]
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
      const { bodyRange } = deriveBodyAndExcludedRanges(
        zoningRef.current.segments
      );
      const total = zoningRef.current.report?.totalTopLevelChildren;
      const maxStart =
        total !== undefined ? Math.max(0, total - 1) : Math.max(0, cutIdx);
      const clampedStart = Math.max(0, Math.min(maxStart, cutIdx));
      const rawEnd = bodyRange?.endChildIdxExclusive ?? total ?? clampedStart + 1;
      const clampedEnd = Math.min(
        total ?? Math.max(clampedStart + 1, rawEnd),
        Math.max(clampedStart + 1, rawEnd)
      );
      return applyRange({
        startChildIdx: clampedStart,
        endChildIdxExclusive: clampedEnd,
      });
    },
    [applyRange]
  );

  const setEndCut = useCallback(
    (cutIdx: number): ZoneChangeResult => {
      const { bodyRange } = deriveBodyAndExcludedRanges(
        zoningRef.current.segments
      );
      const total = zoningRef.current.report?.totalTopLevelChildren;
      const maxEnd = total !== undefined ? Math.max(1, total) : Math.max(1, cutIdx);
      const clampedEnd = Math.max(1, Math.min(maxEnd, cutIdx));
      const start = Math.min(bodyRange?.startChildIdx ?? 0, clampedEnd - 1);
      return applyRange({
        startChildIdx: Math.max(0, start),
        endChildIdxExclusive: clampedEnd,
      });
    },
    [applyRange]
  );

  const toggleStyleOnly = useCallback(
    (next?: boolean) => {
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
    [zoning]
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

  const refreshStructure = useCallback(() => {
    setReloadNonce((n) => n + 1);
  }, []);

  const applySuggestedZone = useCallback(
    (selection: StudioZoneSelection | null | undefined) => {
      updateZoningState((prev) => applySuggestedZoneToState(prev, selection));
    },
    [updateZoningState]
  );

  return {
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
    applySuggestedZone,
    refreshStructure,
  };
}

export type StudioZoningController = ReturnType<typeof useStudioZoning>;

export function useStudioZoningShortcuts(params: {
  enabled: boolean;
  zoning: StudioZoningController;
  resolveSegmentIdsForClip: (clipId: string) => string[];
}) {
  const { enabled, zoning, resolveSegmentIdsForClip } = params;

  useEffect(() => {
    if (!enabled) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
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
