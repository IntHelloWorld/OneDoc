import { Type } from "lucide-react";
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
import type { StyleProfile, TextStyleSpec } from "../../types/style";
import { ROLE_LABELS, type TypographyRole } from "./styleStudioHelpers";

export interface TypographyTabProps {
  draft: StyleProfile;
  role: TypographyRole;
  templateColors: string[];
  onRoleChange: (next: TypographyRole) => void;
  onUpdateSpec: (patch: Partial<TextStyleSpec>) => void;
}

export function TypographyTab({
  draft,
  role,
  templateColors,
  onRoleChange,
  onUpdateSpec,
}: TypographyTabProps) {
  const activeRoleSpec = draft.typography[role];
  const activeRoleMeta = ROLE_LABELS.find((x) => x.key === role);
  const isPtLineSpacing =
    activeRoleSpec.lineSpacingRule === "exact" ||
    activeRoleSpec.lineSpacingRule === "atLeast";

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
      {/* Semantic Role Selector List */}
      <div className="lg:col-span-4 rounded-xl border border-[rgba(15,23,42,0.06)] bg-[#FAFBFC] p-2 space-y-0.5">
        <div className="px-2.5 py-1.5 text-[11px] font-medium text-[#94A3B8] flex items-center justify-between">
          <span>语义角色</span>
          <span className="tabular-nums">{ROLE_LABELS.length}</span>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-1 gap-0.5">
          {ROLE_LABELS.map((r) => {
            const spec = draft.typography[r.key];
            const active = role === r.key;
            return (
              <button
                key={r.key}
                type="button"
                onClick={() => onRoleChange(r.key)}
                className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-left transition-colors duration-150 cursor-pointer ${
                  active
                    ? "bg-white text-[#0F172A] font-semibold shadow-[0_1px_2px_rgba(15,23,42,0.06)]"
                    : "text-[#475569] hover:text-[#0F172A] hover:bg-[#EEF1F5]/75 font-medium"
                }`}
              >
                <div className="flex items-center gap-2 min-w-0">
                  <span
                    className="w-3.5 h-3.5 rounded-full p-[1.5px] bg-white border border-[#CBD5E1] shrink-0 flex items-center justify-center"
                    aria-hidden="true"
                  >
                    <span
                      className="block w-full h-full rounded-full"
                      style={{ backgroundColor: spec.color }}
                    />
                  </span>
                  <span className="text-xs truncate">{r.label}</span>
                </div>
                <span className="text-[11px] text-[#64748B] font-mono tabular-nums shrink-0 font-normal">
                  {spec.sizePt}pt
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Role Spec Cards */}
      <div className="lg:col-span-8 space-y-4">
        {/* Font & Size Card */}
        <div className="p-4 rounded-xl border border-[rgba(15,23,42,0.06)] bg-[#FAFBFC] space-y-3.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-[#0F172A]">
              <Type className="w-3.5 h-3.5 text-[#2563EB]" strokeWidth={1.5} />
              <span>
                {activeRoleMeta?.label}
                <span className="ml-1.5 text-[11px] font-mono font-normal text-[#94A3B8]">
                  {activeRoleMeta?.short}
                </span>
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                aria-pressed={activeRoleSpec.bold}
                onClick={() => onUpdateSpec({ bold: !activeRoleSpec.bold })}
                className={`px-2 py-1 rounded-lg text-[11px] font-bold border transition-colors duration-150 cursor-pointer ${
                  activeRoleSpec.bold
                    ? "bg-[#EFF6FF] text-[#1D4ED8] border-[#BFDBFE]"
                    : "bg-white text-[#475569] border-[rgba(15,23,42,0.10)] hover:bg-[#EEF1F5] hover:text-[#0F172A]"
                }`}
                title="加粗"
              >
                B
              </button>
              <button
                type="button"
                aria-pressed={activeRoleSpec.italic}
                onClick={() => onUpdateSpec({ italic: !activeRoleSpec.italic })}
                className={`px-2 py-1 rounded-lg text-[11px] italic font-serif border transition-colors duration-150 cursor-pointer ${
                  activeRoleSpec.italic
                    ? "bg-[#EFF6FF] text-[#1D4ED8] border-[#BFDBFE]"
                    : "bg-white text-[#475569] border-[rgba(15,23,42,0.10)] hover:bg-[#EEF1F5] hover:text-[#0F172A]"
                }`}
                title="斜体"
              >
                I
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-[11px] font-medium text-[#475569] mb-1">
                中文字体 (w:eastAsia)
              </label>
              <input
                list="zh-fonts-list"
                value={activeRoleSpec.fontZh}
                onChange={(e) => onUpdateSpec({ fontZh: e.target.value })}
                className={UI_INPUT_CLS}
              />
              <datalist id="zh-fonts-list">
                {COMMON_ZH_FONTS.map((f) => (
                  <option key={f} value={f} />
                ))}
              </datalist>
            </div>
            <div>
              <label className="block text-[11px] font-medium text-[#475569] mb-1">
                西文 / 数字字体 (w:ascii)
              </label>
              <input
                list="en-fonts-list"
                value={activeRoleSpec.fontEn}
                onChange={(e) => onUpdateSpec({ fontEn: e.target.value })}
                className={UI_INPUT_CLS}
              />
              <datalist id="en-fonts-list">
                {COMMON_EN_FONTS.map((f) => (
                  <option key={f} value={f} />
                ))}
              </datalist>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div>
              <label className="block text-[11px] font-medium text-[#475569] mb-1">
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
                className={`${UI_SELECT_CLS} tabular-nums`}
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
              <label className="block text-[11px] font-medium text-[#475569] mb-1">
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
              <label className="block text-[11px] font-medium text-[#475569] mb-1">
                对齐方式
              </label>
              <select
                value={activeRoleSpec.align}
                onChange={(e) => onUpdateSpec({ align: e.target.value })}
                style={{ paddingRight: "2rem" }}
                className={UI_SELECT_CLS}
              >
                <option value="left">左对齐</option>
                <option value="center">居中</option>
                <option value="right">右对齐</option>
                <option value="justify">两端对齐</option>
              </select>
            </div>
          </div>
        </div>

        {/* Paragraph & Spacing Card */}
        <div className="p-4 rounded-xl border border-[rgba(15,23,42,0.06)] bg-[#FAFBFC] space-y-3.5">
          <div className="text-xs font-semibold text-[#0F172A]">
            段落间距与缩进
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-[11px] font-medium text-[#475569] mb-1">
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
                className={UI_SELECT_CLS}
              >
                <option value="multiple">多倍行距</option>
                <option value="exact">固定磅值</option>
                <option value="atLeast">最小磅值</option>
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-medium text-[#475569] mb-1">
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
              <label className="block text-[11px] font-medium text-[#475569] mb-1">
                首行缩进
              </label>
              <UnitNumberInput
                value={activeRoleSpec.firstLineIndentChars}
                step={0.5}
                unit="字符"
                onChange={(v) => onUpdateSpec({ firstLineIndentChars: v })}
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-[#475569] mb-1">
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
              <label className="block text-[11px] font-medium text-[#475569] mb-1">
                段后间距
              </label>
              <UnitNumberInput
                value={activeRoleSpec.spaceAfterPt}
                step={1}
                unit="pt"
                onChange={(v) => onUpdateSpec({ spaceAfterPt: v })}
              />
            </div>
            <div className="flex items-end pb-1">
              <label className="flex items-center gap-2 text-xs text-[#475569] cursor-pointer select-none">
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
      </div>
    </div>
  );
}
