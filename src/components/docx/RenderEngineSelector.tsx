import { useState } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, Check, CheckCircle2, ChevronDown } from "lucide-react";
import {
  formatEngineDisplayName,
  formatEngineFullName,
  formatEngineModeHint,
  RENDER_ENGINE_KINDS,
} from "../../lib/renderDisplay";
import type {
  RenderEnginePreference,
  RenderEnginesStatus,
} from "../../types/document";
import { useAnchoredPopover } from "../common/useAnchoredPopover";

export interface RenderEngineSelectorProps {
  mode: "truth" | "approx";
  badgeLabel: string;
  degradedReason?: string | null;
  interactive: boolean;
  enginesStatus: RenderEnginesStatus | null;
  preference: RenderEnginePreference;
  onSelectEngine: (pref: RenderEnginePreference) => void;
}

/**
 * Toolbar engine badge that opens a portal menu allowing the user to follow
 * the system default `.docx` host or explicitly select Word, WPS, or LibreOffice.
 */
export function RenderEngineSelector({
  mode,
  badgeLabel,
  degradedReason,
  interactive,
  enginesStatus,
  preference,
  onSelectEngine,
}: RenderEngineSelectorProps) {
  const [open, setOpen] = useState(false);
  const { triggerRef, popoverRef, position } =
    useAnchoredPopover<HTMLButtonElement>({
      open: interactive && open,
      onOpenChange: setOpen,
      estimatedWidth: 276,
      estimatedHeight: 268,
      align: "start",
      repositionDeps: [enginesStatus?.engines.length ?? 0, preference],
    });

  const isTruth = mode === "truth";
  const badgeClasses = isTruth
    ? "bg-[#E3F6EF] text-[#0E7A5F] border-[#A7F3D0]"
    : "bg-[#FEF3C7]/85 text-[#B45309] border-[#FDE68A]";

  const tooltip = isTruth
    ? "由本机排版引擎真值渲染为 PDF 预览（点击可切换引擎）"
    : degradedReason ?? "使用内置 docx-preview 近似渲染（点击可选择真值引擎）";

  if (!interactive) {
    return (
      <span
        title={`${badgeLabel} · ${tooltip}`}
        className={`inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded-md border min-w-0 max-w-full shrink whitespace-nowrap ${badgeClasses}`}
      >
        {isTruth ? (
          <CheckCircle2 className="w-3 h-3 text-[#0E7A5F] shrink-0" strokeWidth={1.5} />
        ) : (
          <AlertTriangle className="w-3 h-3 text-[#B45309] shrink-0" strokeWidth={1.5} />
        )}
        <span className="tabular-nums truncate min-w-0">{badgeLabel}</span>
      </span>
    );
  }

  const installedEngines = enginesStatus?.engines ?? [];
  const defaultHost =
    installedEngines.find((e) => e.isDefaultDocxHost) ??
    enginesStatus?.activeEngine ??
    installedEngines[0];

  const handleSelect = (next: RenderEnginePreference) => {
    setOpen(false);
    onSelectEngine(next);
  };

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-haspopup="menu"
        aria-expanded={open}
        title={`${badgeLabel} · ${tooltip}`}
        className={`inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded-md border min-w-0 max-w-full shrink whitespace-nowrap transition-colors duration-150 cursor-pointer ${badgeClasses} ${
          isTruth ? "hover:bg-[#D1FAE5]" : "hover:bg-[#FEF3C7]"
        }`}
      >
        {isTruth ? (
          <CheckCircle2 className="w-3 h-3 text-[#0E7A5F] shrink-0" strokeWidth={1.5} />
        ) : (
          <AlertTriangle className="w-3 h-3 text-[#B45309] shrink-0" strokeWidth={1.5} />
        )}
        <span className="tabular-nums truncate min-w-0">{badgeLabel}</span>
        <ChevronDown className="w-3 h-3 opacity-75 shrink-0" strokeWidth={1.5} />
      </button>

      {open &&
        position &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            ref={popoverRef}
            role="menu"
            aria-label="选择真值渲染引擎"
            style={{
              position: "fixed",
              top: position.top,
              left: position.left,
              maxHeight: position.maxHeight,
            }}
            className="animate-float-in z-40 w-[276px] rounded-xl bg-white border border-[rgba(15,23,42,0.08)] onedoc-lens-elevation overflow-y-auto text-left"
          >
            <div className="px-3 py-2 border-b border-[rgba(15,23,42,0.06)] bg-[#FAFBFC]">
              <div className="text-[11px] font-semibold text-[#0F172A]">
                真值渲染引擎
              </div>
              <div className="text-[10.5px] text-[#64748B] mt-0.5">
                切换用于生成精确分页 PDF 的本机引擎
              </div>
            </div>

            <div className="p-1.5 space-y-0.5">
              <button
                type="button"
                role="menuitemradio"
                aria-checked={preference === "auto"}
                onClick={() => handleSelect("auto")}
                className={`w-full flex items-start justify-between gap-2 px-2.5 py-2 rounded-lg text-left transition-colors duration-150 cursor-pointer ${
                  preference === "auto"
                    ? "bg-[#EFF6FF] text-[#1D4ED8]"
                    : "hover:bg-[#EEF1F5] text-[#0F172A]"
                }`}
              >
                <div className="min-w-0">
                  <div className="text-xs font-medium leading-snug">
                    跟随系统默认
                  </div>
                  <div className="text-[10.5px] text-[#64748B] mt-0.5 truncate">
                    {defaultHost
                      ? `当前默认：${formatEngineFullName(defaultHost.kind)}`
                      : enginesStatus
                      ? "未检测到可用引擎"
                      : "正在检测默认引擎..."}
                  </div>
                </div>
                {preference === "auto" && (
                  <Check className="w-3.5 h-3.5 text-[#2563EB] shrink-0 mt-0.5" strokeWidth={1.75} />
                )}
              </button>

              <div className="my-1 h-px bg-[rgba(15,23,42,0.06)]" />

              {RENDER_ENGINE_KINDS.map((kind) => {
                const detected = installedEngines.find((e) => e.kind === kind);
                const installed = Boolean(detected);
                const selected = preference === kind;
                const verLabel = detected?.version
                  ? formatEngineDisplayName(kind, detected.version)
                  : null;
                return (
                  <button
                    key={kind}
                    type="button"
                    role="menuitemradio"
                    aria-checked={selected}
                    disabled={!installed}
                    onClick={() => handleSelect(kind)}
                    className={`w-full flex items-start justify-between gap-2 px-2.5 py-2 rounded-lg text-left transition-colors duration-150 ${
                      !installed
                        ? "opacity-45 cursor-not-allowed text-[#94A3B8]"
                        : selected
                        ? "bg-[#EFF6FF] text-[#1D4ED8] cursor-pointer"
                        : "hover:bg-[#EEF1F5] text-[#0F172A] cursor-pointer"
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="text-xs font-medium leading-snug">
                          {formatEngineFullName(kind)}
                        </span>
                        {detected?.isDefaultDocxHost && (
                          <span className="text-[10px] font-medium px-1.5 py-px rounded bg-[#E3F6EF] text-[#0E7A5F] border border-[#A7F3D0]">
                            系统默认
                          </span>
                        )}
                        {!installed && (
                          <span className="text-[10px] font-medium px-1.5 py-px rounded bg-[#EEF1F5] text-[#64748B]">
                            {enginesStatus ? "未安装" : "检测中"}
                          </span>
                        )}
                      </div>
                      <div className="text-[10.5px] text-[#64748B] mt-0.5 truncate">
                        {formatEngineModeHint(kind)}
                        {verLabel ? ` · ${verLabel}` : ""}
                      </div>
                    </div>
                    {selected && (
                      <Check className="w-3.5 h-3.5 text-[#2563EB] shrink-0 mt-0.5" strokeWidth={1.75} />
                    )}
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
