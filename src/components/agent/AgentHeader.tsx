import {
  History,
  Minimize2,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
} from "lucide-react";
import type { PiSidecarStatus } from "../../types/agent";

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
    <div className="px-4 py-3 border-b border-zinc-200/75 flex items-center justify-between gap-2 shrink-0 bg-white">
      <div className="flex items-center gap-2.5 min-w-0">
        <div className="w-6 h-6 rounded-lg bg-gradient-to-br from-indigo-600 to-violet-600 text-white flex items-center justify-center shrink-0 shadow-[0_2px_8px_-2px_rgba(79,70,229,0.5)]">
          <Sparkles className="w-3.5 h-3.5" />
        </div>
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <span className="text-[13px] font-semibold tracking-tight text-zinc-900">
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
                    ? "bg-indigo-500 animate-pulse"
                    : piSidecarStatus.running
                    ? "bg-emerald-500"
                    : piSidecarStatus.lastError
                    ? "bg-amber-500"
                    : "bg-zinc-300"
                }`}
              />
            )}
            {isAgentRunning && (
              <span className="text-[10.5px] font-medium text-indigo-600">
                生成中
              </span>
            )}
          </div>

          <button
            type="button"
            onClick={onOpenSettings}
            title="点击切换模型或管理订阅账号"
            className="mt-0.5 inline-flex items-center gap-1.5 max-w-[235px] rounded-md px-1.5 py-0.5 -ml-1.5 text-[11px] text-zinc-500 hover:text-zinc-900 hover:bg-zinc-100 transition-colors cursor-pointer"
          >
            <span
              className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                isAccountReady ? "bg-emerald-500" : "bg-amber-400"
              }`}
            />
            <span className="truncate font-medium text-zinc-600">
              {providerLabel}
            </span>
            <span className="text-zinc-300">/</span>
            <span className="truncate font-mono text-[10.5px] text-zinc-500">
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
            className={`p-1.5 rounded-lg transition-colors cursor-pointer ${
              historyOpen
                ? "bg-indigo-50 text-indigo-600"
                : "text-zinc-500 hover:text-zinc-900 hover:bg-zinc-100"
            }`}
          >
            <History className="w-3.5 h-3.5" />
          </button>
        )}
        {messageCount > 2 && desktopMode && (
          <button
            type="button"
            onClick={onCompactSession}
            disabled={isAgentRunning}
            title="压缩早期上下文（Pi Session Compaction）"
            className="p-1.5 rounded-lg text-zinc-500 hover:text-zinc-900 hover:bg-zinc-100 disabled:opacity-35 transition-colors cursor-pointer"
          >
            <Minimize2 className="w-3.5 h-3.5" />
          </button>
        )}
        {messageCount > 0 && (
          <button
            type="button"
            onClick={onResetSession}
            title="清空并新建会话"
            className="p-1.5 rounded-lg text-zinc-500 hover:text-zinc-900 hover:bg-zinc-100 transition-colors cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
          </button>
        )}
        <button
          type="button"
          onClick={onOpenSettings}
          title="模型与订阅账号设置"
          className="p-1.5 rounded-lg text-zinc-500 hover:text-zinc-900 hover:bg-zinc-100 transition-colors cursor-pointer"
        >
          <SlidersHorizontal className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
}
