import { useState } from "react";
import { createPortal } from "react-dom";
import { ChevronDown, ExternalLink } from "lucide-react";
import {
  formatEngineFullName,
  formatOpenAppButtonLabel,
  RENDER_ENGINE_KINDS,
} from "../../lib/renderDisplay";
import type {
  RenderEngineKind,
  RenderEnginePreference,
  RenderEnginesStatus,
} from "../../types/document";
import { useAnchoredPopover } from "../common/useAnchoredPopover";

export interface OpenInExternalAppMenuProps {
  disabled: boolean;
  opening: boolean;
  needsAttention: boolean;
  enginesStatus: RenderEnginesStatus | null;
  renderEnginePreference: RenderEnginePreference;
  onOpenExternal: (app?: RenderEngineKind) => void;
}

/**
 * Split action button for opening an external `.docx` in the primary target
 * application or choosing System Default, Word, WPS, or LibreOffice explicitly.
 */
export function OpenInExternalAppMenu({
  disabled,
  opening,
  needsAttention,
  enginesStatus,
  renderEnginePreference,
  onOpenExternal,
}: OpenInExternalAppMenuProps) {
  const [open, setOpen] = useState(false);
  const { triggerRef, popoverRef, position } =
    useAnchoredPopover<HTMLButtonElement>({
      open: !disabled && open,
      onOpenChange: setOpen,
      estimatedWidth: 244,
      estimatedHeight: 236,
      align: "end",
      repositionDeps: [enginesStatus?.engines.length ?? 0, renderEnginePreference],
    });

  const installedEngines = enginesStatus?.engines ?? [];
  const defaultHost =
    installedEngines.find((e) => e.isDefaultDocxHost)?.kind ??
    enginesStatus?.activeEngine?.kind;

  const preferredInstalled =
    renderEnginePreference !== "auto" &&
    installedEngines.some((e) => e.kind === renderEnginePreference);

  const primaryAppArg: RenderEngineKind | undefined = preferredInstalled
    ? renderEnginePreference
    : undefined;
  const displayTarget = primaryAppArg ?? defaultHost;
  const primaryLabels = formatOpenAppButtonLabel(displayTarget);

  const primaryTitle = primaryAppArg
    ? `使用 ${formatEngineFullName(primaryAppArg)} 打开原文件`
    : defaultHost
    ? `使用系统默认应用（${formatEngineFullName(defaultHost)}）打开原文件`
    : "使用系统默认应用（如 Microsoft Word / WPS）打开原文件";

  const handleOpen = (app?: RenderEngineKind) => {
    setOpen(false);
    onOpenExternal(app);
  };

  return (
    <>
      <div
        className={`inline-flex items-stretch rounded-lg border overflow-hidden transition-colors shrink-0 ${
          needsAttention
            ? "bg-[#FEF3C7]/85 text-[#B45309] border-[#FCD34D]"
            : "bg-white text-[#0F172A] border-[rgba(15,23,42,0.10)]"
        }`}
      >
        <button
          type="button"
          disabled={disabled || opening}
          onClick={() => handleOpen(primaryAppArg)}
          aria-label={primaryLabels.full}
          title={primaryTitle}
          className={`flex items-center gap-1 px-1.5 @min-[610px]:px-2 py-1.5 text-xs font-medium whitespace-nowrap transition-colors duration-150 cursor-pointer disabled:opacity-45 ${
            needsAttention ? "hover:bg-[#FEF3C7]" : "hover:bg-[#EEF1F5]"
          }`}
        >
          <ExternalLink className="w-3.5 h-3.5 shrink-0" strokeWidth={1.5} />
          <span className="hidden @min-[1080px]:inline">
            {primaryLabels.full}
          </span>
          <span className="hidden @min-[610px]:inline @min-[1080px]:hidden">
            {primaryLabels.compact}
          </span>
        </button>

        <span
          aria-hidden="true"
          className={`w-px self-stretch ${
            needsAttention ? "bg-[#FCD34D]" : "bg-[rgba(15,23,42,0.08)]"
          }`}
        />

        <button
          ref={triggerRef}
          type="button"
          disabled={disabled || opening}
          onClick={() => setOpen((prev) => !prev)}
          aria-label="选择外部打开方式"
          aria-haspopup="menu"
          aria-expanded={open}
          title="选择外部打开方式（系统默认 / Word / WPS / LibreOffice）"
          className={`px-1.5 flex items-center justify-center transition-colors duration-150 cursor-pointer disabled:opacity-45 ${
            needsAttention ? "hover:bg-[#FEF3C7]" : "hover:bg-[#EEF1F5]"
          }`}
        >
          <ChevronDown className="w-3 h-3" strokeWidth={1.5} />
        </button>
      </div>

      {open &&
        position &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            ref={popoverRef}
            role="menu"
            aria-label="外部打开方式"
            style={{
              position: "fixed",
              top: position.top,
              left: position.left,
              maxHeight: position.maxHeight,
            }}
            className="animate-float-in z-40 w-[244px] rounded-xl bg-white border border-[rgba(15,23,42,0.08)] onedoc-lens-elevation overflow-y-auto text-left"
          >
            <div className="px-3 py-2 border-b border-[rgba(15,23,42,0.06)] bg-[#FAFBFC]">
              <div className="text-[11px] font-semibold text-[#0F172A]">
                外部打开方式
              </div>
              <div className="text-[10.5px] text-[#64748B] mt-0.5">
                以只读外部应用查看或对比原文档
              </div>
            </div>

            <div className="p-1.5 space-y-0.5">
              <button
                type="button"
                role="menuitem"
                onClick={() => handleOpen(undefined)}
                className="w-full px-2.5 py-2 rounded-lg text-left hover:bg-[#EEF1F5] text-[#0F172A] transition-colors duration-150 cursor-pointer"
              >
                <div className="text-xs font-medium leading-snug">
                  系统默认应用
                </div>
                <div className="text-[10.5px] text-[#64748B] mt-0.5 truncate">
                  {defaultHost
                    ? `当前默认：${formatEngineFullName(defaultHost)}`
                    : "使用操作系统默认关联程序"}
                </div>
              </button>

              <div className="my-1 h-px bg-[rgba(15,23,42,0.06)]" />

              {RENDER_ENGINE_KINDS.map((kind) => {
                const detected = installedEngines.find((e) => e.kind === kind);
                const installed = Boolean(detected);
                return (
                  <button
                    key={kind}
                    type="button"
                    role="menuitem"
                    disabled={!installed}
                    onClick={() => handleOpen(kind)}
                    className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-left transition-colors duration-150 ${
                      installed
                        ? "hover:bg-[#EEF1F5] text-[#0F172A] cursor-pointer"
                        : "opacity-45 text-[#94A3B8] cursor-not-allowed"
                    }`}
                  >
                    <span className="text-xs font-medium truncate">
                      {formatEngineFullName(kind)}
                    </span>
                    {detected?.isDefaultDocxHost ? (
                      <span className="text-[10px] font-medium px-1.5 py-px rounded bg-[#E3F6EF] text-[#0E7A5F] border border-[#A7F3D0] shrink-0">
                        系统默认
                      </span>
                    ) : !installed ? (
                      <span className="text-[10px] font-medium px-1.5 py-px rounded bg-[#EEF1F5] text-[#64748B] shrink-0">
                        {enginesStatus ? "未安装" : "检测中"}
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </div>
          </div>,
          document.body
        )}
    </>
  );
}
