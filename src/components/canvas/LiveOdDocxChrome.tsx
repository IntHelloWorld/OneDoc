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
import { UI_BTN_SECONDARY_CLS } from "../common/FormControls";
import { RenderEngineSelector } from "../docx/RenderEngineSelector";

export function LiveOdDocxCorruptFallback({
  corruptError,
  onSwitchToSource,
}: {
  corruptError: string;
  onSwitchToSource: () => void;
}) {
  return (
    <div className="flex-1 min-h-0 flex items-center justify-center p-6 bg-[#F2F4F7]">
      <div className="max-w-md w-full p-5 rounded-xl bg-white border border-[#F5C2C8] onedoc-sheet-shadow text-center space-y-3">
        <div className="w-10 h-10 rounded-lg bg-[#FDECEE] border border-[#F5C2C8] flex items-center justify-center mx-auto text-[#C2253A]">
          <AlertTriangle className="w-5 h-5" strokeWidth={1.5} />
        </div>
        <div className="space-y-1">
          <h3 className="text-sm font-semibold text-[#0F172A]">
            doc.xml 语法错误，暂无法编译 DOCX 预览
          </h3>
          <p className="text-xs text-[#C2253A] leading-relaxed break-words">
            {corruptError}
          </p>
        </div>
        <button
          type="button"
          onClick={onSwitchToSource}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-[#C2253A] hover:bg-[#9F1239] text-white transition-colors duration-150 cursor-pointer"
        >
          <Code2 className="w-3.5 h-3.5" strokeWidth={1.5} />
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
    <div className="no-print @container w-full shrink-0 bg-[#FAFBFC] border-b border-[rgba(15,23,42,0.06)]">
      <div className="h-10 px-2.5 @min-[560px]:px-3.5 flex items-center justify-between gap-2 overflow-hidden">
        <div className="flex items-center gap-1.5 @min-[560px]:gap-2 min-w-0 flex-1 overflow-hidden">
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
            className="hidden @min-[640px]:inline text-xs font-medium text-[#475569] truncate min-w-0"
            title={`${fileName} · ${activeStyleName}`}
          >
            {activeStyleName}
          </span>

          {!error && pageCount > 0 && (
            <span
              className="text-[11px] font-medium text-[#475569] tabular-nums bg-[#EEF1F5] border border-[rgba(15,23,42,0.06)] rounded-md px-2 py-0.5 shrink-0 whitespace-nowrap"
              title={`第 ${currentPage} 页，共 ${pageCount} 页`}
            >
              <span className="hidden @min-[560px]:inline">第 </span>
              {currentPage} / {pageCount}
              <span className="hidden @min-[560px]:inline"> 页</span>
            </span>
          )}

          {(loading || updating) && (
            <span className="hidden @min-[720px]:inline-flex items-center gap-1 text-[11px] text-[#2563EB] shrink-0 whitespace-nowrap">
              <Loader2 className="w-3 h-3 animate-spin" strokeWidth={1.5} />
              <span>
                {statusLabel ?? (pageCount > 0 ? "更新中..." : "渲染中...")}
              </span>
            </span>
          )}
        </div>

        <div className="flex items-center gap-1 @min-[560px]:gap-1.5 shrink-0">
          {canSwitchToTruth && (
            <button
              type="button"
              onClick={onToggleMode}
              aria-label={isTruth ? "切换到内置近似预览" : "切回本机真值渲染"}
              title={
                isTruth
                  ? "切换到内置近似预览对比"
                  : "尝试切回本机真值渲染视图"
              }
              className={`${UI_BTN_SECONDARY_CLS} bg-white px-1.5 @min-[520px]:px-2 py-1 text-[11px] whitespace-nowrap shrink-0`}
            >
              <Layers className="w-3 h-3 text-[#64748B] shrink-0" strokeWidth={1.5} />
              <span className="hidden @min-[520px]:inline">
                {isTruth ? "近似" : "真值"}
              </span>
            </button>
          )}

          <div className="flex items-center gap-0.5 bg-white border border-[rgba(15,23,42,0.08)] rounded-lg p-0.5 shrink-0">
            <button
              type="button"
              onClick={onZoomOut}
              disabled={zoom <= MIN_PDF_ZOOM}
              title="缩小预览"
              className="p-1 rounded-md text-[#64748B] hover:text-[#0F172A] hover:bg-[#EEF1F5] disabled:opacity-40 disabled:pointer-events-none transition-colors cursor-pointer"
            >
              <ZoomOut className="w-3.5 h-3.5" strokeWidth={1.5} />
            </button>
            <button
              type="button"
              onClick={onZoomReset}
              title="重置为 100%"
              className="text-[11px] font-medium text-[#475569] hover:text-[#0F172A] hover:bg-[#EEF1F5] rounded-md px-1.5 py-0.5 min-w-[42px] text-center tabular-nums transition-colors cursor-pointer"
            >
              {Math.round(zoom * 100)}%
            </button>
            <button
              type="button"
              onClick={onZoomIn}
              disabled={zoom >= MAX_PDF_ZOOM}
              title="放大预览"
              className="p-1 rounded-md text-[#64748B] hover:text-[#0F172A] hover:bg-[#EEF1F5] disabled:opacity-40 disabled:pointer-events-none transition-colors cursor-pointer"
            >
              <ZoomIn className="w-3.5 h-3.5" strokeWidth={1.5} />
            </button>
            <span className="w-px h-3.5 bg-[rgba(15,23,42,0.08)] mx-0.5" />
            <button
              type="button"
              onClick={onFitWidth}
              disabled={!canFitWidth}
              title="适应页面宽度"
              className="p-1 rounded-md text-[#64748B] hover:text-[#0F172A] hover:bg-[#EEF1F5] disabled:opacity-40 disabled:pointer-events-none transition-colors cursor-pointer"
            >
              <Maximize2 className="w-3.5 h-3.5" strokeWidth={1.5} />
            </button>
          </div>

          <button
            type="button"
            onClick={onReload}
            disabled={loading || updating}
            title="立即重新渲染页面预览"
            className="p-1.5 rounded-lg text-[#64748B] hover:text-[#0F172A] hover:bg-[#EEF1F5] disabled:opacity-40 transition-colors cursor-pointer shrink-0"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${
                loading || updating ? "animate-spin" : ""
              }`}
              strokeWidth={1.5}
            />
          </button>
        </div>
      </div>

      {!isTruth && degradedReason && (
        <div className="px-3.5 py-1.5 bg-[#FEF3C7]/85 border-t border-[#FDE68A] flex items-center justify-between gap-2 text-[11px] text-[#92400E]">
          <span className="truncate">
            近似预览：{degradedReason}（安装 Microsoft Word / WPS / LibreOffice 可启用真值页面预览）
          </span>
          <button
            type="button"
            onClick={onReload}
            className="px-2 py-0.5 rounded-md bg-[#FEF3C7] hover:bg-[#FDE68A] text-[#92400E] border border-[#FCD34D] font-medium shrink-0 transition-colors cursor-pointer"
          >
            重试真值渲染
          </button>
        </div>
      )}
    </div>
  );
}
