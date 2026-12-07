import {
  AlertTriangle,
  Code2,
  Layers,
  Link2,
  Loader2,
  MessageSquareText,
  RefreshCw,
  Unlink2,
} from "lucide-react";
import { MAX_PDF_ZOOM, MIN_PDF_ZOOM } from "../../lib/renderDisplay";
import { isTauriRuntime } from "../../lib/tauri";
import type {
  RenderEnginePreference,
  RenderEnginesStatus,
  RenderMarkupMode,
} from "../../types/document";
import { UI_BTN_SECONDARY_CLS } from "../common/FormControls";
import { PreviewZoomControl } from "../common/PreviewZoomControl";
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

export function SplitRightTabSwitch({
  activeTab,
  onChange,
}: {
  activeTab: "truth" | "source";
  onChange: (tab: "truth" | "source") => void;
}) {
  return (
    <div
      role="tablist"
      aria-label="分屏右侧视图"
      className="inline-flex items-center bg-[#EEF1F5] p-0.5 rounded-lg shrink-0"
    >
      <button
        type="button"
        role="tab"
        aria-selected={activeTab === "truth"}
        data-testid="split-right-tab-truth"
        onClick={() => onChange("truth")}
        className={`px-2 py-0.5 rounded-[6px] text-[11px] font-medium transition-colors cursor-pointer whitespace-nowrap ${
          activeTab === "truth"
            ? "bg-white text-[#0F172A] shadow-[0_1px_2px_rgba(15,23,42,0.06)]"
            : "text-[#475569] hover:text-[#0F172A]"
        }`}
      >
        页面
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={activeTab === "source"}
        data-testid="split-right-tab-source"
        onClick={() => onChange("source")}
        className={`px-2 py-0.5 rounded-[6px] text-[11px] font-medium transition-colors cursor-pointer whitespace-nowrap ${
          activeTab === "source"
            ? "bg-white text-[#0F172A] shadow-[0_1px_2px_rgba(15,23,42,0.06)]"
            : "text-[#475569] hover:text-[#0F172A]"
        }`}
      >
        源码
      </button>
    </div>
  );
}

export interface LiveOdDocxToolbarProps {
  fileName: string;
  activeStyleName: string;
  mode: "truth" | "approx";
  layoutMode?: "full" | "split-right" | "background";
  markupMode: RenderMarkupMode;
  splitRightTab?: "truth" | "source";
  syncScrollEnabled?: boolean;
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
  onToggleMarkupMode: () => void;
  onSplitRightTabChange?: (tab: "truth" | "source") => void;
  onToggleSyncScroll?: () => void;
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
  layoutMode = "full",
  markupMode,
  splitRightTab = "truth",
  syncScrollEnabled = true,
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
  onToggleMarkupMode,
  onSplitRightTabChange,
  onToggleSyncScroll,
  onZoomOut,
  onZoomReset,
  onZoomIn,
  onFitWidth,
  onReload,
}: LiveOdDocxToolbarProps) {
  const isTruth = mode === "truth";
  const isSplitRight = layoutMode === "split-right";

  return (
    <div className="no-print @container w-full shrink-0 bg-[#FAFBFC] border-b border-[rgba(15,23,42,0.06)]">
      <div className="h-10 px-2.5 @min-[560px]:px-3.5 flex items-center justify-between gap-1.5 @min-[560px]:gap-2 overflow-hidden">
        <div className="flex items-center gap-1.5 @min-[560px]:gap-2 min-w-0 flex-1 overflow-hidden">
          {isSplitRight && onSplitRightTabChange && (
            <SplitRightTabSwitch
              activeTab={splitRightTab}
              onChange={onSplitRightTabChange}
            />
          )}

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
            className="hidden @min-[680px]:inline text-xs font-medium text-[#475569] truncate min-w-0"
            title={`${fileName} · ${activeStyleName}`}
          >
            {activeStyleName}
          </span>

          {!error && pageCount > 0 && (
            <span
              className="text-[11px] font-medium text-[#475569] tabular-nums bg-[#EEF1F5] border border-[rgba(15,23,42,0.06)] rounded-md px-1.5 @min-[560px]:px-2 py-0.5 shrink-0 whitespace-nowrap"
              title={`第 ${currentPage} 页，共 ${pageCount} 页`}
            >
              <span className="hidden @min-[580px]:inline">第 </span>
              {currentPage} / {pageCount}
              <span className="hidden @min-[580px]:inline"> 页</span>
            </span>
          )}

          {(loading || updating) && (
            <span className="hidden @min-[740px]:inline-flex items-center gap-1 text-[11px] text-[#2563EB] shrink-0 whitespace-nowrap">
              <Loader2 className="w-3 h-3 animate-spin" strokeWidth={1.5} />
              <span>
                {statusLabel ?? (pageCount > 0 ? "更新中..." : "渲染中...")}
              </span>
            </span>
          )}
        </div>

        <div className="flex items-center gap-1 @min-[560px]:gap-1.5 shrink-0">
          {isSplitRight && onToggleSyncScroll && (
            <button
              type="button"
              data-testid="split-sync-toggle"
              aria-pressed={syncScrollEnabled}
              onClick={onToggleSyncScroll}
              title={
                syncScrollEnabled
                  ? "分屏双向同步滚动已开启（点击暂停）"
                  : "分屏双向同步滚动已暂停（点击开启）"
              }
              className={`inline-flex items-center gap-1 px-1.5 @min-[520px]:px-2 py-1 rounded-lg border text-[11px] font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                syncScrollEnabled
                  ? "bg-[#EFF6FF] text-[#1D4ED8] border-[#BFDBFE]"
                  : "bg-white text-[#64748B] hover:text-[#0F172A] hover:bg-[#EEF1F5] border-[rgba(15,23,42,0.08)]"
              }`}
            >
              {syncScrollEnabled ? (
                <Link2 className="w-3 h-3 shrink-0" strokeWidth={1.6} />
              ) : (
                <Unlink2 className="w-3 h-3 shrink-0" strokeWidth={1.6} />
              )}
              <span className="hidden @min-[520px]:inline">同步滚动</span>
            </button>
          )}

          <button
            type="button"
            data-testid="markup-mode-toggle"
            aria-pressed={markupMode === "all"}
            disabled={!isTruth}
            onClick={onToggleMarkupMode}
            title={
              isTruth
                ? markupMode === "all"
                  ? "当前显示全部标记（修订与批注），点击切换为最终状态"
                  : "当前显示最终状态（隐藏修订标记），点击切换为全部标记"
                : "仅真值排版引擎支持切换修订与批注标记视图"
            }
            className={`inline-flex items-center gap-1 px-1.5 @min-[520px]:px-2 py-1 rounded-lg border text-[11px] font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer disabled:opacity-45 disabled:pointer-events-none ${
              markupMode === "all"
                ? "bg-[#EFF6FF] text-[#1D4ED8] border-[#BFDBFE]"
                : "bg-white text-[#475569] hover:text-[#0F172A] hover:bg-[#EEF1F5] border-[rgba(15,23,42,0.08)]"
            }`}
          >
            <MessageSquareText className="w-3 h-3 shrink-0" strokeWidth={1.5} />
            <span>{markupMode === "all" ? "全部标记" : "最终状态"}</span>
          </button>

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
              className={`${UI_BTN_SECONDARY_CLS} bg-white px-1.5 @min-[580px]:px-2 py-1 text-[11px] whitespace-nowrap shrink-0`}
            >
              <Layers className="w-3 h-3 text-[#64748B] shrink-0" strokeWidth={1.5} />
              <span className="hidden @min-[580px]:inline">
                {isTruth ? "近似" : "真值"}
              </span>
            </button>
          )}

          <PreviewZoomControl
            zoom={zoom}
            minZoom={MIN_PDF_ZOOM}
            maxZoom={MAX_PDF_ZOOM}
            canFitWidth={canFitWidth}
            inlineBreakpoint="760"
            onZoomOut={onZoomOut}
            onZoomReset={onZoomReset}
            onZoomIn={onZoomIn}
            onFitWidth={onFitWidth}
          />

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
