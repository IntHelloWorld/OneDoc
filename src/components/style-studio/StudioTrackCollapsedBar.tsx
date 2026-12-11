import { PanelLeftOpen, PanelTop } from "lucide-react";
import type { StudioTrackClipItem } from "./studioTrackModel";

export interface StudioTrackCollapsedBarProps {
  clips: readonly StudioTrackClipItem[];
  selectedClipId: string | null;
  totalPages: number;
  onExpand: () => void;
  onFocusHeaderFooter: () => void;
  onSelectClip: (clip: StudioTrackClipItem) => void;
}

const EXCLUDED_HATCH_STYLE = {
  backgroundImage:
    "repeating-linear-gradient(-45deg, rgba(115,118,134,0.16), rgba(115,118,134,0.16) 3px, transparent 3px, transparent 6px)",
};

/**
 * Slim `28px` vertical color-strip hugging Column A's left edge when the NLE rail
 * is collapsed (`< 1680px` default or user-collapsed).
 */
export function StudioTrackCollapsedBar({
  clips,
  selectedClipId,
  totalPages,
  onExpand,
  onFocusHeaderFooter,
  onSelectClip,
}: StudioTrackCollapsedBarProps) {
  return (
    <aside
      data-testid="studio-track-collapsed-bar"
      aria-label="收起的结构轨"
      className="w-[28px] shrink-0 bg-[#F2F4F7] border-r border-[rgba(15,23,42,0.08)] flex flex-col items-center py-2 justify-between select-none"
    >
      <div className="flex flex-col items-center gap-1.5 w-full px-0.5">
        <button
          type="button"
          data-testid="studio-rail-expand-btn"
          aria-label="展开文档结构轨"
          title="展开文档结构轨"
          onClick={onExpand}
          className="w-6 h-6 rounded-md flex items-center justify-center text-[#475569] hover:text-[#0F172A] hover:bg-[#E2E8F0]/70 transition-colors cursor-pointer"
        >
          <PanelLeftOpen className="w-3.5 h-3.5" strokeWidth={1.5} />
        </button>

        <button
          type="button"
          data-testid="studio-rail-collapsed-hf-btn"
          aria-label="页眉与页脚"
          title="页眉与页脚（按节）"
          onClick={onFocusHeaderFooter}
          className="w-6 h-5 rounded flex items-center justify-center text-[#475569] bg-[#ECEEF1] hover:bg-[#E2E8F0] transition-colors cursor-pointer"
        >
          <PanelTop className="w-3 h-3" strokeWidth={1.5} />
        </button>

        <div className="w-4 h-px bg-[rgba(15,23,42,0.10)] my-0.5" />

        <div className="flex flex-col items-center gap-1 w-full px-0.5">
          {clips.map((clip) => {
            const active = selectedClipId === clip.id;
            const barHeight = Math.max(20, Math.min(68, 14 + clip.pageSpan * 12));
            const colorClass =
              clip.zoneState === "fixed"
                ? active
                  ? "bg-amber-400/35 border-2 border-amber-500"
                  : "bg-amber-400/25 border border-amber-400/80"
                : clip.zoneState === "body"
                  ? active
                    ? "bg-[#DBEAFE] border-2 border-[#2563EB]"
                    : "bg-[#DBEAFE]/75 border border-[#60A5FA]/70"
                  : active
                    ? "bg-[#ECEEF1] border-2 border-[#2563EB]"
                    : "bg-[#ECEEF1] border border-[rgba(115,118,134,0.4)]";

            return (
              <button
                key={clip.id}
                type="button"
                data-testid={`studio-collapsed-seg-${clip.id}`}
                data-zone-state={clip.zoneState}
                title={`${clip.title}（P${clip.startPage}）`}
                aria-label={`${clip.title} P${clip.startPage}`}
                onClick={() => onSelectClip(clip)}
                style={{
                  height: `${barHeight}px`,
                  ...(clip.zoneState === "excluded" ? EXCLUDED_HATCH_STYLE : {}),
                }}
                className={`w-full rounded-[3px] flex flex-col items-center justify-start pt-0.5 transition-opacity cursor-pointer ${colorClass} ${
                  active ? "opacity-100" : "opacity-85 hover:opacity-100"
                }`}
              >
                <span className="font-mono text-[8px] leading-none text-[#475569] scale-90">
                  P{clip.startPage}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      <span
        data-testid="studio-collapsed-page-total"
        className="font-mono text-[9px] text-[#64748B] tabular-nums"
      >
        {totalPages}页
      </span>
    </aside>
  );
}
