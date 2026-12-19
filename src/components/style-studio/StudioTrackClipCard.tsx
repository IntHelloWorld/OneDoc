import type { MouseEvent } from "react";
import {
  ChevronDown,
  ChevronRight,
  CornerDownRight,
  Ellipsis,
  ListTree,
  Pilcrow,
  RotateCcw,
  Scissors,
  Table2,
} from "lucide-react";
import type { BodyChildRange, DocxBodyChild } from "../../types/studioCompare";
import type { StudioTrackClipItem } from "./studioTrackModel";
import type { StudioZoneKind } from "./studioZoningModel";

export interface StudioTrackClipCardProps {
  clip: StudioTrackClipItem;
  selected: boolean;
  multiSelected?: boolean;
  chapterCollapsed: boolean;
  styleOnly: boolean;
  onToggleChapterCollapse: () => void;
  onSelect: (e: MouseEvent) => void;
  selectedChildIdx?: number | null;
  onSelectChild?: (child: DocxBodyChild) => void;
  onSetChildZone?: (childIdx: number, zone: StudioZoneKind) => void;
  onChangeZoneState?: (zone: StudioZoneKind) => void;
  onSplitAtCut?: (cutIdx: number) => void;
  onRestoreClip?: () => void;
  onContextMenu?: (e: MouseEvent) => void;
  onSetStartCut?: (cutIdx: number) => void;
  onSetEndCut?: (cutIdx: number) => void;
  onApplyGroupRange?: (range: BodyChildRange) => void;
  onIncludeToc?: (range: BodyChildRange) => void;
}

export function StudioTrackClipCard({
  clip,
  selected,
  multiSelected = false,
  chapterCollapsed,
  styleOnly,
  onToggleChapterCollapse,
  onSelect,
  onSelectChild,
  selectedChildIdx,
  onSetChildZone,
  onChangeZoneState,
  onSplitAtCut,
  onRestoreClip,
  onContextMenu,
  onSetStartCut,
  onSetEndCut,
  onApplyGroupRange,
  onIncludeToc,
}: StudioTrackClipCardProps) {
  const children = clip.children;
  const single = children?.length === 1 ? children[0] : undefined;
  const childSelected = selectedChildIdx != null && children?.some(c => c.childIdx === selectedChildIdx);
  const highlighted = selected || multiSelected;
  const renderNested = Boolean(children && children.length > 1);
  const editable = !styleOnly && !clip.isSyntheticSaved;
  const Icon = clip.containsToc ? ListTree : (single?.kind ?? clip.kind) === "table" ? Table2 : Pilcrow;
  const { range } = clip;
  const actionClass = "shrink-0 rounded text-slate-500 hover:bg-slate-200 p-1 cursor-pointer";
  return (
    <div
      data-testid={`studio-track-clip-${clip.id}`}
      data-zone-state={clip.zoneState}
      data-selected={selected}
      data-multi-selected={multiSelected}
      onContextMenu={editable ? onContextMenu : undefined}
      className={`rounded-lg ${highlighted ? "bg-blue-50 text-blue-800" : "text-slate-800"}`}
    >
      <div className="group flex items-center min-w-0 gap-1 px-1 rounded-lg hover:bg-slate-200/50">
        {clip.subHeadings.length > 0 || renderNested ? (
          <button
            type="button"
            className={actionClass}
            data-testid={`studio-clip-collapse-${clip.id}`}
            aria-label={chapterCollapsed ? "展开章内小节" : "折叠章内小节"}
            aria-expanded={!chapterCollapsed}
            onClick={onToggleChapterCollapse}
          >
            {chapterCollapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
          </button>
        ) : null}
        <button
          type="button"
          data-testid={single ? `studio-tree-child-${single.childIdx}` : undefined}
          data-child-idx={single?.childIdx}
          aria-current={single && childSelected ? "true" : undefined}
          onClick={(e) => {
            if (single && onSelectChild && !e.shiftKey && !e.ctrlKey && !e.metaKey) onSelectChild(single);
            else onSelect(e);
          }}
          aria-pressed={Boolean(highlighted || (single && childSelected))}
          title={`点击定位片段（支持 Shift/Ctrl 多选） ${single?.previewText || clip.title}`}
          className="flex items-center gap-2 min-w-0 flex-1 py-2.5 pl-1.5 text-[13px] text-left cursor-pointer"
        >
          <Icon size={14} strokeWidth={1.6} className="shrink-0 text-slate-400" />
          <span className={clip.zoneState === "excluded" ? "truncate text-slate-500 line-through" : "truncate"}>
            {single?.previewText || clip.title}
          </span>
          {single && (
            <span aria-hidden="true" className="ml-auto text-[10px] tabular-nums text-slate-500">
              {single.childIdx + 1}
            </span>
          )}
        </button>
        {clip.markedCount > 0 ? (
          <span className="text-[11px] text-slate-500">已标 {clip.markedCount}</span>
        ) : null}
        {editable && onContextMenu ? (
          <button
            type="button"
            aria-label="片段操作"
            aria-haspopup="menu"
            onClick={onContextMenu}
            className={`${actionClass} group-hover:opacity-100 focus-visible:opacity-100 ${highlighted ? "" : "opacity-0"}`}
          >
            <Ellipsis size={15} />
          </button>
        ) : null}
      </div>

      {editable && selected && (!childSelected || single) && onChangeZoneState ? (
        <div className="px-2 pb-2 space-y-2 text-[11px]">
          <div className="flex items-center gap-1">
            <select
              aria-label={`设置 ${clip.title} 分区状态`}
              data-testid={`studio-clip-zone-select-${clip.id}`}
              value={clip.zoneState}
              onChange={(e) => onChangeZoneState(e.target.value as StudioZoneKind)}
              className="min-w-0 flex-1 rounded-md border border-blue-200 bg-white px-2 py-1"
            >
              <option value="fixed">固定保留</option>
              <option value="body">正文</option>
              <option value="excluded">剔除</option>
            </select>
            {clip.zoneState === "excluded" && onRestoreClip ? (
              <button
                type="button"
                data-testid={`studio-clip-restore-${clip.id}`}
                aria-label="恢复片段"
                onClick={onRestoreClip}
                className={actionClass}
              >
                <RotateCcw size={14} />
              </button>
            ) : null}
            {clip.containsToc && !clip.tocIncluded && range && onIncludeToc ? (
              <button type="button" onClick={() => onIncludeToc(range)} className="text-blue-700 hover:underline">
                纳入动态目录
              </button>
            ) : null}
          </div>
          {range && onSetStartCut && onSetEndCut && onApplyGroupRange ? (
            <div className="flex items-center justify-between text-blue-700">
              <button type="button" className="hover:underline" onClick={() => onSetStartCut(range.startChildIdx)}>
                从此作正文
              </button>
              <button type="button" className="hover:underline" onClick={() => onApplyGroupRange(range)}>
                仅此块
              </button>
              <button type="button" className="hover:underline" onClick={() => onSetEndCut(range.endChildIdxExclusive)}>
                到此结束
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
      {clip.tocIncluded ? (
        <div className="px-3 pb-1 text-xs text-blue-700">
          {clip.tocRebuilt ? "按新文档标题重建目录" : "动态目录 <od-toc/>"}
        </div>
      ) : null}
      {!chapterCollapsed && renderNested && children?.map((child) => {
        const idx = child.childIdx;
        const current = idx === selectedChildIdx;
        const ChildIcon = child.kind === "table" ? Table2 : child.containsToc ? ListTree : Pilcrow;
        const label = child.previewText || (child.kind === "table" ? "空白表格" : "（无文字）");
        return (
          <div key={idx} className={current ? "rounded-lg bg-blue-100 text-blue-800" : ""}>
            <button
              type="button"
              data-testid={`studio-tree-child-${idx}`}
              data-child-idx={idx}
              aria-current={current ? "true" : undefined}
              aria-label={`第 ${idx + 1} 块 ${child.kind === "table" ? "表格" : "段落"} ${label}`}
              title={label}
              onClick={() => onSelectChild?.(child)}
              className="w-full flex gap-2 items-center rounded-lg hover:bg-blue-100/60 pl-5 pr-2 py-2 text-left text-[12px] cursor-pointer"
            >
              <ChildIcon size={13} strokeWidth={1.6} className="shrink-0 text-slate-400" />
              <span className={clip.zoneState === "excluded" ? "truncate line-through text-slate-500" : "truncate"}>
                {label}
              </span>
              <span className="ml-auto text-[10px] text-slate-500 tabular-nums">{idx + 1}</span>
            </button>
            {editable && current ? (
              <div className="grid grid-cols-3 text-[11px] gap-1 text-blue-700 px-1 pb-2">
                {clip.zoneState !== "excluded" && (
                  <>
                    <button type="button" onClick={() => onSetStartCut?.(idx)}>设为起点</button>
                    <button type="button" onClick={() => onSetEndCut?.(idx + 1)}>设为终点</button>
                  </>
                )}
                <button type="button" onClick={() => onSetChildZone?.(idx, clip.zoneState === "fixed" ? "excluded" : "fixed")}>
                  {clip.zoneState === "fixed" ? "剔除" : clip.zoneState === "excluded" ? "恢复" : "固定"}
                </button>
              </div>
            ) : null}
          </div>
        );
      })}
      {!chapterCollapsed && clip.subHeadings.map((sub) => {
        const subRange = sub.range;
        return (
          <div key={sub.id} className="flex items-center gap-1.5 pl-7 pr-2 py-1.5 text-xs text-slate-600">
            <CornerDownRight size={13} className="shrink-0 text-slate-400" />
            <span className="truncate" title={sub.title}>{sub.title}</span>
            {editable && subRange && onSplitAtCut ? (
              <button
                type="button"
                data-testid={`studio-clip-subsplit-${sub.id}`}
                className={actionClass}
                title="在此处拆分"
                onClick={() => onSplitAtCut(subRange.startChildIdx)}
              >
                <Scissors size={13} />
              </button>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
