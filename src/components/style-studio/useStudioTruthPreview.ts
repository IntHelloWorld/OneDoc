import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { renderAsync } from "docx-preview";
import { odPreviewController } from "../../lib/odPreviewController";
import { paginateDocxContainer, waitForDocxResources } from "../../lib/paginator";
import {
  MAX_PDF_ZOOM,
  MIN_PDF_ZOOM,
  PDF_ZOOM_STEP,
  clampPdfZoom,
  formatRenderStageLabel,
} from "../../lib/renderDisplay";
import {
  cancelRender,
  getRenderEngines,
  isTauriRuntime,
  renderDocxPdf, renderStudioDraftPdf,
  subscribeRenderProgress,
} from "../../lib/tauri";
import { useAppStore } from "../../store/useAppStore";
import type {
  DocDocument,
  RenderEngineKind,
  RenderEnginePreference,
  RenderEnginesStatus,
} from "../../types/document";
import type { StudioLibrarySessionInfo } from "../../types/studioCompare";
import { nextPreviewRequest } from "./studioPreviewRender";
import type { DotxRoleMap, StyleProfile } from "../../types/style";
import type { PdfJsSurfaceHandle, PdfZoomMode } from "../pdf/PdfJsSurface";

import { useStudioPdfFrame } from "./useStudioPdfFrame";
import type { StudioPreviewVariant } from "./studioPreviewDoc";
import {
  previewError,
  requirePreviewEngine,
  requirePreviewPdf,
} from "./studioPreviewRender";

export type StudioPreviewEngineTier =
  | "unavailable"
  | "word_truth"
  | "libreoffice_approx"
  | "html_approx";

export const LIBREOFFICE_APPROX_BANNER =
  "非 Word 近似预览（LibreOffice）：复杂版式与原生固定区可能与 Microsoft Word 存在细微差异";
export const HTML_APPROX_BANNER =
  "HTML 近似预览（未启用本机 Word/WPS/LibreOffice 引擎）：仅供参考，最终排版以 Word 导出为准";

const STUDIO_DOC_KEY = "studio-preview";

const MIN_APPROX_ZOOM = 0.5;
const MAX_APPROX_ZOOM = 1.5;

export interface TruthPreviewArtifact {
  identity: string;
  cacheKey: string;
  pdfPath: string;
  engine?: RenderEngineKind;
  engineVersion?: string;
  cached: boolean;
  durationMs: number;
}

export interface UseStudioTruthPreviewParams {
  previewDoc: DocDocument;
  effectiveDraft: StyleProfile;
  librarySession?: StudioLibrarySessionInfo;
  fieldRevision?: number;
  roleMap?: DotxRoleMap;
  nativeTemplateId?: string;
  nativeShellHash?: string;
  nativeTemplateRevision?: string;
  odPath?: string | null;
  workspacePath?: string | null;
  headingNumberingMode?: string;
  targetCacheKey: string;
  docIdentityKey: string;
  suspended?: boolean;
  docKey?: string;
  initialAnchorBlockId?: string | null;
  variant?: StudioPreviewVariant;
  sampleBadge?: string | null;
  renderBlocked?: boolean;
  refreshSequence?: number;
}

interface DisplayedPreview {
  sampleBadge: string | null;
  key: string;
  variant: StudioPreviewVariant;
  blockIds: string[];
}

interface ApproxRequest {
  gen: number;
  displayed: DisplayedPreview;
  input: Parameters<typeof odPreviewController.getOrCompile>[0];
}

function clampApproxZoom(value: number): number {
  return Math.max(
    MIN_APPROX_ZOOM,
    Math.min(MAX_APPROX_ZOOM, Math.round(value * 100) / 100)
  );
}

/**
 * Drives single-column truth PDF rendering (`renderDocxPdf` + `PdfJsSurface`)
 * inside Template Studio with 3-tier degradation (`word_truth` -> `libreoffice_approx`
 * -> `html_approx` via `odPreviewController` + `docx-preview` + `paginator`).
 */
export function useStudioTruthPreview({
  previewDoc,
  librarySession, fieldRevision = 0, roleMap,
  effectiveDraft,
  nativeTemplateId,
  nativeShellHash,
  nativeTemplateRevision,
  odPath,
  workspacePath,
  headingNumberingMode,
  targetCacheKey,
  docIdentityKey,
  suspended = false,
  docKey = STUDIO_DOC_KEY,
  initialAnchorBlockId = null,
  variant = "compact",
  sampleBadge = null,
  renderBlocked = false,
  refreshSequence = 0,
}: UseStudioTruthPreviewParams) {
  const renderEnginePreference = useAppStore((s) => s.renderEnginePreference);
  const setRenderEnginePreference = useAppStore(
    (s) => s.setRenderEnginePreference
  );

  const truthCacheKey = JSON.stringify([
    librarySession?.sessionId, fieldRevision, targetCacheKey, variant, nativeTemplateId, nativeShellHash, nativeTemplateRevision, headingNumberingMode,
    odPath, workspacePath, renderEnginePreference,
  ]);
  const renderGenRef = useRef(0);
  const activeRequestIdRef = useRef<number | null>(null);
  const pdfSurfaceRef = useRef<PdfJsSurfaceHandle | null>(null);
  const initialScrollDoneRef = useRef(false);
  const [approxDisplayed, setApproxDisplayed] = useState<DisplayedPreview | null>(null);
  const [approxRequest, setApproxRequest] = useState<ApproxRequest | null>(null);

  const approxScrollRef = useRef<HTMLDivElement | null>(null);
  const approxHostRef = useRef<HTMLDivElement | null>(null);
  const approxStagingRef = useRef<HTMLDivElement | null>(null);

  const [enginesStatus, setEnginesStatus] =
    useState<RenderEnginesStatus | null>(null);
  const [renderMode, setRenderMode] = useState<"truth" | "approx">(() =>
    isTauriRuntime() ? "truth" : "approx"
  );

  const frame = useStudioPdfFrame<{ pdf: TruthPreviewArtifact; snapshot: DisplayedPreview }>();
  const { stage, pages: truthPagesCount, currentPage: truthCurrentPage } = frame;
  const truthPdf = frame.visible?.pdf ?? null;
  const displayed = renderMode === "truth" ? frame.visible?.snapshot : approxDisplayed;

  const [truthLoading, setTruthLoading] = useState(false);
  const [truthUpdating, setTruthUpdating] = useState(false);
  const [truthError, setTruthError] = useState<string | null>(null);
  const [stageLabel, setStageLabel] = useState<string | null>(null);
  const [degradedReason, setDegradedReason] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [pdfVisualNonce, setPdfVisualNonce] = useState(0);

  const [truthScaleMode, setTruthScaleMode] = useState<PdfZoomMode>("page-width");
  const [measuredPdfScale, setMeasuredPdfScale] = useState(1);
  const [fitWidthNonce, setFitWidthNonce] = useState(0);

  const [approxLoading, setApproxLoading] = useState(false);
  const [approxError, setApproxError] = useState<string | null>(null);
  const [approxPagesCount, setApproxPagesCount] = useState(0);
  const [approxZoom, setApproxZoom] = useState(0.9);
  const [approxNaturalSize, setApproxNaturalSize] = useState({
    width: 0,
    height: 0,
  });

  useEffect(() => {
    if (!isTauriRuntime() || suspended) return;
    let active = true;
    let unlisten: (() => void) | undefined;
    void subscribeRenderProgress((ev) => {
      if (!active || ev.docKey !== docKey || ev.requestId !== activeRequestIdRef.current) return;
      setStageLabel(formatRenderStageLabel(ev.stage, ev.engine));
    }).then((fn) => {
      if (active) unlisten = fn;
      else fn();
    });

    return () => {
      active = false;
      unlisten?.();
    };
  }, [docKey, suspended]);

  useLayoutEffect(() => {
    stage(null);
    setApproxDisplayed(null);
    setApproxPagesCount(0);
    setApproxError(null);
    setTruthError(null);
    setDegradedReason(null);
    setStageLabel(null);
    setRenderMode(isTauriRuntime() ? "truth" : "approx");
    if (isTauriRuntime() && approxStagingRef.current) approxHostRef.current?.replaceChildren();
  }, [docIdentityKey, docKey, stage]);

  useLayoutEffect(() => {
    const gen = ++renderGenRef.current;
    const current = () => gen === renderGenRef.current;
    setApproxRequest(null);
    setApproxLoading(false);
    setStageLabel(null);
    if (suspended || !isTauriRuntime() || renderBlocked) {
      setTruthLoading(false);
      setTruthUpdating(false);
      return;
    }

    const hasPdf = Boolean(truthPdf) && truthPdf?.identity === docIdentityKey;
    const snapshot: DisplayedPreview = {
      key: truthCacheKey,
      sampleBadge,
      variant,
      blockIds: previewDoc.blocks.map((block) => block.id),
    };
    setTruthError(null);
    setApproxError(null);
    setTruthLoading(!hasPdf);
    setTruthUpdating(hasPdf);

    async function render() {
      try {
        const status = await getRenderEngines();
        if (!current()) return;
        setEnginesStatus(status);
        requirePreviewEngine(status, renderEnginePreference);
        const requestId = nextPreviewRequest();
        activeRequestIdRef.current = requestId;
        const result = librarySession ? await renderStudioDraftPdf({
          sessionId: librarySession.sessionId, revision: requestId, expectedFieldRevision: fieldRevision,
          doc: previewDoc, effectiveProfile: effectiveDraft, roleMap, headingNumberingMode,
          ...(renderEnginePreference !== "auto" ? { engine: renderEnginePreference } : {}),
        }) : await renderDocxPdf({
          docKey,
          requestId,
          doc: previewDoc,
          style: effectiveDraft,
          workspaceRoot: workspacePath ?? undefined,
          odPath: odPath ?? undefined,
          nativeTemplateId,
          nativeShellHash,
          nativeTemplateRevision,
          headingNumberingMode,
          markup: "final",
          fields: previewDoc.blocks.some((b) => b.type === "toc") ? "toc" : "none",
          ...(renderEnginePreference !== "auto" ? { engine: renderEnginePreference } : {}),
        });
        if (!current()) return;
        if ("revision" in result
          ? result.revision !== requestId || result.sessionId !== librarySession?.sessionId || result.fieldRevision !== fieldRevision
          : result.requestId !== undefined && result.requestId !== requestId) {
          throw new Error("返回的预览请求已失效，请重新更新预览");
        }
        const { engine, pages, pdfPath } = requirePreviewPdf(result, renderEnginePreference);
        const artifact: TruthPreviewArtifact = {
          identity: docIdentityKey,
          cacheKey: truthCacheKey,
          pdfPath,
          engine,
          engineVersion: result.engineVersion,
          cached: result.cached,
          durationMs: result.durationMs,
        };
        if (frame.candidate?.pdf.pdfPath === pdfPath) setPdfVisualNonce((n) => n + 1);
        stage({ pdf: artifact, snapshot }, pages);
        setRenderMode("truth");
        setDegradedReason(null);
      } catch (err) {
        if (!current()) return;
        const message = previewError(err);
        if (hasPdf || librarySession) {
          setTruthError(message);
          return;
        }
        setDegradedReason(message);
        setRenderMode("approx");
        setApproxRequest({
          gen,
          displayed: snapshot,
          input: {
            odPath: odPath ?? null,
            docContentVersion: truthCacheKey,
            styleVersion: effectiveDraft.id,
            nativeTemplateId,
            nativeShellHash,
            nativeTemplateRevision,
            headingNumberingMode,
            doc: previewDoc,
            style: effectiveDraft,
            workspaceRoot: workspacePath ?? null,
          },
        });
      } finally {
        if (current()) {
          activeRequestIdRef.current = null;
          setTruthLoading(false);
          setTruthUpdating(false);
          setStageLabel(null);
        }
      }
    }

    void render();
    return () => {
      ++renderGenRef.current;
      const requestId = activeRequestIdRef.current;
      activeRequestIdRef.current = null;
      if (requestId !== null) void cancelRender(docKey, requestId).catch(console.error);
    };
    // Only opening or an explicit choice captures the current document.
    // Edits and role/tab selection affect staleness, never this effect.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docKey, docIdentityKey, renderEnginePreference, reloadNonce, refreshSequence, suspended]);

  // React must first mount the approximate viewer. Give every request its
  // own DOM target so a late docx-preview write cannot replace a newer frame.
  useEffect(() => {
    const host = approxHostRef.current;
    if (!approxRequest || !host || suspended) return;
    const { gen, displayed: snapshot, input } = approxRequest;
    const staging = document.createElement("div");
    const parent = approxStagingRef.current;
    if (!parent) return;
    staging.style.cssText = "position:absolute;visibility:hidden;pointer-events:none;left:-100000px";
    parent.appendChild(staging);
    let disposed = false;
    const current = () => !disposed && gen === renderGenRef.current;
    setApproxLoading(true);

    async function renderApprox(target: HTMLDivElement) {
      try {
        const bytes = await odPreviewController.getOrCompile(input);
        if (!current()) return;
        await renderAsync(new Uint8Array(bytes).buffer, staging, undefined, {
          inWrapper: true,
          ignoreWidth: false,
          ignoreHeight: false,
          breakPages: true,
          renderHeaders: true,
          renderFooters: true,
          useBase64URL: true,
        });
        if (!current()) return;
        await waitForDocxResources(staging);
        if (!current()) return;
        const paged = paginateDocxContainer(staging);
        if (!current()) return;
        target.replaceChildren(...staging.childNodes);
        setApproxDisplayed(snapshot);
        setApproxPagesCount(paged.pageCount);
        setApproxNaturalSize({
          width: paged.pageWidthPx,
          height: paged.pageHeightPx,
        });
      } catch (err) {
        if (current()) setApproxError(`近似排版渲染失败: ${previewError(err)}`);
      } finally {
        staging.remove();
        if (current()) {
          setApproxLoading(false);
          setApproxRequest(null);
        }
      }
    }
    void renderApprox(host);
    return () => {
      disposed = true;
      staging.remove();
    };
  }, [approxRequest, suspended]);

  const effectiveMode = renderMode;
  const renderer = truthPdf?.engine ?? null;
  const engineTier: StudioPreviewEngineTier =
    effectiveMode === "approx"
      ? "html_approx"
      : !renderer
      ? "unavailable"
      : renderer === "libreOffice"
      ? "libreoffice_approx"
      : "word_truth";

  const degradationMessage =
    engineTier === "libreoffice_approx"
      ? LIBREOFFICE_APPROX_BANNER
      : engineTier === "html_approx"
      ? HTML_APPROX_BANNER
      : null;

  const refresh = useCallback(() => {
    if (!suspended && !renderBlocked) setReloadNonce((n) => n + 1);
  }, [suspended, renderBlocked]);

  const selectRenderEngine = useCallback(
    (pref: RenderEnginePreference) => {
      if (pref === renderEnginePreference) refresh();
      else setRenderEnginePreference(pref);
    },
    [refresh, renderEnginePreference, setRenderEnginePreference]
  );

  const layoutMapBlockIds = frame.candidate?.snapshot.blockIds ?? [];
  const error = truthError ?? approxError ?? frame.error;
  const refreshing = truthLoading || truthUpdating || approxLoading || frame.loading || frame.updating;
  const stale = Boolean(error || displayed?.key !== truthCacheKey);

  useEffect(() => {
    initialScrollDoneRef.current = false;
  }, [docIdentityKey, docKey]);

  const handleFirstVisualReady = useCallback(() => {
    if (initialScrollDoneRef.current || !initialAnchorBlockId) return;
    initialScrollDoneRef.current = true;
    pdfSurfaceRef.current?.scrollToBlock(initialAnchorBlockId, {
      behavior: "auto",
      align: "center",
    });
  }, [initialAnchorBlockId]);

  const isTruth = effectiveMode === "truth";
  const pagesCount = isTruth ? truthPagesCount : approxPagesCount;
  const currentPage = isTruth ? truthCurrentPage : 1;
  const zoom = isTruth ? measuredPdfScale : approxZoom;
  const canFitWidth = isTruth
    ? truthPagesCount > 0
    : approxNaturalSize.width > 0;

  useEffect(() => {
    if (isTruth || approxLoading || initialScrollDoneRef.current || !initialAnchorBlockId) {
      return;
    }
    const host = approxHostRef.current;
    if (!host) return;
    const nodes = host.querySelectorAll<HTMLElement>("[data-block-id]");
    for (const node of nodes) {
      if (node.getAttribute("data-block-id") === initialAnchorBlockId) {
        initialScrollDoneRef.current = true;
        node.scrollIntoView?.({ block: "center" });
        break;
      }
    }
  }, [isTruth, approxLoading, approxPagesCount, initialAnchorBlockId]);

  return {
    pdfSurfaceRef,
    layoutMapBlockIds,
    handleFirstVisualReady,
    engineTier,
    degradationMessage,
    degradedReason,
    effectiveMode,
    enginesStatus,
    renderEnginePreference,
    selectRenderEngine,
    refresh,
    refreshing,
    error,
    stale,
    displayedVariant: displayed?.variant ?? null,
    sampleBadge: isTauriRuntime() ? displayed?.sampleBadge ?? null : sampleBadge,
    renderer,
    pdfPath: frame.candidate?.pdf.pdfPath ?? null,
    truthPdf,
    pdfVisualNonce,
    truthScaleMode,
    fitWidthNonce,
    setMeasuredPdfScale,
    pagesCount,
    setPagesCount: frame.onPages,
    currentPage,
    setCurrentPage: frame.setCurrentPage,
    zoom,
    minZoom: isTruth ? MIN_PDF_ZOOM : MIN_APPROX_ZOOM,
    maxZoom: isTruth ? MAX_PDF_ZOOM : MAX_APPROX_ZOOM,
    canFitWidth,
    zoomOut: () => {
      if (isTruth) setTruthScaleMode(clampPdfZoom(measuredPdfScale - PDF_ZOOM_STEP));
      else setApproxZoom((z) => clampApproxZoom(z - 0.1));
    },
    zoomReset: () => {
      if (isTruth) setTruthScaleMode(1);
      else setApproxZoom(1);
    },
    zoomIn: () => {
      if (isTruth) setTruthScaleMode(clampPdfZoom(measuredPdfScale + PDF_ZOOM_STEP));
      else setApproxZoom((z) => clampApproxZoom(z + 0.1));
    },
    fitWidth: () => {
      if (isTruth) {
        setTruthScaleMode("page-width");
        setFitWidthNonce((n) => n + 1);
      } else if (approxScrollRef.current && approxNaturalSize.width > 0) {
        const avail = Math.max(240, approxScrollRef.current.clientWidth - 64);
        setApproxZoom(clampApproxZoom(Math.min(1, avail / approxNaturalSize.width)));
      }
    },
    loading: truthLoading || (isTruth ? frame.loading : approxLoading),
    updating: isTruth ? truthUpdating || frame.updating : false,
    stageLabel: isTruth ? stageLabel : null,
    handlePdfLoadStateChange: frame.onLoad,
    approxScrollRef,
    approxHostRef,
    approxStagingRef,
    approxNaturalSize,
    approxError,
  };
}
