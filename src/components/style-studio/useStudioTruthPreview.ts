import { useCallback, useEffect, useRef, useState } from "react";
import { renderAsync } from "docx-preview";
import { odPreviewController } from "../../lib/odPreviewController";
import { paginateDocxContainer, waitForDocxResources } from "../../lib/paginator";
import {
  MAX_PDF_ZOOM,
  MIN_PDF_ZOOM,
  PDF_ZOOM_STEP,
  clampPdfZoom,
  formatEngineFullName,
  formatRenderStageLabel,
} from "../../lib/renderDisplay";
import {
  cancelRender,
  getRenderEngines,
  isTauriRuntime,
  renderDocxPdf,
  subscribeRenderProgress,
} from "../../lib/tauri";
import { useAppStore } from "../../store/useAppStore";
import type {
  DocDocument,
  RenderEngineKind,
  RenderEnginePreference,
  RenderEnginesStatus,
} from "../../types/document";
import type { StyleProfile } from "../../types/style";
import type { PdfSurfaceLoadState, PdfZoomMode } from "../pdf/PdfJsSurface";

export type StudioPreviewEngineTier =
  | "word_truth"
  | "libreoffice_approx"
  | "html_approx";

export const LIBREOFFICE_APPROX_BANNER =
  "非 Word 近似预览（LibreOffice）：复杂版式与原生固定区可能与 Microsoft Word 存在细微差异";
export const HTML_APPROX_BANNER =
  "HTML 近似预览（未启用本机 Word/WPS/LibreOffice 引擎）：仅供参考，最终排版以 Word 导出为准";

import type { PdfJsSurfaceHandle } from "../pdf/PdfJsSurface";

const STUDIO_DOC_KEY = "studio-preview";
const STUDIO_RENDER_DEBOUNCE_MS = 280;
const MIN_APPROX_ZOOM = 0.5;
const MAX_APPROX_ZOOM = 1.5;

export interface TruthPreviewArtifact {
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
  nativeTemplateId?: string;
  nativeShellHash?: string;
  odPath?: string | null;
  workspacePath?: string | null;
  headingNumberingMode?: string;
  targetCacheKey: string;
  docIdentityKey: string;
  suspended?: boolean;
  docKey?: string;
  initialAnchorBlockId?: string | null;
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
  effectiveDraft,
  nativeTemplateId,
  nativeShellHash,
  odPath,
  workspacePath,
  headingNumberingMode,
  targetCacheKey,
  docIdentityKey,
  suspended = false,
  docKey = STUDIO_DOC_KEY,
  initialAnchorBlockId = null,
}: UseStudioTruthPreviewParams) {
  const renderEnginePreference = useAppStore((s) => s.renderEnginePreference);
  const setRenderEnginePreference = useAppStore(
    (s) => s.setRenderEnginePreference
  );

  const truthCacheKey = `${targetCacheKey}::eng=${renderEnginePreference}`;
  const renderGenRef = useRef(0);
  const requestSeqRef = useRef(0);
  const activeRequestIdRef = useRef<number | null>(null);
  const debounceTimerRef = useRef<number | null>(null);
  const renderedTruthKeyRef = useRef<string | null>(null);
  const renderedApproxKeyRef = useRef<string | null>(null);
  const inFlightApproxRef = useRef<string | null>(null);
  const pdfSurfaceRef = useRef<PdfJsSurfaceHandle | null>(null);
  const initialScrollDoneRef = useRef(false);
  const prevDocIdentityRef = useRef<string | null>(null);
  const prevReloadNonceRef = useRef(0);
  const prevEnginePrefRef = useRef<RenderEnginePreference>(
    renderEnginePreference
  );

  const approxScrollRef = useRef<HTMLDivElement | null>(null);
  const approxHostRef = useRef<HTMLDivElement | null>(null);
  const approxStagingRef = useRef<HTMLDivElement | null>(null);

  const [enginesStatus, setEnginesStatus] =
    useState<RenderEnginesStatus | null>(null);
  const [renderMode, setRenderMode] = useState<"truth" | "approx">(() =>
    isTauriRuntime() ? "truth" : "approx"
  );
  const [forceApprox, setForceApprox] = useState(false);

  const [truthPdf, setTruthPdf] = useState<TruthPreviewArtifact | null>(null);
  const truthPdfRef = useRef<TruthPreviewArtifact | null>(null);
  truthPdfRef.current = truthPdf;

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
  const [truthPagesCount, setTruthPagesCount] = useState(0);
  const [truthCurrentPage, setTruthCurrentPage] = useState(1);
  const [surfaceLoading, setSurfaceLoading] = useState(false);
  const [surfaceUpdating, setSurfaceUpdating] = useState(false);

  const [approxLoading, setApproxLoading] = useState(false);
  const [approxError, setApproxError] = useState<string | null>(null);
  const [approxPagesCount, setApproxPagesCount] = useState(0);
  const [approxZoom, setApproxZoom] = useState(0.9);
  const [approxNaturalSize, setApproxNaturalSize] = useState({
    width: 0,
    height: 0,
  });

  const latestRef = useRef({
    previewDoc,
    effectiveDraft,
    nativeTemplateId,
    nativeShellHash,
    odPath,
    workspacePath,
    headingNumberingMode,
    truthCacheKey,
    targetCacheKey,
    renderEnginePreference,
    enginesStatus,
    forceApprox,
  });
  latestRef.current = {
    previewDoc,
    effectiveDraft,
    nativeTemplateId,
    nativeShellHash,
    odPath,
    workspacePath,
    headingNumberingMode,
    truthCacheKey,
    targetCacheKey,
    renderEnginePreference,
    enginesStatus,
    forceApprox,
  };

  const clearDebounce = useCallback(() => {
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let active = true;
    void getRenderEngines()
      .then((status) => {
        if (!active) return;
        setEnginesStatus(status);
        if (!status.available) {
          setRenderMode("approx");
          setDegradedReason(
            status.fallbackHint ??
              "未检测到 Microsoft Word、WPS Office 或 LibreOffice"
          );
        } else if (status.circuitBroken) {
          setRenderMode("approx");
          setDegradedReason(
            status.circuitReason ?? "真值渲染连续异常触发熔断"
          );
        }
      })
      .catch(() => {});

    let unlisten: (() => void) | undefined;
    void subscribeRenderProgress((ev) => {
      if (!active || ev.docKey !== docKey) return;
      if (
        ev.requestId !== undefined &&
        activeRequestIdRef.current !== null &&
        ev.requestId !== activeRequestIdRef.current
      ) {
        return;
      }
      setStageLabel(formatRenderStageLabel(ev.stage, ev.engine));
    }).then((fn) => {
      if (active) unlisten = fn;
      else fn();
    });

    return () => {
      active = false;
      unlisten?.();
    };
  }, [docKey]);

  const executeApproxRender = useCallback(
    async (cacheKey: string, gen: number) => {
      if (!isTauriRuntime() || renderGenRef.current !== gen) return;
      const latest = latestRef.current;
      const host = approxHostRef.current;
      const staging = approxStagingRef.current;
      const flightKey = `${gen}:${cacheKey}`;
      if (
        !host ||
        !staging ||
        renderedApproxKeyRef.current === cacheKey ||
        inFlightApproxRef.current === flightKey
      ) {
        return;
      }

      inFlightApproxRef.current = flightKey;
      setApproxLoading(true);
      setApproxError(null);
      try {
        const bytes = await odPreviewController.getOrCompile({
          odPath: latest.odPath ?? null,
          docContentVersion: latest.targetCacheKey,
          styleVersion: latest.effectiveDraft.id,
          nativeTemplateId: latest.nativeTemplateId,
          nativeShellHash: latest.nativeShellHash,
          headingNumberingMode: latest.headingNumberingMode,
          doc: latest.previewDoc,
          style: latest.effectiveDraft,
          workspaceRoot: latest.workspacePath ?? null,
        });
        if (renderGenRef.current !== gen) return;

        staging.innerHTML = "";
        const copy = new Uint8Array(bytes.byteLength);
        copy.set(bytes);
        await renderAsync(copy.buffer, staging, undefined, {
          inWrapper: true,
          ignoreWidth: false,
          ignoreHeight: false,
          breakPages: true,
          renderHeaders: true,
          renderFooters: true,
          useBase64URL: true,
        });
        if (renderGenRef.current !== gen) return;
        await waitForDocxResources(staging);
        if (renderGenRef.current !== gen) return;
        const paged = paginateDocxContainer(staging);
        if (renderGenRef.current !== gen) return;

        host.replaceChildren(...staging.childNodes);
        staging.innerHTML = "";
        renderedApproxKeyRef.current = cacheKey;
        setApproxPagesCount(paged.pageCount);
        setApproxNaturalSize({
          width: paged.pageWidthPx,
          height: paged.pageHeightPx,
        });
      } catch (err) {
        if (renderGenRef.current === gen) {
          setApproxError(`近似排版渲染失败: ${String(err)}`);
        }
      } finally {
        if (inFlightApproxRef.current === flightKey) {
          inFlightApproxRef.current = null;
        }
        if (renderGenRef.current === gen) {
          setApproxLoading(false);
        }
      }
    },
    []
  );

  const executeTruthRender = useCallback(
    async (cacheKey: string, gen: number, forceEngineProbe = false) => {
      if (!isTauriRuntime() || renderGenRef.current !== gen) return;
      const latest = latestRef.current;
      if (latest.forceApprox || latest.truthCacheKey !== cacheKey) return;
      if (renderedTruthKeyRef.current === cacheKey && !forceEngineProbe) return;

      const hasPdf = Boolean(truthPdfRef.current?.pdfPath);
      setTruthError(null);
      if (hasPdf) setTruthUpdating(true);
      else setTruthLoading(true);

      try {
        let status = latest.enginesStatus;
        if (!status || forceEngineProbe) {
          status = await getRenderEngines();
          if (renderGenRef.current !== gen) return;
          setEnginesStatus(status);
        }

        const pref = latest.renderEnginePreference;
        if (pref !== "auto" && !status.engines.some((e) => e.kind === pref)) {
          setRenderMode("approx");
          setDegradedReason(
            `未检测到已选择的渲染引擎（${formatEngineFullName(pref)}）`
          );
          return;
        }
        if (pref === "auto" && (!status.available || (status.circuitBroken && !forceEngineProbe))) {
          setRenderMode("approx");
          setDegradedReason(
            status.circuitBroken
              ? status.circuitReason ?? "真值渲染已熔断降级"
              : status.fallbackHint ?? "未检测到可用系统排版引擎"
          );
          return;
        }

        const requestId = ++requestSeqRef.current;
        activeRequestIdRef.current = requestId;
        const hasToc = latest.previewDoc.blocks.some((b) => b.type === "toc");
        const res = await renderDocxPdf({
          docKey,
          requestId,
          doc: latest.previewDoc,
          style: latest.effectiveDraft,
          workspaceRoot: latest.workspacePath ?? undefined,
          odPath: latest.odPath ?? undefined,
          ...(latest.nativeTemplateId
            ? { nativeTemplateId: latest.nativeTemplateId }
            : {}),
          ...(latest.nativeShellHash
            ? { nativeShellHash: latest.nativeShellHash }
            : {}),
          ...(latest.headingNumberingMode
            ? { headingNumberingMode: latest.headingNumberingMode }
            : {}),
          markup: "final",
          fields: hasToc ? "toc" : "none",
          ...(pref !== "auto" ? { engine: pref } : {}),
        });

        if (renderGenRef.current !== gen) return;
        if (latestRef.current.truthCacheKey !== cacheKey) return;
        if (res.cancelled || res.superseded) return;

        if (!res.ok || !res.pdfPath || res.degradedToApprox) {
          renderedTruthKeyRef.current = null;
          setRenderMode("approx");
          setDegradedReason(res.error ?? "真值渲染失败，已切回近似预览");
          return;
        }

        const prevPath = truthPdfRef.current?.pdfPath;
        renderedTruthKeyRef.current = cacheKey;
        setRenderMode("truth");
        setDegradedReason(null);
        setTruthError(null);
        setTruthPdf({
          cacheKey,
          pdfPath: res.pdfPath,
          engine: res.engine,
          engineVersion: res.engineVersion,
          cached: res.cached,
          durationMs: res.durationMs,
        });
        if (prevPath && prevPath === res.pdfPath) {
          setPdfVisualNonce((n) => n + 1);
        }
      } catch (err) {
        if (renderGenRef.current === gen) {
          renderedTruthKeyRef.current = null;
          setRenderMode("approx");
          setDegradedReason(`真值渲染异常: ${String(err)}`);
        }
      } finally {
        if (renderGenRef.current === gen) {
          setTruthLoading(false);
          setTruthUpdating(false);
          setStageLabel(null);
        }
      }
    },
    []
  );

  useEffect(() => {
    if (suspended) {
      clearDebounce();
      return;
    }
    const isDocSwitch = prevDocIdentityRef.current !== docIdentityKey;
    const isReload = prevReloadNonceRef.current !== reloadNonce;
    const isEngineSwitch =
      prevEnginePrefRef.current !== renderEnginePreference;
    prevDocIdentityRef.current = docIdentityKey;
    prevReloadNonceRef.current = reloadNonce;
    prevEnginePrefRef.current = renderEnginePreference;

    if (isDocSwitch || isReload || isEngineSwitch) {
      renderGenRef.current += 1;
      clearDebounce();
      if (isTauriRuntime()) {
        void cancelRender(docKey).catch(() => {});
      }
      renderedTruthKeyRef.current = null;
      renderedApproxKeyRef.current = null;
      inFlightApproxRef.current = null;
      if (isDocSwitch) {
        truthPdfRef.current = null;
        setTruthPdf(null);
        setTruthUpdating(false);
        setTruthPagesCount(0);
        setTruthCurrentPage(1);
        setApproxPagesCount(0);
      }
    }

    if (!isTauriRuntime()) {
      setRenderMode("approx");
      return;
    }

    const gen = renderGenRef.current;
    if (forceApprox) {
      setRenderMode("approx");
      return;
    }

    if (
      renderedTruthKeyRef.current === truthCacheKey &&
      !isReload &&
      !isEngineSwitch
    ) {
      return;
    }

    const delayMs = isDocSwitch || isReload || isEngineSwitch ? 0 : STUDIO_RENDER_DEBOUNCE_MS;
    if (delayMs === 0) {
      void executeTruthRender(truthCacheKey, gen, isReload || isEngineSwitch);
    } else {
      debounceTimerRef.current = window.setTimeout(() => {
        debounceTimerRef.current = null;
        void executeTruthRender(truthCacheKey, gen, false);
      }, delayMs);
    }
  }, [
    docIdentityKey,
    targetCacheKey,
    truthCacheKey,
    renderEnginePreference,
    reloadNonce,
    forceApprox,
    suspended,
    clearDebounce,
    executeTruthRender,
  ]);

  const effectiveMode: "truth" | "approx" =
    forceApprox || !isTauriRuntime() ? "approx" : renderMode;

  // Drive DOM-bound docx-preview fallback AFTER React mounts approxHostRef & approxStagingRef.
  useEffect(() => {
    if (suspended || effectiveMode !== "approx" || !isTauriRuntime()) return;
    const gen = renderGenRef.current;
    void executeApproxRender(targetCacheKey, gen);
  }, [
    effectiveMode,
    targetCacheKey,
    reloadNonce,
    suspended,
    executeApproxRender,
  ]);

  useEffect(() => {
    return () => {
      renderGenRef.current += 1;
      clearDebounce();
      if (isTauriRuntime()) {
        void cancelRender(docKey).catch(() => {});
      }
    };
  }, [clearDebounce]);

  const handlePdfLoadStateChange = useCallback((state: PdfSurfaceLoadState) => {
    setSurfaceLoading(state.loading);
    setSurfaceUpdating(state.updating);
    if (state.error) {
      renderedTruthKeyRef.current = null;
      setTruthPdf(null);
      setTruthError(state.error);
      setRenderMode("approx");
      setDegradedReason(state.error);
    }
  }, []);

  const activeEngineKind =
    truthPdf?.engine ??
    (renderEnginePreference !== "auto"
      ? renderEnginePreference
      : enginesStatus?.activeEngine?.kind);

  const engineTier: StudioPreviewEngineTier =
    effectiveMode === "approx"
      ? "html_approx"
      : activeEngineKind === "libreOffice"
      ? "libreoffice_approx"
      : "word_truth";

  const degradationMessage =
    engineTier === "libreoffice_approx"
      ? LIBREOFFICE_APPROX_BANNER
      : engineTier === "html_approx"
      ? HTML_APPROX_BANNER
      : null;

  const selectRenderEngine = useCallback(
    (pref: RenderEnginePreference) => {
      renderedTruthKeyRef.current = null;
      setForceApprox(false);
      setTruthError(null);
      setDegradedReason(null);
      if (isTauriRuntime()) setRenderMode("truth");
      if (pref === renderEnginePreference) {
        setReloadNonce((n) => n + 1);
      } else {
        setRenderEnginePreference(pref);
      }
    },
    [renderEnginePreference, setRenderEnginePreference]
  );

  const reload = useCallback(() => {
    renderedTruthKeyRef.current = null;
    renderedApproxKeyRef.current = null;
    inFlightApproxRef.current = null;
    setForceApprox(false);
    setTruthError(null);
    setDegradedReason(null);
    if (isTauriRuntime()) {
      setRenderMode("truth");
    }
    setReloadNonce((n) => n + 1);
  }, []);

  const layoutMapBlockIds = previewDoc.blocks.map((block) => block.id);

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
    reload,
    pdfPath: truthPdf?.pdfPath ?? null,
    truthPdf,
    pdfVisualNonce,
    truthScaleMode,
    fitWidthNonce,
    setMeasuredPdfScale,
    pagesCount,
    setPagesCount: setTruthPagesCount,
    currentPage,
    setCurrentPage: setTruthCurrentPage,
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
    loading: isTruth ? truthLoading || surfaceLoading : approxLoading,
    updating: isTruth ? truthUpdating || surfaceUpdating : false,
    stageLabel: isTruth ? stageLabel : null,
    error: isTruth ? truthError : approxError,
    handlePdfLoadStateChange,
    approxScrollRef,
    approxHostRef,
    approxStagingRef,
    approxNaturalSize,
    approxError,
  };
}
