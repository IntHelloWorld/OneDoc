import { useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  ImagePlus,
  ListPlus,
  ListTree,
  Pilcrow,
  Plus,
  SeparatorHorizontal,
  Trash2,
  X,
} from "lucide-react";
import type { TemplateSnippet } from "../../types/style";
import { StyledTableButton } from "./StyledTableButton";
import { OneDocAiPrismIcon } from "../common/BrandIcons";
import {
  pageNumberStyleLabel,
  type SectionBreakBlock,
} from "./previewHelpers";

export function SectionDividerPill({
  sb,
  isSelected,
  isPulsed,
  hasPendingDiff,
  fixed,
  onSelect,
  onToggleOrientation,
  onFocusPromptForBlock,
  onMoveBlock,
  onDeleteBlock,
}: {
  sb: SectionBreakBlock;
  isSelected: boolean;
  isPulsed: boolean;
  hasPendingDiff: boolean;
  fixed?: boolean;
  onSelect: (id: string, multi: boolean) => void;
  onToggleOrientation: (sb: SectionBreakBlock) => void;
  onFocusPromptForBlock?: (id: string) => void;
  onMoveBlock: (id: string, delta: -1 | 1) => void;
  onDeleteBlock: (id: string) => void;
}) {
  const isLandscape = sb.orientation === "landscape";

  return (
    <div
      data-block-id={sb.id}
      onClick={(e) => {
        e.stopPropagation();
        onSelect(sb.id, e.ctrlKey || e.metaKey);
      }}
      className="no-print relative my-4 w-full max-w-xl flex items-center gap-3 select-none group cursor-pointer"
    >
      <div className="flex-1 border-t border-dashed border-[#BFDBFE]" />
      <div
        className={`inline-flex items-center gap-2 px-3 py-1 rounded-full text-[11px] font-medium border transition-all duration-150 ${
          isPulsed
            ? "bg-[#EFF6FF] border-[#2563EB] text-[#1D4ED8] ring-2 ring-[#2563EB]/25"
            : isSelected
            ? "bg-[#EFF6FF] border-[#60A5FA] text-[#1D4ED8] ring-2 ring-[#2563EB]/12"
            : "bg-white border-[rgba(15,23,42,0.08)] text-[#475569] hover:border-[#93C5FD] hover:text-[#1D4ED8]"
        }`}
      >
        <SeparatorHorizontal className="w-3.5 h-3.5 text-[#2563EB] shrink-0" strokeWidth={1.5} />
        <span>
          {fixed && "固定内容 · "}
          分节{sb.label ? ` (${sb.label})` : ""} ·{" "}
          {isLandscape ? "横向" : "纵向"} ·{" "}
          {pageNumberStyleLabel(sb.pageNumberStyle)}
        </span>
      </div>
      <div className="flex-1 border-t border-dashed border-[#BFDBFE]" />

      {!fixed && isSelected && !hasPendingDiff && (
        <div
          onClick={(e) => e.stopPropagation()}
          className="animate-lens-pop absolute -top-9 right-0 z-20 flex items-center gap-0.5 bg-white text-[#475569] p-1 rounded-lg onedoc-lens-elevation text-[11px]"
        >
          <button
            type="button"
            onClick={() => onToggleOrientation(sb)}
            className="px-2 py-1 rounded-md bg-[#EFF6FF] hover:bg-[#DBEAFE] text-[#1D4ED8] font-medium transition-colors duration-150 cursor-pointer"
          >
            切换为{isLandscape ? "纵向" : "横向"}
          </button>
          <button
            type="button"
            onClick={() => onFocusPromptForBlock?.(sb.id)}
            className="flex items-center gap-1 px-2 py-1 rounded-md hover:bg-[#EEF1F5] text-[#0F172A] font-medium transition-colors duration-150 cursor-pointer"
          >
            <OneDocAiPrismIcon size={12} variant="plain" />
            <span>AI 调整</span>
          </button>
          <div className="h-3.5 w-px bg-[rgba(15,23,42,0.08)] mx-0.5" />
          <button
            type="button"
            onClick={() => onMoveBlock(sb.id, -1)}
            title="上移分节符"
            className="p-1 rounded-md text-[#64748B] hover:text-[#0F172A] hover:bg-[#EEF1F5] transition-colors duration-150 cursor-pointer"
          >
            <ArrowUp className="w-3 h-3" strokeWidth={1.5} />
          </button>
          <button
            type="button"
            onClick={() => onMoveBlock(sb.id, 1)}
            title="下移分节符"
            className="p-1 rounded-md text-[#64748B] hover:text-[#0F172A] hover:bg-[#EEF1F5] transition-colors duration-150 cursor-pointer"
          >
            <ArrowDown className="w-3 h-3" strokeWidth={1.5} />
          </button>
          <button
            type="button"
            onClick={() => onDeleteBlock(sb.id)}
            title="删除分节符"
            className="p-1 rounded-md text-[#64748B] hover:text-[#C2253A] hover:bg-[#FDECEE] transition-colors duration-150 cursor-pointer"
          >
            <Trash2 className="w-3 h-3" strokeWidth={1.5} />
          </button>
        </div>
      )}
    </div>
  );
}

export function InsertToolbar({
  manualImageOpen,
  manualImageSrc,
  snippets,
  onInsertParagraph,
  onInsertImage,
  onInsertToc,
  onInsertSectionBreak,
  onInsertSnippet,
  onManualImageSrcChange,
  onConfirmManualImage,
  onCloseManualImage,
}: {
  manualImageOpen: boolean;
  manualImageSrc: string;
  snippets?: TemplateSnippet[];
  onInsertParagraph: () => void;
  onInsertImage: () => void;
  onInsertToc: () => void;
  onInsertSectionBreak: (orientation: "portrait" | "landscape") => void;
  onInsertSnippet?: (snippet: TemplateSnippet) => void;
  onManualImageSrcChange: (val: string) => void;
  onConfirmManualImage: () => void;
  onCloseManualImage: () => void;
}) {
  const [snippetsOpen, setSnippetsOpen] = useState(false);
  return (
    <div
      onClick={(e) => e.stopPropagation()}
      className="no-print mt-6 pt-3 border-t border-dashed border-[rgba(15,23,42,0.08)] flex flex-col items-center gap-2 select-none"
    >
      <div className="inline-flex flex-wrap items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-[#FAFBFC] border border-[rgba(15,23,42,0.06)] text-[11px] text-[#475569]">
        <span className="inline-flex items-center gap-1 text-[#94A3B8] font-medium px-1">
          <Plus className="w-3 h-3" strokeWidth={1.5} />
          <span>插入</span>
        </span>
        <button
          type="button"
          onClick={onInsertParagraph}
          className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-white border border-[rgba(15,23,42,0.08)] hover:border-[#93C5FD] hover:text-[#1D4ED8] transition-colors duration-150 cursor-pointer"
        >
          <Pilcrow className="w-3 h-3 text-[#64748B]" strokeWidth={1.5} />
          <span>段落</span>
        </button>
        <button
          type="button"
          onClick={onInsertImage}
          className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-white border border-[rgba(15,23,42,0.08)] hover:border-[#93C5FD] hover:text-[#1D4ED8] transition-colors duration-150 cursor-pointer"
        >
          <ImagePlus className="w-3 h-3 text-[#64748B]" strokeWidth={1.5} />
          <span>图片</span>
        </button>
        <StyledTableButton />
        <button
          type="button"
          onClick={onInsertToc}
          className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-white border border-[rgba(15,23,42,0.08)] hover:border-[#93C5FD] hover:text-[#1D4ED8] transition-colors duration-150 cursor-pointer"
        >
          <ListTree className="w-3 h-3 text-[#64748B]" strokeWidth={1.5} />
          <span>目录 (TOC)</span>
        </button>
        <button
          type="button"
          onClick={() => onInsertSectionBreak("portrait")}
          className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-white border border-[rgba(15,23,42,0.08)] hover:border-[#93C5FD] hover:text-[#1D4ED8] transition-colors duration-150 cursor-pointer"
        >
          <SeparatorHorizontal className="w-3 h-3 text-[#64748B]" strokeWidth={1.5} />
          <span>分节符</span>
        </button>
        <button
          type="button"
          onClick={() => onInsertSectionBreak("landscape")}
          className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-[#EFF6FF] border border-[#BFDBFE] text-[#1D4ED8] hover:bg-[#DBEAFE] transition-colors duration-150 cursor-pointer"
        >
          <SeparatorHorizontal className="w-3 h-3" strokeWidth={1.5} />
          <span>横向宽表节</span>
        </button>
        {snippets && snippets.length > 0 && onInsertSnippet && (
          <div className="relative">
            <button
              type="button"
              onClick={() => setSnippetsOpen((v) => !v)}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-[#EFF6FF] border border-[#BFDBFE] text-[#1D4ED8] hover:bg-[#DBEAFE] transition-colors duration-150 cursor-pointer"
            >
              <ListPlus className="w-3 h-3" strokeWidth={1.5} />
              <span>插入常用内容</span>
            </button>
            {snippetsOpen && (
              <div
                role="menu"
                aria-label="常用内容列表"
                className="animate-float-in absolute bottom-full left-0 mb-1.5 w-60 rounded-xl bg-white border border-[rgba(15,23,42,0.08)] onedoc-lens-elevation p-1.5 z-30 text-left"
              >
                <div className="px-2 py-1 text-[10.5px] font-medium text-[#94A3B8]">
                  选择要插入的常用内容
                </div>
                <div className="max-h-52 overflow-y-auto space-y-0.5">
                  {snippets.map((snip) => (
                    <button
                      key={snip.id}
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setSnippetsOpen(false);
                        onInsertSnippet(snip);
                      }}
                      className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-[#EFF6FF] transition-colors cursor-pointer"
                    >
                      <div className="text-[11.5px] font-medium text-[#0F172A] truncate">
                        {snip.title}
                      </div>
                      {snip.description && (
                        <div className="text-[10px] text-[#64748B] truncate">
                          {snip.description}
                        </div>
                      )}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {manualImageOpen && (
        <div className="flex items-center gap-1.5 w-full max-w-md bg-white border border-[rgba(15,23,42,0.10)] rounded-lg p-1.5 onedoc-lens-elevation">
          <input
            type="text"
            value={manualImageSrc}
            onChange={(e) => onManualImageSrcChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") onConfirmManualImage();
              if (e.key === "Escape") onCloseManualImage();
            }}
            placeholder="输入图片 https:// URL 或 data:image/...（本地图片请在桌面端选择嵌入）"
            className="flex-1 min-w-0 px-2 py-1 text-xs text-[#0F172A] placeholder:text-[#94A3B8] bg-transparent outline-none"
          />
          <button
            type="button"
            onClick={onConfirmManualImage}
            className="onedoc-cobalt-cta px-2.5 py-1 rounded-md text-xs font-semibold cursor-pointer"
          >
            插入
          </button>
          <button
            type="button"
            onClick={onCloseManualImage}
            className="p-1 text-[#94A3B8] hover:text-[#0F172A] transition-colors duration-150 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" strokeWidth={1.5} />
          </button>
        </div>
      )}
    </div>
  );
}

export function HeadingContextMenu({
  x,
  y,
  excluded,
  onToggleNumbered,
}: {
  x: number;
  y: number;
  excluded: boolean;
  onToggleNumbered: () => void;
}) {
  const left =
    typeof window !== "undefined" ? Math.min(x, window.innerWidth - 200) : x;
  const top =
    typeof window !== "undefined" ? Math.min(y, window.innerHeight - 56) : y;

  return (
    <div
      onClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.preventDefault()}
      style={{ left, top }}
      className="no-print fixed z-50 min-w-[172px] p-1 rounded-xl bg-white onedoc-lens-elevation text-xs select-none"
    >
      <button
        type="button"
        onClick={onToggleNumbered}
        className="w-full text-left px-2.5 py-1.5 rounded-lg text-[#0F172A] hover:bg-[#EFF6FF] hover:text-[#1D4ED8] font-medium transition-colors duration-150 cursor-pointer"
      >
        {excluded ? "恢复参与编号" : "此标题不参与编号"}
      </button>
    </div>
  );
}
