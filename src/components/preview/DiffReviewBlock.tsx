import {
  Check,
  ChevronDown,
  ChevronRight,
  Columns2,
  GitCompare,
  ListOrdered,
  Sparkles,
  X,
} from "lucide-react";
import {
  getHeadingDisplayPrefix,
  type HeadingDisplayMap,
} from "../../lib/styleCssMapper";
import type { BlockDiffEntry } from "../../types/document";
import type { StyleProfile } from "../../types/style";
import { BlockContent } from "./BlockContent";
import { renderInlineDiffSpans } from "./InlineRenderers";
import type { HeadingBlock } from "./previewHelpers";

export function PendingDiffBanner({
  changedEntriesCount,
  summary,
  onRejectAll,
  onAcceptAll,
}: {
  changedEntriesCount: number;
  summary: string;
  onRejectAll: () => void;
  onAcceptAll: () => void;
}) {
  return (
    <div
      onClick={(e) => e.stopPropagation()}
      className="no-print sticky top-3.5 left-0 z-30 mx-auto max-w-2xl px-4"
    >
      <div className="animate-float-in bg-white/95 backdrop-blur-md text-zinc-900 rounded-xl px-3.5 py-2.5 shadow-[0_8px_28px_-6px_rgba(15,23,42,0.14),0_1px_3px_rgba(15,23,42,0.06)] border border-zinc-200/85 ring-1 ring-indigo-500/10 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-7 h-7 rounded-lg bg-indigo-50 border border-indigo-200/60 flex items-center justify-center shrink-0">
            <Sparkles className="w-3.5 h-3.5 text-indigo-600" />
          </div>
          <div className="min-w-0">
            <div className="text-xs font-semibold text-zinc-900 tabular-nums">
              AI 提出了 {changedEntriesCount} 处文档变更
            </div>
            <p className="text-[11px] text-zinc-500 truncate mt-0.5">
              {summary}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={onRejectAll}
            className="px-2.5 py-1.5 rounded-lg text-xs font-medium bg-white border border-zinc-200/90 text-zinc-600 hover:text-rose-700 hover:bg-rose-50/70 hover:border-rose-200/80 transition-colors cursor-pointer"
          >
            全部拒绝
          </button>
          <button
            type="button"
            onClick={onAcceptAll}
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-medium bg-emerald-600 hover:bg-emerald-700 text-white shadow-2xs transition-colors cursor-pointer"
          >
            <Check className="w-3.5 h-3.5" />
            <span>全部接受</span>
          </button>
        </div>
      </div>
    </div>
  );
}

export interface DiffReviewBlockProps {
  entry: BlockDiffEntry;
  style: StyleProfile;
  odAssets: Record<string, string>;
  allHeadings: HeadingBlock[];
  baseHeadingDisplayMap: HeadingDisplayMap;
  proposedHeadingDisplayMap: HeadingDisplayMap;
  isNumberingBatchExpanded: boolean;
  forceBlockDiff: boolean;
  onToggleNumberingBatch: (key: string) => void;
  onToggleBlockDiffMode: (key: string) => void;
  onAcceptEntry: (key: string) => void;
  onRejectEntry: (key: string) => void;
  onJumpToHeading: (blockId: string) => void;
}

export function DiffReviewBlock({
  entry,
  style,
  odAssets,
  allHeadings,
  baseHeadingDisplayMap,
  proposedHeadingDisplayMap,
  isNumberingBatchExpanded,
  forceBlockDiff,
  onToggleNumberingBatch,
  onToggleBlockDiffMode,
  onAcceptEntry,
  onRejectEntry,
  onJumpToHeading,
}: DiffReviewBlockProps) {
  if (entry.kind === "numbering_batch") {
    const changes = entry.numberingFolded?.changes ?? [];
    const count = entry.numberingFolded?.count ?? changes.length;

    return (
      <div
        onClick={(e) => e.stopPropagation()}
        className="no-print relative my-2.5 rounded-xl border border-indigo-200/80 border-l-[3px] border-l-indigo-500 bg-indigo-50/45 overflow-hidden select-none"
      >
        <div className="px-2.5 py-2 flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => onToggleNumberingBatch(entry.key)}
            className="flex items-center gap-1.5 min-w-0 text-left cursor-pointer group"
          >
            <span className="text-indigo-500 shrink-0">
              {isNumberingBatchExpanded ? (
                <ChevronDown className="w-3.5 h-3.5" />
              ) : (
                <ChevronRight className="w-3.5 h-3.5" />
              )}
            </span>
            <span className="inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded-full bg-indigo-100/85 text-indigo-800 shrink-0">
              <ListOrdered className="w-3 h-3" />
              <span>标题编号确定性重排 · 共 {count} 处变更</span>
            </span>
            <span className="text-[10.5px] text-indigo-600/80 group-hover:text-indigo-800 truncate">
              {isNumberingBatchExpanded ? "收起明细" : "点击展开查看"}
            </span>
          </button>

          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() => onRejectEntry(entry.key)}
              className="flex items-center gap-1 px-2 py-0.5 rounded-lg text-[11px] font-medium bg-white border border-zinc-200/90 text-zinc-600 hover:text-rose-700 hover:bg-rose-50/70 hover:border-rose-200/80 transition-colors cursor-pointer"
            >
              <X className="w-3 h-3" />
              <span>拒绝</span>
            </button>
            <button
              type="button"
              onClick={() => onAcceptEntry(entry.key)}
              className="flex items-center gap-1 px-2.5 py-0.5 rounded-lg text-[11px] font-medium bg-indigo-600 text-white hover:bg-indigo-700 transition-colors shadow-2xs cursor-pointer"
            >
              <Check className="w-3 h-3" />
              <span>接受全部重排</span>
            </button>
          </div>
        </div>

        {isNumberingBatchExpanded && changes.length > 0 && (
          <div className="px-2.5 pb-2.5 pt-1 border-t border-indigo-200/60 bg-white/75 space-y-1 max-h-56 overflow-y-auto">
            {changes.map((ch, idx) => (
              <button
                key={`${ch.blockId}-${idx}`}
                type="button"
                onClick={() => onJumpToHeading(ch.blockId)}
                title="点击定位至该标题"
                className="w-full flex items-center gap-2 px-2 py-1 rounded-lg hover:bg-indigo-50/65 text-left text-[11.5px] transition-colors cursor-pointer"
              >
                <span className="text-[9.5px] font-mono font-semibold px-1 py-0.5 rounded bg-zinc-100 text-zinc-600 border border-zinc-200/70 shrink-0">
                  H{ch.level ?? 1}
                </span>
                <span className="font-mono text-[11px] px-1.5 py-0.5 rounded bg-rose-50 text-rose-700 line-through decoration-rose-400/80 shrink-0">
                  {ch.oldPrefix.trim() || "(无编号)"}
                </span>
                <span className="text-zinc-400 shrink-0">→</span>
                <span className="font-mono text-[11px] font-medium px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-800 border border-emerald-200/70 shrink-0">
                  {ch.newPrefix.trim() || "(无编号)"}
                </span>
                <span className="text-zinc-700 truncate flex-1">{ch.text}</span>
              </button>
            ))}
          </div>
        )}
      </div>
    );
  }

  const isAdd = entry.kind === "added";
  const isDel = entry.kind === "deleted";
  const isMod = entry.kind === "modified";
  const targetId = entry.newBlock?.id ?? entry.oldBlock?.id;
  const headingPrefixChanged =
    isMod &&
    entry.oldBlock?.type === "heading" &&
    entry.newBlock?.type === "heading" &&
    (getHeadingDisplayPrefix(
      entry.oldBlock,
      baseHeadingDisplayMap,
      style.numbering
    ) !==
      getHeadingDisplayPrefix(
        entry.newBlock,
        proposedHeadingDisplayMap,
        style.numbering
      ) ||
      (entry.oldBlock.numbered ?? null) !==
        (entry.newBlock.numbered ?? null));
  const hasInlineDiff = Boolean(
    isMod &&
      entry.inlineDiff &&
      entry.inlineDiff.length > 0 &&
      !headingPrefixChanged
  );
  const showInline = hasInlineDiff && !forceBlockDiff;

  return (
    <div
      data-block-id={targetId}
      onClick={(e) => e.stopPropagation()}
      className={`relative my-2.5 rounded-xl p-2.5 border border-l-[3px] transition-colors ${
        isAdd
          ? "bg-emerald-50/45 border-emerald-200/70 border-l-emerald-500"
          : isDel
          ? "bg-rose-50/45 border-rose-200/70 border-l-rose-500"
          : "bg-indigo-50/25 border-indigo-200/70 border-l-indigo-500"
      }`}
    >
      <div className="no-print flex items-center justify-between gap-2 mb-2 select-none">
        <div className="flex items-center gap-1.5">
          <span
            className={`inline-flex items-center gap-1 text-[10px] font-medium px-2 py-0.5 rounded-full ${
              isAdd
                ? "bg-emerald-100/80 text-emerald-700"
                : isDel
                ? "bg-rose-100/80 text-rose-700"
                : "bg-indigo-100/80 text-indigo-700"
            }`}
          >
            <Sparkles className="w-2.5 h-2.5" />
            {isAdd ? "AI 新增内容" : isDel ? "AI 建议删除" : "AI 改写对比"}
          </span>

          {hasInlineDiff && (
            <button
              type="button"
              onClick={() => onToggleBlockDiffMode(entry.key)}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium bg-white/90 border border-indigo-200/80 text-indigo-700 hover:bg-indigo-50 transition-colors cursor-pointer"
            >
              {showInline ? (
                <>
                  <Columns2 className="w-2.5 h-2.5" />
                  <span>整块对比</span>
                </>
              ) : (
                <>
                  <GitCompare className="w-2.5 h-2.5" />
                  <span>行内对比</span>
                </>
              )}
            </button>
          )}
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => onRejectEntry(entry.key)}
            className="flex items-center gap-1 px-2 py-0.5 rounded-lg text-[11px] font-medium bg-white border border-zinc-200/90 text-zinc-600 hover:text-rose-700 hover:bg-rose-50/70 hover:border-rose-200/80 transition-colors cursor-pointer"
          >
            <X className="w-3 h-3" />
            <span>拒绝</span>
          </button>
          <button
            type="button"
            onClick={() => onAcceptEntry(entry.key)}
            className="flex items-center gap-1 px-2 py-0.5 rounded-lg text-[11px] font-medium bg-emerald-600 text-white hover:bg-emerald-700 transition-colors shadow-2xs cursor-pointer"
          >
            <Check className="w-3 h-3" />
            <span>接受</span>
          </button>
        </div>
      </div>

      {showInline && entry.inlineDiff ? (
        renderInlineDiffSpans(
          entry.inlineDiff,
          entry.newBlock ?? entry.oldBlock,
          style,
          entry.newBlock ? proposedHeadingDisplayMap : baseHeadingDisplayMap
        )
      ) : (
        <>
          {(isDel || isMod) && entry.oldBlock && (
            <div className="opacity-75 line-through decoration-rose-400/80 bg-rose-50/75 border border-rose-200/45 rounded-lg px-2.5 py-1.5 mb-1.5">
              <BlockContent
                block={entry.oldBlock}
                style={style}
                odAssets={odAssets}
                allHeadings={allHeadings}
                onJumpToHeading={onJumpToHeading}
                headingDisplayMap={baseHeadingDisplayMap}
              />
            </div>
          )}

          {(isAdd || isMod) && entry.newBlock && (
            <div className="bg-emerald-50/70 border border-emerald-200/50 rounded-lg px-2.5 py-1.5">
              <BlockContent
                block={entry.newBlock}
                style={style}
                odAssets={odAssets}
                allHeadings={allHeadings}
                onJumpToHeading={onJumpToHeading}
                headingDisplayMap={proposedHeadingDisplayMap}
              />
            </div>
          )}
        </>
      )}
    </div>
  );
}
