import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, GripVertical, Star } from "lucide-react";
import { CANONICAL_CLAIM_ROLES, specToCss, type CanonicalClaimRole } from "../../lib/style";
import type { ExemplarSourceStyleCard } from "../../types/style";
import {
  formatSpecMetaSummary,
  getClaimRoleLabel,
  getSourceKindLabel,
} from "./studioClaimModel";

export interface StyleClaimPoolCardProps {
  card: ExemplarSourceStyleCard;
  assignedRoles: readonly CanonicalClaimRole[];
  isPrimaryInMergedRole: boolean;
  selected: boolean;
  onToggleSelect: (sourceStyleId: string) => void;
  onDragStartCard: (sourceStyleId: string) => void;
  onDragEndCard?: () => void;
  onToggleRoleAssignment: (
    sourceStyleId: string,
    role: CanonicalClaimRole
  ) => void;
}

export function StyleClaimPoolCard({
  card,
  assignedRoles,
  isPrimaryInMergedRole,
  selected,
  onToggleSelect,
  onDragStartCard,
  onDragEndCard,
  onToggleRoleAssignment,
}: StyleClaimPoolCardProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuContainerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!menuOpen || typeof document === "undefined") return;
    const onPointerDown = (e: PointerEvent) => {
      if (menuContainerRef.current?.contains(e.target as Node)) return;
      setMenuOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => document.removeEventListener("pointerdown", onPointerDown, true);
  }, [menuOpen]);

  const baseSampleCss = specToCss(card.previewSpec);
  const clampedFontSizePt = Math.min(Math.max(card.previewSpec.sizePt, 9), 18);
  const sampleBg = card.headerBg ?? card.previewSpec.backgroundColor;

  const alsoUsedSummary =
    assignedRoles.length >= 2
      ? `也用于: ${getClaimRoleLabel(assignedRoles[1])}${assignedRoles.length > 2 ? " 等" : ""}`
      : "也用于";

  return (
    <div
      role="option"
      aria-selected={selected}
      data-testid={`claim-pool-card-${card.sourceStyleId}`}
      draggable
      onDragStart={(e) => {
        if (e.dataTransfer) {
          e.dataTransfer.setData("text/plain", card.sourceStyleId);
          e.dataTransfer.effectAllowed = "copyLink";
        }
        onDragStartCard(card.sourceStyleId);
      }}
      onDragEnd={() => onDragEndCard?.()}
      onClick={() => onToggleSelect(card.sourceStyleId)}
      className={`rounded-xl border p-3 transition-all cursor-pointer select-none space-y-2 ${
        selected
          ? "bg-[#EFF6FF]/65 border-[#2563EB] ring-1 ring-[#2563EB] shadow-xs"
          : "bg-white border-[rgba(15,23,42,0.10)] hover:border-[#93C5FD]"
      }`}
    >
      {/* Top Title + Assigned Role Badges + 也用于 Dropdown */}
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          <GripVertical
            className="w-3.5 h-3.5 text-[#94A3B8] shrink-0 cursor-grab"
            strokeWidth={1.5}
          />
          <span className="text-[12px] font-semibold text-[#0F172A] truncate">
            {card.displayName}
          </span>
          <span className="px-1.5 py-0.2 rounded bg-[#F1F5F9] text-[#475569] text-[10px] shrink-0">
            {getSourceKindLabel(card.sourceKind)}
          </span>
        </div>

        <div
          className="flex items-center gap-1 flex-wrap justify-end shrink-0"
          onClick={(e) => e.stopPropagation()}
        >
          {assignedRoles.length === 0 ? (
            <span
              data-testid={`claim-pool-unassigned-${card.sourceStyleId}`}
              className="px-1.5 py-0.5 rounded-md bg-[#FEF2F2] border border-[#FECACA] text-[#DC2626] text-[10.5px] font-medium"
            >
              未分配
            </span>
          ) : (
            <span className="px-1.5 py-0.5 rounded-md bg-[#EFF6FF] border border-[#BFDBFE] text-[#1D4ED8] text-[10.5px] font-medium">
              {getClaimRoleLabel(assignedRoles[0])}
            </span>
          )}

          {isPrimaryInMergedRole ? (
            <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md bg-[#2563EB] text-white text-[10px] font-medium">
              <Star className="w-2.5 h-2.5 fill-current" strokeWidth={1.5} />
              <span>主外观</span>
            </span>
          ) : null}

          <div ref={menuContainerRef} className="relative">
            <button
              type="button"
              data-testid={`claim-pool-also-use-${card.sourceStyleId}`}
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen((v) => !v)}
              className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md bg-[#F8FAFC] border border-[#CBD5E1] text-[#334155] hover:bg-[#EFF6FF] hover:border-[#93C5FD] text-[10.5px] cursor-pointer"
            >
              <span>{alsoUsedSummary}</span>
              <ChevronDown className="w-3 h-3" strokeWidth={1.5} />
            </button>

            {menuOpen ? (
              <div
                role="menu"
                data-testid={`claim-pool-also-use-menu-${card.sourceStyleId}`}
                className="absolute right-0 top-full mt-1 z-30 w-44 max-h-56 overflow-y-auto rounded-lg border border-[rgba(15,23,42,0.12)] bg-white shadow-lg p-1 space-y-0.5 text-left"
              >
                {CANONICAL_CLAIM_ROLES.map((role) => {
                  const checked = assignedRoles.includes(role);
                  return (
                    <button
                      key={role}
                      type="button"
                      role="menuitemcheckbox"
                      aria-checked={checked}
                      data-testid={`claim-pool-also-use-opt-${card.sourceStyleId}-${role}`}
                      onClick={() => {
                        onToggleRoleAssignment(card.sourceStyleId, role);
                        setMenuOpen(false);
                      }}
                      className={`w-full px-2 py-1 rounded text-[11px] flex items-center justify-between gap-2 cursor-pointer ${
                        checked
                          ? "bg-[#EFF6FF] text-[#1D4ED8] font-medium"
                          : "text-[#0F172A] hover:bg-[#F8FAFC]"
                      }`}
                    >
                      <span>{getClaimRoleLabel(role)}</span>
                      {checked ? (
                        <Check className="w-3 h-3 shrink-0" strokeWidth={2} />
                      ) : null}
                    </button>
                  );
                })}
              </div>
            ) : null}
          </div>
        </div>
      </div>

      {/* Live Styled Sample Preview */}
      <div
        data-testid={`claim-pool-sample-${card.sourceStyleId}`}
        className="rounded-lg bg-[#FAFBFC] border border-[rgba(15,23,42,0.06)] px-2.5 py-2 overflow-hidden"
      >
        <div
          style={{
            ...baseSampleCss,
            fontSize: `${clampedFontSizePt}pt`,
            lineHeight: "1.35",
            marginTop: 0,
            marginBottom: 0,
            textIndent: 0,
            backgroundColor: sampleBg,
            padding: sampleBg ? "3px 6px" : undefined,
            borderRadius: sampleBg ? "4px" : undefined,
          }}
          className="truncate"
        >
          {card.sampleExcerpt || card.displayName}
        </div>
      </div>

      {/* Bottom Spec & Occurrence Metadata (zero middle-dots) */}
      <div className="flex items-center justify-between text-[10.5px] text-[#64748B] tabular-nums">
        <span className="truncate">
          {formatSpecMetaSummary(card.previewSpec, card.headerBg)}
        </span>
        <span className="shrink-0">{`出现 ${card.occurrenceCount} 次`}</span>
      </div>
    </div>
  );
}
