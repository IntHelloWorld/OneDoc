import { AlertTriangle, Layers, RotateCcw, X } from "lucide-react";
import type {
  ClaimSummaryStats,
  DoubleNumberingResolutionStatus,
} from "./studioClaimModel";

export interface StudioStyleClaimBannerProps {
  visible: boolean;
  stats: ClaimSummaryStats;
  doubleNumberingStatus: DoubleNumberingResolutionStatus;
  canUndo: boolean;
  onOpenBatchClaim: () => void;
  onUndoBatchClaim: () => void;
  onDismiss: () => void;
}

export function StudioStyleClaimBanner({
  visible,
  stats,
  doubleNumberingStatus,
  canUndo,
  onOpenBatchClaim,
  onUndoBatchClaim,
  onDismiss,
}: StudioStyleClaimBannerProps) {
  if (!visible) return null;

  const hasConfirmNeededDn = doubleNumberingStatus === "confirm_needed";
  const hasSuspectedDn = doubleNumberingStatus === "suspected";

  return (
    <div
      data-testid="studio-style-claim-banner"
      role="region"
      aria-label="范文样式认领摘要"
      className="px-4 py-1.5 bg-[#EFF6FF] border-b border-[#BFDBFE] text-[11.5px] text-[#0F172A] flex items-center justify-between gap-3 shrink-0 flex-wrap"
    >
      <div className="flex items-center gap-2.5 min-w-0 flex-wrap">
        <span className="inline-flex items-center gap-1.5 font-medium text-[#1D4ED8] shrink-0">
          <Layers className="w-3.5 h-3.5" strokeWidth={1.5} />
          <span>范文样式已作用于草稿</span>
        </span>

        <span
          data-testid="studio-claim-banner-stats"
          className="text-[#334155] tabular-nums"
        >
          {`已匹配 ${stats.matchedRoleCount} 项 | 未分配 ${stats.unassignedCardCount} 项 | 保留手调 ${stats.preservedManualCount} 项`}
        </span>

        {hasConfirmNeededDn ? (
          <span
            data-testid="studio-claim-banner-dn-badge"
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#FEF2F2] border border-[#FECACA] text-[#B91C1C] text-[11px] font-medium shrink-0"
          >
            <AlertTriangle className="w-3 h-3 shrink-0" strokeWidth={1.5} />
            <span>确认双编号冲突</span>
          </span>
        ) : hasSuspectedDn ? (
          <span
            data-testid="studio-claim-banner-dn-suspected"
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#FFFBEB] border border-[#FDE68A] text-[#B45309] text-[11px] font-medium shrink-0"
          >
            <AlertTriangle className="w-3 h-3 shrink-0" strokeWidth={1.5} />
            <span>疑似原生标题编号</span>
          </span>
        ) : null}
      </div>

      <div className="flex items-center gap-2 shrink-0">
        {canUndo ? (
          <button
            type="button"
            data-testid="studio-claim-banner-undo-btn"
            onClick={onUndoBatchClaim}
            className="inline-flex items-center gap-1 h-6 px-2 rounded-md bg-white border border-[#CBD5E1] text-[#334155] hover:bg-[#F8FAFC] text-[11px] font-medium cursor-pointer"
          >
            <RotateCcw className="w-3 h-3" strokeWidth={1.5} />
            <span>撤销本次套用</span>
          </button>
        ) : null}

        <button
          type="button"
          data-testid="studio-claim-banner-open-btn"
          onClick={onOpenBatchClaim}
          className="inline-flex items-center gap-1 h-6 px-2.5 rounded-md bg-[#2563EB] text-white hover:bg-[#1D4ED8] text-[11px] font-medium cursor-pointer"
        >
          <span>打开批量认领</span>
        </button>

        <button
          type="button"
          data-testid="studio-claim-banner-dismiss-btn"
          aria-label="关闭样式认领摘要条"
          onClick={onDismiss}
          className="p-0.5 rounded text-[#64748B] hover:text-[#0F172A] hover:bg-[#DBEAFE] cursor-pointer"
        >
          <X className="w-3.5 h-3.5" strokeWidth={1.5} />
        </button>
      </div>
    </div>
  );
}
