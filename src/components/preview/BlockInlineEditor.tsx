import { useEffect, useRef, useState } from "react";
import { Bold, Code, Italic, Sigma, Underline } from "lucide-react";
import { withHeadingText } from "../../lib/headingRuns";
import { applyHeadingMark, HeadingRunTools } from "./HeadingRunTools";
import { hasAnyRunFormatting } from "../../lib/odxml";
import { isHeadingLevelManaged } from "../../lib/numbering";
import {
  getHeadingDisplayPrefix,
  type HeadingDisplayMap,
} from "../../lib/style";
import type { DocBlock } from "../../types/document";
import type { StyleProfile } from "../../types/style";
import { resolveHeadingLayout, type Heading } from "../../lib/style/headingLayouts";
import { equationRows, insertEquation, InlineEquationEditor } from "./InlineEquationEditor";
import {
  getInitialImageEditDraft,
  getInitialTextEditDraft,
  initialHeadingDraft,
  isHeadingExcludedFromNumbering,
  type ImageEditDraft,
  type InlineEditPayload,
} from "./previewHelpers";

export interface BlockInlineEditorProps {
  block: DocBlock;
  isOdDocument: boolean;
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
  isOdDocument,
  style,
  headingDisplayMap,
  onToggleHeadingNumbered,
  onCancel,
  onCommit,
}: BlockInlineEditorProps) {
  const [equations, setEquations] = useState(() => equationRows(block));
  const [initialDraft] = useState(() =>
    isOdDocument && block.type === "heading"
      ? initialHeadingDraft(block, style.numbering, headingDisplayMap)
      : equations ? "" : getInitialTextEditDraft(block, style.numbering, headingDisplayMap)
  );
  const [draft, setDraft] = useState(initialDraft);
  const editDraft = typeof draft === "string" ? draft : draft.text;
  const [imageDraft, setImageDraft] = useState<ImageEditDraft>(() =>
    getInitialImageEditDraft(block)
  );
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const selectionBeforeInput = useRef<{ start: number; end: number } | undefined>(undefined);
  useEffect(() => {
    const input = textareaRef.current;
    if (!input || typeof initialDraft === "string") return;
    const rememberSelection = () => {
      const { selectionStart: start, selectionEnd: end } = input;
      selectionBeforeInput.current = start === end ? undefined : { start, end };
    };
    input.addEventListener("beforeinput", rememberSelection);
    return () => input.removeEventListener("beforeinput", rememberSelection);
  }, [initialDraft]);
  const [level, setLevel] = useState<Heading["level"]>(block.type === "heading" ? block.level : 1);
  const [layoutRef, setLayoutRef] = useState(block.type === "heading" ? block.layoutRef ?? "" : "");
  const layouts = style.headingLayouts?.filter(item => item.level === level) ?? [];
  const invalidLayout = isOdDocument && !!layoutRef && !resolveHeadingLayout({ level, layoutRef }, layouts);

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
    if (invalidLayout) return;
    if (typeof draft !== "string") {
      onCommit(block.id, {
        textDraft: editDraft,
        imageDraft,
        heading: {
          level,
          layoutRef,
          preserveText: draft === initialDraft,
          runs: draft.runs ?? [{ text: draft.text }],
        },
      });
      return;
    }
    onCommit(block.id, { textDraft: editDraft, imageDraft });
  };

  const wrapSelection = (
    prefix: string,
    suffix: string,
    placeholder: string
  ) => {
    const ta = textareaRef.current;
    if (!ta) {
      setDraft(`${editDraft}${prefix}${placeholder}${suffix}`);
      return;
    }
    const start = ta.selectionStart ?? editDraft.length;
    const end = ta.selectionEnd ?? editDraft.length;
    const selected = editDraft.slice(start, end);
    const inner = selected || placeholder;
    const nextText =
      editDraft.slice(0, start) + prefix + inner + suffix + editDraft.slice(end);
    setDraft(nextText);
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
      {isOdDocument && block.type === "heading" && (
        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
          <label className="flex items-center gap-1.5">
            标题级别
            <select className="rounded-md border border-slate-200 bg-white p-1.5"
              value={level} onChange={e => {
                setLevel(Number(e.target.value) as Heading["level"]);
                setLayoutRef("");
              }}>
              {[1, 2, 3, 4].map(n => <option key={n} value={n}>H{n}</option>)}
            </select>
          </label>
          <label className="flex min-w-0 items-center gap-1.5">
            <span className="shrink-0">标题版式</span>
            <select className="min-w-0 max-w-52 rounded-md border border-slate-200 bg-white p-1.5"
              value={layoutRef} aria-invalid={invalidLayout} onChange={e => setLayoutRef(e.target.value)}>
              <option value="">继承 H{level} 格式</option>
              {invalidLayout && <option disabled value={layoutRef}>版式失效</option>}
              {layouts.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}
            </select>
          </label>
          {invalidLayout ? (
            <span role="alert" className="text-amber-800">版式已删除或与标题级别不符，请重新选择。</span>
          ) : !layouts.length && (
            <span className="text-[11px] text-slate-500">可在样式工作室的「字体与段落」中添加版式。</span>
          )}
        </div>
      )}
      {block.type === "heading" && level === block.level &&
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
            {isOdDocument && (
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

      {typeof draft !== "string" && (
        <HeadingRunTools draft={draft} input={textareaRef} onChange={setDraft} />
      )}
      <textarea
        ref={textareaRef}
        value={editDraft}
        onChange={(e) => {
          const { value, selectionStart: caret } = e.currentTarget;
          const selection = selectionBeforeInput.current;
          selectionBeforeInput.current = undefined;
          setDraft(prev => typeof prev === "string" ? value : withHeadingText(prev, value, { caret, selection }));
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            onCancel();
          } else if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
            e.preventDefault();
            handleCommit();
          } else if (typeof draft !== "string" && (e.ctrlKey || e.metaKey)) {
            const key = e.key.toLowerCase();
            if (key === "b" || key === "i" || key === "u") {
              e.preventDefault();
              const mark = key === "b" ? "bold" : key === "i" ? "italic" : "underline";
              setDraft(applyHeadingMark(draft, e.currentTarget, mark));
            }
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
            disabled={invalidLayout}
            className="onedoc-cobalt-cta px-3 py-1 rounded-lg text-xs font-semibold cursor-pointer disabled:opacity-40"
          >
            完成编辑
          </button>
        </div>
      </div>
    </div>
  );
}
