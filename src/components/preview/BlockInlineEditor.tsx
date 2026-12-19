import { useRef, useState } from "react";
import { Bold, Code, Italic, Sigma, Underline } from "lucide-react";
import { hasAnyRunFormatting } from "../../lib/odxml";
import { isHeadingLevelManaged } from "../../lib/numbering";
import {
  getHeadingDisplayPrefix,
  type HeadingDisplayMap,
} from "../../lib/style";
import type { DocBlock } from "../../types/document";
import type { StyleProfile } from "../../types/style";
import { equationRows, insertEquation, InlineEquationEditor } from "./InlineEquationEditor";
import {
  getInitialImageEditDraft,
  getInitialTextEditDraft,
  isHeadingExcludedFromNumbering,
  type ImageEditDraft,
  type InlineEditPayload,
} from "./previewHelpers";

export interface BlockInlineEditorProps {
  block: DocBlock;
  canInsertEquation: boolean;
  style: StyleProfile;
  headingDisplayMap: HeadingDisplayMap;
  onToggleHeadingNumbered: (blockId: string) => void;
  onCancel: () => void;
  onCommit: (blockId: string, payload: InlineEditPayload) => void;
}

/**
 * Owns its own volatile editing draft (`editDraft` / `imageDraft`) so keystrokes
 * never trigger re-renders in `PagedPreview`, sibling pages, or sibling `BlockCard`s.
 */
export function BlockInlineEditor({
  block,
  canInsertEquation,
  style,
  headingDisplayMap,
  onToggleHeadingNumbered,
  onCancel,
  onCommit,
}: BlockInlineEditorProps) {
  const [equations, setEquations] = useState(() => equationRows(block));
  const [editDraft, setEditDraft] = useState<string>(() =>
    equations ? "" : getInitialTextEditDraft(block, style.numbering, headingDisplayMap)
  );
  const [imageDraft, setImageDraft] = useState<ImageEditDraft>(() =>
    getInitialImageEditDraft(block)
  );
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  if (equations) {
    return (
      <InlineEquationEditor
        initial={equations}
        onCancel={onCancel}
        onSave={(rows) => onCommit(block.id, { equationRows: rows })}
      />
    );
  }

  const insertAtSelection = block.type === "paragraph" &&
    !hasAnyRunFormatting(block.runs) && block.runs.map((r) => r.text).join("") === editDraft;

  const handleCommit = () => {
    onCommit(block.id, { textDraft: editDraft, imageDraft });
  };

  const wrapSelection = (
    prefix: string,
    suffix: string,
    placeholder: string
  ) => {
    const ta = textareaRef.current;
    if (!ta) {
      setEditDraft((prev) => `${prev}${prefix}${placeholder}${suffix}`);
      return;
    }
    const start = ta.selectionStart ?? editDraft.length;
    const end = ta.selectionEnd ?? editDraft.length;
    const selected = editDraft.slice(start, end);
    const inner = selected || placeholder;
    const nextText =
      editDraft.slice(0, start) + prefix + inner + suffix + editDraft.slice(end);
    setEditDraft(nextText);
    const selStart = start + prefix.length;
    const selEnd = selStart + inner.length;
    requestAnimationFrame(() => {
      ta.focus();
      ta.setSelectionRange(selStart, selEnd);
    });
  };

  if (block.type === "image") {
    return (
      <div
        onClick={(e) => e.stopPropagation()}
        className="no-print my-2 p-3 rounded-lg bg-white ai-luminous-rim space-y-2.5"
      >
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <div className="space-y-1">
            <label className="text-[11px] font-medium text-[#475569]">
              图片题注 (Caption)
            </label>
            <input
              type="text"
              value={imageDraft.caption}
              onChange={(e) =>
                setImageDraft((d) => ({ ...d, caption: e.target.value }))
              }
              placeholder="例如：图1 系统总体架构"
              className="w-full px-2.5 py-1.5 text-xs bg-[#FAFBFC] border border-[rgba(15,23,42,0.10)] rounded-lg outline-none focus:bg-white focus:border-[#2563EB] focus:ring-2 focus:ring-[#2563EB]/12 transition-colors duration-150"
            />
          </div>
          <div className="space-y-1">
            <label className="text-[11px] font-medium text-[#475569]">
              替代文本 (Alt)
            </label>
            <input
              type="text"
              value={imageDraft.alt}
              onChange={(e) =>
                setImageDraft((d) => ({ ...d, alt: e.target.value }))
              }
              placeholder="图片说明"
              className="w-full px-2.5 py-1.5 text-xs bg-[#FAFBFC] border border-[rgba(15,23,42,0.10)] rounded-lg outline-none focus:bg-white focus:border-[#2563EB] focus:ring-2 focus:ring-[#2563EB]/12 transition-colors duration-150"
            />
          </div>
          <div className="space-y-1">
            <label className="text-[11px] font-medium text-[#475569]">
              宽度 (mm)
            </label>
            <input
              type="number"
              min={10}
              max={280}
              value={imageDraft.widthMm}
              onChange={(e) =>
                setImageDraft((d) => ({ ...d, widthMm: e.target.value }))
              }
              placeholder="默认自适应"
              className="w-full px-2.5 py-1.5 text-xs bg-[#FAFBFC] border border-[rgba(15,23,42,0.10)] rounded-lg outline-none focus:bg-white focus:border-[#2563EB] focus:ring-2 focus:ring-[#2563EB]/12 tabular-nums transition-colors duration-150"
            />
          </div>
          <div className="space-y-1">
            <label className="text-[11px] font-medium text-[#475569]">
              对齐方式
            </label>
            <div className="flex items-center gap-1">
              {(["left", "center", "right"] as const).map((al) => (
                <button
                  key={al}
                  type="button"
                  onClick={() => setImageDraft((d) => ({ ...d, align: al }))}
                  className={`flex-1 py-1.5 rounded-lg text-xs font-medium border transition-colors duration-150 cursor-pointer ${
                    imageDraft.align === al
                      ? "bg-[#EFF6FF] border-[#BFDBFE] text-[#1D4ED8]"
                      : "bg-white border-[rgba(15,23,42,0.08)] text-[#475569] hover:bg-[#EEF1F5]"
                  }`}
                >
                  {al === "left" ? "居左" : al === "center" ? "居中" : "居右"}
                </button>
              ))}
            </div>
          </div>
        </div>
        <div className="flex items-center justify-end gap-1.5">
          <button
            type="button"
            onClick={onCancel}
            className="px-2.5 py-1 rounded-lg text-xs font-medium text-[#475569] hover:text-[#0F172A] hover:bg-[#EEF1F5] transition-colors duration-150 cursor-pointer"
          >
            取消
          </button>
          <button
            type="button"
            onClick={handleCommit}
            className="onedoc-cobalt-cta px-3 py-1 rounded-lg text-xs font-semibold cursor-pointer"
          >
            完成编辑
          </button>
        </div>
      </div>
    );
  }

  return (
    <div
      onClick={(e) => e.stopPropagation()}
      className="no-print my-1.5 p-2.5 rounded-lg bg-white ai-luminous-rim space-y-2"
    >
      {block.type === "heading" &&
        style.numbering.enabled &&
        isHeadingLevelManaged(block.level, style.numbering) &&
        (() => {
          const autoPrefix = getHeadingDisplayPrefix(
            block,
            headingDisplayMap,
            style.numbering
          );
          const excluded = isHeadingExcludedFromNumbering(
            block,
            style.numbering
          );
          return (
            <div className="flex items-center justify-between gap-2 pb-1 border-b border-[rgba(15,23,42,0.06)] text-[11px]">
              <div className="flex items-center gap-1.5 min-w-0">
                <span className="text-[#94A3B8] shrink-0 select-none">
                  自动编号
                </span>
                <span
                  className="px-1.5 py-0.5 rounded bg-[#EEF1F5] text-[#0F172A] font-mono select-none"
                  title="自动编号由当前样式实时计算，不可在此编辑"
                >
                  {autoPrefix.trim() || "不参与编号"}
                </span>
              </div>
              <button
                type="button"
                onClick={() => onToggleHeadingNumbered(block.id)}
                className="text-[11px] text-[#2563EB] hover:text-[#1D4ED8] font-medium cursor-pointer shrink-0"
              >
                {excluded ? "恢复参与编号" : "此标题不参与编号"}
              </button>
            </div>
          );
        })()}
      {block.type === "paragraph" && (
        <div className="flex items-center justify-between gap-2 pb-1 border-b border-[rgba(15,23,42,0.06)]">
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => wrapSelection("**", "**", "粗体文本")}
              title="加粗 (**...**)"
              className="p-1 rounded-md text-[#64748B] hover:text-[#0F172A] hover:bg-[#EEF1F5] transition-colors duration-150 cursor-pointer"
            >
              <Bold className="w-3.5 h-3.5" strokeWidth={1.5} />
            </button>
            <button
              type="button"
              onClick={() => wrapSelection("*", "*", "斜体文本")}
              title="斜体 (*...*)"
              className="p-1 rounded-md text-[#64748B] hover:text-[#0F172A] hover:bg-[#EEF1F5] transition-colors duration-150 cursor-pointer"
            >
              <Italic className="w-3.5 h-3.5" strokeWidth={1.5} />
            </button>
            <button
              type="button"
              onClick={() => wrapSelection("<u>", "</u>", "下划线文本")}
              title="下划线 (<u>...</u>)"
              className="p-1 rounded-md text-[#64748B] hover:text-[#0F172A] hover:bg-[#EEF1F5] transition-colors duration-150 cursor-pointer"
            >
              <Underline className="w-3.5 h-3.5" strokeWidth={1.5} />
            </button>
            <button
              type="button"
              onClick={() => wrapSelection("`", "`", "code")}
              title="行内代码 (`...`)"
              className="p-1 rounded-md text-[#64748B] hover:text-[#0F172A] hover:bg-[#EEF1F5] transition-colors duration-150 cursor-pointer"
            >
              <Code className="w-3.5 h-3.5" strokeWidth={1.5} />
            </button>
            {canInsertEquation && (
              <button
                type="button"
                onClick={() => setEquations(insertEquation(
                  block.runs,
                  editDraft,
                  insertAtSelection && textareaRef.current ? textareaRef.current : undefined
                ))}
                title={insertAtSelection ? "在光标处插入公式，或将选中文字转为公式" : "在段落末尾添加公式"}
                className="inline-flex items-center gap-1 rounded-md p-1 text-xs text-[#2563EB] hover:bg-[#EFF6FF] cursor-pointer"
              >
                <Sigma size={14} />
                {insertAtSelection ? "插入公式" : "末尾添加公式"}
              </button>
            )}
          </div>
          <span className="text-[10.5px] text-[#94A3B8]">
            支持无损行内 Markdown 格式
          </span>
        </div>
      )}

      <textarea
        ref={textareaRef}
        value={editDraft}
        onChange={(e) => setEditDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            onCancel();
          } else if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
            e.preventDefault();
            handleCommit();
          } else if (block.type === "paragraph" && (e.ctrlKey || e.metaKey)) {
            const k = e.key.toLowerCase();
            if (k === "b") {
              e.preventDefault();
              wrapSelection("**", "**", "粗体文本");
            } else if (k === "i") {
              e.preventDefault();
              wrapSelection("*", "*", "斜体文本");
            } else if (k === "u") {
              e.preventDefault();
              wrapSelection("<u>", "</u>", "下划线文本");
            }
          }
        }}
        rows={Math.min(8, Math.max(2, Math.ceil(editDraft.length / 45)))}
        autoFocus
        className="w-full text-sm text-[#0F172A] bg-[#FAFBFC] border border-[rgba(15,23,42,0.08)] rounded-lg p-2.5 outline-none focus:bg-white focus:border-[#2563EB] leading-relaxed resize-none transition-colors duration-150"
      />
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <span className="text-[11px] text-[#94A3B8] select-none">
          Ctrl+Enter 保存 · Esc 取消
        </span>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={onCancel}
            className="px-2.5 py-1 rounded-lg text-xs font-medium text-[#475569] hover:text-[#0F172A] hover:bg-[#EEF1F5] transition-colors duration-150 cursor-pointer"
          >
            取消
          </button>
          <button
            type="button"
            onClick={handleCommit}
            className="onedoc-cobalt-cta px-3 py-1 rounded-lg text-xs font-semibold cursor-pointer"
          >
            完成编辑
          </button>
        </div>
      </div>
    </div>
  );
}
