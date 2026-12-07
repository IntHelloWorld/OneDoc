import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  buildScopedPreviewCandidates,
  COMPACT_SINGLE_PANE_WIDTH_PX,
  computeCounterpartScrollTarget,
  computePrefixLockedPages,
  describeDualCompareSyncState,
  resolveDualEngineTierStatus,
  shouldAutoDowngradeSlowDoc,
  type DualBodySyncMode,
  type DualPagePairOffset,
  type DualSyncTarget,
  type SlowDocDowngradeDecision,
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
  RenderStudioDraftPdfResult,
  StudioConversionDiagnostic,
  StudioDraftSessionInfo,
  StudioPreviewScope,
  StudioZoneSelection,
} from "../../types/studioCompare";
import type { PdfJsSurfaceHandle, PdfZoomMode } from "../pdf/PdfJsSurface";

const DRAFT_EDIT_DEBOUNCE_MS = 800;

export type CompactAbSide = "source" | "draft";

export interface UseStudioDualCompareParams {
  sourceFilePath: string | null;
  onChangeSourceFilePath?: (path: string | null) => void;
  effectiveDraft: StyleProfile;
  roleMap?: DotxRoleMap;
  headingNumberingMode?: string;
  renderEnginePreference: RenderEnginePreference;
  windowWidth: number;
  zoneSelection?: StudioZoneSelection;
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
}): string {
  return JSON.stringify({
    effectiveDraft: params.effectiveDraft,
    roleMap: params.roleMap,
    headingNumberingMode: params.headingNumberingMode,
    enginePrefStr: params.enginePrefStr,
  });
}

export function useStudioDualCompare({
  sourceFilePath,
  onChangeSourceFilePath,
  effectiveDraft,
  roleMap,
  headingNumberingMode,
  renderEnginePreference,
  windowWidth,
  zoneSelection,
}: UseStudioDualCompareParams) {
  const [session, setSession] = useState<StudioDraftSessionInfo | null>(null);
  const [openingSession, setOpeningSession] = useState(false);
  const [openError, setOpenError] = useState<string | null>(null);
  const [enginesStatus, setEnginesStatus] = useState<RenderEnginesStatus | null>(
    null
  );

  // Left source pane state (untouched ExternalDocx path + RenderCache)
  const [leftPdfPath, setLeftPdfPath] = useState<string | null>(null);
  const [leftPages, setLeftPages] = useState(0);
  const [leftCurrentPage, setLeftCurrentPage] = useState(1);
  const [leftLoading, setLeftLoading] = useState(false);
  const [leftLayoutMap, setLeftLayoutMap] = useState<LayoutMap | null>(null);
  const [leftEngineResult, setLeftEngineResult] = useState<{
    engine?: string;
    degradedToApprox?: boolean;
  } | null>(null);

  // Right draft pane state (Coalesce-Only PrebuiltDocxBytes + monotonic revision)
  const [rightPdfPath, setRightPdfPath] = useState<string | null>(null);
  const [rightResult, setRightResult] =
    useState<RenderStudioDraftPdfResult | null>(null);
  const [rightPages, setRightPages] = useState(0);
  const [rightCurrentPage, setRightCurrentPage] = useState(1);
  const [rightRendering, setRightRendering] = useState(false);
  const [rightUpdating, setRightUpdating] = useState(false);
  const [rightLayoutMap, setRightLayoutMap] = useState<LayoutMap | null>(null);
  const [rightRenderNonce, setRightRenderNonce] = useState(0);

  // Slow-doc auto-downgrade & optional scoped preview
  const [slowDocDecision, setSlowDocDecision] =
    useState<SlowDocDowngradeDecision | null>(null);
  const [manualOnlyMode, setManualOnlyMode] = useState(false);
  const [activeScope, setActiveScope] = useState<StudioPreviewScope | null>(
    null
  );

  // Equal/unequal scroll sync controls
  const [bodySyncMode, setBodySyncMode] =
    useState<DualBodySyncMode>("unbound");
  const [manualPair, setManualPair] = useState<DualPagePairOffset>({
    leftPage: 1,
    rightPage: 1,
  });
  const [lastSyncTarget, setLastSyncTarget] = useState<DualSyncTarget | null>(
    null
  );

  // Responsive 1280px A/B layout mode
  const isCompactViewport = windowWidth <= COMPACT_SINGLE_PANE_WIDTH_PX;
  const [compactSingleMode, setCompactSingleMode] = useState(
    () => windowWidth <= COMPACT_SINGLE_PANE_WIDTH_PX
  );
  const [activeAbSide, setActiveAbSide] = useState<CompactAbSide>("draft");
  const [scaleMode, setScaleMode] = useState<PdfZoomMode>("page-width");
  const [fitWidthNonce, setFitWidthNonce] = useState(0);

  useEffect(() => {
    setCompactSingleMode(isCompactViewport);
  }, [isCompactViewport]);

  const leftSurfaceRef = useRef<PdfJsSurfaceHandle | null>(null);
  const rightSurfaceRef = useRef<PdfJsSurfaceHandle | null>(null);
  const suppressingScrollSideRef = useRef<"left" | "right" | null>(null);
  const activeSessionIdRef = useRef<string | null>(null);
  const revisionSeqRef = useRef(0);
  const completedRevisionRef = useRef(0);
  const draftSignatureRef = useRef("");
  const debounceTimerRef = useRef<number | null>(null);

  const enginePrefStr = toExplicitEngine(renderEnginePreference);

  const clearDraftDebounce = useCallback(() => {
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
  }, []);

  const dispatchDraftRender = useCallback(
    async (
      targetSession: StudioDraftSessionInfo,
      opts?: { scope?: StudioPreviewScope | null }
    ) => {
      const nextRev = ++revisionSeqRef.current;
      const scope = opts?.scope !== undefined ? opts.scope : activeScope;
      const hasExistingPdf = Boolean(rightPdfPath);
      setRightRendering(!hasExistingPdf);
      setRightUpdating(hasExistingPdf);

      try {
        const res = await renderStudioDraftPdf({
          sessionId: targetSession.sessionId,
          revision: nextRev,
          effectiveProfile: effectiveDraft,
          roleMap,
          headingNumberingMode,
          doc: targetSession.importedDoc,
          zoneSelection,
          previewScope: scope ?? undefined,
          engine: enginePrefStr,
        });

        if (activeSessionIdRef.current !== targetSession.sessionId) {
          return;
        }
        if (
          res.cancelled ||
          res.superseded ||
          res.revision < completedRevisionRef.current
        ) {
          return;
        }
        completedRevisionRef.current = res.revision;
        setRightResult(res);

        if (res.ok && res.pdfPath) {
          setRightPdfPath(res.pdfPath);
          setRightRenderNonce((n) => n + 1);
          if (typeof res.pages === "number" && res.pages > 0 && !res.scoped) {
            setRightPages(res.pages);
          }
          if (!res.scoped) {
            const decision = shouldAutoDowngradeSlowDoc({
              cached: res.cached,
              durationMs: res.durationMs,
              pages: res.pages,
            });
            if (decision.shouldDowngrade) {
              setSlowDocDecision(decision);
              setManualOnlyMode(true);
            }
          }
        }
      } catch (err) {
        if (activeSessionIdRef.current !== targetSession.sessionId) {
          return;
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
      } finally {
        if (
          activeSessionIdRef.current === targetSession.sessionId &&
          nextRev >= revisionSeqRef.current
        ) {
          setRightRendering(false);
          setRightUpdating(false);
        }
      }
    },
    [
      activeScope,
      effectiveDraft,
      enginePrefStr,
      headingNumberingMode,
      rightPdfPath,
      roleMap,
      zoneSelection,
    ]
  );

  const dispatchDraftRenderRef = useRef(dispatchDraftRender);
  dispatchDraftRenderRef.current = dispatchDraftRender;

  // Manage session open / left source render / teardown cleanly without leaking temp dirs.
  useEffect(() => {
    clearDraftDebounce();
    activeSessionIdRef.current = null;
    draftSignatureRef.current = "";
    revisionSeqRef.current = 0;
    completedRevisionRef.current = 0;

    const trimmedPath = sourceFilePath?.trim() ?? "";
    if (!trimmedPath || !isTauriRuntime()) {
      setSession(null);
      setLeftPdfPath(null);
      setRightPdfPath(null);
      setRightResult(null);
      setOpenError(null);
      setLastSyncTarget(null);
      setRightRendering(false);
      setRightUpdating(false);
      return;
    }

    let cancelled = false;
    setOpeningSession(true);
    setOpenError(null);
    setLeftPdfPath(null);
    setRightPdfPath(null);
    setRightResult(null);
    setLeftPages(0);
    setRightPages(0);
    setLeftLayoutMap(null);
    setRightLayoutMap(null);
    setSlowDocDecision(null);
    setManualOnlyMode(false);
    setActiveScope(null);
    setLastSyncTarget(null);
    setRightRendering(false);
    setRightUpdating(false);

    const run = async () => {
      try {
        const engStatus = await getRenderEngines().catch(() => null);
        if (!cancelled && engStatus) {
          setEnginesStatus(engStatus);
        }

        const opened = await openStudioDraftSession({
          sourceFilePath: trimmedPath,
          baseProfile: effectiveDraft,
          zoneSelection,
        });
        if (cancelled) {
          void closeStudioDraftSession(opened.sessionId).catch(() => {});
          return;
        }
        activeSessionIdRef.current = opened.sessionId;
        draftSignatureRef.current = buildDraftRenderSignature({
          effectiveDraft,
          roleMap,
          headingNumberingMode,
          enginePrefStr,
        });
        setSession(opened);
        setOpeningSession(false);

        // Render left source truth (ExternalDocx, fields = "none") & initial right draft truth in parallel.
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

        const rightPromise = dispatchDraftRenderRef.current(opened, {
          scope: null,
        });
        await Promise.all([leftPromise, rightPromise]);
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
    // Open session only when sourceFilePath or zoneSelection changes; style edits coalesce below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourceFilePath, zoneSelection]);

  // 800ms Coalesce-Only debounce when draft style/roleMap/numbering changes (NEVER calls cancelRender).
  useEffect(() => {
    if (!session || manualOnlyMode) return;
    const sig = buildDraftRenderSignature({
      effectiveDraft,
      roleMap,
      headingNumberingMode,
      enginePrefStr,
    });
    if (!draftSignatureRef.current) {
      draftSignatureRef.current = sig;
      return;
    }
    if (draftSignatureRef.current === sig) return;
    draftSignatureRef.current = sig;

    clearDraftDebounce();
    debounceTimerRef.current = window.setTimeout(() => {
      debounceTimerRef.current = null;
      void dispatchDraftRenderRef.current(session);
    }, DRAFT_EDIT_DEBOUNCE_MS);
    return () => clearDraftDebounce();
  }, [
    session,
    manualOnlyMode,
    effectiveDraft,
    roleMap,
    headingNumberingMode,
    enginePrefStr,
    clearDraftDebounce,
  ]);

  const prefixLockedPages = useMemo(
    () =>
      computePrefixLockedPages(
        session?.slotMeta,
        session?.anchorMappings,
        leftLayoutMap
      ),
    [session?.slotMeta, session?.anchorMappings, leftLayoutMap]
  );

  const isScopedPreview = Boolean(activeScope || rightResult?.scoped);
  const syncDescriptor = useMemo(
    () =>
      describeDualCompareSyncState({
        leftPages,
        rightPages,
        scopedPreview: isScopedPreview,
        prefixLockedPages,
        bodySyncMode,
      }),
    [leftPages, rightPages, isScopedPreview, prefixLockedPages, bodySyncMode]
  );

  const scopedCandidates = useMemo(
    () => buildScopedPreviewCandidates(session?.importedDoc ?? null),
    [session?.importedDoc]
  );

  useEffect(() => {
    if (syncDescriptor.kind !== "unequal_delta" || bodySyncMode === "unbound") {
      setLastSyncTarget(null);
    }
  }, [syncDescriptor.kind, bodySyncMode]);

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

  const handlePaneScroll = useCallback(
    (side: "left" | "right") => {
      if (suppressingScrollSideRef.current === side) {
        suppressingScrollSideRef.current = null;
        return;
      }
      const sourceHandle =
        side === "left" ? leftSurfaceRef.current : rightSurfaceRef.current;
      const targetHandle =
        side === "left" ? rightSurfaceRef.current : leftSurfaceRef.current;
      const sourcePos = sourceHandle?.getViewportPagePosition();
      if (!sourcePos) return;

      const target = computeCounterpartScrollTarget({
        sourceSide: side,
        sourcePos,
        leftPages,
        rightPages,
        scopedPreview: isScopedPreview,
        prefixLockedPages,
        bodySyncMode,
        manualPair,
        anchorMappings: session?.anchorMappings,
        leftLayoutMap,
        rightLayoutMap,
      });
      setLastSyncTarget(target);
      if (!target || !targetHandle) return;

      suppressingScrollSideRef.current = side === "left" ? "right" : "left";
      targetHandle.scrollToPageRatio(target.page, target.yRatio);
      window.requestAnimationFrame(() => {
        if (
          suppressingScrollSideRef.current ===
          (side === "left" ? "right" : "left")
        ) {
          suppressingScrollSideRef.current = null;
        }
      });
    },
    [
      bodySyncMode,
      isScopedPreview,
      leftLayoutMap,
      leftPages,
      manualPair,
      prefixLockedPages,
      rightLayoutMap,
      rightPages,
      session?.anchorMappings,
    ]
  );

  const handleJumpToDiagnosticAnchor = useCallback(
    (diag: StudioConversionDiagnostic) => {
      if (diag.sourceBookmark) {
        leftSurfaceRef.current?.scrollToBlock(diag.sourceBookmark, {
          behavior: "smooth",
          align: "center",
        });
      }
      if (diag.blockId) {
        rightSurfaceRef.current?.scrollToBlock(diag.blockId, {
          behavior: "smooth",
          align: "center",
        });
      }
    },
    []
  );

  const refreshFullTruth = useCallback(() => {
    if (!session) return;
    clearDraftDebounce();
    draftSignatureRef.current = buildDraftRenderSignature({
      effectiveDraft,
      roleMap,
      headingNumberingMode,
      enginePrefStr,
    });
    setActiveScope(null);
    setLastSyncTarget(null);
    void dispatchDraftRenderRef.current(session, { scope: null });
  }, [
    clearDraftDebounce,
    effectiveDraft,
    enginePrefStr,
    headingNumberingMode,
    roleMap,
    session,
  ]);

  const selectScopedPreview = useCallback(
    (scope: StudioPreviewScope | null) => {
      clearDraftDebounce();
      draftSignatureRef.current = buildDraftRenderSignature({
        effectiveDraft,
        roleMap,
        headingNumberingMode,
        enginePrefStr,
      });
      setActiveScope(scope);
      setLastSyncTarget(null);
      if (!session) return;
      void dispatchDraftRenderRef.current(session, { scope });
    },
    [
      clearDraftDebounce,
      effectiveDraft,
      enginePrefStr,
      headingNumberingMode,
      roleMap,
      session,
    ]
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

  const leftBookmarkIds = useMemo(
    () => session?.anchorMappings.map((m) => m.sourceAnchorId),
    [session?.anchorMappings]
  );
  const rightBookmarkIds = useMemo(
    () => session?.importedDoc.blocks.map((b) => b.id),
    [session?.importedDoc.blocks]
  );

  return {
    active: Boolean(sourceFilePath?.trim()),
    session,
    openingSession,
    openError,
    engineTierStatus,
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
    slowDocDecision,
    manualOnlyMode,
    setManualOnlyMode,
    activeScope,
    scopedCandidates,
    isScopedPreview,
    refreshFullTruth,
    selectScopedPreview,
    syncDescriptor,
    prefixLockedPages,
    bodySyncMode,
    setBodySyncMode,
    manualPair,
    setManualPair,
    lastSyncTarget,
    isCompactViewport,
    compactSingleMode,
    setCompactSingleMode,
    activeAbSide,
    setActiveAbSide,
    scaleMode,
    setScaleMode,
    fitWidthNonce,
    triggerFitWidth: () => setFitWidthNonce((n) => n + 1),
    leftSurfaceRef,
    rightSurfaceRef,
    handlePaneScroll,
    handleJumpToDiagnosticAnchor,
    handlePickCompareSource,
    handleCloseCompare,
  };
}
