import { useCallback, useEffect, useRef, useState } from "react";
import { renderAsync } from "docx-preview";
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  FileOutput,
  FilePenLine,
  Layers,
  Loader2,
  Lock,
  Maximize2,
  RefreshCw,
  Sparkles,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import {
  paginateDocxContainer,
  waitForDocxResources,
} from "../../lib/paginator";
import {
  clampPdfZoom,
  formatRenderStageLabel,
  formatTruthRenderBadge,
  MAX_PDF_ZOOM,
  MIN_PDF_ZOOM,
  PDF_ZOOM_STEP,
} from "../../lib/renderDisplay";
import {
  cancelRender,
  getRenderEngines,
  isTauriRuntime,
  openLocalFile,
  readFileBase64,
  renderDocxPdf,
  subscribeRenderProgress,
} from "../../lib/tauri";
import { useAppStore } from "../../store/useAppStore";
import type {
  RenderEngineKind,
  RenderEnginesStatus,
} from "../../types/document";
import {
  PdfJsSurface,
  type PdfSurfaceLoadState,
  type PdfZoomMode,
} from "../pdf/PdfJsSurface";
import { DocxConvertModal } from "./DocxConvertModal";
import { DocxPatchModal } from "./DocxPatchModal";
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

function base64ToUint8Array(base64: string): Uint8Array {
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

export function DocxPreviewPane({ filePath, fileName }: DocxPreviewPaneProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const renderGenRef = useRef(0);
  const requestSeqRef = useRef(0);
  const activeRequestIdRef = useRef<number | null>(null);
  const prevDocKeyRef = useRef<string | null>(null);
  const prevReloadNonceRef = useRef(0);

  const [enginesStatus, setEnginesStatus] =
    useState<RenderEnginesStatus | null>(null);
  const [renderMode, setRenderMode] = useState<"truth" | "approx">(() =>
    isTauriRuntime() ? "truth" : "approx"
  );
  const [forceApprox, setForceApprox] = useState(false);

  const [truthPdf, setTruthPdf] = useState<TruthPdfState | null>(null);
  const [truthLoading, setTruthLoading] = useState(false);
  const [truthUpdating, setTruthUpdating] = useState(false);
  const [truthError, setTruthError] = useState<string | null>(null);
  const [stageLabel, setStageLabel] = useState<string | null>(null);
  const [degradedReason, setDegradedReason] = useState<string | null>(null);
  const [needsUserOpenInWord, setNeedsUserOpenInWord] = useState(false);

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

  const [approxLoading, setApproxLoading] = useState(false);
  const [approxError, setApproxError] = useState<string | null>(null);
  const [approxZoom, setApproxZoom] = useState(0.9);
  const [approxPageCount, setApproxPageCount] = useState(0);
  const [approxCurrentPage, setApproxCurrentPage] = useState(1);
  const [naturalSize, setNaturalSize] = useState<{
    width: number;
    height: number;
  }>({ width: 0, height: 0 });

  const [patchModalOpen, setPatchModalOpen] = useState(false);
  const [convertModalOpen, setConvertModalOpen] = useState(false);
  const [analyzingStyle, setAnalyzingStyle] = useState(false);
  const [openingSystemWord, setOpeningSystemWord] = useState(false);
  const [reloadNonce, setReloadNonce] = useState(0);

  const startAnalyzeDocxForStyle = useAppStore(
    (s) => s.startAnalyzeDocxForStyle
  );
  const showToast = useAppStore((s) => s.showToast);

  const docKey = `docx:${filePath}`;
  const docKeyRef = useRef(docKey);
  docKeyRef.current = docKey;

  const handleExtractStyle = async () => {
    setAnalyzingStyle(true);
    try {
      await startAnalyzeDocxForStyle(filePath);
    } finally {
      setAnalyzingStyle(false);
    }
  };

  const handleOpenInSystemWord = async () => {
    if (!isTauriRuntime() || openingSystemWord) return;
    setOpeningSystemWord(true);
    try {
      await openLocalFile(filePath);
    } catch (e) {
      showToast("error", `无法在系统应用中打开文件: ${String(e)}`);
    } finally {
      setOpeningSystemWord(false);
    }
  };

  const measureNaturalSize = useCallback(() => {
    const host = hostRef.current;
    if (!host) return { width: 0, height: 0 };
    const wrapper = host.querySelector<HTMLElement>(".docx-wrapper");
    const target = wrapper ?? host;
    const sections = target.querySelectorAll<HTMLElement>(":scope > section.docx");
    let maxSectionWidth = 0;
    sections.forEach((sec) => {
      if (sec.offsetWidth > maxSectionWidth) {
        maxSectionWidth = sec.offsetWidth;
      }
    });
    const width =
      maxSectionWidth > 0
        ? maxSectionWidth
        : Math.max(target.offsetWidth, target.scrollWidth);
    const height = Math.max(target.offsetHeight, target.scrollHeight);
    if (width > 0 && height > 0) {
      setNaturalSize((prev) =>
        Math.abs(prev.width - width) < 1 && Math.abs(prev.height - height) < 1
          ? prev
          : { width, height }
      );
    }
    return { width, height };
  }, []);

  const fitApproxToWidth = useCallback(
    (explicitDocWidth?: number) => {
      const viewport = scrollRef.current;
      const docWidth = explicitDocWidth ?? naturalSize.width;
      if (!viewport || docWidth <= 0) return;
      const availableWidth = Math.max(240, viewport.clientWidth - 64);
      setApproxZoom(clampPdfZoom(Math.min(1, availableWidth / docWidth)));
    },
    [naturalSize.width]
  );

  // Cancel any active backend render when switching away from a file or unmounting.
  useEffect(() => {
    if (prevDocKeyRef.current && prevDocKeyRef.current !== docKey) {
      if (isTauriRuntime()) {
        void cancelRender(prevDocKeyRef.current);
      }
      setConvertModalOpen(false);
      setPatchModalOpen(false);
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
      setApproxPageCount(0);
      setApproxCurrentPage(1);
      setApproxError(null);
      setNaturalSize({ width: 0, height: 0 });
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

  // Subscribe to backend render stage progress notifications.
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

  // Truth-grade DOCX -> PDF render pipeline (fields="none" so read-only fields stay untouched).
  useEffect(() => {
    const forceEngineProbe = reloadNonce > prevReloadNonceRef.current;
    prevReloadNonceRef.current = reloadNonce;

    if (!isTauriRuntime()) {
      setRenderMode("approx");
      setDegradedReason(null);
      return;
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
      if (truthPdf?.pdfPath) {
        setTruthUpdating(true);
      }

      try {
        let status = enginesStatus;
        if (!status || forceEngineProbe) {
          status = await getRenderEngines();
          if (disposed || renderGenRef.current !== gen) return;
          setEnginesStatus(status);
        }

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

        const requestId = ++requestSeqRef.current;
        activeRequestIdRef.current = requestId;
        const res = await renderDocxPdf({
          docKey,
          requestId,
          docxPath: filePath,
          markup: "final",
          fields: "none",
        });

        if (disposed || renderGenRef.current !== gen) return;
        if (res.cancelled || res.superseded) return;

        if (!res.ok || !res.pdfPath || res.degradedToApprox) {
          setRenderMode("approx");
          setNeedsUserOpenInWord(Boolean(res.needsUserOpenInWord));
          setDegradedReason(
            res.needsUserOpenInWord
              ? res.error ??
                  "Word 连续渲染异常，建议在系统 Word 中打开一次，已切换近似预览"
              : res.error ?? "真值渲染失败，已平滑回落到近似预览"
          );
          return;
        }

        setTruthPdf({
          pdfPath: res.pdfPath,
          engine: res.engine,
          engineVersion: res.engineVersion,
          cached: res.cached,
          durationMs: res.durationMs,
        });
        setRenderMode("truth");
        setDegradedReason(null);
        setNeedsUserOpenInWord(false);
      } catch (e) {
        if (disposed || renderGenRef.current !== gen) return;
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
    // Intentionally exclude `truthPdf` and `enginesStatus` so cache updates do not re-trigger.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docKey, filePath, forceApprox, reloadNonce]);

  // Approximate fallback renderer using docx-preview + DOM paginator (only when active).
  useEffect(() => {
    if (renderMode !== "approx") return;

    let cancelled = false;
    const renderApprox = async () => {
      if (!hostRef.current) return;
      if (!isTauriRuntime()) {
        setApproxError("当前不在 Tauri 桌面端运行时，无法读取本地 .docx 二进制流。");
        setApproxLoading(false);
        setApproxPageCount(0);
        setApproxCurrentPage(1);
        return;
      }

      setApproxLoading(true);
      setApproxError(null);
      setApproxPageCount(0);
      setApproxCurrentPage(1);
      setNaturalSize({ width: 0, height: 0 });
      hostRef.current.innerHTML = "";
      if (scrollRef.current) {
        scrollRef.current.scrollTop = 0;
        scrollRef.current.scrollLeft = 0;
      }

      try {
        const b64 = await readFileBase64(filePath);
        if (cancelled || !hostRef.current) return;
        const bytes = base64ToUint8Array(b64);

        await renderAsync(bytes.buffer, hostRef.current, undefined, {
          inWrapper: true,
          ignoreWidth: false,
          ignoreHeight: false,
          breakPages: true,
          renderHeaders: true,
          renderFooters: true,
          useBase64URL: true,
        });
        if (cancelled || !hostRef.current) return;

        await waitForDocxResources(hostRef.current);
        if (cancelled || !hostRef.current) return;

        const result = paginateDocxContainer(hostRef.current);
        if (cancelled || !hostRef.current) return;

        setApproxPageCount(result.pageCount);
        setApproxCurrentPage(result.pageCount > 0 ? 1 : 0);

        const measured = measureNaturalSize();
        const docWidth = measured.width || result.pageWidthPx;
        if (scrollRef.current && docWidth > 0) {
          const availableWidth = Math.max(240, scrollRef.current.clientWidth - 64);
          const fitRatio = availableWidth / docWidth;
          setApproxZoom(fitRatio < 0.9 ? clampPdfZoom(fitRatio) : 0.9);
        }
      } catch (e) {
        if (!cancelled) {
          setApproxError(`渲染 .docx 失败: ${String(e)}`);
        }
      } finally {
        if (!cancelled) setApproxLoading(false);
      }
    };

    void renderApprox();
    return () => {
      cancelled = true;
    };
  }, [renderMode, filePath, reloadNonce, measureNaturalSize]);

  // Keep approximate fallback container size synced if async content settles.
  useEffect(() => {
    if (renderMode !== "approx") return;
    const host = hostRef.current;
    if (!host || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      measureNaturalSize();
    });
    observer.observe(host);
    return () => observer.disconnect();
  }, [renderMode, measureNaturalSize]);

  // Track active page while scrolling in approximate fallback mode.
  useEffect(() => {
    if (renderMode !== "approx") return;
    const scrollEl = scrollRef.current;
    if (!scrollEl || approxPageCount <= 0) return;

    let rafId = 0;
    const updateVisiblePage = () => {
      rafId = 0;
      const host = hostRef.current;
      if (!host) return;
      const pages = host.querySelectorAll<HTMLElement>(
        ".docx-wrapper > section.docx"
      );
      if (pages.length === 0) return;

      const viewportRect = scrollEl.getBoundingClientRect();
      const focalY = viewportRect.top + viewportRect.height * 0.35;

      let activeIdx = 0;
      let bestDist = Number.POSITIVE_INFINITY;

      pages.forEach((pageEl, idx) => {
        const rect = pageEl.getBoundingClientRect();
        if (rect.top <= focalY && rect.bottom >= focalY) {
          activeIdx = idx;
          bestDist = 0;
          return;
        }
        const dist = Math.min(
          Math.abs(rect.top - focalY),
          Math.abs(rect.bottom - focalY)
        );
        if (dist < bestDist) {
          bestDist = dist;
          activeIdx = idx;
        }
      });

      setApproxCurrentPage(activeIdx + 1);
    };

    const onScroll = () => {
      if (rafId === 0) {
        rafId = requestAnimationFrame(updateVisiblePage);
      }
    };

    scrollEl.addEventListener("scroll", onScroll, { passive: true });
    updateVisiblePage();

    return () => {
      scrollEl.removeEventListener("scroll", onScroll);
      if (rafId !== 0) cancelAnimationFrame(rafId);
    };
  }, [renderMode, approxPageCount, approxZoom]);

  const isTruth = renderMode === "truth";
  const pageCount = isTruth ? pdfPageCount : approxPageCount;
  const currentPage = isTruth ? pdfCurrentPage : approxCurrentPage;
  const activeZoom = isTruth ? measuredPdfScale : approxZoom;
  const isBusy = isTruth
    ? truthLoading || truthUpdating || pdfLoadState.loading || pdfLoadState.updating
    : approxLoading;
  const activeError = isTruth ? pdfLoadState.error ?? truthError : approxError;
  const scaledWidth =
    naturalSize.width > 0 ? Math.ceil(naturalSize.width * approxZoom) : undefined;
  const scaledHeight =
    naturalSize.height > 0 ? Math.ceil(naturalSize.height * approxZoom) : undefined;

  const engineBadgeLabel = truthPdf?.engine
    ? formatTruthRenderBadge({
        engine: truthPdf.engine,
        engineVersion: truthPdf.engineVersion,
        durationMs: truthPdf.durationMs,
        cached: truthPdf.cached,
      })
    : "真值引擎待命";

  const handleToggleMode = () => {
    if (isTruth) {
      setForceApprox(true);
      setRenderMode("approx");
      setDegradedReason("已手动切换至近似预览（不依赖系统排版引擎）");
    } else {
      setForceApprox(false);
      setDegradedReason(null);
      setRenderMode("truth");
      setReloadNonce((n) => n + 1);
    }
  };

  const handleZoomOut = () => {
    if (isTruth) {
      setPdfZoomMode(clampPdfZoom(measuredPdfScale - PDF_ZOOM_STEP));
    } else {
      setApproxZoom((z) => clampPdfZoom(z - PDF_ZOOM_STEP));
    }
  };

  const handleZoomReset = () => {
    if (isTruth) {
      setPdfZoomMode(1);
    } else {
      setApproxZoom(0.9);
    }
  };

  const handleZoomIn = () => {
    if (isTruth) {
      setPdfZoomMode(clampPdfZoom(measuredPdfScale + PDF_ZOOM_STEP));
    } else {
      setApproxZoom((z) => clampPdfZoom(z + PDF_ZOOM_STEP));
    }
  };

  const handleFitWidth = () => {
    if (isTruth) {
      setPdfZoomMode("page-width");
      setFitWidthNonce((n) => n + 1);
    } else {
      fitApproxToWidth();
    }
  };

  return (
    <main className="flex-1 min-w-0 h-full flex flex-col overflow-hidden bg-[#F2F3F5]">
      <div className="no-print @container w-full h-11 shrink-0 bg-white/95 backdrop-blur-xs border-b border-zinc-200/75 px-3 flex items-center justify-between gap-2 overflow-hidden">
        <div className="flex items-center gap-1.5 min-w-0 flex-1">
          <span
            title="外部 Word 文件保持只读，OneDoc 绝不直接覆盖原 .docx 文件"
            className="inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded-md bg-amber-50/90 text-amber-800 border border-amber-200/80 shrink-0"
          >
            <Lock className="w-3 h-3 text-amber-600" />
            <span className="hidden @min-[860px]:inline">外部 DOCX · 只读</span>
            <span className="@min-[860px]:hidden">只读</span>
          </span>

          {isTruth ? (
            <span
              className="inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded-md bg-emerald-50/85 text-emerald-700 border border-emerald-200/75 shrink-0"
              title="外部真值引擎只读渲染为 PDF 预览，绝不写回原文档"
            >
              <CheckCircle2 className="w-3 h-3 text-emerald-600" />
              <span className="tabular-nums">{engineBadgeLabel}</span>
            </span>
          ) : (
            <span
              className="inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded-md bg-amber-50/90 text-amber-700 border border-amber-200/80 shrink-0"
              title={degradedReason ?? "近似预览基于内置排版推算，可能与系统 Word 分页略有差异"}
            >
              <AlertTriangle className="w-3 h-3 text-amber-600" />
              <span>近似预览</span>
            </span>
          )}

          <span
            className="text-xs font-medium text-zinc-900 truncate min-w-0 hidden @min-[700px]:inline"
            title={fileName}
          >
            {fileName}
          </span>

          {pageCount > 0 && (
            <span className="text-[11px] font-medium text-zinc-500 tabular-nums bg-zinc-100/80 border border-zinc-200/60 rounded-md px-2 py-0.5 shrink-0">
              {currentPage > 0 ? `${currentPage} / ${pageCount}` : `共 ${pageCount} 页`}
            </span>
          )}

          {isBusy && stageLabel && (
            <span className="hidden @min-[980px]:inline-flex items-center gap-1 text-[11px] text-indigo-600 shrink-0">
              <Loader2 className="w-3 h-3 animate-spin" />
              <span>{stageLabel}</span>
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={handleToggleMode}
            title={
              isTruth
                ? "切换至近似预览（离线内置分页，不依赖系统引擎）"
                : "尝试切回系统真值引擎渲染"
            }
            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium text-zinc-600 hover:text-zinc-900 bg-white hover:bg-zinc-50 border border-zinc-200/80 transition-colors cursor-pointer"
          >
            <Layers className="w-3 h-3 text-zinc-500" />
            <span>{isTruth ? "近似" : "真值"}</span>
          </button>

          <button
            type="button"
            onClick={() => setReloadNonce((n) => n + 1)}
            disabled={isBusy}
            title="重新渲染预览"
            className="p-1.5 rounded-lg text-zinc-500 hover:text-zinc-900 hover:bg-zinc-100 disabled:opacity-35 transition-colors cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isBusy ? "animate-spin" : ""}`} />
          </button>

          <div className="hidden @min-[720px]:flex items-center gap-0.5 bg-[#FAFAFB] border border-zinc-200/80 rounded-lg px-1 py-0.5">
            <button
              type="button"
              onClick={handleZoomOut}
              disabled={activeZoom <= MIN_PDF_ZOOM + 0.01}
              title="缩小"
              className="p-1 rounded text-zinc-600 hover:text-zinc-900 hover:bg-white disabled:opacity-35 cursor-pointer"
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={handleZoomReset}
              title="恢复 100% 缩放"
              className="px-1.5 text-[11px] font-medium text-zinc-600 hover:text-zinc-900 tabular-nums cursor-pointer"
            >
              {Math.round(activeZoom * 100)}%
            </button>
            <button
              type="button"
              onClick={handleZoomIn}
              disabled={activeZoom >= MAX_PDF_ZOOM - 0.01}
              title="放大"
              className="p-1 rounded text-zinc-600 hover:text-zinc-900 hover:bg-white disabled:opacity-35 cursor-pointer"
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={handleFitWidth}
              disabled={!isTruth && naturalSize.width <= 0}
              title="适应宽度"
              className="p-1 rounded text-zinc-600 hover:text-zinc-900 hover:bg-white disabled:opacity-35 cursor-pointer"
            >
              <Maximize2 className="w-3 h-3" />
            </button>
          </div>

          <div className="hidden @min-[720px]:block h-4 w-px bg-zinc-200/80 mx-0.5" />

          <button
            type="button"
            disabled={!isTauriRuntime() || openingSystemWord}
            onClick={() => void handleOpenInSystemWord()}
            title="使用系统默认应用（如 Microsoft Word / WPS）打开原文件"
            className={`flex items-center gap-1 px-2 py-1.5 rounded-lg text-xs font-medium border transition-colors cursor-pointer disabled:opacity-45 ${
              needsUserOpenInWord
                ? "bg-amber-50 hover:bg-amber-100 text-amber-800 border-amber-300"
                : "bg-white hover:bg-zinc-50 text-zinc-700 border-zinc-200/85"
            }`}
          >
            <ExternalLink className="w-3.5 h-3.5 shrink-0" />
            <span className="hidden @min-[1080px]:inline">在系统 Word 中打开</span>
            <span className="@min-[1080px]:hidden">系统打开</span>
          </button>

          <button
            type="button"
            disabled={analyzingStyle}
            onClick={() => void handleExtractStyle()}
            title="从该 .docx 提取版式与字体样式，保存为 OneDoc 样式预设"
            className="flex items-center gap-1 px-2 py-1.5 rounded-lg text-xs font-medium bg-indigo-50/85 hover:bg-indigo-100/80 disabled:opacity-50 text-indigo-700 border border-indigo-200/75 transition-colors cursor-pointer"
          >
            <Sparkles className="w-3.5 h-3.5 shrink-0" />
            <span className="hidden @min-[960px]:inline">
              {analyzingStyle ? "分析中..." : "提取样式"}
            </span>
            <span className="@min-[960px]:hidden">
              {analyzingStyle ? "分析中" : "提样式"}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setConvertModalOpen(true)}
            title="将此 .docx 转换为全新的 OneDoc (.od) 可编辑文档（原 .docx 绝不被修改）"
            className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-zinc-900 hover:bg-zinc-800 text-white shadow-xs transition-colors cursor-pointer"
          >
            <FileOutput className="w-3.5 h-3.5 shrink-0" />
            <span className="hidden @min-[920px]:inline">转为 .od 文档</span>
            <span className="@min-[920px]:hidden">转 .od</span>
          </button>

          <button
            type="button"
            onClick={() => setPatchModalOpen(true)}
            title="保留原 .docx 格式，以 Word 修订痕迹或批注方式输出新副本"
            className="flex items-center gap-1 px-2 py-1.5 rounded-lg text-xs font-medium bg-white hover:bg-zinc-50 text-zinc-700 border border-zinc-200/85 transition-colors cursor-pointer"
          >
            <FilePenLine className="w-3.5 h-3.5 shrink-0 text-indigo-600" />
            <span className="hidden @min-[960px]:inline">无损修订 / 批注</span>
            <span className="@min-[960px]:hidden">修订批注</span>
          </button>
        </div>
      </div>

      {!isTruth && degradedReason && (
        <div className="no-print px-4 py-1.5 bg-amber-50/95 border-b border-amber-200/80 text-[11px] text-amber-800 flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-1.5 min-w-0">
            <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
            <span className="truncate">{degradedReason}</span>
          </div>
          {needsUserOpenInWord && isTauriRuntime() && (
            <button
              type="button"
              onClick={() => void handleOpenInSystemWord()}
              className="text-[11px] font-medium text-amber-900 underline underline-offset-2 shrink-0 cursor-pointer"
            >
              在系统 Word 中打开
            </button>
          )}
        </div>
      )}

      <DocxConvertModal
        open={convertModalOpen}
        filePath={filePath}
        fileName={fileName}
        onClose={() => setConvertModalOpen(false)}
      />

      <DocxPatchModal
        open={patchModalOpen}
        filePath={filePath}
        fileName={fileName}
        onClose={() => setPatchModalOpen(false)}
        onPatched={(outPath) => {
          if (outPath === filePath) {
            setReloadNonce((n) => n + 1);
          }
        }}
      />

      <div className="flex-1 min-h-0 relative overflow-hidden">
        {isTruth && (
          <>
            {(truthLoading || pdfLoadState.loading) && !truthPdf?.pdfPath && !activeError && (
              <div className="absolute inset-0 z-10 flex items-center justify-center gap-2 bg-[#F2F3F5]/85 backdrop-blur-[1px] text-xs font-medium text-zinc-500">
                <Loader2 className="w-4 h-4 animate-spin text-indigo-600" />
                <span>{stageLabel ?? "正在使用本地排版引擎生成真值预览..."}</span>
              </div>
            )}

            {activeError && (
              <div className="absolute inset-x-0 top-6 z-20 px-6 pointer-events-none">
                <div className="max-w-lg mx-auto p-4 rounded-xl bg-rose-50/95 border border-rose-200/80 text-xs text-rose-700 leading-relaxed pointer-events-auto">
                  {activeError}
                </div>
              </div>
            )}

            <PdfJsSurface
              pdfPath={truthPdf?.pdfPath ?? null}
              resetKey={filePath}
              reloadNonce={reloadNonce}
              scaleMode={pdfZoomMode}
              fitWidthNonce={fitWidthNonce}
              onScaleChange={setMeasuredPdfScale}
              onPagesCountChange={setPdfPageCount}
              onCurrentPageChange={setPdfCurrentPage}
              onLoadStateChange={setPdfLoadState}
            />
          </>
        )}

        {!isTruth && (
          <>
            {approxLoading && (
              <div className="absolute inset-0 z-10 flex items-center justify-center gap-2 bg-[#F2F3F5]/85 backdrop-blur-[1px] text-xs font-medium text-zinc-500">
                <Loader2 className="w-4 h-4 animate-spin text-indigo-600" />
                <span>正在解析并分页渲染 Word 文档...</span>
              </div>
            )}

            <div
              ref={scrollRef}
              className="h-full w-full overflow-auto py-8 px-6"
            >
              {approxError && (
                <div className="max-w-lg mx-auto mt-10 p-4 rounded-xl bg-rose-50/90 border border-rose-200/80 text-xs text-rose-700 leading-relaxed">
                  {approxError}
                </div>
              )}

              <div
                style={{
                  width: scaledWidth ? `${scaledWidth}px` : undefined,
                  height: scaledHeight ? `${scaledHeight}px` : undefined,
                  margin: "0 auto",
                  position: "relative",
                }}
              >
                <div
                  style={{
                    width:
                      naturalSize.width > 0 ? `${naturalSize.width}px` : undefined,
                    transform: `scale(${approxZoom})`,
                    transformOrigin: "top left",
                    opacity: approxLoading ? 0 : 1,
                  }}
                  className="transition-opacity duration-150"
                >
                  <div ref={hostRef} className="onedoc-docx-host select-text" />
                </div>
              </div>
            </div>
          </>
        )}
      </div>
    </main>
  );
}
