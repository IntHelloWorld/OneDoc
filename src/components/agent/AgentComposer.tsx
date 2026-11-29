import { useEffect, useRef, useState } from "react";
import {
  ArrowUp,
  CornerDownRight,
  FileText,
  ListPlus,
  Paperclip,
  Sparkles,
  Square,
  X,
} from "lucide-react";
import {
  followUpAgentPrompt,
  sendAgentPrompt,
  steerAgentPrompt,
  stopAgentExecution,
} from "../../lib/agentEngine";
import { useActiveStyle, useAppStore } from "../../store/useAppStore";

export interface AgentComposerProps {
  desktopMode: boolean;
  externalPromptSignal?: { nonce: number; blockId: string } | null;
}

export function AgentComposer({
  desktopMode,
  externalPromptSignal,
}: AgentComposerProps) {
  const [input, setInput] = useState("");
  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  const activeFileName = useAppStore((s) => s.activeFileName);
  const selectedBlockIds = useAppStore((s) => s.selectedBlockIds);
  const attachedFiles = useAppStore((s) => s.attachedFiles);
  const isAgentRunning = useAppStore((s) => s.isAgentRunning);
  const detachContextFile = useAppStore((s) => s.detachContextFile);
  const clearSelection = useAppStore((s) => s.clearSelection);
  const setStyleStudioOpen = useAppStore((s) => s.setStyleStudioOpen);
  const activeStyle = useActiveStyle();

  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    const nextHeight = Math.min(Math.max(el.scrollHeight, 52), 164);
    el.style.height = `${nextHeight}px`;
  }, [input]);

  useEffect(() => {
    if (externalPromptSignal) {
      setInput((prev) =>
        prev.trim()
          ? prev
          : "请将我选中的区块改写得更加严谨、专业、条理清晰："
      );
      inputRef.current?.focus();
    }
  }, [externalPromptSignal]);

  const handleSend = () => {
    const trimmed = input.trim();
    if (!trimmed) return;
    setInput("");
    if (isAgentRunning) {
      if (desktopMode) void steerAgentPrompt(trimmed);
      return;
    }
    void sendAgentPrompt(trimmed);
  };

  const handleSteer = () => {
    const trimmed = input.trim();
    if (!trimmed || !isAgentRunning || !desktopMode) return;
    setInput("");
    void steerAgentPrompt(trimmed);
  };

  const handleFollowUp = () => {
    const trimmed = input.trim();
    if (!trimmed || !isAgentRunning || !desktopMode) return;
    setInput("");
    void followUpAgentPrompt(trimmed);
  };

  return (
    <div className="px-3 pb-3 pt-1 shrink-0 bg-white">
      <div className="rounded-xl bg-white border border-zinc-200/90 shadow-xs focus-within:border-indigo-400/80 focus-within:ring-2 focus-within:ring-indigo-500/10 transition-all overflow-hidden">
        {/* Context pills cleanly seated inside top of composer */}
        <div className="px-2.5 pt-2 pb-1.5 border-b border-zinc-100 flex flex-wrap items-center gap-1.5">
          <span
            title={activeFileName}
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10.5px] font-medium bg-zinc-100/85 text-zinc-600 border border-zinc-200/60 max-w-[148px]"
          >
            <FileText className="w-2.5 h-2.5 text-zinc-400 shrink-0" />
            <span className="truncate">{activeFileName}</span>
          </span>

          <button
            type="button"
            onClick={() => setStyleStudioOpen(true)}
            title="点击打开样式工作室"
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10.5px] font-medium bg-indigo-50/75 hover:bg-indigo-100/75 text-indigo-700 border border-indigo-200/60 max-w-[148px] transition-colors cursor-pointer"
          >
            <Sparkles className="w-2.5 h-2.5 shrink-0" />
            <span className="truncate">{activeStyle.name}</span>
          </button>

          {selectedBlockIds.length > 0 && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10.5px] font-medium bg-amber-50/85 border border-amber-200/70 text-amber-700 tabular-nums">
              <span>已选 {selectedBlockIds.length} 块</span>
              <button
                type="button"
                onClick={clearSelection}
                title="取消选中区块"
                className="hover:text-amber-950 cursor-pointer"
              >
                <X className="w-2.5 h-2.5" />
              </button>
            </span>
          )}

          {attachedFiles.map((f) => (
            <span
              key={f.path}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10.5px] font-medium bg-emerald-50/80 border border-emerald-200/70 text-emerald-700 max-w-[155px]"
            >
              <Paperclip className="w-2.5 h-2.5 shrink-0" />
              <span className="truncate">{f.name}</span>
              <button
                type="button"
                onClick={() => detachContextFile(f.path)}
                title="移除参考文件"
                className="hover:text-emerald-950 cursor-pointer"
              >
                <X className="w-2.5 h-2.5" />
              </button>
            </span>
          ))}
        </div>

        {/* Borderless auto-growing textarea */}
        <textarea
          ref={inputRef}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              handleSend();
            }
          }}
          rows={2}
          placeholder={
            isAgentRunning && desktopMode
              ? "生成中可输入纠偏指令，Enter 发送途中引导 (Steer)..."
              : selectedBlockIds.length > 0
              ? "输入针对已选区块的改写、扩写或润色要求..."
              : "描述写作目标、文档大纲或排版调整..."
          }
          className="w-full resize-none px-3 pt-2.5 pb-1.5 text-[13px] leading-relaxed text-zinc-900 placeholder:text-zinc-400 outline-none bg-transparent select-text"
        />

        {/* Bottom action bar */}
        <div className="px-2.5 pb-2 pt-1 flex items-center justify-between gap-2">
          <span className="text-[10.5px] text-zinc-400 truncate">
            {selectedBlockIds.length > 0
              ? "聚焦已选区块 · 块级 Diff 审核"
              : isAgentRunning
              ? "支持途中引导或排队追问"
              : "Enter 发送 · Shift+Enter 换行"}
          </span>

          {isAgentRunning ? (
            <div className="flex items-center gap-1.5 shrink-0">
              {desktopMode && input.trim() && (
                <>
                  <button
                    type="button"
                    onClick={handleSteer}
                    title="当前工具执行完后立即插话纠偏"
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium bg-amber-50 hover:bg-amber-100 text-amber-700 border border-amber-200/80 transition-colors cursor-pointer"
                  >
                    <CornerDownRight className="w-3 h-3" />
                    <span>引导</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleFollowUp}
                    title="待本轮完全结束后自动追问"
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium bg-zinc-100 hover:bg-zinc-200/80 text-zinc-700 transition-colors cursor-pointer"
                  >
                    <ListPlus className="w-3 h-3" />
                    <span>追问</span>
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={() => void stopAgentExecution()}
                title="停止当前生成"
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium bg-rose-50 hover:bg-rose-100 text-rose-600 border border-rose-200/80 transition-colors cursor-pointer"
              >
                <Square className="w-2.5 h-2.5 fill-current" />
                <span>停止</span>
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={handleSend}
              disabled={!input.trim()}
              title="发送指令 (Enter)"
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11.5px] font-medium bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 text-white shadow-2xs disabled:opacity-35 disabled:from-zinc-300 disabled:to-zinc-300 disabled:shadow-none transition-all cursor-pointer shrink-0"
            >
              <ArrowUp className="w-3.5 h-3.5" />
              <span>发送</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
