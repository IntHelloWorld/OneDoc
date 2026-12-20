import type { FileKind } from "../../types/workspace";
import { memo } from "react";
import { ArrowDown, ArrowUp, LockKeyhole, Pencil, Trash2 } from "lucide-react";
import type { HeadingDisplayMap } from "../../lib/style";
import { resolveHeadingLayout } from "../../lib/style/headingLayouts";
import { resolveParagraphLayout } from "../../lib/style/paragraphLayouts";
import type { DocBlock } from "../../types/document";
import type { StyleProfile } from "../../types/style";
import { OneDocAiPrismIcon } from "../common/BrandIcons";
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
  fileKind: FileKind | "welcome";
  style: StyleProfile;
  odAssets: Record<string, string>;
  allHeadings: HeadingBlock[];
  headingDisplayMap: HeadingDisplayMap;
  highlight?: HighlightConfig;
  isSelected: boolean;
  isEditing: boolean;
  isPulsed: boolean;
  hasPendingDiff: boolean;
  fixed?: boolean;
  isTruthStale?: boolean;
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
  fileKind,
  style,
  odAssets,
  allHeadings,
  headingDisplayMap,
  highlight,
  isSelected,
  isEditing,
  isPulsed,
  hasPendingDiff,
  fixed = false,
  isTruthStale = false,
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
  const isOdDocument = fileKind === "od";
  const canInlineEdit = isEditableBlock(block) && (isOdDocument || (block.type !== "table" && block.type !== "page_break"));
  const usesParagraphLayout = block.type === "paragraph" || block.type === "page_break";
  const layout = block.type === "heading" ? resolveHeadingLayout(block, style.headingLayouts)
    : usesParagraphLayout ? resolveParagraphLayout(block.layoutRef, style.paragraphLayouts) : undefined;
  const headingExcluded =
    block.type === "heading"
      ? isHeadingExcludedFromNumbering(block, style.numbering)
      : false;

  return (
    <div
      data-block-id={block.id}
      data-fixed={fixed || undefined}
      onClick={(e) => {
        e.stopPropagation();
        onSelect(block.id, e.ctrlKey || e.metaKey);
      }}
      onDoubleClick={(e) => {
        e.stopPropagation();
        if (!fixed && !hasPendingDiff && canInlineEdit) onBeginEdit(block.id);
      }}
      onContextMenu={(e) => {
        if (block.type === "heading" && !fixed && !hasPendingDiff && !isEditing) {
          e.preventDefault();
          e.stopPropagation();
          onOpenHeadingContextMenu(block.id, e.clientX, e.clientY);
        }
      }}
      className={`relative group rounded-lg transition-all duration-150 px-2 -mx-2 ${
        isPulsed
          ? "ring-2 ring-[#2563EB]/75 bg-[#EFF6FF]/60 shadow-[0_0_0_4px_rgba(37,99,235,0.12)]"
          : isSelected
          ? "ring-1 ring-[#2563EB]/55 bg-[#EFF6FF]/35 shadow-[0_0_0_3px_rgba(37,99,235,0.08)]"
          : isTruthStale && !hasPendingDiff
          ? "border-l-2 border-l-[#F59E0B]/60 hover:ring-1 hover:ring-[rgba(15,23,42,0.12)] hover:bg-[#0F172A]/[0.015]"
          : "hover:ring-1 hover:ring-[rgba(15,23,42,0.12)] hover:bg-[#0F172A]/[0.015]"
      }`}
    >
      {fixed && (
        <span className="no-print absolute right-full top-1 mr-1 select-none text-slate-500"
          role="img" aria-label="固定内容" title="固定内容，仅供查看">
          <LockKeyhole size={12} aria-hidden="true" />
        </span>
      )}
      {isTruthStale && !hasPendingDiff && (
        <span
          data-testid="block-truth-stale-badge"
          title="此区块自上次真值页面渲染后已改动，等待自动刷新同步"
          className="no-print print:hidden pointer-events-none select-none absolute top-1 right-1.5 z-[5] inline-flex items-center px-1.5 py-[1px] rounded-full bg-[#FEF3C7]/90 border border-[#FDE68A] text-[10px] font-medium text-[#B45309]"
        >
          待同步
        </span>
      )}
      {/* Subtle hover cues when unselected */}
      {!fixed && !isSelected && !isEditing && !hasPendingDiff && (
        <div className="no-print opacity-0 group-hover:opacity-100 transition-opacity duration-150 absolute -top-2.5 right-1 z-10 inline-flex items-center gap-1 select-none">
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
              className={`inline-flex items-center px-1.5 py-0.5 rounded-md border text-[10px] font-medium cursor-pointer transition-colors duration-150 ${
                headingExcluded
                  ? "bg-[#FEF3C7] border-[#FCD34D] text-[#B45309] hover:bg-[#FDE68A]"
                  : "bg-white border-[rgba(15,23,42,0.08)] text-[#475569] hover:bg-[#EEF1F5] hover:text-[#0F172A]"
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
            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-white border border-[rgba(15,23,42,0.08)] onedoc-lens-elevation text-[10px] font-medium text-[#2563EB] hover:bg-[#EFF6FF] hover:border-[#BFDBFE] transition-colors duration-150 cursor-pointer"
          >
            <OneDocAiPrismIcon size={11} variant="plain" />
            <span>AI</span>
          </button>
        </div>
      )}

      {/* Elevated AI-native floating pill toolbar when selected */}
      {!fixed && isSelected && !isEditing && !hasPendingDiff && (
        <div
          onClick={(e) => e.stopPropagation()}
          className="no-print animate-lens-pop absolute -top-9 right-0 z-20 flex items-center gap-0.5 bg-white text-[#475569] p-1 rounded-lg onedoc-lens-elevation text-[11px] select-none"
        >
          <button
            type="button"
            onClick={() => onFocusPromptForBlock?.(block.id)}
            className="flex items-center gap-1 px-2 py-1 rounded-md bg-[#EFF6FF] hover:bg-[#DBEAFE] text-[#1D4ED8] font-medium transition-colors duration-150 cursor-pointer"
          >
            <OneDocAiPrismIcon size={12} variant="plain" />
            <span>AI 改写</span>
          </button>

          <div className="h-3.5 w-px bg-[rgba(15,23,42,0.08)] mx-0.5" />

          {isOdDocument && (block.type === "heading" || usesParagraphLayout) && (
            <button
              type="button"
              onClick={() => onBeginEdit(block.id)}
              title={block.type === "heading" ? "选择标题版式或调整级别" : "选择段落版式"}
              className="max-w-24 truncate rounded px-1.5 py-1 text-blue-700 hover:bg-blue-50"
            >
              {layout?.name ?? (block.type === "heading" ? "标题版式" : "段落版式")}
            </button>
          )}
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
                className={`flex items-center gap-1 px-2 py-1 rounded-md font-medium transition-colors duration-150 cursor-pointer ${
                  headingExcluded
                    ? "bg-[#FEF3C7] text-[#B45309] hover:bg-[#FDE68A]"
                    : "text-[#475569] hover:text-[#0F172A] hover:bg-[#EEF1F5]"
                }`}
              >
                <span>{headingExcluded ? "恢复参与编号" : "此标题不参与编号"}</span>
              </button>
              <div className="h-3.5 w-px bg-[rgba(15,23,42,0.08)] mx-0.5" />
            </>
          )}

          {canInlineEdit && (
            <button
              type="button"
              onClick={() => onBeginEdit(block.id)}
              title="直接编辑（也可双击区块）"
              className="p-1 rounded-md text-[#64748B] hover:text-[#0F172A] hover:bg-[#EEF1F5] transition-colors duration-150 cursor-pointer"
            >
              <Pencil className="w-3 h-3" strokeWidth={1.5} />
            </button>
          )}
          <button
            type="button"
            onClick={() => onMoveBlock(block.id, -1)}
            title="上移区块"
            className="p-1 rounded-md text-[#64748B] hover:text-[#0F172A] hover:bg-[#EEF1F5] transition-colors duration-150 cursor-pointer"
          >
            <ArrowUp className="w-3 h-3" strokeWidth={1.5} />
          </button>
          <button
            type="button"
            onClick={() => onMoveBlock(block.id, 1)}
            title="下移区块"
            className="p-1 rounded-md text-[#64748B] hover:text-[#0F172A] hover:bg-[#EEF1F5] transition-colors duration-150 cursor-pointer"
          >
            <ArrowDown className="w-3 h-3" strokeWidth={1.5} />
          </button>
          <button
            type="button"
            onClick={() => onDeleteBlock(block.id)}
            title="删除区块"
            className="p-1 rounded-md text-[#64748B] hover:text-[#C2253A] hover:bg-[#FDECEE] transition-colors duration-150 cursor-pointer"
          >
            <Trash2 className="w-3 h-3" strokeWidth={1.5} />
          </button>
        </div>
      )}

      {isOdDocument && block.type === "heading" && block.layoutRef !== undefined && !layout && !isEditing && (
        <div role="alert" className="no-print text-xs text-amber-800">
          标题版式 “{block.layoutRef}” 已删除或级别不符，请双击标题重新选择。
        </div>
      )}
      {isOdDocument && usesParagraphLayout && block.layoutRef !== undefined && !layout && !isEditing && (
        <div role="alert" className="no-print text-xs text-amber-800">
          段落版式 “{block.layoutRef}” 已删除，请双击{block.type === "page_break" ? "分页符" : "段落"}重新选择。
        </div>
      )}
      {isEditing ? (
        <BlockInlineEditor
          key={block.id}
          block={block}
          fileKind={fileKind}
          odAssets={odAssets}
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
