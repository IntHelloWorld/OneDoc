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
      <div className="lg:col-span-4 rounded-xl border border-zinc-200/75 bg-[#FAFAFB] p-2 space-y-0.5">
        <div className="px-2.5 py-1.5 text-[10.5px] font-medium text-zinc-400 flex items-center justify-between">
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
                className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-left transition-all cursor-pointer border ${
                  active
                    ? "bg-white text-zinc-900 border-zinc-200/90 shadow-2xs"
                    : "text-zinc-600 hover:text-zinc-900 hover:bg-zinc-200/45 border-transparent"
                }`}
              >
                <div className="flex items-center gap-2 min-w-0">
                  <span
                    className="w-2 h-2 rounded-full shrink-0 border border-black/10"
                    style={{ backgroundColor: spec.color }}
                  />
                  <span className="text-xs font-medium truncate">
                    {r.label}
                  </span>
                </div>
                <span className="text-[10.5px] text-zinc-400 font-mono tabular-nums shrink-0">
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
        <div className="p-4 rounded-xl border border-zinc-200/75 bg-[#FAFAFB] space-y-3.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-zinc-900">
              <Type className="w-3.5 h-3.5 text-indigo-600" />
              <span>
                {activeRoleMeta?.label}
                <span className="ml-1.5 text-[11px] font-mono font-normal text-zinc-400">
                  {activeRoleMeta?.short}
                </span>
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => onUpdateSpec({ bold: !activeRoleSpec.bold })}
                className={`px-2 py-1 rounded-md text-[11px] font-bold border transition-colors cursor-pointer ${
                  activeRoleSpec.bold
                    ? "bg-zinc-900 text-white border-zinc-900"
                    : "bg-white text-zinc-600 border-zinc-200/90 hover:bg-zinc-100"
                }`}
                title="加粗"
              >
                B
              </button>
              <button
                type="button"
                onClick={() => onUpdateSpec({ italic: !activeRoleSpec.italic })}
                className={`px-2 py-1 rounded-md text-[11px] italic font-serif border transition-colors cursor-pointer ${
                  activeRoleSpec.italic
                    ? "bg-zinc-900 text-white border-zinc-900"
                    : "bg-white text-zinc-600 border-zinc-200/90 hover:bg-zinc-100"
                }`}
                title="斜体"
              >
                I
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-[11px] text-zinc-500 mb-1">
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
              <label className="block text-[11px] text-zinc-500 mb-1">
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
              <label className="block text-[11px] text-zinc-500 mb-1">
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
                className={UI_SELECT_CLS}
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
              <label className="block text-[11px] text-zinc-500 mb-1">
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
              <label className="block text-[11px] text-zinc-500 mb-1">
                对齐方式
              </label>
              <select
                value={activeRoleSpec.align}
                onChange={(e) => onUpdateSpec({ align: e.target.value })}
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
        <div className="p-4 rounded-xl border border-zinc-200/75 bg-[#FAFAFB] space-y-3.5">
          <div className="text-xs font-semibold text-zinc-900">
            段落间距与缩进
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-[11px] text-zinc-500 mb-1">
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
                className={UI_SELECT_CLS}
              >
                <option value="multiple">多倍行距</option>
                <option value="exact">固定磅值</option>
                <option value="atLeast">最小磅值</option>
              </select>
            </div>
            <div>
              <label className="block text-[11px] text-zinc-500 mb-1">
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
              <label className="block text-[11px] text-zinc-500 mb-1">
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
              <label className="block text-[11px] text-zinc-500 mb-1">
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
              <label className="block text-[11px] text-zinc-500 mb-1">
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
              <label className="flex items-center gap-2 text-xs text-zinc-700 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={Boolean(activeRoleSpec.borderBottom)}
                  onChange={(e) =>
                    onUpdateSpec({ borderBottom: e.target.checked })
                  }
                  className="rounded accent-zinc-900 cursor-pointer"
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
