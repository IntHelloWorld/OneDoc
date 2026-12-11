import { ChevronDown, ChevronRight, ListTree, Navigation } from "lucide-react";
import type { BodyChildRange } from "../../types/studioCompare";
import type { StudioTrackClipItem } from "./studioTrackModel";

export interface StudioTrackClipCardProps {
  clip: StudioTrackClipItem;
  selected: boolean;
  chapterCollapsed: boolean;
  styleOnly: boolean;
  onToggleChapterCollapse: () => void;
  onSelect: () => void;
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
  chapterCollapsed,
  styleOnly,
  onToggleChapterCollapse,
  onSelect,
  onSetStartCut,
  onSetEndCut,
  onApplyGroupRange,
  onIncludeToc,
}: StudioTrackClipCardProps) {
  const isFixed = clip.zoneState === "fixed";
  const isBody = clip.zoneState === "body";
  const isExcluded = clip.zoneState === "excluded";
  const hasSubHeadings = clip.subHeadings.length > 0;

  const containerCls = isFixed
    ? selected
      ? "bg-white border-2 border-[#2563EB] shadow-sm"
      : "bg-white border border-amber-300/80 hover:border-amber-400"
    : isBody
      ? selected
        ? "bg-[#EFF6FF] border-2 border-[#2563EB] shadow-sm"
        : "bg-[#EFF6FF]/65 border border-[#93C5FD]/60 hover:border-[#60A5FA]"
      : selected
        ? "bg-[#F2F4F7] border-2 border-[#2563EB] shadow-sm"
        : "bg-[#F2F4F7] border border-[rgba(115,118,134,0.35)] hover:border-[rgba(115,118,134,0.6)]";

  const leftStripeCls = isFixed
    ? "bg-[#D97706]"
    : isBody
      ? "bg-[#2563EB]"
      : "bg-[#94A3B8]";

  const pageLabel =
    clip.pageSpan > 1 ? `${clip.pageSpan}页` : `P${clip.startPage}`;

  return (
    <div
      data-testid={`studio-track-clip-${clip.id}`}
      data-zone-state={clip.zoneState}
      data-selected={selected ? "true" : "false"}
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

      {/* Top clickable body */}
      <div className="pl-2.5 pr-1.5 pt-1.5 pb-1 flex flex-col gap-1 flex-1 min-w-0">
        <div className="flex items-start justify-between gap-1">
          <button
            type="button"
            onClick={onSelect}
            title={
              clip.anchorBlockId
                ? `点击定位片段（${clip.anchorBlockId}）`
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
                className="flex items-center gap-1.5 text-[10.5px] text-[#334155]"
              >
                <span className="w-1.5 h-1.5 rotate-45 bg-[#2563EB] shrink-0" />
                <span className="truncate">{sub.title}</span>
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

        {/* Status & progress counters */}
        <div className="flex flex-wrap items-center gap-1 mt-auto pt-0.5">
          {isFixed ? (
            <>
              <span className="px-1 py-0 rounded bg-amber-100 text-amber-900 text-[10px] font-medium">
                固定区
              </span>
              {(clip.markedCount > 0 || clip.pendingCount > 0) ? (
                <>
                  <span className="px-1 py-0 rounded bg-amber-50 border border-amber-200 text-amber-900 text-[10px] tabular-nums">
                    已标 {clip.markedCount}
                  </span>
                  <span className="px-1 py-0 rounded bg-[#F2F4F7] text-[#475569] text-[10px] tabular-nums">
                    待核 {clip.pendingCount}
                  </span>
                </>
              ) : null}
            </>
          ) : null}

          {isBody && !clip.containsToc ? (
            <span className="px-1 py-0 rounded bg-[#DBEAFE] text-[#1D4ED8] text-[10px] font-medium">
              正文区
            </span>
          ) : null}

          {clip.containsToc ? (
            clip.tocIncluded && !styleOnly ? (
              <span className="px-1 py-0 rounded bg-[#DCFCE7] text-[#166534] text-[10px] font-medium">
                动态目录 (&lt;od-toc/&gt;)
              </span>
            ) : (
              <>
                <span className="px-1 py-0 rounded bg-[#E2E8F0] text-[#475569] text-[10px]">
                  已剔除
                </span>
                {!styleOnly && clip.range && onIncludeToc ? (
                  <button
                    type="button"
                    onClick={() => onIncludeToc(clip.range!)}
                    className="px-1 py-0 rounded bg-amber-600 text-white text-[10px] hover:bg-amber-700 cursor-pointer"
                  >
                    纳入动态目录
                  </button>
                ) : null}
              </>
            )
          ) : null}

          {isExcluded && !clip.containsToc ? (
            <span className="px-1 py-0 rounded bg-[#E2E8F0] text-[#475569] text-[10px]">
              {styleOnly ? "仅样式参考" : "已剔除"}
            </span>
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
