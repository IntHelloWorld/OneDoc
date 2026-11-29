import { History, Plus, Trash2, X } from "lucide-react";
import type { SessionSummary } from "../../types/agent";

export interface SessionHistoryPopoverProps {
  workspacePath: string | null;
  activeFileName: string;
  activeSessionId: string | null;
  docOnlySessions: boolean;
  displayedSessions: SessionSummary[];
  onSetDocOnlySessions: (docOnly: boolean) => void;
  onNewSession: () => void;
  onClose: () => void;
  onLoadSession: (sessionId: string) => void;
  onDeleteSession: (sessionId: string) => void;
}

function formatSessionTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

export function SessionHistoryPopover({
  workspacePath,
  activeFileName,
  activeSessionId,
  docOnlySessions,
  displayedSessions,
  onSetDocOnlySessions,
  onNewSession,
  onClose,
  onLoadSession,
  onDeleteSession,
}: SessionHistoryPopoverProps) {
  return (
    <div className="absolute top-[56px] left-2.5 right-2.5 z-30 rounded-xl bg-white border border-zinc-200/90 shadow-[0_14px_34px_-10px_rgba(15,23,42,0.18)] overflow-hidden animate-float-in">
      <div className="px-3 py-2.5 border-b border-zinc-200/75 bg-[#FAFAFB] flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <History className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
          <span className="text-xs font-semibold text-zinc-900">会话历史</span>
          <span className="text-[10.5px] text-zinc-400 tabular-nums">
            ({displayedSessions.length})
          </span>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={onNewSession}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium bg-zinc-900 hover:bg-zinc-800 text-white transition-colors cursor-pointer"
          >
            <Plus className="w-3 h-3" />
            <span>新建会话</span>
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭会话历史"
            className="p-1 rounded-lg text-zinc-400 hover:text-zinc-900 hover:bg-zinc-200/60 transition-colors cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      <div className="px-3 py-2 border-b border-zinc-100 flex items-center justify-between gap-2 bg-white">
        <div className="inline-flex items-center bg-zinc-100 p-0.5 rounded-lg border border-zinc-200/60">
          <button
            type="button"
            onClick={() => onSetDocOnlySessions(true)}
            className={`px-2 py-0.5 rounded-[6px] text-[11px] font-medium transition-colors cursor-pointer ${
              docOnlySessions
                ? "bg-white text-zinc-900 shadow-2xs"
                : "text-zinc-500 hover:text-zinc-800"
            }`}
          >
            仅当前文档
          </button>
          <button
            type="button"
            onClick={() => onSetDocOnlySessions(false)}
            className={`px-2 py-0.5 rounded-[6px] text-[11px] font-medium transition-colors cursor-pointer ${
              !docOnlySessions
                ? "bg-white text-zinc-900 shadow-2xs"
                : "text-zinc-500 hover:text-zinc-800"
            }`}
          >
            全部会话
          </button>
        </div>

        <span className="text-[10.5px] text-zinc-400 truncate">
          {docOnlySessions ? activeFileName : "当前工作区全部文档"}
        </span>
      </div>

      <div className="max-h-72 overflow-y-auto p-2 space-y-1">
        {!workspacePath ? (
          <div className="py-6 px-3 text-center text-xs text-zinc-400">
            打开本地工作区后，对话会话将自动持久保存至工作区。
          </div>
        ) : displayedSessions.length === 0 ? (
          <div className="py-6 px-3 text-center text-xs text-zinc-400">
            {docOnlySessions
              ? "当前文档暂无历史会话"
              : "当前工作区暂无历史会话"}
          </div>
        ) : (
          displayedSessions.map((s) => {
            const isCurrent = activeSessionId === s.sessionId;
            return (
              <div
                key={s.sessionId}
                onClick={() => onLoadSession(s.sessionId)}
                className={`group rounded-xl border px-2.5 py-2 transition-all cursor-pointer flex items-start justify-between gap-2 ${
                  isCurrent
                    ? "bg-indigo-50/65 border-indigo-200/80"
                    : "bg-[#FAFAFB] hover:bg-white border-zinc-200/70 hover:border-zinc-300"
                }`}
              >
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex items-center gap-1.5">
                    <span className="text-xs font-medium text-zinc-900 truncate">
                      {s.title || "未命名会话"}
                    </span>
                    {isCurrent && (
                      <span className="text-[9.5px] font-medium px-1.5 py-[1px] rounded-full bg-indigo-100 text-indigo-700 shrink-0">
                        当前
                      </span>
                    )}
                  </div>
                  {s.preview && (
                    <p className="text-[11px] text-zinc-500 truncate">
                      {s.preview}
                    </p>
                  )}
                  <div className="flex items-center gap-2 text-[10px] text-zinc-400 tabular-nums">
                    <span>{formatSessionTime(s.updatedAt)}</span>
                    <span>·</span>
                    <span>{s.messageCount} 条消息</span>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onDeleteSession(s.sessionId);
                  }}
                  title="删除会话记录"
                  aria-label="删除会话"
                  className="opacity-0 group-hover:opacity-100 p-1 rounded-md text-zinc-400 hover:text-rose-600 hover:bg-rose-50 transition-all cursor-pointer shrink-0"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
