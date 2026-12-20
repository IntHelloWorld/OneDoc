import type { FileKind } from "../../types/workspace";
import { useEffect, useMemo, useRef, useState } from "react";
import { PictureLayoutError } from "../../lib/odxml/pictureLayout";
import { placePicture } from "../../lib/style/picturePlacement";
import { editTextRuns } from "../../lib/odxml/inlineRuns";
import { parseInlineRuns } from "../../lib/markdown";
import { applyRunMark, InlineRunTools } from "./InlineRunTools";
import { isHeadingLevelManaged } from "../../lib/numbering";
import {
  getHeadingDisplayPrefix,
  type HeadingDisplayMap,
} from "../../lib/style";
import type { DocBlock, TextRun } from "../../types/document";
import type { StyleProfile } from "../../types/style";
import type { Heading } from "../../lib/style/headingLayouts";
import { equationRows, InlineEquationEditor } from "./InlineEquationEditor";
import { useParagraphArtworkEditor } from "./ParagraphArtworkEditor";
import { WritingTextEditor } from "./WritingFields";
import { TableGridEditor } from "./TableGridEditor";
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
  odAssets: Readonly<Record<string, string>>;
  fileKind: FileKind | "welcome";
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
  odAssets,
  fileKind,
  style,
  headingDisplayMap,
  onToggleHeadingNumbered,
  onCancel,
  onCommit,
}: BlockInlineEditorProps) {
  const isOdDocument = fileKind === "od";
  const [equations, setEquations] = useState(() => equationRows(block));
  const [initialDraft] = useState<string | TextRun[]>(() => {
    if (equations) return "";
    if (isOdDocument && block.type === "heading") {
      const heading = initialHeadingDraft(block, style.numbering, headingDisplayMap);
      return heading.runs ?? [{ text: heading.text }];
    }
    if ((isOdDocument || fileKind === "txt") && block.type === "paragraph") return block.runs;
    return getInitialTextEditDraft(block, style.numbering, headingDisplayMap);
  });
  const [draft, setDraft] = useState(initialDraft);
  const editDraft = typeof draft === "string" ? draft : draft.map(run => run.text).join("");
  const [pictureOrigin] = useState(() =>
    isOdDocument && block.type === "image" ? { original: block, style } : undefined
  );
  const placementIssue = useMemo(() => {
    if (!pictureOrigin?.style.picturePlacement) return;
    if (!isOdDocument || block.type !== "image" || pictureOrigin.original !== block || pictureOrigin.style !== style) {
      return "图片或模板版式已变更，请取消后重新打开编辑。";
    }
    try {
      placePicture(block, pictureOrigin.style.picturePlacement, style, odAssets);
    } catch (error) {
      if (!(error instanceof PictureLayoutError)) throw error;
      return error.message;
    }
  }, [block, isOdDocument, odAssets, pictureOrigin, style]);
  const [applyPlacement, setApplyPlacement] = useState(false);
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
  const [originalBreak] = useState(block.type === "page_break" ? block : undefined);
  const isParagraph = block.type === "paragraph";
  const usesParagraphLayout = isParagraph || block.type === "page_break";
  const [layoutRef, setLayoutRef] = useState(
    block.type === "heading" || usesParagraphLayout ? block.layoutRef ?? "" : ""
  );
  const layouts = usesParagraphLayout ? style.paragraphLayouts ?? [] : style.headingLayouts?.filter(item => item.level === level) ?? [];
  const invalidLayout = isOdDocument && !!layoutRef && !layouts.some(layout => layout.id === layoutRef);
  const artwork = useParagraphArtworkEditor(block, isOdDocument, !equations && editDraft.length === 0);
  const bound = typeof draft !== "string" && draft.some(run => run.fieldRef !== undefined);
  const blocked = invalidLayout || artwork.blocked;
  const layoutPicker = isOdDocument && (usesParagraphLayout || block.type === "heading") && (
    <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
      {block.type === "heading" && (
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
      )}
      <label className="flex min-w-0 items-center gap-1.5">
        <span className="shrink-0">{usesParagraphLayout ? "段落版式" : "标题版式"}</span>
        <select className="min-w-0 max-w-52 rounded-md border border-slate-200 bg-white p-1.5"
          autoFocus={block.type === "page_break"}
          value={layoutRef} aria-invalid={invalidLayout} onChange={e => setLayoutRef(e.target.value)}>
          <option value="">{block.type === "page_break" ? "默认分页符" : isParagraph ? "继承正文格式" : `继承 H${level} 格式`}</option>
          {invalidLayout && <option disabled value={layoutRef}>版式失效</option>}
          {layouts.map(l => <option key={l.id} value={l.id}>
            {l.name}{usesParagraphLayout && layouts.some(other => other.id !== l.id && other.name === l.name) && ` (${l.id})`}
          </option>)}
        </select>
      </label>
      {invalidLayout ? (
        <span role="alert" className="text-amber-800">
          {usesParagraphLayout ? "段落版式已删除，请重新选择。" : "版式已删除或与标题级别不符，请重新选择。"}
        </span>
      ) : !layouts.length && (
        <span className="text-[11px] text-slate-500">可在样式工作室的「字体与段落」中添加版式。</span>
      )}
    </div>
  );
  const commitRows = (runRows: TextRun[][]) => onCommit(block.id, {
    runRows,
    ...(isOdDocument && isParagraph ? { paragraphLayoutRef: layoutRef } : {}),
    ...(artwork.edit && { artworkEdit: artwork.edit }),
  });

  if (originalBreak !== undefined && (!isOdDocument || originalBreak !== block)) {
    return <div role="alert" className="no-print p-2 text-xs text-amber-800">
      分页符已变更，请重新打开编辑。
      <button type="button" className="ml-2 text-blue-700" onClick={onCancel}>取消</button>
    </div>;
  }

  if (equations) {
    return (
      <InlineEquationEditor
        initial={equations}
        onCancel={onCancel}
        disabled={blocked}
        onSave={commitRows}
      >
        {layoutPicker}
        {artwork.controls}
      </InlineEquationEditor>
    );
  }

  const handleCommit = () => {
    if (blocked) return;
    if (applyPlacement && pictureOrigin) {
      const { alt, caption } = imageDraft;
      onCommit(block.id, { picturePlacementEdit: { ...pictureOrigin, alt, caption } });
      return;
    }
    if (originalBreak) {
      onCommit(block.id, { pageBreakEdit: { original: originalBreak, layoutRef } });
      return;
    }
    if (isParagraph && (typeof draft !== "string" || artwork.edit)) {
      commitRows([typeof draft === "string" ? parseInlineRuns(draft) : draft]);
      return;
    }
    if (typeof draft !== "string") {
      onCommit(block.id, {
        textDraft: editDraft,
        imageDraft,
        heading: {
          level,
          layoutRef,
          preserveText: draft === initialDraft,
          runs: draft,
        },
      });
      return;
    }
    onCommit(block.id, { textDraft: editDraft, imageDraft });
  };

  if (block.type === "table" && block.grid) {
    return (
      <TableGridEditor
        block={block}
        style={style}
        onCancel={onCancel}
        onSave={(table) => onCommit(block.id, { tableEdit: { original: block, table } })}
      />
    );
  }

  if (block.type === "image") {
    const placement = pictureOrigin?.style.picturePlacement;
    const alignments: ImageEditDraft["align"][] = ["left", "center", "right"];
    if (block.layout) alignments.unshift("inherit");
    return (
      <div
        onClick={(e) => e.stopPropagation()}
        className="no-print my-2 p-3 rounded-lg bg-white ai-luminous-rim space-y-2.5"
      >
        {placement && (
          <div className="flex flex-wrap items-center gap-2 rounded-md bg-blue-50 px-3 py-2 text-xs text-slate-700">
            <span className="min-w-0 flex-1">
              <strong>模板图片版式</strong>
              {" · "}{placement.layout.anchor ? "浮动" : "嵌入"}
              {" · "}{(placement.layout.widthEmu / 36000).toFixed(2)} × {(placement.layout.heightEmu / 36000).toFixed(2)} mm
              {" · "}{placement.align === "left" ? "居左" : placement.align === "right" ? "居右" :
                placement.align === "center" ? "居中" : "默认对齐"}
              {placement.layout.crop && " · 裁剪"}
              {placement.layout.grayscale && " · 灰度"}
              {placement.layout.bilevel && " · 黑白"}
              {placement.layout.fill && " · 填充 " + placement.layout.fill}
              <span className="mt-1 block text-[11px] text-slate-600">
                {placementIssue ?? (applyPlacement ? "完成编辑后仅替换本图版式，保留原图和题注。" : "仅应用到当前图片。")}
              </span>
            </span>
            <button type="button" data-testid="apply-template-picture-placement" aria-pressed={applyPlacement}
              disabled={Boolean(placementIssue)} onClick={() => setApplyPlacement(active => !active)}
              className="rounded-md border border-blue-200 bg-white px-2 py-1 text-blue-700 disabled:text-slate-400">
              {applyPlacement ? "保留原版式" : "使用模板图片版式"}
            </button>
          </div>
        )}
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
          {!applyPlacement && (block.layout ? (
            <div className="space-y-1 text-[11px] text-[#475569]">
              <div className="font-medium">
                {block.layout.anchor ? "浮动图片" : "嵌入式图片"} · {(block.layout.widthEmu / 36000).toFixed(2)}
                {" × "}{(block.layout.heightEmu / 36000).toFixed(2)} mm
              </div>
              <p>精确版式已保留。请在 ODXML 源码中调整尺寸、裁剪和定位。</p>
            </div>
          ) : (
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
          ))}
          {!applyPlacement && <div className="space-y-1">
            <label className="text-[11px] font-medium text-[#475569]">
              对齐方式
            </label>
            <div className="flex items-center gap-1">
              {alignments.map((al) => (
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
                  {al === "inherit" ? "默认" : al === "left" ? "居左" : al === "center" ? "居中" : "居右"}
                </button>
              ))}
            </div>
          </div>}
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
            disabled={applyPlacement && Boolean(placementIssue)}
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
      onKeyDown={e => {
        if (e.defaultPrevented || e.nativeEvent.isComposing) return;
        if (e.key === "Escape") {
          e.preventDefault();
          onCancel();
        } else if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
          e.preventDefault();
          handleCommit();
        }
      }}
      className="no-print my-1.5 p-2.5 rounded-lg bg-white ai-luminous-rim space-y-2"
    >
      {layoutPicker}
      {!bound && artwork.controls}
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
      {!bound && !artwork.lockText && fileKind !== "txt" && (block.type === "paragraph" || (isOdDocument && block.type === "heading")) && (
        <InlineRunTools
          kind={block.type}
          draft={draft}
          input={textareaRef}
          onChange={setDraft}
          onInsertEquation={isOdDocument && block.type === "paragraph" ? setEquations : undefined}
        />
      )}
      {bound && <WritingTextEditor label="正文" runs={draft} onChange={setDraft} />}
      {!bound && !originalBreak && <textarea
        ref={textareaRef}
        disabled={artwork.lockText}
        hidden={artwork.lockText}
        value={editDraft}
        onChange={(e) => {
          const { value, selectionStart: caret } = e.currentTarget;
          const selection = selectionBeforeInput.current;
          selectionBeforeInput.current = undefined;
          setDraft(prev => typeof prev === "string" ? value : editTextRuns(prev, value, { caret, selection }));
        }}
        onKeyDown={(e) => {
          if (fileKind !== "txt" && (typeof draft !== "string" || block.type === "paragraph") && (e.ctrlKey || e.metaKey)) {
            const key = e.key.toLowerCase();
            if (key === "b" || key === "i" || key === "u") {
              e.preventDefault();
              const mark = key === "b" ? "bold" : key === "i" ? "italic" : "underline";
              setDraft(applyRunMark(draft, e.currentTarget, mark));
            }
          }
        }}
        rows={Math.min(8, Math.max(2, Math.ceil(editDraft.length / 45)))}
        autoFocus
        className="w-full text-sm text-[#0F172A] bg-[#FAFBFC] border border-[rgba(15,23,42,0.08)] rounded-lg p-2.5 outline-none focus:bg-white focus:border-[#2563EB] leading-relaxed resize-none transition-colors duration-150"
      />}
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
            disabled={blocked}
            className="onedoc-cobalt-cta px-3 py-1 rounded-lg text-xs font-semibold cursor-pointer disabled:opacity-40"
          >
            完成编辑
          </button>
        </div>
      </div>
    </div>
  );
}
