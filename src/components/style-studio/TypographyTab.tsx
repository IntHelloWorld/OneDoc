import type { SourceFormatReport, SourcePropertyKey } from "../../types/sourceFormat";
import { SharedStyleNote } from "./StudioQuickStyles";
import { sourceFormatRows } from "./studioFormatComparison";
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
  StyleProfile,
  TextStyleSpec,
} from "../../types/style";
import { ROLE_LABELS, type TypographyRole } from "./styleStudioHelpers";

export interface TypographyTabProps {
  children?: React.ReactNode;
  draft: StyleProfile;
  draftRoleMap?: DotxRoleMap;
  comparison?: SourceFormatReport;
  onReturnToSource: () => void;
  onResetRole: (role: TypographyRole) => void;
  role: TypographyRole;
  templateColors: string[];
  onRoleChange: (next: TypographyRole) => void;
  onUpdateSpec: (patch: Partial<TextStyleSpec>) => void;
}

export function TypographyTab({
  children,
  draft,
  draftRoleMap,
  comparison,
  onReturnToSource,
  onResetRole,
  role,
  templateColors,
  onRoleChange,
  onUpdateSpec,
}: TypographyTabProps) {
  const activeRoleSpec = draft.typography[role];
  const isPtLineSpacing =
    activeRoleSpec.lineSpacingRule === "exact" ||
    activeRoleSpec.lineSpacingRule === "atLeast";

  const selected = ROLE_LABELS.find(r => r.key === role)!;
  const rows = comparison ? sourceFormatRows(comparison.properties, draft, role) : [];
  const hint = (key: SourcePropertyKey) => {
    const row = rows.find(r => r.property.key === key);
    if (!row) return null;
    const { source, property, different, note, raw, origin } = row;
    const label = key === "bold" || key === "italic" || key === "align" ? row.label : "";
    return (
      <p
        title={[origin, raw, property.reason, note].filter(Boolean).join("　")}
        data-testid={`studio-compare-${key}`}
        data-different={different}
        className={`mt-1 text-xs leading-4 [overflow-wrap:anywhere] ${
          different ? "text-blue-700" : note || property.status !== "known" ? "text-amber-800" : "text-slate-500"
        }`}
      >
        原文{label} {source}
        {different && <span className="sr-only">与原文不同</span>}
        {note && <span>（{note}）</span>}
      </p>
    );
  };

  return (
    <div className="space-y-3 text-xs text-slate-600">
      <div role="group" aria-label="选择要编辑的样式" className="flex flex-wrap gap-1">
        {ROLE_LABELS.map(item => (
          <div key={item.key} data-testid={`studio-role-row-${item.key}`}>
            <button
              type="button"
              aria-pressed={role === item.key}
              onClick={() => onRoleChange(item.key)}
              className={`py-1.5 px-2 rounded-md cursor-pointer ${role === item.key
                ? "bg-blue-100 text-blue-800 font-medium"
                : "bg-slate-100 text-slate-700 hover:bg-slate-200"}`}
            >
              {item.label}
            </button>
          </div>
        ))}
      </div>
      {children}
      {comparison && (
        <section
          aria-label="原文对照"
          data-testid="studio-global-comparison"
          className="space-y-1 rounded-lg bg-blue-50 p-2 leading-5 text-blue-900 [overflow-wrap:anywhere]"
        >
          <div className="flex items-start justify-between gap-2">
            <span>
              第 {comparison.sectionIndex} 节
              {comparison.childIdx === undefined ? ` ${comparison.part}` : ` 第 ${comparison.childIdx + 1} 块`}
              {` 第 ${comparison.paragraphIndex + 1} 段`}
              {comparison.runIndex !== undefined && ` 第 ${comparison.runIndex + 1} 个片段`}
            </span>
            <button
              type="button"
              data-testid="studio-return-to-source"
              onClick={onReturnToSource}
              className="shrink-0 text-blue-700 hover:underline cursor-pointer"
            >
              返回原文格式
            </button>
          </div>
          <p>在「{selected.label}」中手动调整。蓝色标出与原文不同的值。</p>
        </section>
      )}
      <div key={role} className="space-y-2.5">
        <div className="flex items-center justify-between">
          <h4 className="text-sm font-semibold text-slate-900">{selected.label}</h4>
          <button
            type="button"
            data-testid="studio-reset-current-role"
            onClick={() => onResetRole(role)}
            className="text-blue-600 hover:underline cursor-pointer"
          >
            恢复当前样式默认值
          </button>
        </div>
        <SharedStyleNote role={role} bindings={draftRoleMap} />

        {/* Fonts + Bold/Italic */}
        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className="block text-xs font-medium text-[#475569] mb-1">
              中文字体
            </label>
            <input
              aria-label="中文字体"
              list="zh-fonts-list"
              value={activeRoleSpec.fontZh}
              onChange={(e) => onUpdateSpec({ fontZh: e.target.value })}
              className={`${UI_INPUT_CLS} py-1 text-xs`}
            />
            <datalist id="zh-fonts-list">
              {COMMON_ZH_FONTS.map((f) => (
                <option key={f} value={f} />
              ))}
            </datalist>
            {hint("fontZh")}
          </div>
          <div>
            <label className="block text-xs font-medium text-[#475569] mb-1">
              西文 / 数字字体
            </label>
            <input
              aria-label="西文或数字字体"
              list="en-fonts-list"
              value={activeRoleSpec.fontEn}
              onChange={(e) => onUpdateSpec({ fontEn: e.target.value })}
              className={`${UI_INPUT_CLS} py-1 text-xs`}
            />
            <datalist id="en-fonts-list">
              {COMMON_EN_FONTS.map((f) => (
                <option key={f} value={f} />
              ))}
            </datalist>
            {hint("fontEn")}
          </div>
        </div>

        {/* Size, Font-weight, Color, Align */}
        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className="block text-xs font-medium text-[#475569] mb-1">
              中文字号快捷选
            </label>
            <select
              aria-label="中文字号快捷选"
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
              className={`${UI_SELECT_CLS} py-1 text-xs tabular-nums`}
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
            <label className="block text-xs font-medium text-[#475569] mb-1">
              字号
            </label>
            <UnitNumberInput
              ariaLabel="字号"
              value={activeRoleSpec.sizePt}
              step={0.5}
              unit="pt"
              onChange={(v) => onUpdateSpec({ sizePt: v })}
            />
            {hint("sizePt")}
          </div>

          <div>
            <ColorPickerField
              label="文字颜色"
              value={activeRoleSpec.color}
              templateColors={templateColors}
              onChange={(c) => onUpdateSpec({ color: c })}
            />
            {hint("color")}
          </div>

          <div>
            <label className="block text-xs font-medium text-[#475569] mb-1">
              对齐与字重
            </label>
            <div className="flex flex-wrap items-center gap-1">
              <select
                aria-label="对齐方式"
                value={activeRoleSpec.align}
                onChange={(e) => onUpdateSpec({ align: e.target.value })}
                style={{ paddingRight: "2rem" }}
                className={`${UI_SELECT_CLS} py-1 text-xs basis-full min-w-0`}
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
                className={`flex-1 px-1.5 py-1 rounded-md text-[11px] font-bold border cursor-pointer shrink-0 ${
                  activeRoleSpec.bold
                    ? "bg-[#EFF6FF] text-[#1D4ED8] border-[#BFDBFE]"
                    : "bg-white text-[#475569] border-[rgba(15,23,42,0.10)]"
                }`}
                aria-label="加粗"
                title="加粗"
              >
                B
              </button>
              <button
                type="button"
                aria-pressed={activeRoleSpec.italic}
                onClick={() => onUpdateSpec({ italic: !activeRoleSpec.italic })}
                className={`flex-1 px-1.5 py-1 rounded-md text-[11px] italic font-serif border cursor-pointer shrink-0 ${
                  activeRoleSpec.italic
                    ? "bg-[#EFF6FF] text-[#1D4ED8] border-[#BFDBFE]"
                    : "bg-white text-[#475569] border-[rgba(15,23,42,0.10)]"
                }`}
                aria-label="斜体"
                title="斜体"
              >
                I
              </button>
            </div>
            {hint("align")}
            {hint("bold")}
            {hint("italic")}
          </div>
        </div>

        {/* Line Spacing, Indent & Paragraph Spacing */}
        <div className="pt-2 border-t border-[rgba(15,23,42,0.06)] grid grid-cols-2 gap-2">
          <div>
            <label className="block text-xs font-medium text-[#475569] mb-1">
              行距模式
            </label>
            <select
              aria-label="行距模式"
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
              className={`${UI_SELECT_CLS} py-1 text-xs`}
            >
              <option value="multiple">多倍行距</option>
              <option value="exact">固定磅值</option>
              <option value="atLeast">最小磅值</option>
            </select>
            {hint("lineSpacingRule")}
          </div>
          <div>
            <label className="block text-xs font-medium text-[#475569] mb-1">
              行距值
            </label>
            <UnitNumberInput
              ariaLabel="行距值"
              value={activeRoleSpec.lineSpacingValue}
              step={isPtLineSpacing ? 1 : 0.05}
              unit={isPtLineSpacing ? "pt" : "倍"}
              onChange={(v) => onUpdateSpec({ lineSpacingValue: v })}
            />
            {hint("lineSpacingValue")}
          </div>
          <div>
            <label className="block text-xs font-medium text-[#475569] mb-1">
              段前间距
            </label>
            <UnitNumberInput
              ariaLabel="段前间距"
              value={activeRoleSpec.spaceBeforePt}
              step={1}
              unit="pt"
              onChange={(v) => onUpdateSpec({ spaceBeforePt: v })}
            />
            {hint("spaceBeforePt")}
          </div>
          <div>
            <label className="block text-xs font-medium text-[#475569] mb-1">
              段后间距
            </label>
            <UnitNumberInput
              ariaLabel="段后间距"
              value={activeRoleSpec.spaceAfterPt}
              step={1}
              unit="pt"
              onChange={(v) => onUpdateSpec({ spaceAfterPt: v })}
            />
            {hint("spaceAfterPt")}
          </div>
          <div>
            <label className="block text-xs font-medium text-[#475569] mb-1">
              首行缩进
            </label>
            <UnitNumberInput
              ariaLabel="首行缩进"
              value={activeRoleSpec.firstLineIndentChars}
              step={0.5}
              unit="字符"
              onChange={(v) => onUpdateSpec({ firstLineIndentChars: v })}
            />
            {hint("firstLineIndentChars")}
          </div>
          <div className="flex items-end pb-1">
            <label className="flex items-center gap-1.5 text-xs text-[#475569] cursor-pointer select-none">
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
  );
}
