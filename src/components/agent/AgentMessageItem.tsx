import { memo, useState } from "react";
import {
  AlertCircle,
  Brain,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  CornerDownRight,
  FileCode2,
  FileDiff,
  FileDown,
  FileOutput,
  FileSearch,
  FileText,
  FolderSearch,
  ListTree,
  Loader2,
  Palette,
  PenLine,
  Search,
  ShieldCheck,
  Sparkles,
  Wrench,
} from "lucide-react";
import type {
  AgentMessage,
  OneDocToolName,
  ToolExecutionLog,
} from "../../types/agent";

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
  inspect_docx_structure: { label: "解析 DOCX 结构", icon: FileCode2 },
  patch_existing_docx: { label: "无损修订 DOCX", icon: FileDiff },
  export_docx: { label: "编译导出 DOCX", icon: FileOutput },
  export_pdf: { label: "导出 PDF 文档", icon: FileDown },
};

function ToolRow({ log }: { log: ToolExecutionLog }) {
  const [expanded, setExpanded] = useState(false);
  const meta = Object.prototype.hasOwnProperty.call(TOOL_META, log.name)
    ? TOOL_META[log.name as OneDocToolName]
    : undefined;
  const ToolIcon = meta?.icon ?? Wrench;
  const hasDetails = Boolean(log.argsPreview || log.resultPreview);

  return (
    <div className="rounded-xl border border-zinc-200/75 bg-[#FAFAFB] overflow-hidden transition-colors">
      <button
        type="button"
        onClick={() => hasDetails && setExpanded((v) => !v)}
        className={`w-full px-2.5 py-1.5 flex items-center justify-between gap-2 text-left transition-colors ${
          hasDetails
            ? "hover:bg-zinc-100/70 cursor-pointer"
            : "cursor-default"
        }`}
      >
        <div className="flex items-center gap-2 min-w-0">
          <span className="shrink-0 flex items-center justify-center">
            {log.status === "running" ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin text-indigo-600" />
            ) : log.status === "error" ? (
              <AlertCircle className="w-3.5 h-3.5 text-rose-600" />
            ) : (
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
            )}
          </span>
          <ToolIcon className="w-3 h-3 text-zinc-400 shrink-0" />
          <span className="text-[11.5px] font-medium text-zinc-700 truncate">
            {meta?.label ?? log.name}
          </span>
          {meta && (
            <span className="text-[10px] font-mono text-zinc-400 truncate hidden sm:inline">
              {log.name}
            </span>
          )}
        </div>
        {hasDetails && (
          <span className="text-zinc-400 shrink-0">
            {expanded ? (
              <ChevronDown className="w-3 h-3" />
            ) : (
              <ChevronRight className="w-3 h-3" />
            )}
          </span>
        )}
      </button>

      {expanded && hasDetails && (
        <div className="px-3 py-2 border-t border-zinc-200/70 bg-white space-y-1.5 font-mono text-[10.5px] leading-relaxed text-zinc-600 break-all select-text">
          {log.argsPreview && (
            <div>
              <span className="text-zinc-400 select-none">args · </span>
              <span>{log.argsPreview}</span>
            </div>
          )}
          {log.resultPreview && (
            <div>
              <span className="text-zinc-400 select-none">result · </span>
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
    <div className="rounded-xl border border-zinc-200/75 bg-[#FAFAFB] overflow-hidden">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="w-full px-2.5 py-1.5 flex items-center justify-between gap-2 text-zinc-600 hover:text-zinc-900 hover:bg-zinc-100/70 transition-colors cursor-pointer"
      >
        <span className="flex items-center gap-1.5 text-[11.5px] font-medium min-w-0">
          <Brain
            className={`w-3.5 h-3.5 shrink-0 ${
              isStreaming
                ? "text-indigo-600 animate-pulse"
                : "text-zinc-400"
            }`}
          />
          <span className={isStreaming ? "text-indigo-700" : "text-zinc-600"}>
            {isStreaming ? "正在深度思考" : "思考过程"}
          </span>
          <span className="text-[10.5px] text-zinc-400 tabular-nums">
            {thinking.length} 字
          </span>
        </span>
        {open ? (
          <ChevronDown className="w-3 h-3 text-zinc-400 shrink-0" />
        ) : (
          <ChevronRight className="w-3 h-3 text-zinc-400 shrink-0" />
        )}
      </button>
      {open && (
        <div className="px-3 py-2.5 border-t border-zinc-200/65 bg-white/70 text-[11.5px] text-zinc-500 whitespace-pre-wrap leading-relaxed select-text max-h-52 overflow-y-auto">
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
        <strong key={i} className="font-semibold text-zinc-900">
          {p.slice(2, -2)}
        </strong>
      );
    }
    if (p.startsWith("`") && p.endsWith("`")) {
      return (
        <code
          key={i}
          className="px-1.5 py-0.5 rounded-md bg-zinc-100 border border-zinc-200/70 text-zinc-800 font-mono text-[11px]"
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
    <div className="space-y-1.5 text-[13px] leading-[1.65] text-zinc-800 select-text">
      {lines.map((line, idx) => {
        const trimmed = line.trim();
        if (!trimmed) return <div key={idx} className="h-1" />;
        if (trimmed.startsWith("### ")) {
          return (
            <div
              key={idx}
              className="font-semibold text-[13px] text-zinc-900 pt-1.5 tracking-tight"
            >
              {renderInlineMarkdown(trimmed.slice(4))}
            </div>
          );
        }
        if (trimmed.startsWith("## ")) {
          return (
            <div
              key={idx}
              className="font-semibold text-[14px] text-zinc-900 pt-2 tracking-tight"
            >
              {renderInlineMarkdown(trimmed.slice(3))}
            </div>
          );
        }
        if (trimmed.startsWith("- ") || trimmed.startsWith("* ")) {
          return (
            <div key={idx} className="flex items-start gap-2 pl-0.5">
              <span className="w-1 h-1 rounded-full bg-zinc-400 mt-2 shrink-0" />
              <span className="flex-1">
                {renderInlineMarkdown(trimmed.slice(2))}
              </span>
            </div>
          );
        }
        const orderedMatch = trimmed.match(/^(\d+)\.\s+(.*)$/);
        if (orderedMatch) {
          return (
            <div key={idx} className="flex items-start gap-1.5 pl-0.5">
              <span className="text-[11.5px] font-medium text-zinc-400 tabular-nums mt-[1px] shrink-0">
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
  return (
    <div
      className={
        message.role === "user" ? "flex flex-col items-end" : "space-y-2.5"
      }
    >
      {message.role === "user" ? (
        <div className="max-w-[88%] rounded-2xl rounded-tr-sm bg-zinc-100/90 border border-zinc-200/60 text-zinc-900 px-3.5 py-2.5 text-[13px] leading-relaxed select-text">
          {message.isSteering && (
            <span className="inline-flex items-center gap-1 text-[10px] font-medium bg-amber-50/90 text-amber-700 border border-amber-200/70 px-1.5 py-0.5 rounded-md mr-1.5 align-middle">
              <CornerDownRight className="w-2.5 h-2.5" />
              途中引导
            </span>
          )}
          <span className="whitespace-pre-wrap">{message.content}</span>
        </div>
      ) : (
        <div className="space-y-2.5">
          {/* Minimal AI attribution row */}
          <div className="flex items-center gap-1.5">
            <span className="w-4.5 h-4.5 rounded-md bg-indigo-50/85 border border-indigo-200/60 text-indigo-600 flex items-center justify-center shrink-0">
              <Sparkles className="w-2.5 h-2.5" />
            </span>
            <span className="text-[11px] font-medium text-zinc-500">
              OneDoc AI
            </span>
            {message.isStreaming && (
              <span className="inline-flex items-center gap-1 text-[10.5px] text-indigo-600">
                <span className="w-1.5 h-1.5 rounded-full bg-indigo-500 animate-pulse" />
              </span>
            )}
          </div>

          {message.thinking && (
            <ThinkingDrawer
              thinking={message.thinking}
              isStreaming={Boolean(message.isStreaming && !message.content)}
            />
          )}

          {message.tools && message.tools.length > 0 && (
            <div className="space-y-1.5">
              {message.tools.map((t) => (
                <ToolRow key={t.id} log={t} />
              ))}
            </div>
          )}

          {message.content && (
            <div className="pl-0.5">
              <SimpleMarkdownText text={message.content} />
            </div>
          )}

          {message.isStreaming &&
            !message.content &&
            !message.thinking &&
            (!message.tools || message.tools.length === 0) && (
              <div className="flex items-center gap-2 text-xs text-zinc-500 pl-0.5 py-1">
                <Loader2 className="w-3.5 h-3.5 animate-spin text-indigo-600 shrink-0" />
                <span>正在理解上下文与编排文档...</span>
              </div>
            )}

          {message.error && (
            <div className="p-3 rounded-xl bg-rose-50/80 border border-rose-200/75 text-xs text-rose-700 flex items-start gap-2 break-all select-text">
              <AlertCircle className="w-3.5 h-3.5 text-rose-600 shrink-0 mt-0.5" />
              <span>{message.error}</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export const AgentMessageItem = memo(AgentMessageItemImpl);
