import { useState } from "react";
import { ChevronDown, ChevronRight, FileText, Plus, Trash2 } from "lucide-react";
import { withHeadingText } from "../../lib/headingRuns";
import type { DocBlock } from "../../types/document";
import type { HeadingLayout } from "../../types/layouts";
import { resolveHeadingLayout, withHeadingLayout } from "../../lib/style/headingLayouts";
import {
  extractHeadingOnlySkeleton,
  validateSkeletonHeadingBlocks,
} from "../../lib/templatePayload";

export interface StudioOutlineSkeletonSectionProps {
  layouts?: readonly HeadingLayout[];
  skeletonBlocks: DocBlock[];
  onChangeSkeletonBlocks: (next: DocBlock[]) => void;
  activeDocumentBlocks?: DocBlock[];
}

type HeadingBlock = Extract<DocBlock, { type: "heading" }>;

let outlineSeq = 0;

function makeHeadingBlock(level: 1 | 2 | 3 | 4, text: string): HeadingBlock {
  outlineSeq = (outlineSeq + 1) % 1_000_000;
  return {
    type: "heading",
    id: `skel_h_${Date.now().toString(36)}_${outlineSeq}`,
    level,
    text,
  };
}

export function StudioOutlineSkeletonSection({
  layouts = [],
  skeletonBlocks,
  onChangeSkeletonBlocks,
  activeDocumentBlocks,
}: StudioOutlineSkeletonSectionProps) {
  const [expanded, setExpanded] = useState(false);
  const [extractWarning, setExtractWarning] = useState<string | null>(null);

  const validationError = validateSkeletonHeadingBlocks(
    skeletonBlocks,
    "新建文档初始大纲"
  );

  const headingItems = skeletonBlocks.filter(
    (block): block is HeadingBlock => block.type === "heading"
  );

  const handleAddHeading = (level: 1 | 2 | 3 | 4) => {
    setExtractWarning(null);
    const defaultLabel = `${level} 级标题`;
    onChangeSkeletonBlocks([...headingItems, makeHeadingBlock(level, defaultLabel)]);
  };

  const handleUpdateLevel = (index: number, level: 1 | 2 | 3 | 4) => {
    setExtractWarning(null);
    onChangeSkeletonBlocks(
      headingItems.map((item, idx) => (idx === index ? withHeadingLayout(item, level, "") : item))
    );
  };

  const handleUpdateText = (index: number, text: string) => {
    setExtractWarning(null);
    onChangeSkeletonBlocks(
      headingItems.map((item, idx) => (idx === index ? withHeadingText(item, text) : item))
    );
  };

  const handleRemoveAt = (index: number) => {
    setExtractWarning(null);
    onChangeSkeletonBlocks(headingItems.filter((_, idx) => idx !== index));
  };

  const handleExtractFromDocument = () => {
    if (!activeDocumentBlocks || activeDocumentBlocks.length === 0) {
      setExtractWarning("当前工作区没有可提取的文档标题");
      return;
    }
    const extracted = extractHeadingOnlySkeleton(activeDocumentBlocks, "skel");
    if (extracted.length === 0) {
      setExtractWarning("当前文档中未包含 1–4 级标题，未生成大纲条目");
      return;
    }
    const skippedNonHeading = activeDocumentBlocks.some(
      (block) => block.type !== "heading"
    );
    setExtractWarning(
      skippedNonHeading
        ? `已提取 ${extracted.length} 个标题，并自动过滤正文与图片等非标题区块`
        : null
    );
    onChangeSkeletonBlocks(extracted);
  };

  const handleClear = () => {
    setExtractWarning(null);
    onChangeSkeletonBlocks([]);
  };

  return (
    <section
      className="border-t border-slate-200/80 pt-3 mt-4"
      data-testid="studio-outline-skeleton-section"
    >
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        aria-expanded={expanded}
        data-testid="studio-outline-skeleton-toggle"
        className="w-full flex items-center justify-between gap-2 py-1.5 px-2 rounded-lg text-left hover:bg-slate-100/80 transition-colors cursor-pointer"
      >
        <span className="flex items-center gap-1.5 text-[12px] font-medium text-slate-700">
          {expanded ? (
            <ChevronDown className="w-3.5 h-3.5 text-slate-500 shrink-0" />
          ) : (
            <ChevronRight className="w-3.5 h-3.5 text-slate-500 shrink-0" />
          )}
          <span>新建文档初始大纲 (可选，仅 1–4 级标题)</span>
        </span>
        <span className="text-[11px] font-medium text-slate-500 tabular-nums shrink-0">
          {headingItems.length > 0 ? `${headingItems.length} 项` : "未设置"}
        </span>
      </button>

      {expanded ? (
        <div className="mt-2.5 space-y-2.5 pl-2 pr-1">
          <p className="text-[11px] leading-relaxed text-slate-500">
            仅在通过此模板新建空白文档时预置标题结构；正文内容与样张不会写入模板。
          </p>

          <div className="flex flex-wrap items-center gap-1.5">
            {([1, 2, 3, 4] as const).map((level) => (
              <button
                key={level}
                type="button"
                onClick={() => handleAddHeading(level)}
                data-testid={`studio-outline-add-h${level}`}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-slate-200 bg-white text-[11px] font-medium text-slate-700 hover:border-slate-300 hover:bg-slate-50 transition-colors cursor-pointer"
              >
                <Plus className="w-3 h-3 text-slate-500" />
                <span>H{level}</span>
              </button>
            ))}

            {activeDocumentBlocks && activeDocumentBlocks.length > 0 ? (
              <button
                type="button"
                onClick={handleExtractFromDocument}
                data-testid="studio-outline-extract-btn"
                className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-slate-200 bg-white text-[11px] font-medium text-slate-700 hover:border-slate-300 hover:bg-slate-50 transition-colors cursor-pointer"
              >
                <FileText className="w-3 h-3 text-slate-500" />
                <span>从当前文档提取</span>
              </button>
            ) : null}

            {headingItems.length > 0 ? (
              <button
                type="button"
                onClick={handleClear}
                data-testid="studio-outline-clear-btn"
                className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium text-slate-500 hover:text-rose-600 hover:bg-rose-50 transition-colors cursor-pointer ml-auto"
              >
                <span>清空</span>
              </button>
            ) : null}
          </div>

          {validationError ? (
            <div
              role="alert"
              data-testid="studio-outline-validation-warning"
              className="rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-2 text-[11px] text-rose-700"
            >
              {validationError}
            </div>
          ) : null}

          {extractWarning ? (
            <div
              role="status"
              data-testid="studio-outline-extract-warning"
              className="rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-2 text-[11px] text-amber-800"
            >
              {extractWarning}
            </div>
          ) : null}

          {headingItems.length === 0 ? (
            <div className="rounded-lg border border-dashed border-slate-200 bg-slate-50/70 px-3 py-2.5 text-[11px] text-slate-500">
              尚未添加初始标题，点击上方按钮添加 1–4 级标题。
            </div>
          ) : (
            <div className="space-y-1.5 max-h-56 overflow-y-auto pr-0.5">
              {headingItems.map((item, idx) => (
                <div
                  key={item.id}
                  data-testid={`studio-outline-item-${idx}`}
                  className="flex flex-wrap items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2 py-1.5"
                >
                  <select
                    aria-label={`第 ${idx + 1} 项标题级别`}
                    value={item.level}
                    onChange={(e) =>
                      handleUpdateLevel(idx, Number(e.target.value) as 1 | 2 | 3 | 4)
                    }
                    className="h-6 rounded border border-slate-200 bg-slate-50 px-1.5 text-[11px] font-medium text-slate-700 focus:outline-none focus:border-blue-500"
                  >
                    <option value={1}>H1</option>
                    <option value={2}>H2</option>
                    <option value={3}>H3</option>
                    <option value={4}>H4</option>
                  </select>
                  <input
                    type="text"
                    value={item.text}
                    aria-label={`第 ${idx + 1} 项标题文本`}
                    placeholder="输入标题名称"
                    onChange={(e) => handleUpdateText(idx, e.target.value)}
                    className="flex-1 min-w-0 h-6 rounded border border-slate-200 px-2 text-[12px] text-slate-800 focus:outline-none focus:border-blue-500"
                  />
                  <button
                    type="button"
                    aria-label={`删除标题 ${item.text || idx + 1}`}
                    onClick={() => handleRemoveAt(idx)}
                    className="p-1 rounded text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition-colors cursor-pointer shrink-0"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                  {(item.layoutRef !== undefined || layouts.some(l => l.level === item.level)) && (
                    <select
                      aria-label={`第 ${idx + 1} 项标题版式`}
                      value={item.layoutRef ?? ""}
                      onChange={e => onChangeSkeletonBlocks(headingItems.map((h, i) =>
                        idx === i ? withHeadingLayout(h, h.level, e.target.value) : h
                      ))}
                      className="h-6 w-full rounded border border-slate-200 px-1 text-[11px] text-slate-700"
                    >
                      <option value="">继承 H{item.level} 格式</option>
                      {item.layoutRef && !resolveHeadingLayout(item, layouts) &&
                        <option value={item.layoutRef} disabled>版式失效，请重新选择</option>}
                      {layouts.filter(l => l.level === item.level).map(l =>
                        <option key={l.id} value={l.id}>{l.name}</option>)}
                    </select>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      ) : null}
    </section>
  );
}
