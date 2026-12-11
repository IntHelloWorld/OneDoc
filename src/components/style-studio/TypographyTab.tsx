import { useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { ColorPickerField } from "../common/ColorPickerField";
import {
  UI_INPUT_CLS,
  UI_SELECT_CLS,
  UnitNumberInput,
} from "../common/FormControls";
import {
  CHINESE_FONT_SIZES,
  COMMON_EN_FONTS,
  COMMON_ZH_FONTS,
} from "../../presets/stylePresets";
import type {
  DotxRoleMap,
  ExemplarStylePool,
  StyleProfile,
  TextStyleSpec,
} from "../../types/style";
import { ROLE_LABELS, type TypographyRole } from "./styleStudioHelpers";

export interface TypographyTabProps {
  draft: StyleProfile;
  role: TypographyRole;
  templateColors: string[];
  exemplarStylePool?: ExemplarStylePool;
  draftRoleMap?: DotxRoleMap;
  onRoleChange: (next: TypographyRole) => void;
  onUpdateSpec: (patch: Partial<TextStyleSpec>) => void;
  onQuickClaimRoleSource?: (
    claimRole: string,
    sourceStyleId: string | null
  ) => void;
}

export function toClaimRoleKey(role: TypographyRole): string {
  return role === "tableCell" ? "tableBody" : role;
}

export function resolveRoleSourceLabel(
  claimRole: string,
  pool?: ExemplarStylePool,
  draftRoleMap?: DotxRoleMap
): string {
  if (pool) {
    const slot = pool.roleSlots.find((s) => s.role === claimRole);
    if (slot?.primarySourceStyleId) {
      const card = pool.cards.find(
        (c) => c.sourceStyleId === slot.primarySourceStyleId
      );
      if (card) {
        return slot.assignedSourceStyleIds.length > 1
          ? `${card.displayName} 等${slot.assignedSourceStyleIds.length}项`
          : card.displayName;
      }
    }
  }
  const mappedId = draftRoleMap?.[claimRole as keyof DotxRoleMap];
  if (typeof mappedId === "string" && mappedId.trim()) {
    const card = pool?.cards.find(
      (c) => c.wordStyleId === mappedId || c.sourceStyleId === mappedId
    );
    return card?.displayName ?? mappedId;
  }
  return "模板预设";
}

interface RoleQuickClaimPopoverProps {
  claimRole: string;
  roleTestKey: string;
  pool?: ExemplarStylePool;
  draftRoleMap?: DotxRoleMap;
  onQuickClaim?: (claimRole: string, sourceStyleId: string | null) => void;
}

export function RoleQuickClaimTrigger({
  claimRole,
  roleTestKey,
  pool,
  draftRoleMap,
  onQuickClaim,
}: RoleQuickClaimPopoverProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const sourceLabel = resolveRoleSourceLabel(claimRole, pool, draftRoleMap);
  const hasPool = Boolean(pool && pool.cards.length > 0 && onQuickClaim);

  useEffect(() => {
    if (!menuOpen || typeof document === "undefined") return;
    const onPointerDown = (e: PointerEvent) => {
      if (containerRef.current?.contains(e.target as Node)) return;
      setMenuOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => document.removeEventListener("pointerdown", onPointerDown, true);
  }, [menuOpen]);

  return (
    <div ref={containerRef} className="relative shrink-0">
      <button
        type="button"
        data-testid={`studio-role-claim-${roleTestKey}`}
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        onClick={() => setMenuOpen((v) => !v)}
        className="inline-flex items-center gap-0.5 text-[10.5px] text-[#2563EB] hover:underline cursor-pointer whitespace-nowrap"
      >
        <span className="truncate max-w-[104px]">来源：{sourceLabel}</span>
        <span>▾</span>
      </button>

      {menuOpen ? (
        <div
          role="menu"
          data-testid={`studio-role-claim-menu-${roleTestKey}`}
          className="absolute right-0 top-full mt-1 z-30 w-48 max-h-56 overflow-y-auto rounded-lg border border-[rgba(15,23,42,0.12)] bg-white shadow-lg p-1 space-y-0.5 text-left"
        >
          {hasPool && pool ? (
            <>
              {pool.cards.map((card) => (
                <button
                  key={card.sourceStyleId}
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    onQuickClaim?.(claimRole, card.sourceStyleId);
                    setMenuOpen(false);
                  }}
                  className="w-full px-2 py-1.5 rounded text-[11px] text-[#0F172A] hover:bg-[#EFF6FF] flex items-center justify-between gap-2 cursor-pointer"
                >
                  <span className="truncate">{card.displayName}</span>
                  <span className="font-mono text-[10px] text-[#64748B] shrink-0">
                    {card.previewSpec.sizePt}pt
                  </span>
                </button>
              ))}
              <div className="my-0.5 h-px bg-[rgba(15,23,42,0.08)]" />
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  onQuickClaim?.(claimRole, null);
                  setMenuOpen(false);
                }}
                className="w-full px-2 py-1.5 rounded text-[11px] text-[#475569] hover:bg-[#F1F5F9] text-left cursor-pointer"
              >
                沿用模板预设
              </button>
            </>
          ) : (
            <div className="px-2 py-1.5 text-[10.5px] text-[#64748B]">
              挂接或导入参考范文后可就地认领范文样式
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}

export function TypographyTab({
  draft,
  role,
  templateColors,
  exemplarStylePool,
  draftRoleMap,
  onRoleChange,
  onUpdateSpec,
  onQuickClaimRoleSource,
}: TypographyTabProps) {
  const activeRoleSpec = draft.typography[role];
  const isPtLineSpacing =
    activeRoleSpec.lineSpacingRule === "exact" ||
    activeRoleSpec.lineSpacingRule === "atLeast";

  return (
    <div className="space-y-1.5">
      {ROLE_LABELS.map((r) => {
        const spec = draft.typography[r.key];
        const active = role === r.key;
        const claimRole = toClaimRoleKey(r.key);

        if (!active) {
          return (
            <div
              key={r.key}
              data-testid={`studio-role-row-${r.key}`}
              className="px-2.5 py-2 rounded-lg bg-white border border-[rgba(15,23,42,0.08)] hover:border-[rgba(15,23,42,0.18)] flex items-center justify-between gap-2 transition-colors"
            >
              <button
                type="button"
                onClick={() => onRoleChange(r.key)}
                className="flex-1 min-w-0 flex items-center justify-between gap-2 text-left cursor-pointer"
              >
                <span className="flex items-center gap-1.5 min-w-0">
                  <ChevronRight className="w-3 h-3 text-[#94A3B8] shrink-0" strokeWidth={1.5} />
                  <span
                    className="w-2.5 h-2.5 rounded-full border border-[#CBD5E1] shrink-0"
                    style={{ backgroundColor: spec.color }}
                    aria-hidden="true"
                  />
                  <span className="text-[12px] font-medium text-[#0F172A] truncate">
                    {r.label}
                  </span>
                </span>
                <span className="text-[10.5px] text-[#64748B] font-mono tabular-nums shrink-0">
                  {spec.sizePt}pt{spec.bold ? " 加粗" : ""}
                </span>
              </button>
              <RoleQuickClaimTrigger
                claimRole={claimRole}
                roleTestKey={r.key}
                pool={exemplarStylePool}
                draftRoleMap={draftRoleMap}
                onQuickClaim={onQuickClaimRoleSource}
              />
            </div>
          );
        }

        return (
          <div
            key={r.key}
            data-testid={`studio-role-row-${r.key}`}
            className="p-2.5 rounded-lg bg-white border border-[#2563EB]/45 shadow-xs space-y-2.5"
          >
            {/* Expanded Role Header */}
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => onRoleChange(r.key)}
                className="flex items-center gap-1.5 min-w-0 text-left cursor-pointer"
              >
                <ChevronDown className="w-3.5 h-3.5 text-[#2563EB] shrink-0" strokeWidth={1.5} />
                <span className="text-[12px] font-semibold text-[#0F172A] truncate">
                  {r.label}
                </span>
                <span className="text-[10px] font-mono text-[#94A3B8]">
                  {r.short}
                </span>
              </button>
              <RoleQuickClaimTrigger
                claimRole={claimRole}
                roleTestKey={r.key}
                pool={exemplarStylePool}
                draftRoleMap={draftRoleMap}
                onQuickClaim={onQuickClaimRoleSource}
              />
            </div>

            {/* Fonts + Bold/Italic */}
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-[10.5px] font-medium text-[#475569] mb-1">
                  中文字体
                </label>
                <input
                  list="zh-fonts-list"
                  value={activeRoleSpec.fontZh}
                  onChange={(e) => onUpdateSpec({ fontZh: e.target.value })}
                  className={`${UI_INPUT_CLS} py-1 text-[11.5px]`}
                />
                <datalist id="zh-fonts-list">
                  {COMMON_ZH_FONTS.map((f) => (
                    <option key={f} value={f} />
                  ))}
                </datalist>
              </div>
              <div>
                <label className="block text-[10.5px] font-medium text-[#475569] mb-1">
                  西文 / 数字字体
                </label>
                <input
                  list="en-fonts-list"
                  value={activeRoleSpec.fontEn}
                  onChange={(e) => onUpdateSpec({ fontEn: e.target.value })}
                  className={`${UI_INPUT_CLS} py-1 text-[11.5px]`}
                />
                <datalist id="en-fonts-list">
                  {COMMON_EN_FONTS.map((f) => (
                    <option key={f} value={f} />
                  ))}
                </datalist>
              </div>
            </div>

            {/* Size, Font-weight, Color, Align */}
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-[10.5px] font-medium text-[#475569] mb-1">
                  中文字号快捷选
                </label>
                <select
                  value={
                    CHINESE_FONT_SIZES.some((s) => s.pt === activeRoleSpec.sizePt)
                      ? activeRoleSpec.sizePt
                      : ""
                  }
                  onChange={(e) => {
                    if (e.target.value) {
                      onUpdateSpec({ sizePt: Number(e.target.value) });
                    }
                  }}
                  style={{ paddingRight: "2rem" }}
                  className={`${UI_SELECT_CLS} py-1 text-[11.5px] tabular-nums`}
                >
                  <option value="">自定义磅值</option>
                  {CHINESE_FONT_SIZES.map((s) => (
                    <option key={s.label} value={s.pt}>
                      {s.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[10.5px] font-medium text-[#475569] mb-1">
                  字号
                </label>
                <UnitNumberInput
                  value={activeRoleSpec.sizePt}
                  step={0.5}
                  unit="pt"
                  onChange={(v) => onUpdateSpec({ sizePt: v })}
                />
              </div>

              <div>
                <ColorPickerField
                  label="文字颜色"
                  value={activeRoleSpec.color}
                  templateColors={templateColors}
                  onChange={(c) => onUpdateSpec({ color: c })}
                />
              </div>

              <div>
                <label className="block text-[10.5px] font-medium text-[#475569] mb-1">
                  对齐与字重
                </label>
                <div className="flex items-center gap-1">
                  <select
                    value={activeRoleSpec.align}
                    onChange={(e) => onUpdateSpec({ align: e.target.value })}
                    style={{ paddingRight: "2rem" }}
                    className={`${UI_SELECT_CLS} py-1 text-[11.5px] flex-1 min-w-0`}
                  >
                    <option value="left">左对齐</option>
                    <option value="center">居中</option>
                    <option value="right">右对齐</option>
                    <option value="justify">两端对齐</option>
                  </select>
                  <button
                    type="button"
                    aria-pressed={activeRoleSpec.bold}
                    onClick={() => onUpdateSpec({ bold: !activeRoleSpec.bold })}
                    className={`px-1.5 py-1 rounded-md text-[11px] font-bold border cursor-pointer shrink-0 ${
                      activeRoleSpec.bold
                        ? "bg-[#EFF6FF] text-[#1D4ED8] border-[#BFDBFE]"
                        : "bg-white text-[#475569] border-[rgba(15,23,42,0.10)]"
                    }`}
                    title="加粗"
                  >
                    B
                  </button>
                  <button
                    type="button"
                    aria-pressed={activeRoleSpec.italic}
                    onClick={() => onUpdateSpec({ italic: !activeRoleSpec.italic })}
                    className={`px-1.5 py-1 rounded-md text-[11px] italic font-serif border cursor-pointer shrink-0 ${
                      activeRoleSpec.italic
                        ? "bg-[#EFF6FF] text-[#1D4ED8] border-[#BFDBFE]"
                        : "bg-white text-[#475569] border-[rgba(15,23,42,0.10)]"
                    }`}
                    title="斜体"
                  >
                    I
                  </button>
                </div>
              </div>
            </div>

            {/* Line Spacing, Indent & Paragraph Spacing */}
            <div className="pt-2 border-t border-[rgba(15,23,42,0.06)] grid grid-cols-2 gap-2">
              <div>
                <label className="block text-[10.5px] font-medium text-[#475569] mb-1">
                  行距模式
                </label>
                <select
                  value={activeRoleSpec.lineSpacingRule}
                  onChange={(e) => {
                    const nextRule = e.target.value;
                    const nextIsPt =
                      nextRule === "exact" || nextRule === "atLeast";
                    const nextValue = nextIsPt
                      ? isPtLineSpacing
                        ? activeRoleSpec.lineSpacingValue
                        : nextRule === "exact"
                          ? 28
                          : 20
                      : isPtLineSpacing
                        ? 1.5
                        : activeRoleSpec.lineSpacingValue;
                    onUpdateSpec({
                      lineSpacingRule: nextRule,
                      lineSpacingValue: nextValue,
                    });
                  }}
                  style={{ paddingRight: "2rem" }}
                  className={`${UI_SELECT_CLS} py-1 text-[11.5px]`}
                >
                  <option value="multiple">多倍行距</option>
                  <option value="exact">固定磅值</option>
                  <option value="atLeast">最小磅值</option>
                </select>
              </div>
              <div>
                <label className="block text-[10.5px] font-medium text-[#475569] mb-1">
                  行距值
                </label>
                <UnitNumberInput
                  value={activeRoleSpec.lineSpacingValue}
                  step={isPtLineSpacing ? 1 : 0.05}
                  unit={isPtLineSpacing ? "pt" : "倍"}
                  onChange={(v) => onUpdateSpec({ lineSpacingValue: v })}
                />
              </div>
              <div>
                <label className="block text-[10.5px] font-medium text-[#475569] mb-1">
                  段前间距
                </label>
                <UnitNumberInput
                  value={activeRoleSpec.spaceBeforePt}
                  step={1}
                  unit="pt"
                  onChange={(v) => onUpdateSpec({ spaceBeforePt: v })}
                />
              </div>
              <div>
                <label className="block text-[10.5px] font-medium text-[#475569] mb-1">
                  段后间距
                </label>
                <UnitNumberInput
                  value={activeRoleSpec.spaceAfterPt}
                  step={1}
                  unit="pt"
                  onChange={(v) => onUpdateSpec({ spaceAfterPt: v })}
                />
              </div>
              <div>
                <label className="block text-[10.5px] font-medium text-[#475569] mb-1">
                  首行缩进
                </label>
                <UnitNumberInput
                  value={activeRoleSpec.firstLineIndentChars}
                  step={0.5}
                  unit="字符"
                  onChange={(v) => onUpdateSpec({ firstLineIndentChars: v })}
                />
              </div>
              <div className="flex items-end pb-1">
                <label className="flex items-center gap-1.5 text-[11.5px] text-[#475569] cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={Boolean(activeRoleSpec.borderBottom)}
                    onChange={(e) =>
                      onUpdateSpec({ borderBottom: e.target.checked })
                    }
                    className="rounded accent-[#2563EB] cursor-pointer"
                  />
                  <span>段底分隔线</span>
                </label>
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}
