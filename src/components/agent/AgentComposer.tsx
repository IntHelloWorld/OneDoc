import { useEffect, useRef, useState } from "react";
import {
  ArrowUp,
  CornerDownRight,
  FileText,
  ListPlus,
  Square,
  X,
} from "lucide-react";
import {
  followUpAgentPrompt,
  sendAgentPrompt,
  steerAgentPrompt,
  stopAgentExecution,
} from "../../lib/agent";
import { useActiveStyle, useAppStore } from "../../store/useAppStore";
import { isMultiBodyWriting } from "../../lib/writingPolicy";
import { OneDocAiPrismIcon } from "../common/BrandIcons";

export interface AgentComposerProps {
  desktopMode: boolean;
  externalPromptSignal?: { nonce: number; blockId: string } | null;
}

export function AgentComposer({
  desktopMode,
  externalPromptSignal,
}: AgentComposerProps) {
  const [input, setInput] = useState("");
  const [isFocused, setIsFocused] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  const activeFileName = useAppStore((s) => s.activeFileName);
  const multiBody = useAppStore(isMultiBodyWriting);
  const selectedBlockIds = useAppStore((s) => s.selectedBlockIds);
  const attachedFiles = useAppStore((s) => s.attachedFiles);
  const isAgentRunning = useAppStore((s) => s.isAgentRunning);
  const detachContextFile = useAppStore((s) => s.detachContextFile);
  const clearSelection = useAppStore((s) => s.clearSelection);
  const openTemplateStudio = useAppStore((s) => s.openTemplateStudio);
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

  const cardRimClass = isAgentRunning
    ? "ai-luminous-rim ai-streaming-rim"
    : isFocused
    ? "ai-luminous-rim"
    : "shadow-[0_0_0_1px_rgba(15,23,42,0.08),0_2px_8px_-2px_rgba(15,23,42,0.05)]";

  return (
    <div className="p-3 pt-1 shrink-0 bg-[var(--surface-shell)]">
      <div
        onFocus={() => setIsFocused(true)}
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
            setIsFocused(false);
          }
        }}
        className={`rounded-lg bg-white p-2.5 flex flex-col gap-1.5 transition-shadow duration-150 ${cardRimClass}`}
      >
        {/* Context & @ reference pills cleanly seated inside top of composer */}
        <div className="flex flex-wrap items-center gap-1.5">
          <span
            title={activeFileName}
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium bg-[#F2F4F7] text-[#475569] max-w-[148px]"
          >
            <FileText className="w-3 h-3 text-[#64748B] shrink-0" strokeWidth={1.5} />
            <span className="truncate">{activeFileName}</span>
          </span>

          {!multiBody && <button
            type="button"
            onClick={() => openTemplateStudio({ mode: "tune_active_doc" })}
            title="点击打开模板工作室"
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium bg-[#EFF6FF] hover:bg-[#DBEAFE] text-[#1D4ED8] max-w-[148px] transition-colors duration-150 cursor-pointer"
          >
            <OneDocAiPrismIcon size={11} variant="plain" />
            <span className="truncate">{activeStyle.name}</span>
          </button>}

          {selectedBlockIds.length > 0 && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium bg-[#FEF3C7] text-[#B45309] tabular-nums">
              <span>已选 {selectedBlockIds.length} 块</span>
              <button
                type="button"
                onClick={clearSelection}
                title="取消选中区块"
                aria-label="取消选中区块"
                className="hover:text-[#78350F] cursor-pointer"
              >
                <X className="w-3 h-3" strokeWidth={1.5} />
              </button>
            </span>
          )}

          {!multiBody && attachedFiles.map((f) => (
            <span
              key={f.path}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium bg-[#EFF6FF] text-[#1D4ED8] max-w-[165px]"
            >
              <span className="truncate">@{f.name}</span>
              <button
                type="button"
                onClick={() => detachContextFile(f.path)}
                title="移除参考文件"
                aria-label={`移除 ${f.name}`}
                className="text-[#2563EB]/70 hover:text-[#0F172A] cursor-pointer"
              >
                <X className="w-3 h-3" strokeWidth={1.5} />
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
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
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
              : multiBody
              ? "描述要修改的段落或填写项，修改后可逐项审阅..."
              : "描述写作目标、文档大纲或排版调整..."
          }
          className="w-full resize-none px-0.5 pt-1 pb-0.5 text-[13px] leading-relaxed text-[#0F172A] placeholder:text-[#94A3B8] outline-none bg-transparent select-text"
        />

        {/* Bottom action bar */}
        <div className="flex items-center justify-between gap-2 pt-0.5">
          <span className="text-[11px] font-mono text-[#94A3B8] truncate">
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
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium bg-[#FEF3C7] hover:bg-[#FDE68A] text-[#B45309] transition-colors duration-150 cursor-pointer"
                  >
                    <CornerDownRight className="w-3 h-3" strokeWidth={1.5} />
                    <span>引导</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleFollowUp}
                    title="待本轮完全结束后自动追问"
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium bg-[#EEF1F5] hover:bg-[#E4E8EE] text-[#0F172A] transition-colors duration-150 cursor-pointer"
                  >
                    <ListPlus className="w-3 h-3" strokeWidth={1.5} />
                    <span>追问</span>
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={() => void stopAgentExecution()}
                title="停止当前生成"
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium bg-[#FDECEE] hover:bg-[#FADADD] text-[#C2253A] transition-colors duration-150 cursor-pointer"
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
              aria-label="发送"
              title="发送指令 (Enter)"
              className="onedoc-cobalt-cta w-7 h-7 rounded-lg flex items-center justify-center disabled:opacity-35 disabled:shadow-none cursor-pointer shrink-0"
            >
              <ArrowUp className="w-4 h-4" strokeWidth={1.75} />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
