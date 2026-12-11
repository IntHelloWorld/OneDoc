import { useState } from "react";
import { Link2, Plus, Star, X } from "lucide-react";
import type { CanonicalClaimRole } from "../../lib/style";
import type {
  ExemplarSourceStyleCard,
  RoleStyleClaimAssignment,
  StyleClaimApplyMode,
  StyleProfile,
} from "../../types/style";
import {
  formatRolePresetFallbackSummary,
  formatSpecMetaSummary,
  getClaimRoleDefaultSample,
  getClaimRoleLabel,
} from "./studioClaimModel";

export interface StyleClaimRoleSlotProps {
  role: CanonicalClaimRole;
  assignment: RoleStyleClaimAssignment;
  cardMap: ReadonlyMap<string, ExemplarSourceStyleCard>;
  isOneToManyDerived: boolean;
  hasManualOverride: boolean;
  mode: StyleClaimApplyMode;
  currentDraft: StyleProfile;
  selectedSourceCard: ExemplarSourceStyleCard | null;
  draggingSourceId: string | null;
  onDropSource: (role: CanonicalClaimRole, sourceStyleId: string) => void;
  onClickClaimSelected: (role: CanonicalClaimRole) => void;
  onSetPrimarySource: (role: CanonicalClaimRole, sourceStyleId: string) => void;
  onUnlinkSource: (role: CanonicalClaimRole, sourceStyleId: string) => void;
}

export function StyleClaimRoleSlot({
  role,
  assignment,
  cardMap,
  isOneToManyDerived,
  hasManualOverride,
  mode,
  currentDraft,
  selectedSourceCard,
  draggingSourceId,
  onDropSource,
  onClickClaimSelected,
  onSetPrimarySource,
  onUnlinkSource,
}: StyleClaimRoleSlotProps) {
  const [dragOver, setDragOver] = useState(false);

  const roleLabel = getClaimRoleLabel(role);
  const assignedIds = assignment.sourceStyleIds;
  const isEmpty = assignedIds.length === 0;
  const isMerged = assignedIds.length >= 2;
  const showManualPreserveBadge = mode === "preserveManual" && hasManualOverride;
  const canClaimSelected =
    selectedSourceCard !== null &&
    !assignedIds.includes(selectedSourceCard.sourceStyleId);

  const primaryCard = assignment.primarySourceStyleId
    ? cardMap.get(assignment.primarySourceStyleId)
    : undefined;
  const sampleHint =
    primaryCard?.sampleExcerpt || getClaimRoleDefaultSample(role);

  return (
    <div
      data-testid={`claim-role-slot-${role}`}
      onDragOver={(e) => {
        e.preventDefault();
        if (e.dataTransfer) {
          e.dataTransfer.dropEffect = "copy";
        }
        if (!dragOver) setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        const transferred = e.dataTransfer?.getData("text/plain")?.trim();
        const sid =
          transferred || draggingSourceId || selectedSourceCard?.sourceStyleId;
        if (sid) {
          onDropSource(role, sid);
        }
      }}
      className={`rounded-xl border p-3 transition-colors space-y-2 ${
        dragOver
          ? "border-[#2563EB] bg-[#EFF6FF] ring-1 ring-[#2563EB]"
          : isEmpty && canClaimSelected
            ? "border-dashed border-[#2563EB] bg-[#EFF6FF]/35"
            : "border-[rgba(15,23,42,0.10)] bg-white"
      }`}
    >
      {/* Slot Header */}
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-1.5 flex-wrap min-w-0">
          <span className="text-[12.5px] font-semibold text-[#0F172A]">
            {roleLabel}
          </span>

          {showManualPreserveBadge ? (
            <span
              data-testid={`claim-role-manual-badge-${role}`}
              className="px-2 py-0.5 rounded-full bg-[#E0F2FE] border border-[#BAE6FD] text-[#0369A1] text-[10.5px] font-medium"
            >
              已手调（将保留）
            </span>
          ) : null}

          {isMerged ? (
            <span
              data-testid={`claim-role-merged-badge-${role}`}
              className="px-2 py-0.5 rounded-full bg-[#F1F5F9] border border-[#E2E8F0] text-[#334155] text-[10.5px] font-medium tabular-nums"
            >
              {`合并 ${assignedIds.length} 项`}
            </span>
          ) : null}

          {isOneToManyDerived ? (
            <span
              data-testid={`claim-role-derived-badge-${role}`}
              className="px-2 py-0.5 rounded-full bg-[#ECFDF5] border border-[#A7F3D0] text-[#047857] text-[10.5px] font-medium"
            >
              复用外观（独立派生）
            </span>
          ) : null}
        </div>

        {canClaimSelected && selectedSourceCard ? (
          isEmpty ? (
            <button
              type="button"
              data-testid={`claim-role-action-${role}`}
              onClick={() => onClickClaimSelected(role)}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#2563EB] text-white hover:bg-[#1D4ED8] text-[11px] font-medium cursor-pointer shrink-0"
            >
              <Link2 className="w-3 h-3" strokeWidth={1.5} />
              <span>{`认领「${selectedSourceCard.displayName}」`}</span>
            </button>
          ) : (
            <button
              type="button"
              data-testid={`claim-role-merge-${role}`}
              onClick={() => onClickClaimSelected(role)}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-[#EFF6FF] border border-[#BFDBFE] text-[#1D4ED8] hover:bg-[#DBEAFE] text-[10.5px] font-medium cursor-pointer shrink-0"
            >
              <Plus className="w-3 h-3" strokeWidth={1.5} />
              <span>{`合并「${selectedSourceCard.displayName}」`}</span>
            </button>
          )
        ) : (
          <span className="text-[11px] text-[#64748B] truncate max-w-[180px]">
            {sampleHint}
          </span>
        )}
      </div>

      {/* Slot Assignments Body */}
      {isEmpty ? (
        <div
          data-testid={`claim-role-fallback-${role}`}
          className="px-2.5 py-1.5 rounded-lg bg-[#F8FAFC] border border-[rgba(15,23,42,0.06)] flex items-center justify-between gap-2 text-[11px] text-[#64748B]"
        >
          <span>沿用模板预设</span>
          <span className="font-mono text-[10.5px] tabular-nums">
            {formatRolePresetFallbackSummary(role, currentDraft)}
          </span>
        </div>
      ) : assignedIds.length === 1 ? (
        (() => {
          const sid = assignedIds[0];
          const card = cardMap.get(sid);
          return (
            <div className="px-2.5 py-1.5 rounded-lg bg-[#F8FAFC] border border-[rgba(15,23,42,0.08)] flex items-center justify-between gap-2 text-[11px]">
              <div className="flex items-center gap-2 min-w-0">
                <span className="font-medium text-[#0F172A] truncate">
                  {card?.displayName ?? sid}
                </span>
                {card ? (
                  <span className="text-[#64748B] text-[10.5px] tabular-nums shrink-0">
                    {formatSpecMetaSummary(card.previewSpec, card.headerBg)}
                  </span>
                ) : null}
                {isOneToManyDerived ? (
                  <span
                    data-testid={`claim-role-independent-${role}`}
                    className="text-[10.5px] text-[#047857] shrink-0"
                  >
                    修改互不影响
                  </span>
                ) : null}
              </div>
              <button
                type="button"
                data-testid={`claim-role-unlink-${role}-${sid}`}
                aria-label={`取消 ${roleLabel} 认领 ${card?.displayName ?? sid}`}
                onClick={() => onUnlinkSource(role, sid)}
                className="p-0.5 rounded text-[#64748B] hover:text-[#DC2626] hover:bg-[#FEF2F2] cursor-pointer shrink-0"
              >
                <X className="w-3.5 h-3.5" strokeWidth={1.5} />
              </button>
            </div>
          );
        })()
      ) : (
        <div className="space-y-1.5">
          {assignedIds.map((sid) => {
            const card = cardMap.get(sid);
            const isPrimary = assignment.primarySourceStyleId === sid;
            return (
              <div
                key={sid}
                data-testid={`claim-role-merged-item-${role}-${sid}`}
                className={`px-2.5 py-1.5 rounded-lg border flex items-center justify-between gap-2 text-[11px] ${
                  isPrimary
                    ? "bg-[#EFF6FF]/60 border-[#93C5FD]"
                    : "bg-[#F8FAFC] border-[rgba(15,23,42,0.08)]"
                }`}
              >
                <div className="flex items-center gap-2 min-w-0">
                  <span className="font-medium text-[#0F172A] truncate">
                    {card?.displayName ?? sid}
                  </span>
                  {card ? (
                    <span className="text-[#64748B] text-[10.5px] tabular-nums shrink-0">
                      {formatSpecMetaSummary(card.previewSpec, card.headerBg)}
                    </span>
                  ) : null}
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  {isPrimary ? (
                    <span
                      data-testid={`claim-role-primary-badge-${role}-${sid}`}
                      className="inline-flex items-center gap-0.5 px-2 py-0.5 rounded bg-[#2563EB] text-white text-[10.5px] font-medium"
                    >
                      <Star
                        className="w-2.5 h-2.5 fill-current"
                        strokeWidth={1.5}
                      />
                      <span>主外观</span>
                    </span>
                  ) : (
                    <button
                      type="button"
                      data-testid={`claim-role-set-primary-${role}-${sid}`}
                      onClick={() => onSetPrimarySource(role, sid)}
                      className="px-2 py-0.5 rounded bg-white border border-[#CBD5E1] text-[#334155] hover:border-[#2563EB] hover:text-[#1D4ED8] text-[10.5px] font-medium cursor-pointer"
                    >
                      设为主外观
                    </button>
                  )}
                  <button
                    type="button"
                    data-testid={`claim-role-unlink-${role}-${sid}`}
                    aria-label={`取消 ${roleLabel} 认领 ${card?.displayName ?? sid}`}
                    onClick={() => onUnlinkSource(role, sid)}
                    className="p-0.5 rounded text-[#64748B] hover:text-[#DC2626] hover:bg-[#FEF2F2] cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" strokeWidth={1.5} />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
