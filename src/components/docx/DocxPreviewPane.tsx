import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import {
  clampPdfZoom,
  formatEngineFullName,
  formatEngineShortName,
  formatRenderStageLabel,
  formatTruthRenderBadge,
  PDF_ZOOM_STEP,
} from "../../lib/renderDisplay";
import {
  cancelRender,
  getRenderEngines,
  isTauriRuntime,
  openLocalFile,
  renderDocxPdf,
  subscribeRenderProgress,
} from "../../lib/tauri";
import { useAppStore } from "../../store/useAppStore";
import type {
  RenderEngineKind,
  RenderEnginePreference,
  RenderEnginesStatus,
  RenderMarkupMode,
} from "../../types/document";
import {
  PdfJsSurface,
  type PdfSurfaceLoadState,
  type PdfZoomMode,
} from "../pdf/PdfJsSurface";
import { DocxConvertModal } from "./DocxConvertModal";
import { DocxPreviewChrome } from "./DocxPreviewChrome";
import { MAX_DOCX_ZOOM, MIN_DOCX_ZOOM } from "./useDocxViewport";
import { useExternalApproxDocx } from "./useExternalApproxDocx";
import "../docx-preview.css";

interface DocxPreviewPaneProps {
  filePath: string;
  fileName: string;
}

interface TruthPdfState {
  pdfPath: string;
  engine?: RenderEngineKind;
  engineVersion?: string;
  cached: boolean;
  durationMs: number;
}

export function DocxPreviewPane({ filePath, fileName }: DocxPreviewPaneProps) {
  const renderGenRef = useRef(0);
  const requestSeqRef = useRef(0);
  const activeRequestIdRef = useRef<number | null>(null);
  const prevDocKeyRef = useRef<string | null>(null);
  const prevReloadNonceRef = useRef(0);
  const renderedDocKeyRef = useRef<string | null>(null);

  const [enginesStatus, setEnginesStatus] =
    useState<RenderEnginesStatus | null>(null);
  const [renderMode, setRenderMode] = useState<"truth" | "approx">(() =>
    isTauriRuntime() ? "truth" : "approx"
  );
  const [forceApprox, setForceApprox] = useState(false);

  const [truthPdf, setTruthPdf] = useState<TruthPdfState | null>(null);
  const truthPdfRef = useRef<TruthPdfState | null>(null);
  truthPdfRef.current = truthPdf;

  const [truthLoading, setTruthLoading] = useState(false);
  const [truthUpdating, setTruthUpdating] = useState(false);
  const [truthError, setTruthError] = useState<string | null>(null);
  const truthErrorRef = useRef<string | null>(null);
  truthErrorRef.current = truthError;

  const [stageLabel, setStageLabel] = useState<string | null>(null);
  const [degradedReason, setDegradedReason] = useState<string | null>(null);
  const [needsUserOpenInWord, setNeedsUserOpenInWord] = useState(false);
  const [pdfVisualNonce, setPdfVisualNonce] = useState(0);

  const [pdfZoomMode, setPdfZoomMode] = useState<PdfZoomMode>("page-width");
  const [measuredPdfScale, setMeasuredPdfScale] = useState(1);
  const [fitWidthNonce, setFitWidthNonce] = useState(0);
  const [pdfPageCount, setPdfPageCount] = useState(0);
  const [pdfCurrentPage, setPdfCurrentPage] = useState(1);
  const [pdfLoadState, setPdfLoadState] = useState<PdfSurfaceLoadState>({
    loading: false,
    updating: false,
    error: null,
  });

  const [convertModalOpen, setConvertModalOpen] = useState(false);
  const [openingSystemWord, setOpeningSystemWord] = useState(false);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [markupMode, setMarkupMode] = useState<RenderMarkupMode>("final");

  const openTemplateStudio = useAppStore((s) => s.openTemplateStudio);
  const showToast = useAppStore((s) => s.showToast);
  const renderEnginePreference = useAppStore((s) => s.renderEnginePreference);
  const setRenderEnginePreference = useAppStore(
    (s) => s.setRenderEnginePreference
  );
  const prevEnginePrefRef = useRef<RenderEnginePreference>(
    renderEnginePreference
  );
  const prevMarkupModeRef = useRef<RenderMarkupMode>(markupMode);

  const docKey = `docx:${filePath}`;
  const targetRenderKey = `${docKey}::${renderEnginePreference}::${markupMode}`;
  const docKeyRef = useRef(docKey);
  docKeyRef.current = docKey;

  const enginesRef = useRef<RenderEnginesStatus | null>(null);
  enginesRef.current = enginesStatus;

  const effectiveMode: "truth" | "approx" =
    forceApprox || !isTauriRuntime() ? "approx" : renderMode;

  const approx = useExternalApproxDocx({
    active: effectiveMode === "approx",
    filePath,
    reloadNonce,
  });

  const handleCreateTemplateFromWord = () => {
    openTemplateStudio({
      mode: "create_from_word",
      sourceDocxPath: filePath,
    });
  };

  const handleOpenExternal = async (app?: RenderEngineKind) => {
    if (!isTauriRuntime() || openingSystemWord) return;
    setOpeningSystemWord(true);
    try {
      await (app ? openLocalFile(filePath, app) : openLocalFile(filePath));
    } catch (e) {
      showToast("error", `无法在外部应用中打开文件: ${String(e)}`);
    } finally {
      setOpeningSystemWord(false);
    }
  };

  const handleSelectRenderEngine = (pref: RenderEnginePreference) => {
    renderedDocKeyRef.current = null;
    setForceApprox(false);
    setTruthError(null);
    setDegradedReason(null);
    setNeedsUserOpenInWord(false);
    if (isTauriRuntime()) {
      setRenderMode("truth");
    }
    if (pref === renderEnginePreference) {
      setReloadNonce((n) => n + 1);
    } else {
      setRenderEnginePreference(pref);
    }
  };

  useEffect(() => {
    if (prevDocKeyRef.current && prevDocKeyRef.current !== docKey) {
      if (isTauriRuntime()) {
        void cancelRender(prevDocKeyRef.current);
      }
      renderedDocKeyRef.current = null;
      setConvertModalOpen(false);
      setTruthPdf(null);
      setTruthError(null);
      setStageLabel(null);
      setDegradedReason(null);
      setNeedsUserOpenInWord(false);
      setForceApprox(false);
      setPdfPageCount(0);
      setPdfCurrentPage(1);
      setPdfZoomMode("page-width");
      setMeasuredPdfScale(1);
      setMarkupMode("final");
      setRenderMode(isTauriRuntime() ? "truth" : "approx");
    }
    prevDocKeyRef.current = docKey;
  }, [docKey]);

  useEffect(() => {
    return () => {
      renderGenRef.current += 1;
      if (isTauriRuntime()) {
        void cancelRender(docKeyRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let active = true;
    let unlisten: (() => void) | undefined;

    void subscribeRenderProgress((ev) => {
      if (!active || ev.docKey !== docKeyRef.current) return;
      if (
        activeRequestIdRef.current !== null &&
        ev.requestId !== undefined &&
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

  // Truth-grade DOCX -> PDF render pipeline (fields="none" keeps external fields untouched).
  useEffect(() => {
    const isEngineSwitch = prevEnginePrefRef.current !== renderEnginePreference;
    const isMarkupSwitch = prevMarkupModeRef.current !== markupMode;
    prevEnginePrefRef.current = renderEnginePreference;
    prevMarkupModeRef.current = markupMode;
    const forceEngineProbe =
      reloadNonce > prevReloadNonceRef.current || isEngineSwitch;
    prevReloadNonceRef.current = reloadNonce;

    if (!isTauriRuntime()) {
      setRenderMode("approx");
      setDegradedReason(null);
      return;
    }

    if (isEngineSwitch || isMarkupSwitch) {
      void cancelRender(docKey).catch(() => {});
      renderedDocKeyRef.current = null;
    }

    if (forceApprox) {
      setRenderMode("approx");
      return;
    }

    const gen = ++renderGenRef.current;
    let disposed = false;

    const run = async () => {
      setTruthError(null);
      setTruthLoading(true);
      if (truthPdfRef.current?.pdfPath) {
        setTruthUpdating(true);
      }

      try {
        let status = enginesRef.current;
        if (!status || forceEngineProbe) {
          status = await getRenderEngines();
          if (disposed || renderGenRef.current !== gen) return;
          setEnginesStatus(status);
        }

        if (renderEnginePreference !== "auto") {
          const hasSelected = status.engines.some(
            (e) => e.kind === renderEnginePreference
          );
          if (!hasSelected) {
            setRenderMode("approx");
            setNeedsUserOpenInWord(false);
            setDegradedReason(
              `未检测到已选择的渲染引擎（${formatEngineFullName(renderEnginePreference)}），请切换为「跟随系统默认」或其他可用引擎`
            );
            return;
          }
        } else {
          if (!status.available) {
            setRenderMode("approx");
            setNeedsUserOpenInWord(false);
            setDegradedReason(
              status.fallbackHint ??
                "未检测到 Microsoft Word、WPS Office 或 LibreOffice，已切换近似预览"
            );
            return;
          }
          if (status.circuitBroken && !forceEngineProbe) {
            setRenderMode("approx");
            setNeedsUserOpenInWord(false);
            setDegradedReason(
              status.circuitReason ?? "真值渲染连续失败触发熔断，已切换近似预览"
            );
            return;
          }
        }

        const requestId = ++requestSeqRef.current;
        activeRequestIdRef.current = requestId;
        const res = await renderDocxPdf({
          docKey,
          requestId,
          docxPath: filePath,
          markup: markupMode,
          fields: "none",
          ...(renderEnginePreference !== "auto"
            ? { engine: renderEnginePreference }
            : {}),
        });

        if (disposed || renderGenRef.current !== gen) return;
        if (res.cancelled || res.superseded) return;

        if (!res.ok || !res.pdfPath || res.degradedToApprox) {
          renderedDocKeyRef.current = null;
          setRenderMode("approx");
          setNeedsUserOpenInWord(Boolean(res.needsUserOpenInWord));
          setDegradedReason(
            res.needsUserOpenInWord
              ? res.error ??
                  "渲染引擎连续异常，建议在外部应用中打开一次，已切换近似预览"
              : res.error ?? "真值渲染失败，已平滑回落到近似预览"
          );
          return;
        }

        const prevPdfPath = truthPdfRef.current?.pdfPath;
        renderedDocKeyRef.current = targetRenderKey;
        setTruthPdf({
          pdfPath: res.pdfPath,
          engine: res.engine,
          engineVersion: res.engineVersion,
          cached: res.cached,
          durationMs: res.durationMs,
        });
        if (prevPdfPath && prevPdfPath === res.pdfPath) {
          setPdfVisualNonce((n) => n + 1);
        }
        setRenderMode("truth");
        setDegradedReason(null);
        setNeedsUserOpenInWord(false);
      } catch (e) {
        if (disposed || renderGenRef.current !== gen) return;
        renderedDocKeyRef.current = null;
        setTruthError(`真值渲染失败: ${String(e)}`);
        setRenderMode("approx");
        setDegradedReason(`真值引擎异常，已平滑回落到近似预览（${String(e)}）`);
      } finally {
        if (!disposed && renderGenRef.current === gen) {
          setTruthLoading(false);
          setTruthUpdating(false);
          setStageLabel(null);
        }
      }
    };

    void run();

    return () => {
      disposed = true;
    };
  }, [
    docKey,
    targetRenderKey,
    filePath,
    forceApprox,
    reloadNonce,
    renderEnginePreference,
    markupMode,
  ]);

  const handlePdfLoadStateChange = useCallback((state: PdfSurfaceLoadState) => {
    setPdfLoadState(state);
    if (state.error) {
      renderedDocKeyRef.current = null;
      setTruthPdf(null);
      setTruthError(state.error);
      setRenderMode("approx");
      setDegradedReason(`PDF 渲染表面加载失败，已平滑回落到近似预览（${state.error}）`);
    }
  }, []);

  const isTruth = effectiveMode === "truth";
  const pageCount = isTruth ? pdfPageCount : approx.pageCount;
  const currentPage = isTruth ? pdfCurrentPage : approx.viewport.currentPage;
  const activeZoom = isTruth ? measuredPdfScale : approx.viewport.zoom;
  const isBusy = isTruth
    ? truthLoading || truthUpdating || pdfLoadState.loading || pdfLoadState.updating
    : approx.loading;

  const approxScaledWidth =
    approx.viewport.naturalSize.width > 0
      ? Math.ceil(approx.viewport.naturalSize.width * approx.viewport.zoom)
      : undefined;
  const approxScaledHeight =
    approx.viewport.naturalSize.height > 0
      ? Math.ceil(approx.viewport.naturalSize.height * approx.viewport.zoom)
      : undefined;

  const engineBadgeLabel = truthPdf?.engine
    ? formatTruthRenderBadge({
        engine: truthPdf.engine,
        engineVersion: truthPdf.engineVersion,
        durationMs: truthPdf.durationMs,
        cached: truthPdf.cached,
      })
    : renderEnginePreference !== "auto"
    ? formatEngineShortName(renderEnginePreference)
    : "真值引擎待命";

  const canToggleTruth = Boolean(
    isTauriRuntime() &&
      (enginesStatus?.available ||
        (renderEnginePreference !== "auto" &&
          enginesStatus?.engines.some((e) => e.kind === renderEnginePreference)))
  );

  const handleToggleMode = () => {
    if (isTruth) {
      setForceApprox(true);
      setRenderMode("approx");
      setDegradedReason("已手动切换至近似预览（不依赖系统排版引擎）");
    } else {
      setForceApprox(false);
      setTruthError(null);
      setDegradedReason(null);
      if (
        renderedDocKeyRef.current === targetRenderKey &&
        truthPdfRef.current &&
        !truthErrorRef.current
      ) {
        setRenderMode("truth");
      } else {
        renderedDocKeyRef.current = null;
        setRenderMode("truth");
        setReloadNonce((n) => n + 1);
      }
    }
  };

  const handleReload = () => {
    renderedDocKeyRef.current = null;
    setTruthError(null);
    setDegradedReason(null);
    if (!forceApprox && isTauriRuntime()) {
      setRenderMode("truth");
    }
    setReloadNonce((n) => n + 1);
  };

  return (
    <main className="flex-1 min-w-0 h-full flex flex-col overflow-hidden bg-[#F2F4F7]">
      <DocxPreviewChrome
        fileName={fileName}
        mode={effectiveMode}
        markupMode={markupMode}
        engineBadgeLabel={engineBadgeLabel}
        degradedReason={degradedReason}
        pageCount={pageCount}
        currentPage={currentPage}
        isBusy={isBusy}
        stageLabel={stageLabel}
        zoom={activeZoom}
        minZoom={isTruth ? undefined : MIN_DOCX_ZOOM}
        maxZoom={isTruth ? undefined : MAX_DOCX_ZOOM}
        canFitWidth={isTruth || approx.viewport.naturalSize.width > 0}
        canToggleTruth={canToggleTruth}
        needsUserOpenInWord={needsUserOpenInWord}
        openingSystemWord={openingSystemWord}
        analyzingStyle={false}
        enginesStatus={enginesStatus}
        renderEnginePreference={renderEnginePreference}
        onSelectRenderEngine={handleSelectRenderEngine}
        onToggleMode={handleToggleMode}
        onToggleMarkupMode={() =>
          setMarkupMode((m) => (m === "final" ? "all" : "final"))
        }
        onReload={handleReload}
        onZoomOut={() => {
          if (isTruth) {
            setPdfZoomMode(clampPdfZoom(measuredPdfScale - PDF_ZOOM_STEP));
          } else {
            approx.viewport.zoomOut();
          }
        }}
        onZoomReset={() => {
          if (isTruth) {
            setPdfZoomMode(1);
          } else {
            approx.viewport.zoomReset();
          }
        }}
        onZoomIn={() => {
          if (isTruth) {
            setPdfZoomMode(clampPdfZoom(measuredPdfScale + PDF_ZOOM_STEP));
          } else {
            approx.viewport.zoomIn();
          }
        }}
        onFitWidth={() => {
          if (isTruth) {
            setPdfZoomMode("page-width");
            setFitWidthNonce((n) => n + 1);
          } else {
            approx.viewport.fitWidthAction();
          }
        }}
        onOpenExternal={(app) => void handleOpenExternal(app)}
        onExtractStyle={handleCreateTemplateFromWord}
        onOpenConvertModal={() => setConvertModalOpen(true)}
      />

      <DocxConvertModal
        open={convertModalOpen}
        filePath={filePath}
        fileName={fileName}
        onClose={() => setConvertModalOpen(false)}
      />

      <div className="flex-1 min-h-0 relative overflow-hidden">
        {isTruth ? (
          <>
            {(truthLoading || pdfLoadState.loading) &&
              !truthPdf?.pdfPath &&
              !truthError && (
                <div className="absolute inset-0 z-10 flex items-center justify-center gap-2 bg-[#F2F4F7]/90 text-xs font-medium text-[#475569]">
                  <Loader2 className="w-4 h-4 animate-spin text-[#2563EB]" strokeWidth={1.5} />
                  <span>{stageLabel ?? "正在使用本地排版引擎生成真值预览..."}</span>
                </div>
              )}

            <PdfJsSurface
              pdfPath={truthPdf?.pdfPath ?? null}
              resetKey={filePath}
              reloadNonce={pdfVisualNonce}
              scaleMode={pdfZoomMode}
              fitWidthNonce={fitWidthNonce}
              onScaleChange={setMeasuredPdfScale}
              onPagesCountChange={setPdfPageCount}
              onCurrentPageChange={setPdfCurrentPage}
              onLoadStateChange={handlePdfLoadStateChange}
            />
          </>
        ) : (
          <>
            {approx.loading && (
              <div className="absolute inset-0 z-10 flex items-center justify-center gap-2 bg-[#F2F4F7]/90 text-xs font-medium text-[#475569]">
                <Loader2 className="w-4 h-4 animate-spin text-[#2563EB]" strokeWidth={1.5} />
                <span>正在解析并分页渲染 Word 文档...</span>
              </div>
            )}

            <div
              ref={approx.viewport.scrollRef}
              className="h-full w-full overflow-auto py-8 px-6"
            >
              {approx.error && (
                <div className="max-w-lg mx-auto mt-10 p-4 rounded-xl bg-[#FDECEE] border border-[#F5C2C8] text-xs text-[#C2253A] leading-relaxed">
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
                    opacity: approx.loading ? 0 : 1,
                  }}
                  className="transition-opacity duration-150"
                >
                  <div
                    ref={approx.viewport.hostRef}
                    className="onedoc-docx-host select-text"
                  />
                </div>
              </div>
            </div>
          </>
        )}
      </div>
    </main>
  );
}
