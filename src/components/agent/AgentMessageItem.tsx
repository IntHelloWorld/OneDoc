import { memo, useState } from "react";
import {
  AlertCircle,
  ChevronDown,
  ChevronRight,
  CornerDownRight,
  FileCode2,
  FileDown,
  FileOutput,
  FileSearch,
  FileText,
  FolderSearch,
  ListTree,
  Palette,
  PenLine,
  Search,
  ShieldCheck,
  Wrench,
} from "lucide-react";
import type {
  AgentMessage,
  OneDocToolName,
  ToolExecutionLog,
} from "../../types/agent";
import { OneDocAiPrismIcon } from "../common/BrandIcons";

export const TOOL_META: Record<
  OneDocToolName,
  { label: string; icon: typeof Wrench }
> = {
  od_tree: { label: "查看文档章节树", icon: ListTree },
  od_read: { label: "读取语义源码切片", icon: FileSearch },
  od_search: { label: "搜索当前文档内容", icon: Search },
  od_edit: { label: "精准编辑语义源码", icon: FileCode2 },
  od_write: { label: "起草 / 重写章节源码", icon: PenLine },
  inspect_style_profile: { label: "读取样式契约", icon: Palette },
  list_workspace_files: { label: "浏览工作区文件", icon: FolderSearch },
  read_workspace_file: { label: "读取参考文件", icon: FileText },
  search_workspace: { label: "全文检索工作区", icon: Search },
  update_style_profile: { label: "调整文档样式", icon: Palette },
  lint_document: { label: "执行合规定检", icon: ShieldCheck },
  export_docx: { label: "编译导出 DOCX", icon: FileOutput },
  export_pdf: { label: "导出 PDF 文档", icon: FileDown },
};

function ToolRow({ log }: { log: ToolExecutionLog }) {
  const [expanded, setExpanded] = useState(false);
  const meta = Object.prototype.hasOwnProperty.call(TOOL_META, log.name)
    ? TOOL_META[log.name as OneDocToolName]
    : undefined;
  const hasDetails = Boolean(log.argsPreview || log.resultPreview);
  const isError = log.status === "error";
  const isRunning = log.status === "running";

  return (
    <div className="flex flex-col items-start max-w-full">
      <button
        type="button"
        onClick={() => hasDetails && setExpanded((v) => !v)}
        aria-expanded={hasDetails ? expanded : undefined}
        className={`h-6 max-w-full inline-flex items-center gap-1.5 px-2.5 rounded-full text-[11.5px] font-medium transition-colors duration-150 ${
          isError
            ? "bg-[#FDECEE] text-[#C2253A] hover:bg-[#FADADD]"
            : "bg-[rgba(37,99,235,0.06)] text-[#3B5BDB] hover:bg-[rgba(37,99,235,0.10)]"
        } ${hasDetails ? "cursor-pointer" : "cursor-default"}`}
      >
        <span
          className={`w-1.5 h-1.5 rounded-full shrink-0 ${
            isError
              ? "bg-[#C2253A]"
              : isRunning
              ? "bg-[#2563EB] animate-ai-pulse"
              : "bg-[#2563EB]"
          }`}
        />
        <span className="truncate">{meta?.label ?? log.name}</span>
        {meta && (
          <span className="text-[10.5px] font-mono opacity-70 truncate hidden sm:inline tabular-nums">
            · {log.name}
          </span>
        )}
        {hasDetails && (
          <span className="opacity-70 shrink-0">
            {expanded ? (
              <ChevronDown className="w-3 h-3" strokeWidth={1.5} />
            ) : (
              <ChevronRight className="w-3 h-3" strokeWidth={1.5} />
            )}
          </span>
        )}
      </button>

      {expanded && hasDetails && (
        <div className="mt-1.5 w-full rounded-lg border border-[rgba(15,23,42,0.06)] bg-white px-3 py-2 space-y-1 font-mono text-[10.5px] leading-relaxed text-[#475569] break-all select-text">
          {log.argsPreview && (
            <div>
              <span className="text-[#94A3B8] select-none">args · </span>
              <span>{log.argsPreview}</span>
            </div>
          )}
          {log.resultPreview && (
            <div>
              <span className="text-[#94A3B8] select-none">result · </span>
              <span>{log.resultPreview}</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function ThinkingDrawer({
  thinking,
  isStreaming,
}: {
  thinking: string;
  isStreaming?: boolean;
}) {
  const [open, setOpen] = useState(false);

  return (
    <div className="flex flex-col items-start max-w-full">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="h-6 max-w-full inline-flex items-center gap-1.5 px-2.5 rounded-full bg-[rgba(37,99,235,0.06)] hover:bg-[rgba(37,99,235,0.10)] text-[#3B5BDB] text-[11.5px] font-medium transition-colors duration-150 cursor-pointer"
      >
        <span
          className={`w-1.5 h-1.5 rounded-full bg-[#2563EB] shrink-0 ${
            isStreaming ? "animate-ai-pulse" : ""
          }`}
        />
        <span className="truncate">
          {isStreaming ? "正在深度思考" : "思考过程"}
        </span>
        <span className="font-mono text-[10.5px] opacity-75 tabular-nums shrink-0">
          · {thinking.length} 字
        </span>
        {open ? (
          <ChevronDown className="w-3 h-3 opacity-70 shrink-0" strokeWidth={1.5} />
        ) : (
          <ChevronRight className="w-3 h-3 opacity-70 shrink-0" strokeWidth={1.5} />
        )}
      </button>
      {open && (
        <div className="mt-1.5 w-full rounded-lg border border-[rgba(15,23,42,0.06)] bg-white px-3 py-2 text-[11.5px] text-[#475569] whitespace-pre-wrap leading-relaxed select-text max-h-52 overflow-y-auto">
          {thinking}
        </div>
      )}
    </div>
  );
}

function renderInlineMarkdown(text: string) {
  const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return parts.map((p, i) => {
    if (p.startsWith("**") && p.endsWith("**")) {
      return (
        <strong key={i} className="font-semibold text-[#0F172A]">
          {p.slice(2, -2)}
        </strong>
      );
    }
    if (p.startsWith("`") && p.endsWith("`")) {
      return (
        <code
          key={i}
          className="px-1.5 py-0.5 rounded bg-[#EEF1F5] text-[#0F172A] font-mono text-[11.5px]"
        >
          {p.slice(1, -1)}
        </code>
      );
    }
    return <span key={i}>{p}</span>;
  });
}

function SimpleMarkdownText({ text }: { text: string }) {
  const lines = text.split("\n");
  return (
    <div className="space-y-1.5 text-[13px] leading-[1.65] text-[#0F172A] select-text">
      {lines.map((line, idx) => {
        const trimmed = line.trim();
        if (!trimmed) return <div key={idx} className="h-1" />;
        if (trimmed.startsWith("### ")) {
          return (
            <div
              key={idx}
              className="font-semibold text-[13px] text-[#0F172A] pt-1.5 tracking-tight"
            >
              {renderInlineMarkdown(trimmed.slice(4))}
            </div>
          );
        }
        if (trimmed.startsWith("## ")) {
          return (
            <div
              key={idx}
              className="font-semibold text-[14px] text-[#0F172A] pt-2 tracking-tight"
            >
              {renderInlineMarkdown(trimmed.slice(3))}
            </div>
          );
        }
        if (trimmed.startsWith("- ") || trimmed.startsWith("* ")) {
          return (
            <div key={idx} className="flex items-start gap-2 pl-0.5 text-[#475569]">
              <span className="w-1 h-1 rounded-full bg-[#94A3B8] mt-2 shrink-0" />
              <span className="flex-1">
                {renderInlineMarkdown(trimmed.slice(2))}
              </span>
            </div>
          );
        }
        const orderedMatch = trimmed.match(/^(\d+)\.\s+(.*)$/);
        if (orderedMatch) {
          return (
            <div key={idx} className="flex items-start gap-1.5 pl-0.5 text-[#475569]">
              <span className="text-[11.5px] font-mono font-medium text-[#64748B] tabular-nums mt-[1px] shrink-0">
                {orderedMatch[1]}.
              </span>
              <span className="flex-1">
                {renderInlineMarkdown(orderedMatch[2])}
              </span>
            </div>
          );
        }
        return <p key={idx}>{renderInlineMarkdown(line)}</p>;
      })}
    </div>
  );
}

export interface AgentMessageItemProps {
  message: AgentMessage;
}

function AgentMessageItemImpl({ message }: AgentMessageItemProps) {
  const showInitialThinkingPlaceholder = Boolean(
    message.isStreaming &&
      !message.content &&
      !message.thinking &&
      (!message.tools || message.tools.length === 0)
  );
  const showBodyRow = Boolean(
    message.content || showInitialThinkingPlaceholder || message.error
  );

  return (
    <div
      className={
        message.role === "user" ? "flex flex-col items-end" : "space-y-2.5"
      }
    >
      {message.role === "user" ? (
        <div className="max-w-[88%] rounded-xl rounded-tr-[4px] bg-[#EEF1F5] text-[#0F172A] px-3.5 py-2.5 text-[13px] leading-relaxed select-text">
          {message.isSteering && (
            <span className="inline-flex items-center gap-1 text-[10px] font-medium bg-[#FEF3C7] text-[#B45309] px-1.5 py-0.5 rounded-md mr-1.5 align-middle">
              <CornerDownRight className="w-2.5 h-2.5" strokeWidth={1.5} />
              途中引导
            </span>
          )}
          <span className="whitespace-pre-wrap">{message.content}</span>
        </div>
      ) : (
        <div className="space-y-2.5">
          {message.thinking && (
            <ThinkingDrawer
              thinking={message.thinking}
              isStreaming={Boolean(message.isStreaming && !message.content)}
            />
          )}

          {message.tools && message.tools.length > 0 && (
            <div className="flex flex-col items-start gap-1.5">
              {message.tools.map((t) => (
                <ToolRow key={t.id} log={t} />
              ))}
            </div>
          )}

          {showBodyRow && (
            <div className="flex gap-2.5 items-start">
              <OneDocAiPrismIcon
                size="sm"
                variant="ring"
                className={`mt-0.5 ${
                  message.isStreaming ? "animate-ai-pulse" : ""
                }`}
              />
              <div className="flex-1 min-w-0 space-y-2">
                {message.content && <SimpleMarkdownText text={message.content} />}

                {showInitialThinkingPlaceholder && (
                  <div className="flex items-center gap-2 text-xs text-[#475569] py-0.5">
                    <span>正在理解上下文与编排文档...</span>
                  </div>
                )}

                {message.error && (
                  <div className="p-2.5 rounded-lg bg-[#FDECEE] text-xs text-[#C2253A] flex items-start gap-2 break-all select-text">
                    <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" strokeWidth={1.5} />
                    <span>{message.error}</span>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export const AgentMessageItem = memo(AgentMessageItemImpl);
