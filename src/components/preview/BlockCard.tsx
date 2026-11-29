import { memo } from "react";
import {
  ArrowDown,
  ArrowUp,
  Pencil,
  Sparkles,
  Trash2,
} from "lucide-react";
import type { HeadingDisplayMap } from "../../lib/styleCssMapper";
import type { DocBlock } from "../../types/document";
import type { StyleProfile } from "../../types/style";
import { BlockContent } from "./BlockContent";
import { BlockInlineEditor } from "./BlockInlineEditor";
import {
  isEditableBlock,
  isHeadingExcludedFromNumbering,
  type HeadingBlock,
  type HighlightConfig,
  type InlineEditPayload,
} from "./previewHelpers";

export interface BlockCardProps {
  block: DocBlock;
  style: StyleProfile;
  odAssets: Record<string, string>;
  allHeadings: HeadingBlock[];
  headingDisplayMap: HeadingDisplayMap;
  highlight?: HighlightConfig;
  isSelected: boolean;
  isEditing: boolean;
  isPulsed: boolean;
  hasPendingDiff: boolean;
  onSelect: (blockId: string, multi: boolean) => void;
  onBeginEdit: (blockId: string) => void;
  onCancelEdit: () => void;
  onCommitEdit: (blockId: string, payload: InlineEditPayload) => void;
  onOpenHeadingContextMenu: (blockId: string, x: number, y: number) => void;
  onToggleHeadingNumbered: (blockId: string) => void;
  onFocusPromptForBlock?: (blockId: string) => void;
  onMoveBlock: (blockId: string, delta: -1 | 1) => void;
  onDeleteBlock: (blockId: string) => void;
  onJumpToHeading: (blockId: string) => void;
}

function BlockCardImpl({
  block,
  style,
  odAssets,
  allHeadings,
  headingDisplayMap,
  highlight,
  isSelected,
  isEditing,
  isPulsed,
  hasPendingDiff,
  onSelect,
  onBeginEdit,
  onCancelEdit,
  onCommitEdit,
  onOpenHeadingContextMenu,
  onToggleHeadingNumbered,
  onFocusPromptForBlock,
  onMoveBlock,
  onDeleteBlock,
  onJumpToHeading,
}: BlockCardProps) {
  const canInlineEdit = isEditableBlock(block);
  const headingExcluded =
    block.type === "heading"
      ? isHeadingExcludedFromNumbering(block, style.numbering)
      : false;

  return (
    <div
      data-block-id={block.id}
      onClick={(e) => {
        e.stopPropagation();
        onSelect(block.id, e.ctrlKey || e.metaKey);
      }}
      onDoubleClick={(e) => {
        e.stopPropagation();
        if (!hasPendingDiff && canInlineEdit) onBeginEdit(block.id);
      }}
      onContextMenu={(e) => {
        if (block.type === "heading" && !hasPendingDiff && !isEditing) {
          e.preventDefault();
          e.stopPropagation();
          onOpenHeadingContextMenu(block.id, e.clientX, e.clientY);
        }
      }}
      className={`relative group rounded-lg transition-all duration-150 px-2 -mx-2 ${
        isPulsed
          ? "ring-2 ring-indigo-500/80 bg-indigo-50/45 shadow-[0_0_0_4px_rgba(99,102,241,0.12)]"
          : isSelected
          ? "ring-1 ring-indigo-500/60 bg-indigo-50/[0.22] shadow-[0_0_0_3px_rgba(99,102,241,0.06)]"
          : "hover:ring-1 hover:ring-zinc-300/75 hover:bg-zinc-900/[0.015]"
      }`}
    >
      {/* Subtle hover cues when unselected */}
      {!isSelected && !isEditing && !hasPendingDiff && (
        <div className="no-print opacity-0 group-hover:opacity-100 transition-opacity absolute -top-2.5 right-1 z-10 inline-flex items-center gap-1 select-none">
          {block.type === "heading" && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onToggleHeadingNumbered(block.id);
              }}
              title={
                headingExcluded ? "恢复此标题参与编号" : "将此标题设为不参与编号"
              }
              className={`inline-flex items-center px-1.5 py-0.5 rounded-md border shadow-2xs text-[10px] font-medium cursor-pointer ${
                headingExcluded
                  ? "bg-amber-50/95 border-amber-200/85 text-amber-700 hover:bg-amber-100/90"
                  : "bg-white/95 backdrop-blur-xs border-zinc-200/85 text-zinc-600 hover:bg-zinc-100/90 hover:text-zinc-900"
              }`}
            >
              {headingExcluded ? "恢复参与编号" : "此标题不参与编号"}
            </button>
          )}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onSelect(block.id, false);
              onFocusPromptForBlock?.(block.id);
            }}
            title="让 Agent 改写此区块"
            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-white/95 backdrop-blur-xs border border-zinc-200/85 shadow-2xs text-[10px] font-medium text-indigo-600 hover:bg-indigo-50/90 hover:border-indigo-200/80 cursor-pointer"
          >
            <Sparkles className="w-2.5 h-2.5" />
            <span>AI</span>
          </button>
        </div>
      )}

      {/* Elevated AI-native floating pill toolbar when selected */}
      {isSelected && !isEditing && !hasPendingDiff && (
        <div
          onClick={(e) => e.stopPropagation()}
          className="no-print animate-float-in absolute -top-9 right-0 z-20 flex items-center gap-0.5 bg-white/95 backdrop-blur-md text-zinc-700 p-1 rounded-xl border border-zinc-200/85 shadow-[0_6px_20px_-6px_rgba(15,23,42,0.14),0_1px_3px_rgba(15,23,42,0.06)] text-[11px] select-none"
        >
          <button
            type="button"
            onClick={() => onFocusPromptForBlock?.(block.id)}
            className="flex items-center gap-1 px-2 py-1 rounded-lg bg-indigo-50/85 hover:bg-indigo-100/85 text-indigo-700 font-medium transition-colors cursor-pointer"
          >
            <Sparkles className="w-3 h-3 text-indigo-600" />
            <span>AI 改写</span>
          </button>

          <div className="h-3.5 w-px bg-zinc-200/85 mx-0.5" />

          {block.type === "heading" && (
            <>
              <button
                type="button"
                onClick={() => onToggleHeadingNumbered(block.id)}
                title={
                  headingExcluded
                    ? "恢复此标题参与编号"
                    : "将此标题设为不参与编号"
                }
                className={`flex items-center gap-1 px-2 py-1 rounded-lg font-medium transition-colors cursor-pointer ${
                  headingExcluded
                    ? "bg-amber-50 text-amber-700 hover:bg-amber-100/80"
                    : "text-zinc-600 hover:text-zinc-900 hover:bg-zinc-100"
                }`}
              >
                <span>{headingExcluded ? "恢复参与编号" : "此标题不参与编号"}</span>
              </button>
              <div className="h-3.5 w-px bg-zinc-200/85 mx-0.5" />
            </>
          )}

          {canInlineEdit && (
            <button
              type="button"
              onClick={() => onBeginEdit(block.id)}
              title="直接编辑（也可双击区块）"
              className="p-1 rounded-lg text-zinc-500 hover:text-zinc-900 hover:bg-zinc-100 transition-colors cursor-pointer"
            >
              <Pencil className="w-3 h-3" />
            </button>
          )}
          <button
            type="button"
            onClick={() => onMoveBlock(block.id, -1)}
            title="上移区块"
            className="p-1 rounded-lg text-zinc-500 hover:text-zinc-900 hover:bg-zinc-100 transition-colors cursor-pointer"
          >
            <ArrowUp className="w-3 h-3" />
          </button>
          <button
            type="button"
            onClick={() => onMoveBlock(block.id, 1)}
            title="下移区块"
            className="p-1 rounded-lg text-zinc-500 hover:text-zinc-900 hover:bg-zinc-100 transition-colors cursor-pointer"
          >
            <ArrowDown className="w-3 h-3" />
          </button>
          <button
            type="button"
            onClick={() => onDeleteBlock(block.id)}
            title="删除区块"
            className="p-1 rounded-lg text-zinc-400 hover:text-rose-600 hover:bg-rose-50 transition-colors cursor-pointer"
          >
            <Trash2 className="w-3 h-3" />
          </button>
        </div>
      )}

      {isEditing ? (
        <BlockInlineEditor
          key={block.id}
          block={block}
          style={style}
          headingDisplayMap={headingDisplayMap}
          onToggleHeadingNumbered={onToggleHeadingNumbered}
          onCancel={onCancelEdit}
          onCommit={onCommitEdit}
        />
      ) : (
        <BlockContent
          block={block}
          style={style}
          odAssets={odAssets}
          allHeadings={allHeadings}
          onJumpToHeading={onJumpToHeading}
          highlight={highlight}
          headingDisplayMap={headingDisplayMap}
        />
      )}
    </div>
  );
}

export const BlockCard = memo(BlockCardImpl);
