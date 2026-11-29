import {
  ArrowDown,
  ArrowUp,
  ImagePlus,
  ListTree,
  Pilcrow,
  Plus,
  SeparatorHorizontal,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import {
  pageNumberStyleLabel,
  type SectionBreakBlock,
} from "./previewHelpers";

export function SectionDividerPill({
  sb,
  isSelected,
  isPulsed,
  hasPendingDiff,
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
      <div className="flex-1 border-t border-dashed border-indigo-300/80" />
      <div
        className={`inline-flex items-center gap-2 px-3 py-1 rounded-full text-[11px] font-medium border transition-all ${
          isPulsed
            ? "bg-indigo-100 border-indigo-500 text-indigo-800 ring-2 ring-indigo-500/35 animate-pulse"
            : isSelected
            ? "bg-indigo-50 border-indigo-400 text-indigo-700 ring-2 ring-indigo-500/15"
            : "bg-white/90 border-zinc-200/90 text-zinc-600 hover:border-indigo-300 hover:text-indigo-700 shadow-2xs"
        }`}
      >
        <SeparatorHorizontal className="w-3.5 h-3.5 text-indigo-500 shrink-0" />
        <span>
          分节{sb.label ? ` (${sb.label})` : ""} ·{" "}
          {isLandscape ? "横向" : "纵向"} ·{" "}
          {pageNumberStyleLabel(sb.pageNumberStyle)}
        </span>
      </div>
      <div className="flex-1 border-t border-dashed border-indigo-300/80" />

      {isSelected && !hasPendingDiff && (
        <div
          onClick={(e) => e.stopPropagation()}
          className="animate-float-in absolute -top-9 right-0 z-20 flex items-center gap-0.5 bg-white/95 backdrop-blur-md text-zinc-700 p-1 rounded-xl border border-zinc-200/85 shadow-[0_6px_20px_-6px_rgba(15,23,42,0.14),0_1px_3px_rgba(15,23,42,0.06)] text-[11px]"
        >
          <button
            type="button"
            onClick={() => onToggleOrientation(sb)}
            className="px-2 py-1 rounded-lg bg-indigo-50/85 hover:bg-indigo-100/85 text-indigo-700 font-medium transition-colors cursor-pointer"
          >
            切换为{isLandscape ? "纵向" : "横向"}
          </button>
          <button
            type="button"
            onClick={() => onFocusPromptForBlock?.(sb.id)}
            className="flex items-center gap-1 px-2 py-1 rounded-lg hover:bg-zinc-100 text-zinc-700 font-medium transition-colors cursor-pointer"
          >
            <Sparkles className="w-3 h-3 text-indigo-600" />
            <span>AI 调整</span>
          </button>
          <div className="h-3.5 w-px bg-zinc-200/85 mx-0.5" />
          <button
            type="button"
            onClick={() => onMoveBlock(sb.id, -1)}
            title="上移分节符"
            className="p-1 rounded-lg text-zinc-500 hover:text-zinc-900 hover:bg-zinc-100 transition-colors cursor-pointer"
          >
            <ArrowUp className="w-3 h-3" />
          </button>
          <button
            type="button"
            onClick={() => onMoveBlock(sb.id, 1)}
            title="下移分节符"
            className="p-1 rounded-lg text-zinc-500 hover:text-zinc-900 hover:bg-zinc-100 transition-colors cursor-pointer"
          >
            <ArrowDown className="w-3 h-3" />
          </button>
          <button
            type="button"
            onClick={() => onDeleteBlock(sb.id)}
            title="删除分节符"
            className="p-1 rounded-lg text-zinc-400 hover:text-rose-600 hover:bg-rose-50 transition-colors cursor-pointer"
          >
            <Trash2 className="w-3 h-3" />
          </button>
        </div>
      )}
    </div>
  );
}

export function InsertToolbar({
  manualImageOpen,
  manualImageSrc,
  onInsertParagraph,
  onInsertImage,
  onInsertToc,
  onInsertSectionBreak,
  onManualImageSrcChange,
  onConfirmManualImage,
  onCloseManualImage,
}: {
  manualImageOpen: boolean;
  manualImageSrc: string;
  onInsertParagraph: () => void;
  onInsertImage: () => void;
  onInsertToc: () => void;
  onInsertSectionBreak: (orientation: "portrait" | "landscape") => void;
  onManualImageSrcChange: (val: string) => void;
  onConfirmManualImage: () => void;
  onCloseManualImage: () => void;
}) {
  return (
    <div
      onClick={(e) => e.stopPropagation()}
      className="no-print mt-6 pt-3 border-t border-dashed border-zinc-200/80 flex flex-col items-center gap-2 select-none"
    >
      <div className="inline-flex flex-wrap items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-zinc-50/95 border border-zinc-200/80 text-[11px] text-zinc-600">
        <span className="inline-flex items-center gap-1 text-zinc-400 font-medium px-1">
          <Plus className="w-3 h-3" />
          <span>插入</span>
        </span>
        <button
          type="button"
          onClick={onInsertParagraph}
          className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-white border border-zinc-200/80 hover:border-indigo-300 hover:text-indigo-700 transition-colors cursor-pointer"
        >
          <Pilcrow className="w-3 h-3 text-zinc-500" />
          <span>段落</span>
        </button>
        <button
          type="button"
          onClick={onInsertImage}
          className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-white border border-zinc-200/80 hover:border-indigo-300 hover:text-indigo-700 transition-colors cursor-pointer"
        >
          <ImagePlus className="w-3 h-3 text-zinc-500" />
          <span>图片</span>
        </button>
        <button
          type="button"
          onClick={onInsertToc}
          className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-white border border-zinc-200/80 hover:border-indigo-300 hover:text-indigo-700 transition-colors cursor-pointer"
        >
          <ListTree className="w-3 h-3 text-zinc-500" />
          <span>目录 (TOC)</span>
        </button>
        <button
          type="button"
          onClick={() => onInsertSectionBreak("portrait")}
          className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-white border border-zinc-200/80 hover:border-indigo-300 hover:text-indigo-700 transition-colors cursor-pointer"
        >
          <SeparatorHorizontal className="w-3 h-3 text-zinc-500" />
          <span>分节符</span>
        </button>
        <button
          type="button"
          onClick={() => onInsertSectionBreak("landscape")}
          className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-indigo-50/70 border border-indigo-200/75 text-indigo-700 hover:bg-indigo-100/70 transition-colors cursor-pointer"
        >
          <SeparatorHorizontal className="w-3 h-3" />
          <span>横向宽表节</span>
        </button>
      </div>

      {manualImageOpen && (
        <div className="flex items-center gap-1.5 w-full max-w-md bg-white border border-zinc-200/90 rounded-lg p-1.5 shadow-xs">
          <input
            type="text"
            value={manualImageSrc}
            onChange={(e) => onManualImageSrcChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") onConfirmManualImage();
              if (e.key === "Escape") onCloseManualImage();
            }}
            placeholder="输入图片 https:// URL 或 data:image/...（本地图片请在桌面端选择嵌入）"
            className="flex-1 min-w-0 px-2 py-1 text-xs bg-transparent outline-none"
          />
          <button
            type="button"
            onClick={onConfirmManualImage}
            className="px-2.5 py-1 rounded-md text-xs font-medium bg-zinc-900 text-white hover:bg-zinc-800 cursor-pointer"
          >
            插入
          </button>
          <button
            type="button"
            onClick={onCloseManualImage}
            className="p-1 text-zinc-400 hover:text-zinc-700 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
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
      className="no-print fixed z-50 min-w-[172px] p-1 rounded-xl bg-white/95 backdrop-blur-md border border-zinc-200/85 shadow-[0_10px_28px_-6px_rgba(15,23,42,0.18),0_2px_6px_rgba(15,23,42,0.08)] text-xs select-none"
    >
      <button
        type="button"
        onClick={onToggleNumbered}
        className="w-full text-left px-2.5 py-1.5 rounded-lg text-zinc-700 hover:bg-indigo-50/85 hover:text-indigo-700 font-medium transition-colors cursor-pointer"
      >
        {excluded ? "恢复参与编号" : "此标题不参与编号"}
      </button>
    </div>
  );
}
