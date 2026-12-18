import { RefreshCw } from "lucide-react";
import { CHINESE_FONT_SIZES, COMMON_ZH_FONTS } from "../../presets/stylePresets";
import type { DotxRoleMap, StyleProfile, TextStyleSpec } from "../../types/style";
import { UI_INPUT_CLS, UI_SELECT_CLS } from "../common/FormControls";
import { ROLE_LABELS, type TypographyRole } from "./styleStudioHelpers";

export function SharedStyleNote({ role, bindings }: { role: TypographyRole; bindings?: DotxRoleMap }) {
  // Only paragraph roles participate in the Word style conflict check.
  if (!bindings || role === "tableCell" || role === "tableHeader") return null;
  const nativeId = bindings[role]?.trim();
  if (!nativeId) return null;
  const peers = ROLE_LABELS.filter(({ key }) =>
    key !== "tableCell" && key !== "tableHeader" && key !== role && bindings[key]?.trim() === nativeId
  );
  if (!peers.length) return null;
  return (
    <p className="text-xs leading-5 text-amber-800 [overflow-wrap:anywhere]">
      与{peers.map(p => p.label).join("、")}共用 Word 样式「{nativeId}」。排版不同时，保存模板需拆分样式。
    </p>
  );
}

interface Props {
  draft: StyleProfile;
  draftRoleMap?: DotxRoleMap;
  onReplaceRole: (role: TypographyRole, spec: TextStyleSpec) => void;
  onResetRole: (role: TypographyRole) => void;
  onRefreshPreview?: () => void;
  previewBlocked: boolean;
  styleOnly: boolean;
  unassigned: boolean;
  currentDocument: boolean;
}

const primary = [
  { key: "h1", title: "一级标题" },
  { key: "body", title: "正文" },
] as const;

function PrimaryStyle({ role, title, spec, bindings, onReset, onChange }: {
  role: "h1" | "body";
  title: string;
  spec: TextStyleSpec;
  bindings?: DotxRoleMap;
  onReset: () => void;
  onChange: (patch: Partial<TextStyleSpec>) => void;
}) {
  const multiple = spec.lineSpacingRule === "multiple";
  const spacing = multiple ? "多倍行距" : spec.lineSpacingRule === "exact" ? "固定行距" : "最小行距";
  const prefix = `studio-quick-${role}-`;
  return (
    <section aria-label={title} className="space-y-3 py-4">
      <div className="flex items-center justify-between">
        <h3 id={prefix + "label"} className="text-sm font-semibold text-slate-900">{title}</h3>
        <button
          type="button"
          aria-describedby={prefix + "label"}
          title={`恢复${title}的全部默认设置`}
          data-testid={`studio-role-reset-${role}`}
          onClick={onReset}
          className="text-xs text-blue-600 hover:underline cursor-pointer"
        >
          恢复默认
        </button>
      </div>
      <SharedStyleNote role={role} bindings={bindings} />
      <div className="grid grid-cols-2 gap-x-3 gap-y-2.5">
        <div>
          <label htmlFor={prefix + "font"}><span className="sr-only">{title}</span>中文字体</label>
          <input
            id={prefix + "font"}
            aria-label={title + "中文字体"}
            data-testid={prefix + "font"}
            list="studio-quick-fonts"
            value={spec.fontZh}
            onChange={e => onChange({ fontZh: e.target.value })}
            className={`${UI_INPUT_CLS} h-9 mt-1`}
          />
        </div>
        <div>
          <label htmlFor={prefix + "size"}><span className="sr-only">{title}</span>字号</label>
          <select
            id={prefix + "size"}
            aria-label={title + "字号"}
            data-testid={prefix + "size"}
            value={spec.sizePt}
            onChange={e => onChange({ sizePt: Number(e.target.value) })}
            style={{ paddingRight: "2rem" }}
            className={`${UI_SELECT_CLS} h-9 mt-1 tabular-nums`}
          >
            {!CHINESE_FONT_SIZES.some(size => size.pt === spec.sizePt) &&
              <option value={spec.sizePt}>{spec.sizePt} 磅</option>}
            {CHINESE_FONT_SIZES.map(size => <option key={size.pt} value={size.pt}>{size.label}</option>)}
          </select>
        </div>
        <div className="col-span-2 grid grid-cols-[1fr_2fr] gap-2">
          <label className="flex items-center gap-1.5 cursor-pointer">
            <input
              type="checkbox"
              data-testid={prefix + "bold"}
              aria-label={title + "加粗"}
              checked={spec.bold}
              onChange={event => onChange({ bold: event.target.checked })}
              className="size-3.5 accent-blue-600 cursor-pointer"
            />
            加粗
          </label>
          <div className="flex items-center gap-1.5">
            <label htmlFor={prefix + "spacing"} className="shrink-0">{spacing}</label>
            <div className="flex items-center min-w-0 h-8 rounded-lg border border-slate-200 focus-within:border-blue-600 text-slate-900">
              <input
                type="number"
                id={prefix + "spacing"}
                data-testid={prefix + "spacing"}
                aria-label={title + spacing}
                step={multiple ? 0.05 : 0.5}
                value={spec.lineSpacingValue}
                onChange={event => onChange({ lineSpacingValue: Number(event.target.value) })}
                className="min-w-0 w-full pl-1.5 outline-none tabular-nums"
              />
              <span className="pr-1.5 text-slate-500">{multiple ? "倍" : "磅"}</span>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

export function StudioQuickStyles({
  draft, draftRoleMap, onReplaceRole, onResetRole, onRefreshPreview,
  previewBlocked, styleOnly, unassigned, currentDocument,
}: Props) {
  return (
    <div className="px-1.5 divide-y divide-slate-200 text-xs text-slate-700 leading-5">
      <datalist id="studio-quick-fonts">
        {COMMON_ZH_FONTS.map(font => <option key={font} value={font} />)}
      </datalist>
      {primary.map(({ key, title }) => (
        <PrimaryStyle
          key={key}
          role={key}
          title={title}
          spec={draft.typography[key]}
          bindings={draftRoleMap}
          onReset={() => onResetRole(key)}
          onChange={patch => onReplaceRole(key, { ...draft.typography[key], ...patch })}
        />
      ))}
      <section className="space-y-2 pt-4 pb-1">
        <h3 className="text-sm font-semibold text-slate-900">预览范围</h3>
        <p className="text-slate-600">
          {currentDocument ? "微调仅用于当前文档，不会更改模板库。"
            : styleOnly ? "仅保存样式，样张不会作为初始内容写入模板。"
              : unassigned ? "先在「当前片段」确定正文范围，再生成排版样张。"
                : "手动调整可写区域的标题和正文。固定区保持原有排版。"}
        </p>
        {onRefreshPreview && (
          <button
            type="button"
            data-testid="studio-refresh-specimen"
            disabled={previewBlocked || unassigned}
            onClick={onRefreshPreview}
            className="w-full h-9 rounded-lg border border-slate-200 flex items-center justify-center gap-2 text-[13px] text-slate-800 font-medium hover:bg-slate-50 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <RefreshCw size={15} />更新排版预览
          </button>
        )}
      </section>
    </div>
  );
}
