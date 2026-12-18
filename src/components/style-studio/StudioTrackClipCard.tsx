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
import type { BodyChildRange } from "../../types/studioCompare";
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
  onChangeZoneState,
  onSplitAtCut,
  onRestoreClip,
  onContextMenu,
  onSetStartCut,
  onSetEndCut,
  onApplyGroupRange,
  onIncludeToc,
}: StudioTrackClipCardProps) {
  const highlighted = selected || multiSelected;
  const editable = !styleOnly && !clip.isSyntheticSaved;
  const Icon = clip.containsToc ? ListTree : clip.kind === "table" ? Table2 : Pilcrow;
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
        {clip.subHeadings.length > 0 ? (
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
          onClick={onSelect}
          aria-pressed={highlighted}
          title={`点击定位片段（支持 Shift/Ctrl 多选） · ${clip.title} · 第 ${clip.startPage} 页`}
          className="flex items-center gap-2 min-w-0 flex-1 py-2.5 pl-1.5 text-[13px] text-left cursor-pointer"
        >
          <Icon size={14} strokeWidth={1.6} className="shrink-0 text-slate-400" />
          <span className={clip.zoneState === "excluded" ? "truncate text-slate-500 line-through" : "truncate"}>
            {clip.title}
          </span>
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

      {editable && selected && onChangeZoneState ? (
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
      {clip.tocIncluded ? <div className="px-3 pb-1 text-xs text-blue-700">动态目录 &lt;od-toc/&gt;</div> : null}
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
