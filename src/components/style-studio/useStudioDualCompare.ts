import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  buildViewportPriorityScope,
  formatExcludedSegmentNotice,
  isCompactDualViewport,
  resolveDualEngineTierStatus,
  resolveSegmentAlignmentTarget,
  type SegmentAlignmentTarget,
  type StudioActiveSegment,
} from "../../lib/pdf/dualCompareSync";
import type { LayoutMap } from "../../lib/pdf/layoutMap";
import {
  closeStudioDraftSession,
  getRenderEngines,
  isTauriRuntime,
  openStudioDraftSession,
  pickStudioCompareSourceFile,
  renderDocxPdf,
  renderStudioDraftPdf,
} from "../../lib/tauri";
import type {
  RenderEngineKind,
  RenderEnginePreference,
  RenderEnginesStatus,
} from "../../types/document";
import type { DotxRoleMap, StyleProfile } from "../../types/style";
import type {
  DocxBodyStructureReport,
  RenderStudioDraftPdfResult,
  StudioConversionDiagnostic,
  StudioDraftSessionInfo,
  StudioPreviewScope,
  StudioZoneSelection,
} from "../../types/studioCompare";
import type { PdfJsSurfaceHandle } from "../pdf/PdfJsSurface";

const DRAFT_EDIT_DEBOUNCE_MS = 800;

export type CompactAbSide = "source" | "draft";

export interface StudioSourceSnapshot {
  identity?: string;
  sourceFilePath: string;
  sourceRenderPath: string;
}

export interface UseStudioDualCompareParams {
  onSourceSnapshot?: (snapshot: StudioSourceSnapshot | null) => void;
  manual?: boolean;
  baseProfile?: StyleProfile;
  identity?: string;
  sourceFilePath: string | null;
  onChangeSourceFilePath?: (path: string | null) => void;
  effectiveDraft: StyleProfile;
  roleMap?: DotxRoleMap;
  headingNumberingMode?: string;
  renderEnginePreference: RenderEnginePreference;
  windowWidth: number;
  zoneSelection?: StudioZoneSelection;
  structureReport?: DocxBodyStructureReport | null;
  fixedZoneRevision?: number;
}

function toExplicitEngine(
  pref: RenderEnginePreference
): RenderEngineKind | undefined {
  return pref === "auto" ? undefined : pref;
}

function isOle2ConversionError(
  errMsg: string | null,
  sourcePath: string | null
): boolean {
  if (!errMsg) return false;
  if (
    errMsg.includes("旧版二进制 Word 文档") ||
    errMsg.includes(".doc/.dot")
  ) {
    return true;
  }
  return (
    Boolean(sourcePath && /\.(doc|dot)$/i.test(sourcePath.trim())) &&
    errMsg.includes("另存为 .docx")
  );
}

function buildDraftRenderSignature(params: {
  effectiveDraft: StyleProfile;
  roleMap?: DotxRoleMap;
  headingNumberingMode?: string;
  enginePrefStr?: RenderEngineKind;
  zoneSelection?: StudioZoneSelection;
  fixedZoneRevision?: number;
}): string {
  return JSON.stringify({
    effectiveDraft: params.effectiveDraft,
    roleMap: params.roleMap,
    headingNumberingMode: params.headingNumberingMode,
    enginePrefStr: params.enginePrefStr,
    zoneSelection: params.zoneSelection,
    fixedZoneRevision: params.fixedZoneRevision,
  });
}

function scrollBothPanesOneShot(
  leftHandle: PdfJsSurfaceHandle | null,
  rightHandle: PdfJsSurfaceHandle | null,
  target: SegmentAlignmentTarget
): void {
  if (target.leftAnchorId) {
    const ok = leftHandle?.scrollToBlock(target.leftAnchorId, {
      behavior: "smooth",
      align: "center",
    });
    if (!ok && target.leftPage) {
      leftHandle?.scrollToPage(target.leftPage, { behavior: "smooth" });
    }
  } else if (target.leftPage) {
    leftHandle?.scrollToPage(target.leftPage, { behavior: "smooth" });
  }

  if (target.excluded) return;

  if (target.rightBlockId) {
    const ok = rightHandle?.scrollToBlock(target.rightBlockId, {
      behavior: "smooth",
      align: "center",
    });
    if (!ok && target.rightPage) {
      rightHandle?.scrollToPage(target.rightPage, { behavior: "smooth" });
    }
  } else if (target.rightPage) {
    rightHandle?.scrollToPage(target.rightPage, { behavior: "smooth" });
  }
}

export function useStudioDualCompare({
  manual = false, identity, baseProfile, onSourceSnapshot,
  sourceFilePath,
  onChangeSourceFilePath,
  effectiveDraft,
  roleMap,
  headingNumberingMode,
  renderEnginePreference,
  windowWidth,
  zoneSelection,
  structureReport,
  fixedZoneRevision = 0,
}: UseStudioDualCompareParams) {
  const [session, setSession] = useState<StudioDraftSessionInfo | null>(null);
  const [openingSession, setOpeningSession] = useState(false);
  const [openError, setOpenError] = useState<string | null>(null);
  const [enginesStatus, setEnginesStatus] =
    useState<RenderEnginesStatus | null>(null);

  const [leftPdfPath, setLeftPdfPath] = useState<string | null>(null);
  const [leftPages, setLeftPages] = useState(0);
  const [leftCurrentPage, setLeftCurrentPage] = useState(1);
  const [leftLoading, setLeftLoading] = useState(false);
  const [leftLayoutMap, setLeftLayoutMap] = useState<LayoutMap | null>(null);
  const [leftEngineResult, setLeftEngineResult] = useState<{
    engine?: string;
    degradedToApprox?: boolean;
  } | null>(null);

  const [rightPdfPath, setRightPdfPath] = useState<string | null>(null);
  const [rightResult, setRightResult] =
    useState<RenderStudioDraftPdfResult | null>(null);
  const [rightPages, setRightPages] = useState(0);
  const [rightCurrentPage, setRightCurrentPage] = useState(1);
  const [rightRendering, setRightRendering] = useState(false);
  const [rightUpdating, setRightUpdating] = useState(false);
  const [rightLayoutMap, setRightLayoutMap] = useState<LayoutMap | null>(null);
  const [rightRenderNonce, setRightRenderNonce] = useState(0);

  const [activeSegment, setActiveSegment] =
    useState<StudioActiveSegment | null>(null);
  const [excludedSegmentNotice, setExcludedSegmentNotice] = useState<
    string | null
  >(null);

  const isCompactViewport = isCompactDualViewport(windowWidth);
  const compactSingleMode = isCompactViewport;
  const [activeAbSide, setActiveAbSide] = useState<CompactAbSide>(manual ? "source" : "draft");

  const leftSurfaceRef = useRef<PdfJsSurfaceHandle | null>(null);
  const rightSurfaceRef = useRef<PdfJsSurfaceHandle | null>(null);
  const pendingSourceJump = useRef<string | null>(null);
  const activeSessionIdRef = useRef<string | null>(null);
  const revisionSeqRef = useRef(0);
  const completedRevisionRef = useRef(0);
  const draftSignatureRef = useRef("");
  const [lastRefresh, setLastRefresh] = useState("");
  const signature = buildDraftRenderSignature({ effectiveDraft, roleMap, headingNumberingMode,
    zoneSelection, fixedZoneRevision, enginePrefStr: toExplicitEngine(renderEnginePreference) });
  const latestSignature = useRef(signature);
  latestSignature.current = signature;
  const debounceTimerRef = useRef<number | null>(null);
  const zoneSelectionRef = useRef(zoneSelection);
  zoneSelectionRef.current = zoneSelection;
  const rightPdfPathRef = useRef<string | null>(null);
  rightPdfPathRef.current = rightPdfPath;
  const leftLayoutMapRef = useRef<LayoutMap | null>(null);
  leftLayoutMapRef.current = leftLayoutMap;
  const leftCurrentPageRef = useRef(leftCurrentPage);
  leftCurrentPageRef.current = leftCurrentPage;
  const prevZoneSigRef = useRef<string | null>(null);

  const enginePrefStr = toExplicitEngine(renderEnginePreference);

  const clearDraftDebounce = useCallback(() => {
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
  }, []);

  const dispatchSingleDraftRender = useCallback(
    async (
      targetSession: StudioDraftSessionInfo,
      scope: StudioPreviewScope | null,
      keepUpdatingForBackfill = false
    ): Promise<{ status: "rendered" | "superseded" | "error"; rev: number }> => {
      const nextRev = ++revisionSeqRef.current;
      const hasExistingPdf = Boolean(rightPdfPathRef.current);
      setRightRendering(!hasExistingPdf);
      setRightUpdating(hasExistingPdf);

      let willBackfill = false;
      try {
        const res = await renderStudioDraftPdf({
          sessionId: targetSession.sessionId,
          revision: nextRev,
          effectiveProfile: effectiveDraft,
          roleMap,
          headingNumberingMode,
          zoneSelection,
          previewScope: scope ?? undefined,
          engine: enginePrefStr,
        });

        if (activeSessionIdRef.current !== targetSession.sessionId) {
          return { status: "superseded", rev: nextRev };
        }
        if (
          res.cancelled ||
          res.superseded ||
          res.revision < completedRevisionRef.current
        ) {
          return { status: "superseded", rev: nextRev };
        }
        completedRevisionRef.current = res.revision;
        setRightResult(res);

        if (res.ok && res.pdfPath) {
          if (manual) setLastRefresh(signature);
          rightPdfPathRef.current = res.pdfPath;
          setRightPdfPath(res.pdfPath);
          setRightRenderNonce((n) => n + 1);
          if (typeof res.pages === "number" && res.pages > 0) {
            setRightPages(res.pages);
          }
          if (
            keepUpdatingForBackfill &&
            revisionSeqRef.current === nextRev
          ) {
            willBackfill = true;
          }
          return { status: "rendered", rev: nextRev };
        }
        return { status: "error", rev: nextRev };
      } catch (err) {
        if (activeSessionIdRef.current !== targetSession.sessionId) {
          return { status: "superseded", rev: nextRev };
        }
        if (nextRev >= completedRevisionRef.current) {
          setRightResult({
            sessionId: targetSession.sessionId,
            revision: nextRev,
            docKey: targetSession.draftDocKey,
            ok: false,
            cached: false,
            durationMs: 0,
            scoped: Boolean(scope),
            degradedToApprox: true,
            warnings: [],
            error: String(err),
          });
        }
        return { status: "error", rev: nextRev };
      } finally {
        if (
          activeSessionIdRef.current === targetSession.sessionId &&
          nextRev >= revisionSeqRef.current &&
          !willBackfill
        ) {
          setRightRendering(false);
          setRightUpdating(false);
        }
      }
    },
    [
      effectiveDraft,
      enginePrefStr,
      headingNumberingMode,
      roleMap,
      zoneSelection, manual, signature,
    ]
  );

  const effectiveAnchorMappings = useMemo(() => {
    const mappings = session?.anchorMappings;
    if (!mappings) return undefined;
    if (!zoneSelection) return mappings;
    if (zoneSelection.mode === "styleOnly") {
      return mappings.map((m) => ({ ...m, isPrefixFixed: false }));
    }
    if (zoneSelection.mode === "userTopLevelRange" && structureReport) {
      const prefix = new Set(
        structureReport.children
          .filter((child) => child.childIdx < zoneSelection.startChildIdx)
          .map((child) => child.anchorBlockId)
      );
      return mappings.map((m) => ({
        ...m,
        isPrefixFixed: prefix.has(m.sourceAnchorId),
      }));
    }
    return mappings;
  }, [session?.anchorMappings, structureReport, zoneSelection]);

  const effectiveAnchorMappingsRef = useRef(effectiveAnchorMappings);
  effectiveAnchorMappingsRef.current = effectiveAnchorMappings;

  const dispatchDraftRender = useCallback(
    async (targetSession: StudioDraftSessionInfo) => {
      const priorityScope = manual ? null : buildViewportPriorityScope(
        targetSession.importedDoc,
        effectiveAnchorMappingsRef.current ?? targetSession.anchorMappings,
        leftLayoutMapRef.current,
        leftCurrentPageRef.current,
        16
      );
      if (!priorityScope) {
        await dispatchSingleDraftRender(targetSession, null, false);
        return;
      }
      const first = await dispatchSingleDraftRender(
        targetSession,
        priorityScope,
        true
      );
      if (
        first.status === "rendered" &&
        activeSessionIdRef.current === targetSession.sessionId &&
        revisionSeqRef.current === first.rev
      ) {
        await dispatchSingleDraftRender(targetSession, null, false);
      }
    },
    [dispatchSingleDraftRender, manual]
  );

  const dispatchDraftRenderRef = useRef(dispatchDraftRender);
  dispatchDraftRenderRef.current = dispatchDraftRender;

  useEffect(() => {
    clearDraftDebounce();
    activeSessionIdRef.current = null;
    draftSignatureRef.current = "";
    revisionSeqRef.current = 0;
    completedRevisionRef.current = 0;
    pendingSourceJump.current = null;
    onSourceSnapshot?.(null);
    setActiveSegment(null);
    setExcludedSegmentNotice(null);

    const trimmedPath = sourceFilePath?.trim() ?? "";
    if (!trimmedPath || !isTauriRuntime()) {
      setSession(null);
      setLeftPdfPath(null);
      rightPdfPathRef.current = null;
      setRightPdfPath(null);
      setRightResult(null);
      setOpenError(null);
      setRightRendering(false);
      setRightUpdating(false);
      return;
    }

    let cancelled = false;
    setSession(null);
    setLastRefresh("");
    setLeftEngineResult(null);
    setOpeningSession(true);
    setOpenError(null);
    setLeftPdfPath(null);
    rightPdfPathRef.current = null;
    setRightPdfPath(null);
    setRightResult(null);
    setLeftPages(0);
    setRightPages(0);
    setLeftLayoutMap(null);
    setRightLayoutMap(null);
    setRightRendering(false);
    setRightUpdating(false);

    const run = async () => {
      try {
        const engStatus = await getRenderEngines().catch(() => null);
        if (!cancelled && engStatus) {
          setEnginesStatus(engStatus);
        }

        if (cancelled) return;
        const initialZone = manual ? undefined : zoneSelectionRef.current;
        const opened = await openStudioDraftSession({
          sourceFilePath: trimmedPath,
          baseProfile: baseProfile ?? effectiveDraft,
          roleMap,
          zoneSelection: initialZone,
        });
        if (cancelled) {
          void closeStudioDraftSession(opened.sessionId).catch(() => {});
          return;
        }
        activeSessionIdRef.current = opened.sessionId;
        draftSignatureRef.current = latestSignature.current;
        setSession(opened);
        // Structure inspection and the A render must read the very same bytes.
        onSourceSnapshot?.({
          identity,
          sourceFilePath: opened.sourceFilePath,
          sourceRenderPath: opened.sourceRenderPath,
        });
        setOpeningSession(false);

        setLeftLoading(true);
        const leftPromise = renderDocxPdf({
          docKey: opened.sourceDocKey,
          docxPath: opened.sourceRenderPath,
          fields: "none",
          markup: "final",
          engine: enginePrefStr,
        })
          .then((leftRes) => {
            if (cancelled) return;
            setLeftEngineResult({
              engine: leftRes.engine,
              degradedToApprox: leftRes.degradedToApprox,
            });
            if (leftRes.ok && leftRes.pdfPath) {
              setLeftPdfPath(leftRes.pdfPath);
              if (typeof leftRes.pages === "number" && leftRes.pages > 0) {
                setLeftPages(leftRes.pages);
              }
            }
          })
          .catch(() => {
            if (!cancelled) {
              setLeftEngineResult({ degradedToApprox: true });
            }
          })
          .finally(() => {
            if (!cancelled) setLeftLoading(false);
          });

        if (manual || !zoneSelectionRef.current) await leftPromise;
        else await Promise.all([leftPromise, dispatchDraftRenderRef.current(opened)]);
      } catch (err) {
        if (!cancelled) {
          setOpeningSession(false);
          setOpenError(String(err));
        }
      }
    };

    void run();

    return () => {
      cancelled = true;
      clearDraftDebounce();
      draftSignatureRef.current = "";
      const sid = activeSessionIdRef.current;
      activeSessionIdRef.current = null;
      if (sid) {
        void closeStudioDraftSession(sid).catch(() => {});
      }
    };
    // Open session only when sourceFilePath changes; style and zone edits coalesce below without flashing left PDF.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourceFilePath, identity, manual, onSourceSnapshot]);

  useEffect(() => {
    const zoneSig = JSON.stringify(zoneSelection ?? null);
    if (prevZoneSigRef.current === null) {
      prevZoneSigRef.current = zoneSig;
      return;
    }
    if (prevZoneSigRef.current !== zoneSig) {
      prevZoneSigRef.current = zoneSig;
      if (zoneSelection?.mode !== "styleOnly") {
        setExcludedSegmentNotice(null);
      }
    }
  }, [zoneSelection]);

  // Coalesce-Only debounce when draft style/roleMap/numbering/zoneSelection changes (NEVER calls cancelRender).
  useEffect(() => {
    if (!session || activeSessionIdRef.current !== session.sessionId) return;
    if (!zoneSelection) {
      completedRevisionRef.current = ++revisionSeqRef.current;
      draftSignatureRef.current = "";
      setLastRefresh("");
      setRightPdfPath(null);
      setRightResult(null);
      setRightPages(0);
      setRightRendering(false);
      setRightUpdating(false);
      return;
    }
    if (manual) return;
    if (draftSignatureRef.current === signature) return;
    draftSignatureRef.current = signature;

    clearDraftDebounce();
    if (rightPdfPathRef.current) {
      setRightUpdating(true);
    }
    debounceTimerRef.current = window.setTimeout(() => {
      debounceTimerRef.current = null;
      void dispatchDraftRenderRef.current(session);
    }, DRAFT_EDIT_DEBOUNCE_MS);
    return () => clearDraftDebounce();
  }, [session, signature, manual, clearDraftDebounce]);

  const ole2MissingEngineError = isOle2ConversionError(openError, sourceFilePath)
    ? openError
    : null;

  const engineTierStatus = useMemo(
    () =>
      resolveDualEngineTierStatus({
        enginesStatus,
        activeEngineId: rightResult?.engine ?? leftEngineResult?.engine,
        isTruthGrade: rightResult?.isTruthGrade,
        degradedToApprox:
          rightResult?.degradedToApprox || leftEngineResult?.degradedToApprox,
        ole2MissingEngineError,
      }),
    [
      enginesStatus,
      rightResult,
      leftEngineResult,
      ole2MissingEngineError,
    ]
  );

  // A's targeting authority must never come from a successful render of B.
  const sourceTierStatus = useMemo(() => resolveDualEngineTierStatus({
    enginesStatus,
    activeEngineId: leftEngineResult?.engine,
    degradedToApprox: leftEngineResult?.degradedToApprox,
    ole2MissingEngineError,
  }), [enginesStatus, leftEngineResult, ole2MissingEngineError]);

  const scrollSource = useCallback((id: string) => {
    leftSurfaceRef.current?.scrollToBlock(id, { behavior: "smooth", align: "center" });
  }, []);
  useEffect(() => {
    // A hidden compact viewer has no measurable page boxes until React reveals it.
    if (activeAbSide !== "source" || !pendingSourceJump.current) return;
    const frame = requestAnimationFrame(() => {
      const id = pendingSourceJump.current;
      pendingSourceJump.current = null;
      if (id) scrollSource(id);
    });
    return () => cancelAnimationFrame(frame);
  }, [activeAbSide, scrollSource]);

  const jumpToSourceAnchor = useCallback(
    (anchorId?: string | null) => {
      pendingSourceJump.current = null;
      const id = anchorId?.trim();
      if (!id) return;
      if (manual && (!sourceTierStatus.isTruthGrade || leftLayoutMap?.byBlockId.get(id)?.interpolated !== false)) return;
      if (compactSingleMode && activeAbSide !== "source") {
        pendingSourceJump.current = id;
        setActiveAbSide("source");
      } else {
        scrollSource(id);
      }
    },
    [activeAbSide, compactSingleMode, leftLayoutMap, manual, scrollSource, sourceTierStatus.isTruthGrade]
  );

  const selectSegment = useCallback(
    (segment: StudioActiveSegment, options?: { scroll: boolean }) => {
      const enrichedStartPage =
        segment.startPage ??
        (segment.sourceAnchorId
          ? leftLayoutMap?.byBlockId?.get(segment.sourceAnchorId)?.page
          : undefined);
      const normalized: StudioActiveSegment = {
        ...segment,
        ...(enrichedStartPage !== undefined
          ? { startPage: enrichedStartPage }
          : {}),
      };
      setActiveSegment(normalized);
      if (manual) {
        setExcludedSegmentNotice(normalized.excluded ? formatExcludedSegmentNotice(normalized) : null);
        if (options?.scroll !== false) jumpToSourceAnchor(normalized.sourceAnchorId);
        return;
      }

      const target = resolveSegmentAlignmentTarget({
        segment: normalized,
        anchorMappings: effectiveAnchorMappings,
        leftLayoutMap,
        rightLayoutMap,
        importedDoc: session?.importedDoc,
        fallbackLeftPage: leftCurrentPage,
      });

      if (target.excluded) {
        scrollBothPanesOneShot(
          leftSurfaceRef.current,
          rightSurfaceRef.current,
          target
        );
        setExcludedSegmentNotice(formatExcludedSegmentNotice(normalized));
        return;
      }

      setExcludedSegmentNotice(null);
      scrollBothPanesOneShot(
        leftSurfaceRef.current,
        rightSurfaceRef.current,
        target
      );
    },
    [
      manual,
      jumpToSourceAnchor,
      effectiveAnchorMappings,
      leftCurrentPage,
      leftLayoutMap,
      rightLayoutMap,
      session?.importedDoc,
    ]
  );

  const alignToCurrentSegment = useCallback(() => {
    const target = resolveSegmentAlignmentTarget({
      segment: activeSegment,
      anchorMappings: effectiveAnchorMappings,
      leftLayoutMap,
      rightLayoutMap,
      importedDoc: session?.importedDoc,
      fallbackLeftPage: leftCurrentPage,
    });

    if (target.excluded && activeSegment) {
      scrollBothPanesOneShot(
        leftSurfaceRef.current,
        rightSurfaceRef.current,
        target
      );
      setExcludedSegmentNotice(formatExcludedSegmentNotice(activeSegment));
      return;
    }

    setExcludedSegmentNotice(null);
    scrollBothPanesOneShot(
      leftSurfaceRef.current,
      rightSurfaceRef.current,
      target
    );
  }, [
    activeSegment,
    effectiveAnchorMappings,
    leftCurrentPage,
    leftLayoutMap,
    rightLayoutMap,
    session?.importedDoc,
  ]);

  const handleJumpToDiagnosticAnchor = useCallback(
    (diag: StudioConversionDiagnostic) => {
      if (diag.sourceBookmark) {
        jumpToSourceAnchor(diag.sourceBookmark);
      }
      if (diag.blockId) {
        rightSurfaceRef.current?.scrollToBlock(diag.blockId, {
          behavior: "smooth",
          align: "center",
        });
      }
    },
    [jumpToSourceAnchor]
  );

  const handlePickCompareSource = useCallback(async () => {
    const picked = await pickStudioCompareSourceFile();
    if (picked && onChangeSourceFilePath) {
      onChangeSourceFilePath(picked);
    }
  }, [onChangeSourceFilePath]);

  const handleCloseCompare = useCallback(() => {
    if (onChangeSourceFilePath) {
      onChangeSourceFilePath(null);
    }
  }, [onChangeSourceFilePath]);

  const leftBookmarkIds = useMemo(() => {
    const ids = new Set<string>();
    for (const child of structureReport?.children ?? []) {
      if (child.anchorBlockId) ids.add(child.anchorBlockId);
    }
    for (const m of session?.anchorMappings ?? []) ids.add(m.sourceAnchorId);
    return ids.size > 0 ? Array.from(ids) : undefined;
  }, [session?.anchorMappings, structureReport?.children]);
  const rightBookmarkIds = useMemo(
    () => session?.importedDoc.blocks.map((b) => b.id),
    [session?.importedDoc.blocks]
  );

  return {
    active: Boolean(sourceFilePath?.trim()),
    sourceFilePath,
    session,
    manual, unassigned: !zoneSelection,
    stale: manual && signature !== lastRefresh,
    refresh: () => {
      if (!session || !zoneSelection || rightRendering || rightUpdating) return;
      void dispatchDraftRender(session);
    },
    openingSession,
    openError,
    engineTierStatus,
    sourceTierStatus,
    leftPdfPath,
    leftPages,
    setLeftPages,
    leftCurrentPage,
    setLeftCurrentPage,
    leftLoading,
    leftLayoutMap,
    setLeftLayoutMap,
    leftBookmarkIds,
    rightPdfPath,
    rightResult,
    rightPages,
    setRightPages,
    rightCurrentPage,
    setRightCurrentPage,
    rightRendering,
    rightUpdating,
    rightLayoutMap,
    setRightLayoutMap,
    rightBookmarkIds,
    rightRenderNonce,
    activeSegment,
    excludedSegmentNotice,
    selectSegment,
    alignToCurrentSegment,
    isCompactViewport,
    compactSingleMode,
    activeAbSide,
    setActiveAbSide,
    leftSurfaceRef,
    rightSurfaceRef,
    jumpToSourceAnchor,
    handleJumpToDiagnosticAnchor,
    handlePickCompareSource,
    handleCloseCompare,
  };
}
