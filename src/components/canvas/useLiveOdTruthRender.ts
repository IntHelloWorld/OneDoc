import { useCallback, useEffect, useRef, useState } from "react";
import type { LayoutMap } from "../../lib/pdf/layoutMap";
import {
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
import type {
  DocBlock,
  DocDocument,
  RenderEngineKind,
  RenderEnginePreference,
  RenderEnginesStatus,
  RenderMarkupMode,
} from "../../types/document";
import type { PdfSurfaceLoadState, PdfZoomMode } from "../pdf/PdfJsSurface";

export interface TruthPdfState {
  cacheKey: string;
  pdfPath: string;
  engine?: RenderEngineKind;
  engineVersion?: string;
  cached: boolean;
  durationMs: number;
}

export interface UseLiveOdTruthRenderParams {
  visible: boolean;
  suspended?: boolean;
  doc: DocDocument;
  activeStyle: StyleProfileImport;
  odPath: string | null;
  workspacePath: string | null;
  nativeTemplateId?: string;
  nativeShellHash?: string;
  nativeTemplateRevision?: string;
  headingNumberingMode?: string;
  targetCacheKey: string;
  docIdentityKey: string;
  docKey: string;
  renderEnginePreference: RenderEnginePreference;
  isAgentRunning: boolean;
  corruptError: string | null;
}

import type { StyleProfile } from "../../types/style";
type StyleProfileImport = StyleProfile;

const TRUTH_IDLE_DEBOUNCE_MS = 1500;
const TRUTH_VISIBLE_DEBOUNCE_MS = 400;

/**
 * Coordinates the truth-first `.od` -> OOXML -> PDF render worker lifecycle,
 * idle debouncing (`1500ms` background, `400ms` active tab, paused while Agent streams),
 * double-buffered PDF reload gating (`pdfVisualNonce`), markup mode toggling (`final`/`all`),
 * displayed block snapshot tracking (`lastRenderedBlocks`), and automatic fallback to
 * approximate rendering on engine unavailability or PDF surface errors.
 */
export function useLiveOdTruthRender({
  visible,
  suspended = false,
  doc,
  activeStyle,
  odPath,
  workspacePath,
  nativeTemplateId,
  nativeShellHash,
  nativeTemplateRevision,
  headingNumberingMode,
  targetCacheKey,
  docIdentityKey,
  docKey,
  renderEnginePreference,
  isAgentRunning,
  corruptError,
}: UseLiveOdTruthRenderParams) {
  const [markupMode, setMarkupMode] = useState<RenderMarkupMode>("final");
  const truthCacheKey = `${targetCacheKey}::eng=${renderEnginePreference}::mk=${markupMode}`;

  const docKeyRef = useRef(docKey);
  docKeyRef.current = docKey;
  const renderGenRef = useRef(0);
  const requestSeqRef = useRef(0);
  const activeRequestIdRef = useRef<number | null>(null);
  const prevDocIdentityRef = useRef<string | null>(null);
  const prevReloadNonceRef = useRef(0);
  const prevEnginePrefRef = useRef<RenderEnginePreference>(
    renderEnginePreference
  );
  const prevMarkupModeRef = useRef<RenderMarkupMode>(markupMode);
  const prevVisibleRef = useRef(visible);
  const prevSuspendedRef = useRef(suspended);
  const renderedTruthKeyRef = useRef<string | null>(null);
  const inProgressTruthKeyRef = useRef<string | null>(null);
  const debounceTimerRef = useRef<number | null>(null);
  const pendingRenderedBlocksRef = useRef<DocBlock[] | null>(null);

  const [enginesStatus, setEnginesStatus] =
    useState<RenderEnginesStatus | null>(null);
  const [renderMode, setRenderMode] = useState<"truth" | "approx">(() =>
    isTauriRuntime() ? "truth" : "approx"
  );
  const [forceApprox, setForceApprox] = useState(false);

  const [truthPdf, setTruthPdf] = useState<TruthPdfState | null>(null);
  const truthPdfRef = useRef<TruthPdfState | null>(null);
  truthPdfRef.current = truthPdf;

  const [truthPdfBlockIds, setTruthPdfBlockIds] = useState<string[] | null>(
    null
  );
  const [lastRenderedBlocks, setLastRenderedBlocks] = useState<
    DocBlock[] | null
  >(null);
  const [layoutMap, setLayoutMap] = useState<LayoutMap | null>(null);

  const [truthLoading, setTruthLoading] = useState(false);
  const [truthUpdating, setTruthUpdating] = useState(false);
  const [truthError, setTruthError] = useState<string | null>(null);
  const truthErrorRef = useRef<string | null>(null);
  truthErrorRef.current = truthError;

  const [stageLabel, setStageLabel] = useState<string | null>(null);
  const [degradedReason, setDegradedReason] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [pdfVisualNonce, setPdfVisualNonce] = useState(0);

  const [truthScaleMode, setTruthScaleMode] = useState<PdfZoomMode>("auto");
  const [truthMeasuredScale, setTruthMeasuredScale] = useState(1);
  const [fitWidthNonce, setFitWidthNonce] = useState(0);
  const [truthPagesCount, setTruthPagesCount] = useState(0);
  const [truthCurrentPage, setTruthCurrentPage] = useState(1);
  const [surfaceLoading, setSurfaceLoading] = useState(false);
  const [surfaceUpdating, setSurfaceUpdating] = useState(false);

  const latestRef = useRef({
    suspended,
    doc,
    activeStyle,
    odPath,
    workspacePath,
    nativeTemplateId,
    nativeShellHash,
    nativeTemplateRevision,
    headingNumberingMode,
    isAgentRunning,
    corruptError,
    truthCacheKey,
    docKey,
    renderEnginePreference,
    markupMode,
    enginesStatus,
    forceApprox,
  });
  latestRef.current = {
    suspended,
    doc,
    activeStyle,
    odPath,
    workspacePath,
    nativeTemplateId,
    nativeShellHash,
    nativeTemplateRevision,
    headingNumberingMode,
    isAgentRunning,
    corruptError,
    truthCacheKey,
    docKey,
    renderEnginePreference,
    markupMode,
    enginesStatus,
    forceApprox,
  };

  const clearDebounce = useCallback(() => {
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
  }, []);

  // Probe available engines once on mount and subscribe to render-progress events.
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
              "未检测到 Microsoft Word、WPS Office 或 LibreOffice，已切换近似预览"
          );
        } else if (status.circuitBroken) {
          setRenderMode("approx");
          setDegradedReason(
            status.circuitReason ?? "真值渲染已熔断降级，已切换近似预览"
          );
        }
      })
      .catch(() => {});

    let unlisten: (() => void) | undefined;
    void subscribeRenderProgress((ev) => {
      if (!active || ev.docKey !== latestRef.current.docKey) return;
      if (
        ev.requestId !== undefined &&
        activeRequestIdRef.current !== null &&
        ev.requestId !== activeRequestIdRef.current
      ) {
        return;
      }
      setStageLabel(formatRenderStageLabel(ev.stage, ev.engine));
    }).then((fn) => {
      if (active) {
        unlisten = fn;
      } else {
        fn();
      }
    });

    return () => {
      active = false;
      unlisten?.();
    };
  }, []);

  const executeTruthRender = useCallback(
    async (cacheKey: string, gen: number, forceEngineProbe = false) => {
      if (!isTauriRuntime() || renderGenRef.current !== gen) return;
      const latest = latestRef.current;
      if (
        latest.suspended ||
        latest.corruptError ||
        latest.isAgentRunning ||
        latest.forceApprox ||
        latest.truthCacheKey !== cacheKey
      ) {
        return;
      }
      if (renderedTruthKeyRef.current === cacheKey && !forceEngineProbe) return;

      const hasExistingPdf = Boolean(truthPdfRef.current?.pdfPath);
      inProgressTruthKeyRef.current = cacheKey;
      setTruthError(null);
      if (hasExistingPdf) {
        setTruthUpdating(true);
      } else {
        setTruthLoading(true);
      }

      try {
        let status = latest.enginesStatus;
        if (!status || forceEngineProbe) {
          status = await getRenderEngines();
          if (renderGenRef.current !== gen) return;
          setEnginesStatus(status);
        }

        const pref = latest.renderEnginePreference;
        if (pref !== "auto") {
          const hasSelected = status.engines.some((e) => e.kind === pref);
          if (!hasSelected) {
            renderedTruthKeyRef.current = null;
            pendingRenderedBlocksRef.current = null;
            setLastRenderedBlocks(null);
            setLayoutMap(null);
            setRenderMode("approx");
            setDegradedReason(
              `未检测到已选择的渲染引擎（${formatEngineFullName(pref)}），请切换为「跟随系统默认」或其他可用引擎`
            );
            return;
          }
        } else {
          if (!status.available) {
            renderedTruthKeyRef.current = null;
            pendingRenderedBlocksRef.current = null;
            setLastRenderedBlocks(null);
            setLayoutMap(null);
            setRenderMode("approx");
            setDegradedReason(
              status.fallbackHint ??
                "未检测到 Microsoft Word、WPS Office 或 LibreOffice，已切换近似预览"
            );
            return;
          }
          if (status.circuitBroken && !forceEngineProbe) {
            renderedTruthKeyRef.current = null;
            pendingRenderedBlocksRef.current = null;
            setLastRenderedBlocks(null);
            setLayoutMap(null);
            setRenderMode("approx");
            setDegradedReason(
              status.circuitReason ?? "真值渲染连续失败触发熔断，已切换近似预览"
            );
            return;
          }
        }

        const requestId = ++requestSeqRef.current;
        activeRequestIdRef.current = requestId;
        const renderedBlocksSnapshot = latest.doc.blocks;
        const hasToc = renderedBlocksSnapshot.some((b) => b.type === "toc");

        const res = await renderDocxPdf({
          docKey: latest.docKey,
          requestId,
          doc: latest.doc,
          style: latest.activeStyle,
          workspaceRoot: latest.workspacePath ?? undefined,
          odPath: latest.odPath ?? undefined,
          ...(latest.nativeTemplateId
            ? { nativeTemplateId: latest.nativeTemplateId }
            : {}),
          ...(latest.nativeShellHash
            ? { nativeShellHash: latest.nativeShellHash }
            : {}),
          ...(latest.nativeTemplateRevision ? { nativeTemplateRevision: latest.nativeTemplateRevision } : {}),
          ...(latest.headingNumberingMode
            ? { headingNumberingMode: latest.headingNumberingMode }
            : {}),
          markup: latest.markupMode,
          fields: hasToc ? "toc" : "none",
          ...(pref !== "auto" ? { engine: pref } : {}),
        });

        if (renderGenRef.current !== gen) return;
        const after = latestRef.current;
        if (after.corruptError || after.truthCacheKey !== cacheKey) return;
        if (res.cancelled || res.superseded) return;

        if (!res.ok || !res.pdfPath || res.degradedToApprox) {
          renderedTruthKeyRef.current = null;
          pendingRenderedBlocksRef.current = null;
          setLastRenderedBlocks(null);
          setLayoutMap(null);
          setRenderMode("approx");
          setDegradedReason(
            res.needsUserOpenInWord
              ? res.error ??
                  "渲染引擎连续异常，建议在外部应用中打开一次并切回近似预览"
              : res.error ?? "真值渲染失败，已平滑回落到近似预览"
          );
          return;
        }

        const prevPdfPath = truthPdfRef.current?.pdfPath;
        renderedTruthKeyRef.current = cacheKey;
        pendingRenderedBlocksRef.current = renderedBlocksSnapshot;
        setTruthPdfBlockIds(renderedBlocksSnapshot.map((b) => b.id));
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
        if (prevPdfPath && prevPdfPath === res.pdfPath) {
          setPdfVisualNonce((n) => n + 1);
        }
      } catch (e) {
        if (renderGenRef.current === gen) {
          renderedTruthKeyRef.current = null;
          pendingRenderedBlocksRef.current = null;
          setLastRenderedBlocks(null);
          setLayoutMap(null);
          setRenderMode("approx");
          setDegradedReason(`真值渲染调用异常，已回落近似预览: ${String(e)}`);
        }
      } finally {
        if (inProgressTruthKeyRef.current === cacheKey) {
          inProgressTruthKeyRef.current = null;
        }
        if (renderGenRef.current === gen) {
          setTruthLoading(false);
          setTruthUpdating(false);
          setStageLabel(null);
        }
      }
    },
    []
  );

  // Schedule truth renders on doc switch, edits (`1500ms` idle when hidden), or manual reload.
  useEffect(() => {
    const isCrossDocSwitch = prevDocIdentityRef.current !== docIdentityKey;
    const isManualReload = prevReloadNonceRef.current !== reloadNonce;
    const isEngineSwitch =
      prevEnginePrefRef.current !== renderEnginePreference;
    const isMarkupSwitch = prevMarkupModeRef.current !== markupMode;
    const isResuming = prevSuspendedRef.current && !suspended;
    prevDocIdentityRef.current = docIdentityKey;
    prevReloadNonceRef.current = reloadNonce;
    prevEnginePrefRef.current = renderEnginePreference;
    prevMarkupModeRef.current = markupMode;
    prevSuspendedRef.current = suspended;

    if (isCrossDocSwitch) {
      renderGenRef.current += 1;
      clearDebounce();
      if (isTauriRuntime()) {
        void cancelRender(docKey).catch(() => {});
      }
      renderedTruthKeyRef.current = null;
      inProgressTruthKeyRef.current = null;
      activeRequestIdRef.current = null;
      pendingRenderedBlocksRef.current = null;
      setTruthPdf(null);
      setTruthPdfBlockIds(null);
      setLastRenderedBlocks(null);
      setLayoutMap(null);
      setTruthPagesCount(0);
      setTruthCurrentPage(1);
      setTruthScaleMode("auto");
      setTruthError(null);
      setDegradedReason(null);
      setStageLabel(null);
      setTruthLoading(false);
      setTruthUpdating(false);
      setForceApprox(false);
      setMarkupMode("final");
      setRenderMode(isTauriRuntime() ? "truth" : "approx");
    } else if (isManualReload || isEngineSwitch || isMarkupSwitch) {
      renderGenRef.current += 1;
      clearDebounce();
      if ((isEngineSwitch || isMarkupSwitch) && isTauriRuntime()) {
        void cancelRender(docKey).catch(() => {});
      }
      renderedTruthKeyRef.current = null;
      inProgressTruthKeyRef.current = null;
      setForceApprox(false);
      setDegradedReason(null);
      setTruthError(null);
      setRenderMode(isTauriRuntime() ? "truth" : "approx");
    }

    if (suspended) {
      renderGenRef.current += 1;
      clearDebounce();
      inProgressTruthKeyRef.current = null;
      activeRequestIdRef.current = null;
      if (isTauriRuntime()) {
        void cancelRender(docKeyRef.current).catch(() => {});
      }
      setTruthLoading(false);
      setTruthUpdating(false);
      setStageLabel(null);
      return;
    }

    if (!isTauriRuntime() || corruptError) {
      clearDebounce();
      if (corruptError && isTauriRuntime()) {
        void cancelRender(docKey).catch(() => {});
      }
      return;
    }

    if (forceApprox || isAgentRunning) {
      clearDebounce();
      return;
    }

    if (
      renderedTruthKeyRef.current === truthCacheKey &&
      !isManualReload &&
      !isEngineSwitch &&
      !isMarkupSwitch
    ) {
      return;
    }

    clearDebounce();
    const gen = renderGenRef.current;
    const delayMs =
      isCrossDocSwitch || isManualReload || (isResuming && visible)
        ? 0
        : isEngineSwitch || isMarkupSwitch
        ? visible
          ? 0
          : TRUTH_IDLE_DEBOUNCE_MS
        : visible
        ? TRUTH_VISIBLE_DEBOUNCE_MS
        : TRUTH_IDLE_DEBOUNCE_MS;

    if (delayMs === 0) {
      void executeTruthRender(
        truthCacheKey,
        gen,
        isManualReload || isEngineSwitch
      );
    } else {
      debounceTimerRef.current = window.setTimeout(() => {
        debounceTimerRef.current = null;
        void executeTruthRender(truthCacheKey, gen, isEngineSwitch);
      }, delayMs);
    }
  }, [
    docIdentityKey,
    docKey,
    truthCacheKey,
    renderEnginePreference,
    markupMode,
    corruptError,
    reloadNonce,
    isAgentRunning,
    forceApprox,
    visible,
    suspended,
    clearDebounce,
    executeTruthRender,
  ]);

  // Flush pending truth render immediately when user activates the page preview tab.
  useEffect(() => {
    const wasVisible = prevVisibleRef.current;
    prevVisibleRef.current = visible;
    if (
      suspended ||
      !isTauriRuntime() ||
      corruptError ||
      forceApprox ||
      isAgentRunning
    ) {
      return;
    }

    if (
      visible &&
      !wasVisible &&
      renderedTruthKeyRef.current !== truthCacheKey &&
      inProgressTruthKeyRef.current !== truthCacheKey
    ) {
      clearDebounce();
      void executeTruthRender(truthCacheKey, renderGenRef.current, false);
    }
  }, [
    visible,
    suspended,
    corruptError,
    forceApprox,
    isAgentRunning,
    truthCacheKey,
    clearDebounce,
    executeTruthRender,
  ]);

  useEffect(() => {
    return () => {
      renderGenRef.current += 1;
      clearDebounce();
      if (isTauriRuntime()) {
        void cancelRender(latestRef.current.docKey).catch(() => {});
      }
    };
  }, [clearDebounce]);

  const handleLoadStateChange = useCallback((s: PdfSurfaceLoadState) => {
    setSurfaceLoading(s.loading);
    setSurfaceUpdating(s.updating);
    if (s.error) {
      renderedTruthKeyRef.current = null;
      pendingRenderedBlocksRef.current = null;
      setTruthPdf(null);
      setTruthPdfBlockIds(null);
      setLastRenderedBlocks(null);
      setLayoutMap(null);
      setTruthError(s.error);
      setRenderMode("approx");
      setDegradedReason(s.error);
    }
  }, []);

  const handleSurfaceFirstVisualReady = useCallback(() => {
    if (pendingRenderedBlocksRef.current !== null) {
      setLastRenderedBlocks(pendingRenderedBlocksRef.current);
    }
  }, []);

  const handleLayoutMapChange = useCallback((nextMap: LayoutMap | null) => {
    setLayoutMap(nextMap);
  }, []);

  const effectiveMode: "truth" | "approx" =
    forceApprox || !isTauriRuntime() ? "approx" : renderMode;

  const toggleMode = useCallback(() => {
    if (effectiveMode === "truth") {
      setForceApprox(true);
      setRenderMode("approx");
      return;
    }
    setForceApprox(false);
    setTruthError(null);
    setDegradedReason(null);
    if (
      renderedTruthKeyRef.current === latestRef.current.truthCacheKey &&
      truthPdfRef.current &&
      !truthErrorRef.current
    ) {
      setRenderMode("truth");
    } else {
      renderedTruthKeyRef.current = null;
      setRenderMode("truth");
      setReloadNonce((n) => n + 1);
    }
  }, [effectiveMode]);

  const toggleMarkupMode = useCallback(() => {
    setMarkupMode((prev) => (prev === "final" ? "all" : "final"));
  }, []);

  const triggerReload = useCallback(() => {
    renderedTruthKeyRef.current = null;
    setForceApprox(false);
    setTruthError(null);
    setDegradedReason(null);
    setReloadNonce((n) => n + 1);
  }, []);

  const prepareEngineSwitch = useCallback(() => {
    renderedTruthKeyRef.current = null;
    setForceApprox(false);
    setTruthError(null);
    setDegradedReason(null);
    if (isTauriRuntime()) {
      setRenderMode("truth");
    }
  }, []);

  return {
    effectiveMode,
    markupMode,
    setMarkupMode,
    toggleMarkupMode,
    truthCacheKey,
    enginesStatus,
    truthPdf,
    truthPdfBlockIds,
    lastRenderedBlocks,
    layoutMap,
    truthLoading,
    truthUpdating,
    truthError,
    stageLabel,
    degradedReason,
    reloadNonce,
    pdfVisualNonce,
    truthScaleMode,
    setTruthScaleMode,
    truthMeasuredScale,
    setTruthMeasuredScale,
    fitWidthNonce,
    setFitWidthNonce,
    truthPagesCount,
    setTruthPagesCount,
    truthCurrentPage,
    setTruthCurrentPage,
    surfaceLoading,
    surfaceUpdating,
    handleLoadStateChange,
    handleLayoutMapChange,
    handleSurfaceFirstVisualReady,
    toggleMode,
    triggerReload,
    prepareEngineSwitch,
  };
}
