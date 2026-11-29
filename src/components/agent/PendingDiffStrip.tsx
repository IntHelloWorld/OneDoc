import { useMemo } from "react";
import { Check, GitCompare } from "lucide-react";
import type { PendingDiff } from "../../types/document";

export interface PendingDiffStripProps {
  pendingDiff: PendingDiff;
  onRejectAll: () => void;
  onAcceptAll: () => void;
}

export function PendingDiffStrip({
  pendingDiff,
  onRejectAll,
  onAcceptAll,
}: PendingDiffStripProps) {
  const diffStats = useMemo(() => {
    let added = 0;
    let modified = 0;
    let deleted = 0;
    let renumbered = 0;
    for (const e of pendingDiff.entries) {
      if (e.kind === "added") added++;
      else if (e.kind === "modified") modified++;
      else if (e.kind === "deleted") deleted++;
      else if (e.kind === "numbering_batch") {
        renumbered += e.numberingFolded?.count ?? 1;
      }
    }
    return {
      added,
      modified,
      deleted,
      renumbered,
      total: added + modified + deleted + renumbered,
    };
  }, [pendingDiff]);

  return (
    <div className="px-3 pb-2 shrink-0">
      <div className="px-3 py-2 rounded-xl bg-emerald-50/75 border border-emerald-200/75 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <GitCompare className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
          <div className="min-w-0">
            <div className="text-[11.5px] font-medium text-zinc-900 truncate">
              {pendingDiff.summary || "待审核文档变更"}
            </div>
            <div className="text-[10.5px] text-zinc-500 tabular-nums flex items-center gap-1.5">
              {diffStats.added > 0 && (
                <span className="text-emerald-700">+{diffStats.added} 新增</span>
              )}
              {diffStats.modified > 0 && (
                <span className="text-amber-700">
                  ~{diffStats.modified} 修改
                </span>
              )}
              {diffStats.deleted > 0 && (
                <span className="text-rose-700">-{diffStats.deleted} 删除</span>
              )}
              {diffStats.renumbered > 0 && (
                <span className="text-indigo-700">
                  #{diffStats.renumbered} 编号重排
                </span>
              )}
            </div>
          </div>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={onRejectAll}
            className="px-2 py-1 rounded-lg text-[11px] font-medium text-zinc-600 hover:text-rose-700 hover:bg-white/80 transition-colors cursor-pointer"
          >
            撤销
          </button>
          <button
            type="button"
            onClick={onAcceptAll}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium bg-emerald-600 hover:bg-emerald-700 text-white transition-colors cursor-pointer"
          >
            <Check className="w-3 h-3" />
            <span>接受</span>
          </button>
        </div>
      </div>
    </div>
  );
}
