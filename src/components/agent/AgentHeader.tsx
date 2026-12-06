import {
  History,
  Minimize2,
  RotateCcw,
  SlidersHorizontal,
} from "lucide-react";
import type { PiSidecarStatus } from "../../types/agent";
import { OneDocAiPrismIcon } from "../common/BrandIcons";

export interface AgentHeaderProps {
  desktopMode: boolean;
  isAgentRunning: boolean;
  piSidecarStatus: PiSidecarStatus;
  isAccountReady: boolean;
  providerLabel: string;
  model: string;
  historyOpen: boolean;
  messageCount: number;
  onToggleHistory: () => void;
  onCompactSession: () => void;
  onResetSession: () => void;
  onOpenSettings: () => void;
}

export function AgentHeader({
  desktopMode,
  isAgentRunning,
  piSidecarStatus,
  isAccountReady,
  providerLabel,
  model,
  historyOpen,
  messageCount,
  onToggleHistory,
  onCompactSession,
  onResetSession,
  onOpenSettings,
}: AgentHeaderProps) {
  return (
    <div className="px-4 py-2.5 border-b border-[var(--border-hairline)] flex items-center justify-between gap-2 shrink-0 bg-[var(--surface-shell)]">
      <div className="flex items-center gap-2 min-w-0 flex-1 overflow-hidden">
        <OneDocAiPrismIcon size="sm" variant="ring" />
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <span className="text-[13.5px] font-semibold tracking-tight text-[#0F172A]">
              OneDoc AI
            </span>
            {desktopMode && (
              <span
                title={
                  piSidecarStatus.lastError ||
                  (isAgentRunning
                    ? "Pi Agent 正在生成中"
                    : piSidecarStatus.running
                    ? "Pi Agent Sidecar 已连接"
                    : "Pi Agent Sidecar 待机")
                }
                className={`inline-block w-1.5 h-1.5 rounded-full shrink-0 ${
                  isAgentRunning
                    ? "bg-[#2563EB] animate-ai-pulse"
                    : piSidecarStatus.running
                    ? "bg-[#0E7A5F]"
                    : piSidecarStatus.lastError
                    ? "bg-[#D97706]"
                    : "bg-[#CBD5E1]"
                }`}
              />
            )}
            {isAgentRunning && (
              <span className="text-[11px] font-medium text-[#2563EB]">
                生成中
              </span>
            )}
          </div>

          <button
            type="button"
            onClick={onOpenSettings}
            title="点击切换模型或管理订阅账号"
            className="mt-0.5 inline-flex items-center gap-1.5 max-w-full rounded-md px-1.5 py-0.5 -ml-1.5 text-[11px] text-[#475569] hover:text-[#0F172A] hover:bg-[#EEF1F5] transition-colors duration-150 cursor-pointer"
          >
            <span
              className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                isAccountReady ? "bg-[#0E7A5F]" : "bg-[#D97706]"
              }`}
            />
            <span className="truncate font-medium text-[#475569]">
              {providerLabel}
            </span>
            <span className="text-[#CBD5E1]">/</span>
            <span className="truncate font-mono text-[10.5px] text-[#64748B]">
              {model}
            </span>
          </button>
        </div>
      </div>

      <div className="flex items-center gap-0.5 shrink-0">
        {desktopMode && (
          <button
            type="button"
            onClick={onToggleHistory}
            aria-expanded={historyOpen}
            title="会话历史与切换"
            className={`p-1.5 rounded-lg transition-colors duration-150 cursor-pointer ${
              historyOpen
                ? "bg-[#EFF6FF] text-[#2563EB]"
                : "text-[#64748B] hover:text-[#0F172A] hover:bg-[#EEF1F5]"
            }`}
          >
            <History className="w-3.5 h-3.5" strokeWidth={1.5} />
          </button>
        )}
        {messageCount > 2 && desktopMode && (
          <button
            type="button"
            onClick={onCompactSession}
            disabled={isAgentRunning}
            title="压缩早期上下文（Pi Session Compaction）"
            className="p-1.5 rounded-lg text-[#64748B] hover:text-[#0F172A] hover:bg-[#EEF1F5] disabled:opacity-35 transition-colors duration-150 cursor-pointer"
          >
            <Minimize2 className="w-3.5 h-3.5" strokeWidth={1.5} />
          </button>
        )}
        {messageCount > 0 && (
          <button
            type="button"
            onClick={onResetSession}
            title="清空并新建会话"
            className="p-1.5 rounded-lg text-[#64748B] hover:text-[#0F172A] hover:bg-[#EEF1F5] transition-colors duration-150 cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" strokeWidth={1.5} />
          </button>
        )}
        <button
          type="button"
          onClick={onOpenSettings}
          title="模型与订阅账号设置"
          className="p-1.5 rounded-lg text-[#64748B] hover:text-[#0F172A] hover:bg-[#EEF1F5] transition-colors duration-150 cursor-pointer"
        >
          <SlidersHorizontal className="w-3.5 h-3.5" strokeWidth={1.5} />
        </button>
      </div>
    </div>
  );
}
