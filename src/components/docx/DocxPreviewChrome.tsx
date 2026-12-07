import {
  AlertTriangle,
  FileOutput,
  Layers,
  Loader2,
  Lock,
  MessageSquareText,
  Palette,
  RefreshCw,
} from "lucide-react";
import {
  formatOpenAppButtonLabel,
  MAX_PDF_ZOOM,
  MIN_PDF_ZOOM,
} from "../../lib/renderDisplay";
import { isTauriRuntime } from "../../lib/tauri";
import type {
  RenderEngineKind,
  RenderEnginePreference,
  RenderEnginesStatus,
  RenderMarkupMode,
} from "../../types/document";
import {
  UI_BTN_COBALT_CLS,
  UI_BTN_SECONDARY_CLS,
  UI_BTN_SOFT_COBALT_CLS,
} from "../common/FormControls";
import { PreviewZoomControl } from "../common/PreviewZoomControl";
import { OpenInExternalAppMenu } from "./OpenInExternalAppMenu";
import { RenderEngineSelector } from "./RenderEngineSelector";

export interface DocxPreviewToolbarProps {
  fileName: string;
  mode: "truth" | "approx";
  markupMode?: RenderMarkupMode;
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
  enginesStatus: RenderEnginesStatus | null;
  renderEnginePreference: RenderEnginePreference;
  onSelectRenderEngine: (pref: RenderEnginePreference) => void;
  onToggleMode: () => void;
  onToggleMarkupMode?: () => void;
  onReload: () => void;
  onZoomOut: () => void;
  onZoomReset: () => void;
  onZoomIn: () => void;
  onFitWidth: () => void;
  onOpenExternal: (app?: RenderEngineKind) => void;
  onExtractStyle: () => void;
  onOpenConvertModal: () => void;
}

export function DocxPreviewChrome({
  fileName,
  mode,
  markupMode = "final",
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
  enginesStatus,
  renderEnginePreference,
  onSelectRenderEngine,
  onToggleMode,
  onToggleMarkupMode,
  onReload,
  onZoomOut,
  onZoomReset,
  onZoomIn,
  onFitWidth,
  onOpenExternal,
  onExtractStyle,
  onOpenConvertModal,
}: DocxPreviewToolbarProps) {
  const isTruth = mode === "truth";
  const installedEngines = enginesStatus?.engines ?? [];
  const preferredInstalled =
    renderEnginePreference !== "auto" &&
    installedEngines.some((e) => e.kind === renderEnginePreference);
  const bannerAppArg: RenderEngineKind | undefined = preferredInstalled
    ? renderEnginePreference
    : undefined;
  const bannerTarget =
    bannerAppArg ??
    enginesStatus?.activeEngine?.kind ??
    installedEngines.find((e) => e.isDefaultDocxHost)?.kind;
  const bannerLabel = formatOpenAppButtonLabel(bannerTarget).full;

  return (
    <>
      <div className="no-print @container w-full h-11 shrink-0 bg-[#FAFBFC] border-b border-[rgba(15,23,42,0.06)] px-2.5 @min-[560px]:px-3 flex items-center justify-between gap-1.5 @min-[560px]:gap-2 overflow-hidden">
        <div className="flex items-center gap-1.5 min-w-0 flex-1 overflow-hidden">
          <span
            aria-label="外部 DOCX 只读"
            title="外部 Word 文件保持只读，OneDoc 绝不直接覆盖原 .docx 文件"
            className="inline-flex items-center gap-1 text-[11px] font-medium px-1.5 @min-[650px]:px-2 py-0.5 rounded-md bg-[#FEF3C7]/85 text-[#B45309] border border-[#FDE68A] shrink-0 whitespace-nowrap"
          >
            <Lock className="w-3 h-3 text-[#B45309] shrink-0" strokeWidth={1.5} />
            <span className="hidden @min-[880px]:inline">外部 DOCX · 只读</span>
            <span className="hidden @min-[650px]:inline @min-[880px]:hidden">只读</span>
          </span>

          <RenderEngineSelector
            mode={mode}
            badgeLabel={isTruth ? engineBadgeLabel : "近似预览"}
            degradedReason={
              degradedReason ??
              "近似预览基于内置排版推算，可能与系统 Word 分页略有差异"
            }
            interactive={isTauriRuntime()}
            enginesStatus={enginesStatus}
            preference={renderEnginePreference}
            onSelectEngine={onSelectRenderEngine}
          />

          <span
            className="text-xs font-medium text-[#0F172A] truncate min-w-0 hidden @min-[1080px]:inline"
            title={fileName}
          >
            {fileName}
          </span>

          {pageCount > 0 && (
            <span className="text-[11px] font-medium text-[#475569] tabular-nums bg-[#EEF1F5] border border-[rgba(15,23,42,0.06)] rounded-md px-2 py-0.5 shrink-0 whitespace-nowrap">
              {currentPage > 0 ? `${currentPage} / ${pageCount}` : `共 ${pageCount} 页`}
            </span>
          )}

          {isBusy && stageLabel && (
            <span className="hidden @min-[980px]:inline-flex items-center gap-1 text-[11px] text-[#2563EB] shrink-0 whitespace-nowrap">
              <Loader2 className="w-3 h-3 animate-spin" strokeWidth={1.5} />
              <span>{stageLabel}</span>
            </span>
          )}
        </div>

        <div className="flex items-center gap-1 @min-[560px]:gap-1.5 shrink-0">
          {onToggleMarkupMode && (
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
              className={`inline-flex items-center gap-1 px-1.5 @min-[700px]:px-2 py-1 rounded-lg border text-[11px] font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer disabled:opacity-45 disabled:pointer-events-none ${
                markupMode === "all"
                  ? "bg-[#EFF6FF] text-[#1D4ED8] border-[#BFDBFE]"
                  : "bg-white text-[#475569] hover:text-[#0F172A] hover:bg-[#EEF1F5] border-[rgba(15,23,42,0.08)]"
              }`}
            >
              <MessageSquareText className="w-3 h-3 shrink-0" strokeWidth={1.5} />
              <span>{markupMode === "all" ? "全部标记" : "最终状态"}</span>
            </button>
          )}

          {canToggleTruth && (
            <button
              type="button"
              onClick={onToggleMode}
              aria-label={isTruth ? "切换至近似预览" : "切回真值引擎渲染"}
              title={
                isTruth
                  ? "切换至近似预览（离线内置分页，不依赖系统引擎）"
                  : "尝试切回系统真值引擎渲染"
              }
              className={`${UI_BTN_SECONDARY_CLS} bg-white px-1.5 @min-[700px]:px-2 py-1 text-[11px] whitespace-nowrap shrink-0`}
            >
              <Layers className="w-3 h-3 text-[#64748B] shrink-0" strokeWidth={1.5} />
              <span className="hidden @min-[700px]:inline">
                {isTruth ? "近似" : "真值"}
              </span>
            </button>
          )}

          <button
            type="button"
            onClick={onReload}
            disabled={isBusy}
            title="重新渲染预览"
            className="p-1.5 rounded-lg text-[#64748B] hover:text-[#0F172A] hover:bg-[#EEF1F5] disabled:opacity-35 transition-colors duration-150 cursor-pointer shrink-0"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${isBusy ? "animate-spin" : ""}`}
              strokeWidth={1.5}
            />
          </button>

          <PreviewZoomControl
            zoom={zoom}
            minZoom={minZoom}
            maxZoom={maxZoom}
            canFitWidth={canFitWidth}
            inlineBreakpoint="800"
            onZoomOut={onZoomOut}
            onZoomReset={onZoomReset}
            onZoomIn={onZoomIn}
            onFitWidth={onFitWidth}
          />

          <div className="hidden @min-[800px]:block h-4 w-px bg-[rgba(15,23,42,0.08)] mx-0.5 shrink-0" />

          <OpenInExternalAppMenu
            disabled={!isTauriRuntime()}
            opening={openingSystemWord}
            needsAttention={needsUserOpenInWord}
            enginesStatus={enginesStatus}
            renderEnginePreference={renderEnginePreference}
            onOpenExternal={onOpenExternal}
          />

          <button
            type="button"
            disabled={analyzingStyle}
            onClick={onExtractStyle}
            aria-label="制作模板"
            title="从该 Word 文档制作可复用模板（进入模板工作室）"
            className={`${UI_BTN_SOFT_COBALT_CLS} px-2 @min-[550px]:px-2.5 whitespace-nowrap shrink-0`}
          >
            <Palette className="w-3.5 h-3.5 shrink-0" strokeWidth={1.5} />
            <span className="hidden @min-[550px]:inline">制作模板</span>
          </button>

          <button
            type="button"
            onClick={onOpenConvertModal}
            title="将此 .docx 转换为全新的 OneDoc (.od) 可编辑文档（原 .docx 绝不被修改）"
            className={`${UI_BTN_COBALT_CLS} px-2 @min-[560px]:px-2.5 whitespace-nowrap shrink-0`}
          >
            <FileOutput className="w-3.5 h-3.5 shrink-0" strokeWidth={1.5} />
            <span className="hidden @min-[940px]:inline">转为 .od 文档</span>
            <span className="@min-[940px]:hidden">转 .od</span>
          </button>
        </div>
      </div>

      {!isTruth && degradedReason && (
        <div className="no-print px-4 py-1.5 bg-[#FEF3C7]/85 border-b border-[#FDE68A] text-[11px] text-[#92400E] flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-1.5 min-w-0">
            <AlertTriangle className="w-3.5 h-3.5 text-[#B45309] shrink-0" strokeWidth={1.5} />
            <span className="truncate">{degradedReason}</span>
          </div>
          {needsUserOpenInWord && isTauriRuntime() && (
            <button
              type="button"
              onClick={() => onOpenExternal(bannerAppArg)}
              className="text-[11px] font-medium text-[#92400E] underline underline-offset-2 shrink-0 cursor-pointer"
            >
              {bannerLabel}
            </button>
          )}
        </div>
      )}
    </>
  );
}
