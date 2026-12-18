import type { Ref } from "react";
import { FileMinus2, FilePenLine, LockKeyhole, PanelLeftOpen, PanelTop } from "lucide-react";
import type { StudioTrackClipItem } from "./studioTrackModel";

export interface StudioTrackCollapsedBarProps {
  expandRef: Ref<HTMLButtonElement>;
  clips: readonly StudioTrackClipItem[];
  selectedClipId: string | null;
  totalPages: number;
  onExpand: () => void;
  onFocusHeaderFooter: () => void;
  onSelectClip: (clip: StudioTrackClipItem) => void;
}

export function StudioTrackCollapsedBar({
  expandRef,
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
      aria-label="收起的文档结构"
      className="w-10 shrink-0 bg-slate-50 border-r border-[rgba(15,23,42,0.08)] flex flex-col items-center py-2 justify-between select-none"
    >
      <div className="flex flex-col items-center gap-1.5 w-full px-0.5 min-h-0">
        <button
          type="button"
          ref={expandRef}
          data-testid="studio-rail-expand-btn"
          aria-label="展开文档结构"
          title="展开文档结构"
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

        <div className="flex flex-col items-center gap-1 w-full px-0.5 overflow-y-auto">
          {clips.map((clip) => {
            const active = selectedClipId === clip.id;
            const Icon = clip.zoneState === "fixed"
              ? LockKeyhole
              : clip.zoneState === "body" ? FilePenLine : FileMinus2;
            return (
              <button
                key={clip.id}
                type="button"
                data-testid={`studio-collapsed-seg-${clip.id}`}
                data-zone-state={clip.zoneState}
                aria-pressed={active}
                title={clip.startPage ? `${clip.title}（第 ${clip.startPage} 页）` : clip.title}
                aria-label={clip.title}
                onClick={() => onSelectClip(clip)}
                className={`p-1.5 rounded-md cursor-pointer ${
                  active ? "bg-blue-100 text-blue-700" : "text-slate-500 hover:bg-slate-200"
                }`}
              >
                <Icon size={15} strokeWidth={1.5} />
              </button>
            );
          })}
        </div>
      </div>

      <span
        data-testid="studio-collapsed-page-total"
        className="font-mono text-[9px] text-[#64748B] tabular-nums"
      >
        {totalPages > 0 ? `${totalPages}页` : ""}
      </span>
    </aside>
  );
}
