import { useRef, useState } from "react";
import { Bold, Code, Italic, Underline } from "lucide-react";
import { isHeadingLevelManaged } from "../../lib/numbering";
import {
  getHeadingDisplayPrefix,
  type HeadingDisplayMap,
} from "../../lib/style";
import type { DocBlock } from "../../types/document";
import type { StyleProfile } from "../../types/style";
import {
  getInitialImageEditDraft,
  getInitialTextEditDraft,
  isHeadingExcludedFromNumbering,
  type ImageEditDraft,
  type InlineEditPayload,
} from "./previewHelpers";

export interface BlockInlineEditorProps {
  block: DocBlock;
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
  style,
  headingDisplayMap,
  onToggleHeadingNumbered,
  onCancel,
  onCommit,
}: BlockInlineEditorProps) {
  const [editDraft, setEditDraft] = useState<string>(() =>
    getInitialTextEditDraft(block, style.numbering, headingDisplayMap)
  );
  const [imageDraft, setImageDraft] = useState<ImageEditDraft>(() =>
    getInitialImageEditDraft(block)
  );
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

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
        className="no-print my-2 p-3 rounded-xl border border-indigo-300/80 bg-white shadow-[0_6px_20px_-6px_rgba(79,70,229,0.14)] ring-2 ring-indigo-500/10 space-y-2.5"
      >
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <div className="space-y-1">
            <label className="text-[11px] font-medium text-zinc-600">
              图片题注 (Caption)
            </label>
            <input
              type="text"
              value={imageDraft.caption}
              onChange={(e) =>
                setImageDraft((d) => ({ ...d, caption: e.target.value }))
              }
              placeholder="例如：图1 系统总体架构"
              className="w-full px-2.5 py-1.5 text-xs bg-[#FAFAFB] border border-zinc-200/90 rounded-lg outline-none focus:bg-white focus:border-indigo-400"
            />
          </div>
          <div className="space-y-1">
            <label className="text-[11px] font-medium text-zinc-600">
              替代文本 (Alt)
            </label>
            <input
              type="text"
              value={imageDraft.alt}
              onChange={(e) =>
                setImageDraft((d) => ({ ...d, alt: e.target.value }))
              }
              placeholder="图片说明"
              className="w-full px-2.5 py-1.5 text-xs bg-[#FAFAFB] border border-zinc-200/90 rounded-lg outline-none focus:bg-white focus:border-indigo-400"
            />
          </div>
          <div className="space-y-1">
            <label className="text-[11px] font-medium text-zinc-600">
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
              className="w-full px-2.5 py-1.5 text-xs bg-[#FAFAFB] border border-zinc-200/90 rounded-lg outline-none focus:bg-white focus:border-indigo-400 tabular-nums"
            />
          </div>
          <div className="space-y-1">
            <label className="text-[11px] font-medium text-zinc-600">
              对齐方式
            </label>
            <div className="flex items-center gap-1">
              {(["left", "center", "right"] as const).map((al) => (
                <button
                  key={al}
                  type="button"
                  onClick={() => setImageDraft((d) => ({ ...d, align: al }))}
                  className={`flex-1 py-1.5 rounded-lg text-xs font-medium border transition-colors cursor-pointer ${
                    imageDraft.align === al
                      ? "bg-indigo-50 border-indigo-300 text-indigo-700"
                      : "bg-white border-zinc-200/90 text-zinc-600 hover:bg-zinc-50"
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
            className="px-2.5 py-1 rounded-lg text-xs font-medium text-zinc-600 hover:text-zinc-900 hover:bg-zinc-100 transition-colors cursor-pointer"
          >
            取消
          </button>
          <button
            type="button"
            onClick={handleCommit}
            className="px-3 py-1 rounded-lg text-xs font-medium bg-zinc-900 text-white hover:bg-zinc-800 transition-colors cursor-pointer"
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
      className="no-print my-1.5 p-2.5 rounded-xl border border-indigo-300/80 bg-white shadow-[0_6px_20px_-6px_rgba(79,70,229,0.14)] ring-2 ring-indigo-500/10 space-y-2"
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
            <div className="flex items-center justify-between gap-2 pb-1 border-b border-zinc-100 text-[11px]">
              <div className="flex items-center gap-1.5 min-w-0">
                <span className="text-zinc-400 shrink-0 select-none">
                  自动编号
                </span>
                <span
                  className="px-1.5 py-0.5 rounded bg-zinc-100 text-zinc-700 font-mono select-none"
                  title="自动编号由当前样式实时计算，不可在此编辑"
                >
                  {autoPrefix.trim() || "不参与编号"}
                </span>
              </div>
              <button
                type="button"
                onClick={() => onToggleHeadingNumbered(block.id)}
                className="text-[11px] text-indigo-600 hover:text-indigo-700 font-medium cursor-pointer shrink-0"
              >
                {excluded ? "恢复参与编号" : "此标题不参与编号"}
              </button>
            </div>
          );
        })()}
      {block.type === "paragraph" && (
        <div className="flex items-center justify-between gap-2 pb-1 border-b border-zinc-100">
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => wrapSelection("**", "**", "粗体文本")}
              title="加粗 (**...**)"
              className="p-1 rounded-md text-zinc-600 hover:text-zinc-900 hover:bg-zinc-100 transition-colors cursor-pointer"
            >
              <Bold className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => wrapSelection("*", "*", "斜体文本")}
              title="斜体 (*...*)"
              className="p-1 rounded-md text-zinc-600 hover:text-zinc-900 hover:bg-zinc-100 transition-colors cursor-pointer"
            >
              <Italic className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => wrapSelection("<u>", "</u>", "下划线文本")}
              title="下划线 (<u>...</u>)"
              className="p-1 rounded-md text-zinc-600 hover:text-zinc-900 hover:bg-zinc-100 transition-colors cursor-pointer"
            >
              <Underline className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => wrapSelection("`", "`", "code")}
              title="行内代码 (`...`)"
              className="p-1 rounded-md text-zinc-600 hover:text-zinc-900 hover:bg-zinc-100 transition-colors cursor-pointer"
            >
              <Code className="w-3.5 h-3.5" />
            </button>
          </div>
          <span className="text-[10.5px] text-zinc-400">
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
        className="w-full text-sm text-zinc-900 bg-[#FAFAFB] border border-zinc-200/85 rounded-lg p-2.5 outline-none focus:bg-white focus:border-indigo-400/80 leading-relaxed resize-none"
      />
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <span className="text-[11px] text-zinc-400 select-none">
          Ctrl+Enter 保存 · Esc 取消
        </span>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={onCancel}
            className="px-2.5 py-1 rounded-lg text-xs font-medium text-zinc-600 hover:text-zinc-900 hover:bg-zinc-100 transition-colors cursor-pointer"
          >
            取消
          </button>
          <button
            type="button"
            onClick={handleCommit}
            className="px-3 py-1 rounded-lg text-xs font-medium bg-zinc-900 text-white hover:bg-zinc-800 transition-colors cursor-pointer"
          >
            完成编辑
          </button>
        </div>
      </div>
    </div>
  );
}
