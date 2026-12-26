import {
  Check,
  ChevronDown,
  ChevronRight,
  ListOrdered,
  X,
} from "lucide-react";
import {
  getHeadingDisplayPrefix,
  type HeadingDisplayMap,
} from "../../lib/style";
import type { BlockDiffEntry } from "../../types/document";
import type { StyleProfile } from "../../types/style";
import { OneDocAiPrismIcon } from "../common/BrandIcons";
import { ShowOriginalFields } from "./WritingFields";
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
      <div className="animate-float-in bg-white text-[#0F172A] rounded-xl px-3.5 py-2 onedoc-lens-elevation flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-7 h-7 rounded-lg bg-[#EFF6FF] flex items-center justify-center shrink-0">
            <OneDocAiPrismIcon size="sm" variant="ring" />
          </div>
          <div className="min-w-0">
            <div className="text-xs font-semibold text-[#0F172A] tabular-nums">
              AI 提出了 {changedEntriesCount} 处文档变更
            </div>
            <p className="text-[11px] text-[#475569] truncate mt-0.5">
              {summary}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={onRejectAll}
            className="px-2.5 py-1.5 rounded-lg text-xs font-medium text-[#475569] hover:text-[#C2253A] hover:bg-[#FDECEE] transition-colors duration-150 cursor-pointer"
          >
            全部拒绝
          </button>
          <button
            type="button"
            onClick={onAcceptAll}
            className="onedoc-cobalt-cta inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer"
          >
            <Check className="w-3.5 h-3.5" strokeWidth={1.75} />
            <span>全部接受</span>
          </button>
        </div>
      </div>
    </div>
  );
}

export interface DiffReviewBlockProps {
  writingBatch?: boolean;
  entry: BlockDiffEntry;
  style: StyleProfile;
  odAssets: Record<string, string>;
  allHeadings: HeadingBlock[];
  baseHeadingDisplayMap: HeadingDisplayMap;
  proposedHeadingDisplayMap: HeadingDisplayMap;
  isNumberingBatchExpanded: boolean;
  forceBlockDiff: boolean;
  isActiveReview?: boolean;
  onActivateReview?: (key: string) => void;
  onToggleNumberingBatch: (key: string) => void;
  onToggleBlockDiffMode: (key: string) => void;
  onAcceptEntry: (key: string) => void;
  onRejectEntry: (key: string) => void;
  onJumpToHeading: (blockId: string) => void;
}

export function DiffReviewBlock({
  writingBatch,
  entry,
  style,
  odAssets,
  allHeadings,
  baseHeadingDisplayMap,
  proposedHeadingDisplayMap,
  isNumberingBatchExpanded,
  forceBlockDiff,
  isActiveReview = false,
  onActivateReview,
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
        className="no-print relative my-2.5 rounded-lg ai-luminous-rim bg-[#EFF6FF]/45 overflow-hidden select-none"
      >
        <div className="px-3 py-2 flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => onToggleNumberingBatch(entry.key)}
            className="flex items-center gap-1.5 min-w-0 text-left cursor-pointer group"
          >
            <span className="text-[#2563EB] shrink-0">
              {isNumberingBatchExpanded ? (
                <ChevronDown className="w-3.5 h-3.5" strokeWidth={1.5} />
              ) : (
                <ChevronRight className="w-3.5 h-3.5" strokeWidth={1.5} />
              )}
            </span>
            <span className="inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded-full bg-[#EFF6FF] text-[#1D4ED8] border border-[#BFDBFE]/80 shrink-0">
              <ListOrdered className="w-3 h-3" strokeWidth={1.5} />
              <span>标题编号确定性重排 · 共 {count} 处变更</span>
            </span>
            <span className="text-[10.5px] text-[#475569] group-hover:text-[#0F172A] truncate transition-colors duration-150">
              {isNumberingBatchExpanded ? "收起明细" : "点击展开查看"}
            </span>
          </button>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => onRejectEntry(entry.key)}
              className="flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium text-[#475569] hover:text-[#C2253A] hover:bg-[#FDECEE] transition-colors duration-150 cursor-pointer"
            >
              <X className="w-3 h-3" strokeWidth={1.5} />
              <span>拒绝</span>
            </button>
            <button
              type="button"
              onClick={() => onAcceptEntry(entry.key)}
              className="onedoc-cobalt-cta flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-semibold cursor-pointer"
            >
              <Check className="w-3 h-3" strokeWidth={1.75} />
              <span>接受全部重排</span>
            </button>
          </div>
        </div>

        {isNumberingBatchExpanded && changes.length > 0 && (
          <div className="px-2.5 pb-2.5 pt-1.5 border-t border-[rgba(15,23,42,0.06)] bg-white space-y-1 max-h-56 overflow-y-auto">
            {changes.map((ch, idx) => (
              <button
                key={`${ch.blockId}-${idx}`}
                type="button"
                onClick={() => onJumpToHeading(ch.blockId)}
                title="点击定位至该标题"
                className="w-full flex items-center gap-2 px-2 py-1 rounded-lg hover:bg-[#EEF1F5] text-left text-[11.5px] transition-colors duration-150 cursor-pointer"
              >
                <span className="text-[9.5px] font-mono font-semibold px-1.5 py-0.5 rounded bg-[#F1F5F9] text-[#475569] shrink-0">
                  H{ch.level ?? 1}
                </span>
                <span className="font-mono text-[11px] px-1.5 py-0.5 rounded bg-[#FDECEE] text-[#C2253A] line-through decoration-[#C2253A]/75 shrink-0">
                  {ch.oldPrefix.trim() || "(无编号)"}
                </span>
                <span className="text-[#94A3B8] shrink-0">→</span>
                <span className="font-mono text-[11px] font-medium px-1.5 py-0.5 rounded bg-[#E3F6EF] text-[#0E7A5F] shrink-0">
                  {ch.newPrefix.trim() || "(无编号)"}
                </span>
                <span className="text-[#0F172A] truncate flex-1">{ch.text}</span>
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
      !(entry.newBlock?.type === "paragraph" && entry.newBlock.runs.some(run => run.fieldRef)) &&
      !headingPrefixChanged
  );
  const showInline = hasInlineDiff && !forceBlockDiff;

  const surfaceTintCls = isAdd
    ? "bg-[#E3F6EF]/25"
    : isDel
    ? "bg-[#FDECEE]/25"
    : isActiveReview
    ? "bg-[#EFF6FF]/45"
    : "bg-[#EFF6FF]/30";

  return (
    <div
      data-block-id={targetId}
      data-diff-key={entry.key}
      data-diff-kind={entry.kind}
      data-diff-active={isActiveReview ? "true" : "false"}
      tabIndex={0}
      aria-label={
        isAdd
          ? "AI 新增内容建议"
          : isDel
          ? "AI 删除内容建议"
          : "AI 修订内容建议"
      }
      onClick={(e) => {
        e.stopPropagation();
        onActivateReview?.(entry.key);
        const sel = typeof window !== "undefined" ? window.getSelection()?.toString() : "";
        if (!sel) {
          e.currentTarget.focus({ preventScroll: true });
        }
      }}
      onFocus={() => onActivateReview?.(entry.key)}
      className={`relative my-3 -mx-3 px-3 py-2.5 rounded-lg ai-luminous-rim outline-none transition-colors duration-150 ${surfaceTintCls}`}
    >
      {/* Floating Opaque White Inline AI Action Lens */}
      <div
        onClick={(e) => e.stopPropagation()}
        className="no-print animate-lens-pop absolute -top-9 right-2 z-20 flex items-center gap-1 px-1.5 py-1 bg-white rounded-lg onedoc-lens-elevation select-none"
      >
        {!hasInlineDiff && (
          <span
            className={`px-1.5 py-0.5 rounded text-[10.5px] font-medium ${
              isAdd
                ? "bg-[#E3F6EF] text-[#0E7A5F]"
                : isDel
                ? "bg-[#FDECEE] text-[#C2253A]"
                : "bg-[#EFF6FF] text-[#1D4ED8]"
            }`}
          >
            {isAdd ? "AI 新增" : isDel ? "AI 删除" : "AI 修订"}
          </span>
        )}

        {!writingBatch && <><button
          type="button"
          onClick={() => onAcceptEntry(entry.key)}
          title="接受此修订 (Enter)"
          className="onedoc-cobalt-cta inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[6px] text-xs font-semibold cursor-pointer"
        >
          <span>接受</span>
          <kbd className="font-mono text-[10px] leading-none px-1 py-[1px] rounded-[3px] bg-white/22 text-white tabular-nums">
            ⏎
          </kbd>
        </button>

        <button
          type="button"
          onClick={() => onRejectEntry(entry.key)}
          title="拒绝此修订 (Esc)"
          className="inline-flex items-center gap-1.5 px-2 py-1 rounded-[6px] text-xs font-medium text-[#475569] hover:text-[#0F172A] hover:bg-[#EEF1F5] transition-colors duration-150 cursor-pointer"
        >
          <span>拒绝</span>
          <kbd className="font-mono text-[10px] text-[#94A3B8] tabular-nums">
            Esc
          </kbd>
        </button></>}

        {hasInlineDiff && (
          <>
            <div className="w-px h-3.5 bg-[rgba(15,23,42,0.08)] mx-0.5" />
            <button
              type="button"
              onClick={() => onToggleBlockDiffMode(entry.key)}
              aria-pressed={!showInline}
              title={showInline ? "切换为整块对比" : "切回行内对比"}
              className={`inline-flex items-center gap-1 px-2 py-1 rounded-[6px] text-xs font-medium transition-colors duration-150 cursor-pointer ${
                showInline
                  ? "text-[#475569] hover:text-[#0F172A] hover:bg-[#EEF1F5]"
                  : "bg-[#EFF6FF] text-[#1D4ED8]"
              }`}
            >
              <span>对比 ↗</span>
            </button>
          </>
        )}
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
            <div className="rounded-lg bg-[#FDECEE]/80 px-2.5 py-1.5 mb-1.5 line-through decoration-[#C2253A]/75 text-[#C2253A]">
              <ShowOriginalFields.Provider value>
                <BlockContent
                  block={entry.oldBlock}
                  style={style}
                  odAssets={odAssets}
                  allHeadings={allHeadings}
                  onJumpToHeading={onJumpToHeading}
                  headingDisplayMap={baseHeadingDisplayMap}
                />
              </ShowOriginalFields.Provider>
            </div>
          )}

          {(isAdd || isMod) && entry.newBlock && (
            <div className="rounded-lg bg-[#E3F6EF]/75 px-2.5 py-1.5 text-[#0E7A5F]">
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
