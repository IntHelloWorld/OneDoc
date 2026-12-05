import {
  AlertTriangle,
  Code2,
  Layers,
  Loader2,
  Maximize2,
  RefreshCw,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { MAX_PDF_ZOOM, MIN_PDF_ZOOM } from "../../lib/renderDisplay";
import { isTauriRuntime } from "../../lib/tauri";
import type {
  RenderEnginePreference,
  RenderEnginesStatus,
} from "../../types/document";
import { RenderEngineSelector } from "../docx/RenderEngineSelector";

export function LiveOdDocxCorruptFallback({
  corruptError,
  onSwitchToSource,
}: {
  corruptError: string;
  onSwitchToSource: () => void;
}) {
  return (
    <div className="flex-1 min-h-0 flex items-center justify-center p-6 bg-[#F2F3F5]">
      <div className="max-w-md w-full p-5 rounded-xl bg-white border border-rose-200/85 shadow-xs text-center space-y-3">
        <div className="w-10 h-10 rounded-xl bg-rose-50 border border-rose-200/70 flex items-center justify-center mx-auto text-rose-600">
          <AlertTriangle className="w-5 h-5" />
        </div>
        <div className="space-y-1">
          <h3 className="text-sm font-semibold text-zinc-900">
            doc.xml 语法错误，暂无法编译 DOCX 预览
          </h3>
          <p className="text-xs text-rose-700 leading-relaxed break-words">
            {corruptError}
          </p>
        </div>
        <button
          type="button"
          onClick={onSwitchToSource}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-rose-600 hover:bg-rose-700 text-white transition-colors cursor-pointer"
        >
          <Code2 className="w-3.5 h-3.5" />
          <span>切到 XML 源码修复</span>
        </button>
      </div>
    </div>
  );
}

export interface LiveOdDocxToolbarProps {
  fileName: string;
  activeStyleName: string;
  mode: "truth" | "approx";
  engineBadgeLabel: string;
  degradedReason: string | null;
  error: string | null;
  pageCount: number;
  currentPage: number;
  loading: boolean;
  updating: boolean;
  statusLabel: string | null;
  zoom: number;
  canFitWidth: boolean;
  canSwitchToTruth: boolean;
  enginesStatus: RenderEnginesStatus | null;
  renderEnginePreference: RenderEnginePreference;
  onSelectRenderEngine: (pref: RenderEnginePreference) => void;
  onToggleMode: () => void;
  onZoomOut: () => void;
  onZoomReset: () => void;
  onZoomIn: () => void;
  onFitWidth: () => void;
  onReload: () => void;
}

export function LiveOdDocxToolbar({
  fileName,
  activeStyleName,
  mode,
  engineBadgeLabel,
  degradedReason,
  error,
  pageCount,
  currentPage,
  loading,
  updating,
  statusLabel,
  zoom,
  canFitWidth,
  canSwitchToTruth,
  enginesStatus,
  renderEnginePreference,
  onSelectRenderEngine,
  onToggleMode,
  onZoomOut,
  onZoomReset,
  onZoomIn,
  onFitWidth,
  onReload,
}: LiveOdDocxToolbarProps) {
  const isTruth = mode === "truth";

  return (
    <div className="no-print shrink-0 bg-white/95 backdrop-blur-xs border-b border-zinc-200/75">
      <div className="h-10 px-3.5 flex items-center justify-between gap-2.5 overflow-hidden">
        <div className="flex items-center gap-2 min-w-0">
          <RenderEngineSelector
            mode={mode}
            badgeLabel={engineBadgeLabel}
            degradedReason={degradedReason}
            interactive={isTauriRuntime()}
            enginesStatus={enginesStatus}
            preference={renderEnginePreference}
            onSelectEngine={onSelectRenderEngine}
          />

          <span
            className="text-xs font-medium text-zinc-700 truncate"
            title={`${fileName} · ${activeStyleName}`}
          >
            {activeStyleName}
          </span>

          {!error && pageCount > 0 && (
            <span
              className="text-[11px] font-medium text-zinc-500 tabular-nums bg-zinc-100/80 border border-zinc-200/60 rounded-md px-2 py-0.5 shrink-0"
              title={`第 ${currentPage} 页，共 ${pageCount} 页`}
            >
              第 {currentPage} / {pageCount} 页
            </span>
          )}

          {(loading || updating) && (
            <span className="inline-flex items-center gap-1 text-[11px] text-indigo-600 shrink-0">
              <Loader2 className="w-3 h-3 animate-spin" />
              <span>
                {statusLabel ?? (pageCount > 0 ? "更新中..." : "渲染中...")}
              </span>
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {canSwitchToTruth && (
            <button
              type="button"
              onClick={onToggleMode}
              title={
                isTruth
                  ? "切换到内置近似预览对比"
                  : "尝试切回本机真值渲染视图"
              }
              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium text-zinc-600 hover:text-zinc-900 hover:bg-zinc-100 border border-zinc-200/75 transition-colors cursor-pointer"
            >
              <Layers className="w-3 h-3" />
              <span>{isTruth ? "近似" : "真值"}</span>
            </button>
          )}

          <div className="flex items-center gap-0.5 bg-zinc-100/80 border border-zinc-200/60 rounded-lg p-0.5">
            <button
              type="button"
              onClick={onZoomOut}
              disabled={zoom <= MIN_PDF_ZOOM}
              title="缩小预览"
              className="p-1 rounded-md text-zinc-600 hover:text-zinc-900 hover:bg-white/80 disabled:opacity-40 disabled:pointer-events-none transition-colors cursor-pointer"
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={onZoomReset}
              title="重置为 100%"
              className="text-[11px] font-medium text-zinc-700 hover:text-zinc-900 hover:bg-white/80 rounded-md px-1.5 py-0.5 min-w-[42px] text-center tabular-nums transition-colors cursor-pointer"
            >
              {Math.round(zoom * 100)}%
            </button>
            <button
              type="button"
              onClick={onZoomIn}
              disabled={zoom >= MAX_PDF_ZOOM}
              title="放大预览"
              className="p-1 rounded-md text-zinc-600 hover:text-zinc-900 hover:bg-white/80 disabled:opacity-40 disabled:pointer-events-none transition-colors cursor-pointer"
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>
            <span className="w-px h-3.5 bg-zinc-200/80 mx-0.5" />
            <button
              type="button"
              onClick={onFitWidth}
              disabled={!canFitWidth}
              title="适应页面宽度"
              className="p-1 rounded-md text-zinc-600 hover:text-zinc-900 hover:bg-white/80 disabled:opacity-40 disabled:pointer-events-none transition-colors cursor-pointer"
            >
              <Maximize2 className="w-3.5 h-3.5" />
            </button>
          </div>

          <button
            type="button"
            onClick={onReload}
            disabled={loading || updating}
            title="立即重新渲染页面预览"
            className="p-1.5 rounded-lg text-zinc-500 hover:text-zinc-900 hover:bg-zinc-100 disabled:opacity-40 transition-colors cursor-pointer"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${
                loading || updating ? "animate-spin" : ""
              }`}
            />
          </button>
        </div>
      </div>

      {!isTruth && degradedReason && (
        <div className="px-3.5 py-1.5 bg-amber-50/85 border-t border-amber-200/70 flex items-center justify-between gap-2 text-[11px] text-amber-800">
          <span className="truncate">
            近似预览：{degradedReason}（安装 Microsoft Word / WPS / LibreOffice 可启用真值页面预览）
          </span>
          <button
            type="button"
            onClick={onReload}
            className="px-2 py-0.5 rounded bg-amber-100 hover:bg-amber-200/80 text-amber-900 font-medium shrink-0 transition-colors cursor-pointer"
          >
            重试真值渲染
          </button>
        </div>
      )}
    </div>
  );
}
