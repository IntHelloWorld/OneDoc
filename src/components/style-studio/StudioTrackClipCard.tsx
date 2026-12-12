import { useState, type MouseEvent } from "react";
import {
  ChevronDown,
  ChevronRight,
  ListTree,
  Navigation,
  RotateCcw,
  Scissors,
} from "lucide-react";
import type { BodyChildRange } from "../../types/studioCompare";
import type { StudioTrackClipItem } from "./studioTrackModel";
import { STATIC_TOC_WARNING_MSG, type StudioZoneKind } from "./studioZoningModel";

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

const EXCLUDED_HATCH_STYLE = {
  backgroundImage:
    "repeating-linear-gradient(-45deg, rgba(115,118,134,0.10), rgba(115,118,134,0.10) 4px, transparent 4px, transparent 9px)",
};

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
  const [hovered, setHovered] = useState(false);
  const isFixed = clip.zoneState === "fixed";
  const isBody = clip.zoneState === "body";
  const isExcluded = clip.zoneState === "excluded";
  const hasSubHeadings = clip.subHeadings.length > 0;
  const isHighlighted = selected || multiSelected;

  const containerCls = isFixed
    ? isHighlighted
      ? "bg-white border-2 border-[#2563EB] shadow-sm"
      : "bg-white border border-amber-300/80 hover:border-amber-400"
    : isBody
      ? isHighlighted
        ? "bg-[#EFF6FF] border-2 border-[#2563EB] shadow-sm"
        : "bg-[#EFF6FF]/65 border border-[#93C5FD]/60 hover:border-[#60A5FA]"
      : isHighlighted
        ? "bg-[#F2F4F7] border-2 border-[#2563EB] shadow-sm"
        : "bg-[#F2F4F7] border border-[rgba(115,118,134,0.35)] hover:border-[rgba(115,118,134,0.6)]";

  const leftStripeCls = isFixed
    ? "bg-[#D97706]"
    : isBody
      ? "bg-[#2563EB]"
      : "bg-[#94A3B8]";

  const badgeSelectCls = isFixed
    ? "bg-amber-100 text-amber-900 border-amber-200"
    : isBody
      ? "bg-[#DBEAFE] text-[#1D4ED8] border-[#93C5FD]"
      : "bg-[#E2E8F0] text-[#475569] border-[#CBD5E1]";

  const pageLabel =
    clip.pageSpan > 1 ? `${clip.pageSpan}页` : `P${clip.startPage}`;

  const defaultMidSplitCut =
    clip.canSplit && clip.range
      ? clip.range.startChildIdx +
        Math.max(
          1,
          Math.floor(
            (clip.range.endChildIdxExclusive - clip.range.startChildIdx) / 2
          )
        )
      : null;

  return (
    <div
      data-testid={`studio-track-clip-${clip.id}`}
      data-zone-state={clip.zoneState}
      data-selected={selected ? "true" : "false"}
      data-multi-selected={multiSelected ? "true" : "false"}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onContextMenu={onContextMenu}
      style={{
        minHeight: `${clip.heightPx}px`,
        ...(isExcluded ? EXCLUDED_HATCH_STYLE : {}),
      }}
      className={`rounded-md relative flex flex-col justify-between transition-colors shrink-0 overflow-visible ${containerCls}`}
    >
      {/* Left 3-state color bar */}
      <div
        className={`absolute left-0 top-0 bottom-0 w-1 rounded-l-[5px] ${leftStripeCls}`}
      />

      {/* Selected NLE trim-grip handles */}
      {selected ? (
        <>
          <div
            data-testid="studio-clip-trim-top"
            className="absolute -top-[3px] left-1/2 -translate-x-1/2 w-6 h-1 rounded-full bg-[#2563EB]"
          />
          <div
            data-testid="studio-clip-trim-bottom"
            className="absolute -bottom-[3px] left-1/2 -translate-x-1/2 w-6 h-1 rounded-full bg-[#2563EB]"
          />
        </>
      ) : null}

      {/* Top clickable body (pure selection/focus ONLY; never mutates zone state) */}
      <div className="pl-2.5 pr-1.5 pt-1.5 pb-1 flex flex-col gap-1 flex-1 min-w-0">
        <div className="flex items-start justify-between gap-1">
          <button
            type="button"
            onClick={(e) => onSelect(e)}
            title={
              clip.anchorBlockId
                ? `点击定位片段（${clip.anchorBlockId}，支持 Shift/Ctrl 多选）`
                : clip.title
            }
            className="flex-1 min-w-0 text-left flex items-center gap-1 cursor-pointer group"
          >
            {clip.containsToc ? (
              <ListTree
                className="w-3 h-3 text-[#64748B] shrink-0"
                strokeWidth={1.5}
              />
            ) : null}
            <span
              className={`text-[11.5px] font-semibold truncate group-hover:text-[#1D4ED8] ${
                isExcluded ? "text-[#475569]" : "text-[#0F172A]"
              }`}
            >
              {clip.title}
            </span>
            {clip.anchorBlockId ? (
              <Navigation
                className="w-2.5 h-2.5 text-[#94A3B8] opacity-0 group-hover:opacity-100 shrink-0"
                strokeWidth={1.5}
              />
            ) : null}
          </button>

          <div className="flex items-center gap-1 shrink-0">
            <span className="font-mono text-[10px] text-[#64748B] tabular-nums">
              {pageLabel}
            </span>
            {hasSubHeadings ? (
              <button
                type="button"
                data-testid={`studio-clip-collapse-${clip.id}`}
                aria-label={chapterCollapsed ? "展开章内小节" : "折叠章内小节"}
                aria-expanded={!chapterCollapsed}
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleChapterCollapse();
                }}
                className="p-0.5 rounded hover:bg-[rgba(15,23,42,0.06)] text-[#475569] cursor-pointer"
              >
                {chapterCollapsed ? (
                  <ChevronRight className="w-3 h-3" strokeWidth={1.5} />
                ) : (
                  <ChevronDown className="w-3 h-3" strokeWidth={1.5} />
                )}
              </button>
            ) : null}
          </div>
        </div>

        {/* Sub-headings inside body chapters (collapsible) */}
        {hasSubHeadings && !chapterCollapsed ? (
          <div className="space-y-0.5 pl-1 py-0.5">
            {clip.subHeadings.map((sub) => (
              <div
                key={sub.id}
                className="flex items-center justify-between gap-1 text-[10.5px] text-[#334155] group/sub"
              >
                <div className="flex items-center gap-1.5 min-w-0">
                  <span className="w-1.5 h-1.5 rotate-45 bg-[#2563EB] shrink-0" />
                  <span className="truncate">{sub.title}</span>
                </div>
                {!styleOnly && sub.range && onSplitAtCut ? (
                  <button
                    type="button"
                    data-testid={`studio-clip-subsplit-${sub.id}`}
                    title="在此处拆分"
                    onClick={(e) => {
                      e.stopPropagation();
                      onSplitAtCut(sub.range!.startChildIdx);
                    }}
                    className="opacity-0 group-hover/sub:opacity-100 focus:opacity-100 px-1 rounded text-[9.5px] text-[#1D4ED8] hover:bg-[#DBEAFE] cursor-pointer shrink-0 inline-flex items-center gap-0.5"
                  >
                    <Scissors className="w-2.5 h-2.5" strokeWidth={1.5} />
                    <span>拆分</span>
                  </button>
                ) : null}
              </div>
            ))}
          </div>
        ) : null}

        {hasSubHeadings && chapterCollapsed ? (
          <div className="pt-0.5">
            <span className="px-1.5 py-0.5 rounded bg-white/80 text-[10px] text-[#475569]">
              {clip.subHeadings.length} 个小节
            </span>
          </div>
        ) : null}

        {/* Status badge dropdown & progress counters */}
        <div className="flex flex-wrap items-center gap-1 mt-auto pt-0.5">
          {!styleOnly && !clip.isSyntheticSaved && onChangeZoneState ? (
            <select
              aria-label={`设置 ${clip.title} 分区状态`}
              data-testid={`studio-clip-zone-select-${clip.id}`}
              value={clip.zoneState}
              onClick={(e) => e.stopPropagation()}
              onChange={(e) =>
                onChangeZoneState(e.target.value as StudioZoneKind)
              }
              className={`h-4 px-1 py-0 rounded border text-[10px] font-medium cursor-pointer outline-none ${badgeSelectCls}`}
            >
              <option value="fixed">固定区</option>
              <option value="body">正文区</option>
              <option value="excluded">已剔除</option>
            </select>
          ) : isFixed ? (
            <span className="px-1 py-0 rounded bg-amber-100 text-amber-900 text-[10px] font-medium">
              固定区
            </span>
          ) : isBody && !clip.containsToc ? (
            <span className="px-1 py-0 rounded bg-[#DBEAFE] text-[#1D4ED8] text-[10px] font-medium">
              正文区
            </span>
          ) : (
            <span className="px-1 py-0 rounded bg-[#E2E8F0] text-[#475569] text-[10px]">
              {styleOnly ? "仅样式参考" : "已剔除"}
            </span>
          )}

          {isFixed && (clip.markedCount > 0 || clip.pendingCount > 0) ? (
            <>
              <span className="px-1 py-0 rounded bg-amber-50 border border-amber-200 text-amber-900 text-[10px] tabular-nums">
                已标 {clip.markedCount}
              </span>
              <span className="px-1 py-0 rounded bg-[#F2F4F7] text-[#475569] text-[10px] tabular-nums">
                待核 {clip.pendingCount}
              </span>
            </>
          ) : null}

          {clip.containsToc ? (
            clip.tocIncluded && !styleOnly ? (
              <span className="px-1 py-0 rounded bg-[#DCFCE7] text-[#166534] text-[10px] font-medium">
                动态目录 (&lt;od-toc/&gt;)
              </span>
            ) : !styleOnly ? (
              <>
                {clip.zoneState === "fixed" ? (
                  <span
                    data-testid={`studio-static-toc-warning-${clip.id}`}
                    className="px-1 py-0 rounded bg-[#FEF2F2] text-[#991B1B] text-[9.5px] font-medium"
                  >
                    {STATIC_TOC_WARNING_MSG}
                  </span>
                ) : null}
                {clip.range && onIncludeToc ? (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onIncludeToc(clip.range!);
                    }}
                    className="px-1 py-0 rounded bg-amber-600 text-white text-[10px] hover:bg-amber-700 cursor-pointer"
                  >
                    纳入动态目录
                  </button>
                ) : null}
              </>
            ) : null
          ) : null}

          {!styleOnly && isExcluded && onRestoreClip ? (
            <button
              type="button"
              data-testid={`studio-clip-restore-${clip.id}`}
              onClick={(e) => {
                e.stopPropagation();
                onRestoreClip();
              }}
              className="px-1 py-0 rounded bg-white border border-[#93C5FD] text-[#1D4ED8] text-[10px] hover:bg-[#EFF6FF] cursor-pointer inline-flex items-center gap-0.5"
            >
              <RotateCcw className="w-2.5 h-2.5" strokeWidth={1.5} />
              <span>恢复片段</span>
            </button>
          ) : null}

          {!styleOnly &&
          !clip.isSyntheticSaved &&
          defaultMidSplitCut !== null &&
          onSplitAtCut &&
          (hovered || selected) ? (
            <button
              type="button"
              data-testid={`studio-clip-split-${clip.id}`}
              title="在此处拆分片段"
              onClick={(e) => {
                e.stopPropagation();
                onSplitAtCut(defaultMidSplitCut);
              }}
              className="ml-auto px-1 py-0 rounded bg-white border border-[rgba(15,23,42,0.14)] text-[#334155] hover:text-[#1D4ED8] hover:border-[#93C5FD] text-[9.5px] cursor-pointer inline-flex items-center gap-0.5"
            >
              <Scissors className="w-2.5 h-2.5" strokeWidth={1.5} />
              <span>在此处拆分</span>
            </button>
          ) : null}
        </div>
      </div>

      {/* Body-slot start/end cut actions for exemplar report clips */}
      {!styleOnly && !clip.isSyntheticSaved && clip.range && onSetStartCut && onSetEndCut ? (
        <div className="pl-2.5 pr-1.5 py-1 border-t border-[rgba(15,23,42,0.06)] flex items-center justify-between gap-1 text-[10px] bg-white/60 rounded-b-md">
          <button
            type="button"
            onClick={() => onSetStartCut(clip.range!.startChildIdx)}
            className="text-[#2563EB] hover:underline cursor-pointer"
          >
            从此作正文
          </button>
          {onApplyGroupRange ? (
            <button
              type="button"
              onClick={() => onApplyGroupRange(clip.range!)}
              className="text-[#475569] hover:text-[#0F172A] cursor-pointer"
            >
              仅此块
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => onSetEndCut(clip.range!.endChildIdxExclusive)}
            className="text-[#2563EB] hover:underline cursor-pointer"
          >
            到此结束
          </button>
        </div>
      ) : null}
    </div>
  );
}
