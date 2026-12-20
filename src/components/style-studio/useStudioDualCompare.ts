import { nextPreviewRequest } from "./studioPreviewRender";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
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
  DocDocument,
} from "../../types/document";
import type { DotxRoleMap, StyleProfile } from "../../types/style";
import type {
  DocxBodyStructureReport,
  RenderStudioDraftPdfResult,
  StudioConversionDiagnostic,
  StudioDraftSessionInfo, StudioLibrarySessionInfo,
  StudioZoneSelection,
} from "../../types/studioCompare";
import type { PdfJsSurfaceHandle, PdfSurfaceLoadState } from "../pdf/PdfJsSurface";

import { useStudioPdfFrame } from "./useStudioPdfFrame";
import type { StudioPreviewVariant } from "./studioPreviewDoc";
import {
  previewError,
  requirePreviewEngine,
  requirePreviewPdf,
} from "./studioPreviewRender";

export type CompactAbSide = "source" | "draft";

export interface StudioSourceSnapshot {
  sessionId: string;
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
  librarySession?: StudioLibrarySessionInfo;
  previewDoc: DocDocument;
  variant: StudioPreviewVariant;
  renderBlocked: boolean;
  refreshSequence?: number;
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

interface DisplayedDraft {
  result: RenderStudioDraftPdfResult;
  doc: DocDocument;
  variant: StudioPreviewVariant;
  signature: string;
  engine: RenderEngineKind;
}

interface SourceRender {
  preference: RenderEnginePreference;
  ready: Promise<RenderEngineKind | null>;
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
  fixedZoneRevision = 0, librarySession,
  previewDoc,
  variant,
  renderBlocked,
  refreshSequence = 0,
}: UseStudioDualCompareParams) {
  const [session, setSession] = useState<StudioDraftSessionInfo | null>(null);
  const [openingSession, setOpeningSession] = useState(false);
  const [openError, setOpenError] = useState<string | null>(null);
  const [openNonce, setOpenNonce] = useState(0);
  const [sourceRenderError, setSourceError] = useState<string | null>(null);
  const left = useStudioPdfFrame<{ pdfPath: string; engine: RenderEngineKind }>();
  const sourceError = sourceRenderError ?? left.error;
  const sourceRenderer = left.visible?.engine ?? null;
  const leftCurrentPage = left.currentPage;
  const [renderingSource, setLeftLoading] = useState(false);
  const [leftLayoutMap, setLeftLayoutMap] = useState<LayoutMap | null>(null);

  const right = useStudioPdfFrame<DisplayedDraft>();
  const displayed = right.visible;
  const [renderingDraft, setRefreshing] = useState(false);
  const [draftRenderError, setError] = useState<string | null>(null);
  const error = draftRenderError ?? right.error;
  const refreshing = renderingDraft || right.loading || right.updating;
  const rightResult = displayed?.result ?? null;
  const renderer = displayed?.engine ?? null;
  const rightPdfPath = right.candidate?.result.pdfPath ?? null;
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
  const activeSession = useRef<StudioDraftSessionInfo | null>(null);
  const sourceRender = useRef<SourceRender | null>(null);
  const revisionSeq = useRef(0);
  const openingRefresh = useRef<((opened: StudioDraftSessionInfo) => void) | null>(null);
  const unassigned = !zoneSelection && !librarySession;
  const signature = useMemo(() => JSON.stringify({
    effectiveDraft,
    previewDoc,
    roleMap,
    headingNumberingMode,
    renderEnginePreference,
    zoneSelection,
    fixedZoneRevision, libraryId: librarySession?.sessionId,
    variant,
  }), [
    effectiveDraft, previewDoc, roleMap, headingNumberingMode, renderEnginePreference,
    zoneSelection, fixedZoneRevision, variant, librarySession?.sessionId,
  ]);

  // A can be shared by multiple explicit B requests. Always wait for its
  // actual renderer, including when discovery or the preference says auto.
  function ensureSource(opened: StudioDraftSessionInfo): Promise<RenderEngineKind | null> {
    const existing = sourceRender.current;
    if (existing?.preference === renderEnginePreference) return existing.ready;

    const current = () => sourceRender.current?.ready === ready && activeSession.current === opened;
    setLeftLoading(true);
    setSourceError(null);
    const ready: Promise<RenderEngineKind | null> = (async () => {
      const status = await getRenderEngines();
      if (!current()) return null;
      requirePreviewEngine(status, renderEnginePreference);
      const res = await renderDocxPdf({
        docKey: opened.sourceDocKey,
        docxPath: opened.sourceRenderPath,
        fields: "none",
        markup: "final",
        engine: toExplicitEngine(renderEnginePreference),
      });
      if (!current()) return null;
      const { engine, pdfPath, pages } = requirePreviewPdf(res, renderEnginePreference);
      left.stage({ pdfPath, engine }, pages);
      setLeftLayoutMap(null);
      setLeftLoading(false);
      return engine;
    })().catch((err: unknown) => {
      if (current()) {
        sourceRender.current = null;
        setSourceError(previewError(err));
        setLeftLoading(false);
      }
      return null;
    });
    sourceRender.current = { preference: renderEnginePreference, ready };
    return ready;
  }

  // Capture the inputs from the action's render. Edits while waiting must
  // neither change this request nor mark its eventual result up to date.
  async function dispatch(opened: StudioDraftSessionInfo, requestDraft: boolean) {
    if (activeSession.current !== opened) return;
    const ready = ensureSource(opened);
    if (!requestDraft || unassigned || renderBlocked) return;
    const revision = ++revisionSeq.current;
    const current = () => activeSession.current === opened && revision === revisionSeq.current;
    setRefreshing(true);
    setError(null);
    try {
      const engine = await ready;
      if (!engine || !current()) return;
      const sessionId = librarySession?.sessionId ?? opened.sessionId;
      const renderRevision = librarySession ? nextPreviewRequest() : revision;
      const result = await renderStudioDraftPdf({
        sessionId, revision: renderRevision, expectedFieldRevision: fixedZoneRevision,
        doc: previewDoc,
        effectiveProfile: effectiveDraft,
        roleMap,
        headingNumberingMode,
        zoneSelection,
        engine,
      });
      if (!current()) return;
      if (result.sessionId !== sessionId || result.revision !== renderRevision || result.fieldRevision !== fixedZoneRevision) {
        throw new Error("预览会话或版本已失效，请重新更新预览");
      }
      const { pages } = requirePreviewPdf(result, engine);
      right.stage({ result, signature, variant, doc: previewDoc, engine }, pages);
      setRightLayoutMap(null);
      setRightRenderNonce((n) => n + 1);
    } catch (err) {
      if (current()) setError(previewError(err));
    } finally {
      if (current()) setRefreshing(false);
    }
  }

  function refresh() {
    if (session) {
      void dispatch(session, true);
    } else if (openingSession) {
      openingRefresh.current = (opened) => void dispatch(opened, true);
    } else if (sourceFilePath?.trim()) {
      setOpenNonce((n) => n + 1);
    }
  }

  useLayoutEffect(() => {
    let cancelled = false;
    revisionSeq.current = 0;
    pendingSourceJump.current = null;
    openingRefresh.current = null;
    onSourceSnapshot?.(null);
    setSession(null);
    setActiveSegment(null);
    setExcludedSegmentNotice(null);
    right.stage(null);
    left.stage(null);
    setLeftLoading(false);
    setRefreshing(false);
    setLeftLayoutMap(null);
    setRightLayoutMap(null);
    setError(null);
    setSourceError(null);
    setOpenError(null);

    const trimmedPath = sourceFilePath?.trim();
    if (!trimmedPath || !isTauriRuntime()) {
      setOpeningSession(false);
      return;
    }
    setOpeningSession(true);
    void openStudioDraftSession({
      sourceFilePath: trimmedPath,
      baseProfile: baseProfile ?? effectiveDraft,
      roleMap,
      zoneSelection: manual ? undefined : zoneSelection,
    }).then((opened) => {
      if (cancelled) {
        void closeStudioDraftSession(opened.sessionId).catch(console.error);
        return;
      }
      activeSession.current = opened;
      setSession(opened);
      // Structure inspection and the A render must read the very same bytes.
      onSourceSnapshot?.({
        identity,
        sourceFilePath: opened.sourceFilePath,
        sourceRenderPath: opened.sourceRenderPath, sessionId: opened.sessionId,
      });
      setOpeningSession(false);
      if (openingRefresh.current) openingRefresh.current(opened);
      else void dispatch(opened, !manual);
      openingRefresh.current = null;
    }).catch((err: unknown) => {
      if (cancelled) return;
      setOpeningSession(false);
      setOpenError(previewError(err));
    });

    return () => {
      cancelled = true;
      const opened = activeSession.current;
      activeSession.current = null;
      sourceRender.current = null;
      if (opened) void closeStudioDraftSession(opened.sessionId).catch(console.error);
    };
    // A new source owns a new session. Draft edits only change the signature.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourceFilePath, identity, manual, onSourceSnapshot, openNonce]);

  useLayoutEffect(() => {
    if (!unassigned && !renderBlocked) return;
    openingRefresh.current = (opened) => void dispatch(opened, false);
    ++revisionSeq.current;
    setRefreshing(false);
    setError(null);
    if (unassigned) {
      right.stage(null);
      setRightLayoutMap(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [unassigned, renderBlocked]);

  const previousRefresh = useRef(refreshSequence);
  useEffect(() => {
    if (previousRefresh.current === refreshSequence) return;
    previousRefresh.current = refreshSequence;
    refresh();
    // View selection requests one render with the newly committed props.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshSequence]);

  const effectiveAnchorMappings = useMemo(() => {
    const ids = new Set(displayed?.doc.blocks.map((block) => block.id));
    const mappings = session?.anchorMappings.filter((mapping) => ids.has(mapping.draftBlockId));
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
  }, [session?.anchorMappings, displayed?.doc, structureReport, zoneSelection]);

  const ole2MissingEngineError = isOle2ConversionError(openError, sourceFilePath)
    ? openError
    : null;

  const engineTierStatus = resolveDualEngineTierStatus(
    unassigned ? sourceRenderer : renderer,
    ole2MissingEngineError
  );
  const sourceTierStatus = resolveDualEngineTierStatus(sourceRenderer, ole2MissingEngineError);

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
        importedDoc: displayed?.doc,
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
      displayed?.doc,
    ]
  );

  const alignToCurrentSegment = useCallback(() => {
    const target = resolveSegmentAlignmentTarget({
      segment: activeSegment,
      anchorMappings: effectiveAnchorMappings,
      leftLayoutMap,
      rightLayoutMap,
      importedDoc: displayed?.doc,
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
    displayed?.doc,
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
    () => right.candidate?.doc.blocks.map((b) => b.id),
    [right.candidate?.doc.blocks]
  );

  const handleLeftLoadStateChange = (state: PdfSurfaceLoadState) => {
    if (left.onLoad(state)) sourceRender.current = null;
  };

  return {
    active: Boolean(sourceFilePath?.trim()),
    sourceFilePath,
    session,
    manual,
    unassigned,
    unassignedNotice: unassigned ? "尚未划分正文范围" : null,
    stale: !unassigned && Boolean(
      error || sourceError || renderBlocked || signature !== displayed?.signature
    ),
    refresh,
    refreshing,
    error,
    sourceError,
    sourceRenderer,
    sourceFieldRevision: librarySession ? 0 : fixedZoneRevision,
    renderer,
    displayedVariant: displayed?.variant ?? null,
    openingSession,
    openError,
    engineTierStatus,
    sourceTierStatus,
    leftPdfPath: left.candidate?.pdfPath ?? null,
    leftPages: left.pages,
    setLeftPages: left.onPages,
    leftCurrentPage,
    setLeftCurrentPage: left.setCurrentPage,
    leftLoading: renderingSource || left.loading || left.updating,
    handleLeftLoadStateChange,
    leftLayoutMap,
    setLeftLayoutMap,
    leftBookmarkIds,
    rightPdfPath,
    rightResult,
    rightPages: right.pages,
    setRightPages: right.onPages,
    rightCurrentPage: right.currentPage,
    setRightCurrentPage: right.setCurrentPage,
    handleRightLoadStateChange: right.onLoad,
    rightRendering: refreshing && !rightPdfPath,
    rightUpdating: refreshing && Boolean(rightPdfPath),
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
