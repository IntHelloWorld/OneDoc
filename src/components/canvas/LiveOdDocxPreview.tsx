import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import {
  buildAssetsCacheKey,
  buildOdPreviewCacheKey,
} from "../../lib/odPreviewController";
import { computeOdXmlRevision } from "../../lib/odxml";
import {
  clampPdfZoom,
  formatRenderStageLabel,
  formatTruthRenderBadge,
  PDF_ZOOM_STEP,
} from "../../lib/renderDisplay";
import { computeStyleFingerprint } from "../../lib/style";
import {
  cancelRender,
  getRenderEngines,
  isTauriRuntime,
  renderDocxPdf,
  subscribeRenderProgress,
} from "../../lib/tauri";
import type {
  DocDocument,
  RenderEngineKind,
  RenderEnginesStatus,
} from "../../types/document";
import type { StyleProfile } from "../../types/style";
import { PdfJsSurface, type PdfZoomMode } from "../pdf/PdfJsSurface";
import {
  LiveOdDocxCorruptFallback,
  LiveOdDocxToolbar,
} from "./LiveOdDocxChrome";
import { useApproxDocxFallback } from "./useApproxDocxFallback";
import "../docx-preview.css";

export interface LiveOdDocxPreviewProps {
  visible: boolean;
  doc: DocDocument;
  odDocXml: string;
  activeStyle: StyleProfile;
  odPath: string | null;
  workspacePath: string | null;
  fileName: string;
  docContentVersion: number;
  styleVersion: number;
  odAssets: Record<string, string>;
  isAgentRunning: boolean;
  corruptError: string | null;
  onSwitchToSource: () => void;
}

interface TruthPdfState {
  cacheKey: string;
  pdfPath: string;
  engine?: RenderEngineKind;
  engineVersion?: string;
  cached: boolean;
  durationMs: number;
}

const TRUTH_IDLE_DEBOUNCE_MS = 1500;
const TRUTH_VISIBLE_DEBOUNCE_MS = 400;

export function LiveOdDocxPreview({
  visible,
  doc,
  odDocXml,
  activeStyle,
  odPath,
  workspacePath,
  fileName,
  docContentVersion,
  styleVersion,
  odAssets,
  isAgentRunning,
  corruptError,
  onSwitchToSource,
}: LiveOdDocxPreviewProps) {
  const renderGenRef = useRef(0);
  const requestSeqRef = useRef(0);
  const activeRequestIdRef = useRef<number | null>(null);
  const prevDocIdentityRef = useRef<string | null>(null);
  const prevReloadNonceRef = useRef(0);
  const prevVisibleRef = useRef(visible);
  const renderedTruthKeyRef = useRef<string | null>(null);
  const inProgressTruthKeyRef = useRef<string | null>(null);
  const debounceTimerRef = useRef<number | null>(null);

  const [enginesStatus, setEnginesStatus] = useState<RenderEnginesStatus | null>(null);
  const [renderMode, setRenderMode] = useState<"truth" | "approx">(
    isTauriRuntime() ? "truth" : "approx"
  );
  const [forceApprox, setForceApprox] = useState(false);
  const [truthPdf, setTruthPdf] = useState<TruthPdfState | null>(null);
  const [degradedReason, setDegradedReason] = useState<string | null>(null);
  const [truthLoading, setTruthLoading] = useState(false);
  const [truthUpdating, setTruthUpdating] = useState(false);
  const [surfaceLoading, setSurfaceLoading] = useState(false);
  const [surfaceUpdating, setSurfaceUpdating] = useState(false);
  const [truthError, setTruthError] = useState<string | null>(null);
  const [stageLabel, setStageLabel] = useState<string | null>(null);
  const [truthPagesCount, setTruthPagesCount] = useState(0);
  const [truthCurrentPage, setTruthCurrentPage] = useState(1);
  const [truthScaleMode, setTruthScaleMode] = useState<PdfZoomMode>("auto");
  const [truthMeasuredScale, setTruthMeasuredScale] = useState(1);
  const [fitWidthNonce, setFitWidthNonce] = useState(0);
  const [reloadNonce, setReloadNonce] = useState(0);

  const assetsKey = useMemo(() => buildAssetsCacheKey(odAssets), [odAssets]);
  const contentFingerprint = useMemo(
    () => `${computeOdXmlRevision(odDocXml)}:${doc.title}`,
    [docContentVersion, odDocXml, doc.title]
  );
  const styleFingerprint = useMemo(
    () => computeStyleFingerprint(activeStyle).slice(0, 16),
    [styleVersion, activeStyle]
  );
  const targetCacheKey = buildOdPreviewCacheKey({
    odPath,
    docContentVersion: contentFingerprint,
    styleVersion: styleFingerprint,
    assetsKey,
  });
  const docIdentityKey = `${odPath ?? "__unsaved__"}::${doc.id}`;
  const docKey = `od:${odPath ?? doc.id}`;

  const latestRef = useRef({
    visible,
    doc,
    activeStyle,
    odPath,
    workspacePath,
    isAgentRunning,
    corruptError,
    targetCacheKey,
    docKey,
    enginesStatus,
    forceApprox,
  });
  latestRef.current = {
    visible,
    doc,
    activeStyle,
    odPath,
    workspacePath,
    isAgentRunning,
    corruptError,
    targetCacheKey,
    docKey,
    enginesStatus,
    forceApprox,
  };

  const effectiveMode: "truth" | "approx" =
    forceApprox || !isTauriRuntime() ? "approx" : renderMode;

  const approx = useApproxDocxFallback({
    active: effectiveMode === "approx",
    visible,
    doc,
    activeStyle,
    odPath,
    workspacePath,
    contentFingerprint,
    styleFingerprint,
    assetsKey,
    targetCacheKey,
    docIdentityKey,
    isAgentRunning,
    corruptError,
    reloadNonce,
  });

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
      if (!active) return;
      if (ev.docKey !== latestRef.current.docKey) return;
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
        latest.corruptError ||
        latest.isAgentRunning ||
        latest.forceApprox ||
        latest.targetCacheKey !== cacheKey
      ) {
        return;
      }
      if (renderedTruthKeyRef.current === cacheKey) return;

      const hasExistingPdf = Boolean(truthPdf?.pdfPath);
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

        if (!status.available) {
          setRenderMode("approx");
          setDegradedReason(
            status.fallbackHint ??
              "未检测到 Microsoft Word、WPS Office 或 LibreOffice，已切换近似预览"
          );
          return;
        }
        if (status.circuitBroken && !forceEngineProbe) {
          setRenderMode("approx");
          setDegradedReason(
            status.circuitReason ?? "真值渲染连续失败触发熔断，已切换近似预览"
          );
          return;
        }

        const requestId = ++requestSeqRef.current;
        activeRequestIdRef.current = requestId;
        const hasToc = latest.doc.blocks.some((b) => b.type === "toc");

        const res = await renderDocxPdf({
          docKey: latest.docKey,
          requestId,
          doc: latest.doc,
          style: latest.activeStyle,
          workspaceRoot: latest.workspacePath ?? undefined,
          odPath: latest.odPath ?? undefined,
          markup: "final",
          fields: hasToc ? "toc" : "none",
        });

        if (renderGenRef.current !== gen) return;
        const after = latestRef.current;
        if (after.corruptError || after.targetCacheKey !== cacheKey) return;
        if (res.cancelled || res.superseded) return;

        if (!res.ok || !res.pdfPath || res.degradedToApprox) {
          setRenderMode("approx");
          setDegradedReason(
            res.needsUserOpenInWord
              ? res.error ??
                  "Word 连续渲染异常，建议在系统 Word 中打开一次并切回近似预览"
              : res.error ?? "真值渲染失败，已平滑回落到近似预览"
          );
          return;
        }

        renderedTruthKeyRef.current = cacheKey;
        setRenderMode("truth");
        setDegradedReason(null);
        setTruthPdf({
          cacheKey,
          pdfPath: res.pdfPath,
          engine: res.engine,
          engineVersion: res.engineVersion,
          cached: res.cached,
          durationMs: res.durationMs,
        });
      } catch (e) {
        if (renderGenRef.current === gen) {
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
    [truthPdf?.pdfPath]
  );

  // Effect 1: Schedule truth-grade renders on doc switch, edits (1.5s idle), or manual reload.
  useEffect(() => {
    const isCrossDocSwitch = prevDocIdentityRef.current !== docIdentityKey;
    const isManualReload = prevReloadNonceRef.current !== reloadNonce;
    prevDocIdentityRef.current = docIdentityKey;
    prevReloadNonceRef.current = reloadNonce;

    if (isCrossDocSwitch) {
      renderGenRef.current += 1;
      clearDebounce();
      if (isTauriRuntime()) {
        void cancelRender(docKey).catch(() => {});
      }
      renderedTruthKeyRef.current = null;
      inProgressTruthKeyRef.current = null;
      activeRequestIdRef.current = null;
      setTruthPdf(null);
      setTruthPagesCount(0);
      setTruthCurrentPage(1);
      setTruthScaleMode("auto");
      setTruthError(null);
      setDegradedReason(null);
      setStageLabel(null);
      setTruthLoading(false);
      setTruthUpdating(false);
      setForceApprox(false);
      setRenderMode(isTauriRuntime() ? "truth" : "approx");
    } else if (isManualReload) {
      renderGenRef.current += 1;
      clearDebounce();
      renderedTruthKeyRef.current = null;
      inProgressTruthKeyRef.current = null;
      setForceApprox(false);
      setDegradedReason(null);
      setTruthError(null);
      setRenderMode(isTauriRuntime() ? "truth" : "approx");
    }

    if (!isTauriRuntime() || corruptError) {
      clearDebounce();
      if (corruptError && isTauriRuntime()) {
        void cancelRender(docKey).catch(() => {});
      }
      return;
    }

    if (forceApprox) {
      clearDebounce();
      return;
    }

    if (isAgentRunning) {
      clearDebounce();
      return;
    }

    if (renderedTruthKeyRef.current === targetCacheKey && !isManualReload) {
      return;
    }

    clearDebounce();
    const gen = renderGenRef.current;
    const delayMs =
      isCrossDocSwitch || isManualReload
        ? 0
        : visible
        ? TRUTH_VISIBLE_DEBOUNCE_MS
        : TRUTH_IDLE_DEBOUNCE_MS;

    if (delayMs === 0) {
      void executeTruthRender(targetCacheKey, gen, isManualReload);
    } else {
      debounceTimerRef.current = window.setTimeout(() => {
        debounceTimerRef.current = null;
        void executeTruthRender(targetCacheKey, gen, false);
      }, delayMs);
    }
  }, [
    docIdentityKey,
    docKey,
    targetCacheKey,
    corruptError,
    reloadNonce,
    isAgentRunning,
    forceApprox,
    visible,
    clearDebounce,
    executeTruthRender,
  ]);

  // Effect 2: Flush pending truth render immediately when user switches to "页面" tab.
  useEffect(() => {
    const wasVisible = prevVisibleRef.current;
    prevVisibleRef.current = visible;
    if (!isTauriRuntime() || corruptError || forceApprox || isAgentRunning) return;

    if (
      visible &&
      !wasVisible &&
      renderedTruthKeyRef.current !== targetCacheKey &&
      inProgressTruthKeyRef.current !== targetCacheKey
    ) {
      clearDebounce();
      void executeTruthRender(targetCacheKey, renderGenRef.current, false);
    }
  }, [
    visible,
    corruptError,
    forceApprox,
    isAgentRunning,
    targetCacheKey,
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

  const handleLoadStateChange = useCallback(
    (s: { loading: boolean; updating: boolean; error: string | null }) => {
      setSurfaceLoading(s.loading);
      setSurfaceUpdating(s.updating);
      if (s.error) {
        setTruthError(s.error);
        setRenderMode("approx");
        setDegradedReason(s.error);
      }
    },
    []
  );

  const hiddenContainerProps = !visible
    ? ({
        "aria-hidden": true,
        inert: true,
        style: {
          position: "absolute",
          inset: 0,
          visibility: "hidden",
          pointerEvents: "none",
          zIndex: -10,
          contain: "layout paint style",
        },
      } as const)
    : {};

  const isTruth = effectiveMode === "truth";
  const engineBadgeLabel = isTruth
    ? formatTruthRenderBadge({
        engine: truthPdf?.engine ?? enginesStatus?.activeEngine?.kind,
        engineVersion: truthPdf?.engineVersion ?? enginesStatus?.activeEngine?.version,
        cached: truthPdf?.cached,
        durationMs: truthPdf?.durationMs,
      })
    : "近似预览";

  const activeLoading = isTruth
    ? truthLoading || surfaceLoading
    : approx.loading;
  const activeUpdating = isTruth
    ? truthUpdating || surfaceUpdating
    : approx.updating;
  const activePagesCount = isTruth ? truthPagesCount : approx.pageCount;
  const activeCurrentPage = isTruth
    ? truthCurrentPage
    : approx.viewport.currentPage;
  const activeZoom = isTruth ? truthMeasuredScale : approx.viewport.zoom;
  const activeError = isTruth ? truthError : approx.error;

  const approxScaledWidth =
    approx.viewport.naturalSize.width > 0
      ? Math.ceil(approx.viewport.naturalSize.width * approx.viewport.zoom)
      : undefined;
  const approxScaledHeight =
    approx.viewport.naturalSize.height > 0
      ? Math.ceil(approx.viewport.naturalSize.height * approx.viewport.zoom)
      : undefined;

  return (
    <div
      {...hiddenContainerProps}
      className={
        visible
          ? "flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden bg-[#F2F3F5]"
          : "no-print flex flex-col overflow-hidden bg-[#F2F3F5]"
      }
    >
      {visible && corruptError ? (
        <LiveOdDocxCorruptFallback
          corruptError={corruptError}
          onSwitchToSource={onSwitchToSource}
        />
      ) : (
        <>
          <LiveOdDocxToolbar
            fileName={fileName}
            activeStyleName={activeStyle.name}
            mode={effectiveMode}
            engineBadgeLabel={engineBadgeLabel}
            degradedReason={degradedReason}
            error={activeError}
            pageCount={activePagesCount}
            currentPage={activeCurrentPage}
            loading={activeLoading}
            updating={activeUpdating}
            statusLabel={isTruth ? stageLabel : null}
            zoom={activeZoom}
            canFitWidth={
              isTruth
                ? activePagesCount > 0
                : approx.viewport.naturalSize.width > 0
            }
            canSwitchToTruth={Boolean(isTauriRuntime() && enginesStatus?.available)}
            onToggleMode={() => {
              if (effectiveMode === "truth") {
                setForceApprox(true);
              } else {
                setForceApprox(false);
                if (renderedTruthKeyRef.current === targetCacheKey && truthPdf) {
                  setRenderMode("truth");
                } else {
                  setReloadNonce((n) => n + 1);
                }
              }
            }}
            onZoomOut={() => {
              if (isTruth) {
                setTruthScaleMode(clampPdfZoom(truthMeasuredScale - PDF_ZOOM_STEP));
              } else {
                approx.viewport.zoomOut();
              }
            }}
            onZoomReset={() => {
              if (isTruth) {
                setTruthScaleMode(1);
              } else {
                approx.viewport.zoomReset();
              }
            }}
            onZoomIn={() => {
              if (isTruth) {
                setTruthScaleMode(clampPdfZoom(truthMeasuredScale + PDF_ZOOM_STEP));
              } else {
                approx.viewport.zoomIn();
              }
            }}
            onFitWidth={() => {
              if (isTruth) {
                setTruthScaleMode("page-width");
                setFitWidthNonce((n) => n + 1);
              } else {
                approx.viewport.fitWidthAction();
              }
            }}
            onReload={() => setReloadNonce((n) => n + 1)}
          />

          <div className="flex-1 min-h-0 relative overflow-hidden">
            {visible && activeLoading && activePagesCount === 0 && (
              <div className="absolute inset-0 z-10 flex items-center justify-center gap-2 bg-[#F2F3F5]/85 backdrop-blur-[1px] text-xs font-medium text-zinc-500">
                <Loader2 className="w-4 h-4 animate-spin text-indigo-600" />
                <span>
                  {isTruth
                    ? stageLabel ?? "正在调用本机引擎生成真值页面预览..."
                    : "正在渲染近似 DOCX 预览..."}
                </span>
              </div>
            )}

            {isTruth ? (
              <PdfJsSurface
                pdfPath={truthPdf?.pdfPath ?? null}
                resetKey={docIdentityKey}
                reloadNonce={reloadNonce}
                visible={visible}
                scaleMode={truthScaleMode}
                fitWidthNonce={fitWidthNonce}
                onScaleChange={setTruthMeasuredScale}
                onPagesCountChange={setTruthPagesCount}
                onCurrentPageChange={setTruthCurrentPage}
                onLoadStateChange={handleLoadStateChange}
              />
            ) : (
              <div
                ref={approx.viewport.scrollRef}
                className="h-full w-full overflow-auto py-8 px-6"
              >
                {approx.error && (
                  <div className="max-w-lg mx-auto mt-10 p-4 rounded-xl bg-rose-50/90 border border-rose-200/80 text-xs text-rose-700 leading-relaxed">
                    {approx.error}
                  </div>
                )}
                <div
                  style={{
                    width: approxScaledWidth ? `${approxScaledWidth}px` : undefined,
                    height: approxScaledHeight
                      ? `${approxScaledHeight}px`
                      : undefined,
                    margin: "0 auto",
                    position: "relative",
                    display: approx.error ? "none" : undefined,
                  }}
                >
                  <div
                    style={{
                      width:
                        approx.viewport.naturalSize.width > 0
                          ? `${approx.viewport.naturalSize.width}px`
                          : undefined,
                      transform: `scale(${approx.viewport.zoom})`,
                      transformOrigin: "top left",
                      opacity: approx.loading && approx.pageCount === 0 ? 0 : 1,
                      position: "relative",
                    }}
                    className="transition-opacity duration-150"
                  >
                    <div
                      ref={approx.viewport.hostRef}
                      className="onedoc-docx-host select-text"
                    />
                    <div
                      ref={approx.stagingRef}
                      aria-hidden="true"
                      className="onedoc-docx-host"
                      style={{
                        position: "absolute",
                        top: 0,
                        left: 0,
                        visibility: "hidden",
                        pointerEvents: "none",
                        zIndex: -1,
                      }}
                    />
                  </div>
                </div>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
