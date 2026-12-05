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
import { MAX_PDF_ZOOM, MIN_PDF_ZOOM } from "../../lib/renderDisplay";
import { isTauriRuntime } from "../../lib/tauri";

export interface DocxPreviewToolbarProps {
  fileName: string;
  mode: "truth" | "approx";
  engineBadgeLabel: string;
  degradedReason: string | null;
  pageCount: number;
  currentPage: number;
  isBusy: boolean;
  stageLabel: string | null;
  zoom: number;
  minZoom?: number;
  maxZoom?: number;
  canFitWidth: boolean;
  canToggleTruth: boolean;
  needsUserOpenInWord: boolean;
  openingSystemWord: boolean;
  analyzingStyle: boolean;
  onToggleMode: () => void;
  onReload: () => void;
  onZoomOut: () => void;
  onZoomReset: () => void;
  onZoomIn: () => void;
  onFitWidth: () => void;
  onOpenInSystemWord: () => void;
  onExtractStyle: () => void;
  onOpenConvertModal: () => void;
  onOpenPatchModal: () => void;
}

export function DocxPreviewChrome({
  fileName,
  mode,
  engineBadgeLabel,
  degradedReason,
  pageCount,
  currentPage,
  isBusy,
  stageLabel,
  zoom,
  minZoom = MIN_PDF_ZOOM,
  maxZoom = MAX_PDF_ZOOM,
  canFitWidth,
  canToggleTruth,
  needsUserOpenInWord,
  openingSystemWord,
  analyzingStyle,
  onToggleMode,
  onReload,
  onZoomOut,
  onZoomReset,
  onZoomIn,
  onFitWidth,
  onOpenInSystemWord,
  onExtractStyle,
  onOpenConvertModal,
  onOpenPatchModal,
}: DocxPreviewToolbarProps) {
  const isTruth = mode === "truth";

  return (
    <>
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
              title={
                degradedReason ??
                "近似预览基于内置排版推算，可能与系统 Word 分页略有差异"
              }
            >
              <AlertTriangle className="w-3 h-3 text-amber-600" />
              <span>近似预览</span>
            </span>
          )}

          <span
            className="text-xs font-medium text-zinc-900 truncate min-w-0 hidden @min-[1060px]:inline"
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
          {canToggleTruth && (
            <button
              type="button"
              onClick={onToggleMode}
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
          )}

          <button
            type="button"
            onClick={onReload}
            disabled={isBusy}
            title="重新渲染预览"
            className="p-1.5 rounded-lg text-zinc-500 hover:text-zinc-900 hover:bg-zinc-100 disabled:opacity-35 transition-colors cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isBusy ? "animate-spin" : ""}`} />
          </button>

          <div className="hidden @min-[760px]:flex items-center gap-0.5 bg-[#FAFAFB] border border-zinc-200/80 rounded-lg px-1 py-0.5">
            <button
              type="button"
              onClick={onZoomOut}
              disabled={zoom <= minZoom + 0.01}
              title="缩小"
              className="p-1 rounded text-zinc-600 hover:text-zinc-900 hover:bg-white disabled:opacity-35 cursor-pointer"
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={onZoomReset}
              title="恢复 100% 缩放"
              className="px-1.5 text-[11px] font-medium text-zinc-600 hover:text-zinc-900 tabular-nums cursor-pointer"
            >
              {Math.round(zoom * 100)}%
            </button>
            <button
              type="button"
              onClick={onZoomIn}
              disabled={zoom >= maxZoom - 0.01}
              title="放大"
              className="p-1 rounded text-zinc-600 hover:text-zinc-900 hover:bg-white disabled:opacity-35 cursor-pointer"
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={onFitWidth}
              disabled={!canFitWidth}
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
            onClick={onOpenInSystemWord}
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
            onClick={onExtractStyle}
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
            onClick={onOpenConvertModal}
            title="将此 .docx 转换为全新的 OneDoc (.od) 可编辑文档（原 .docx 绝不被修改）"
            className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-zinc-900 hover:bg-zinc-800 text-white shadow-xs transition-colors cursor-pointer"
          >
            <FileOutput className="w-3.5 h-3.5 shrink-0" />
            <span className="hidden @min-[920px]:inline">转为 .od 文档</span>
            <span className="@min-[920px]:hidden">转 .od</span>
          </button>

          <button
            type="button"
            onClick={onOpenPatchModal}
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
              onClick={onOpenInSystemWord}
              className="text-[11px] font-medium text-amber-900 underline underline-offset-2 shrink-0 cursor-pointer"
            >
              在系统 Word 中打开
            </button>
          )}
        </div>
      )}
    </>
  );
}
