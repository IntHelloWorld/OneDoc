import { useEffect, useId, useRef, useState } from "react";
import type { FixedZoneTextView, StudioFieldPlan } from "../../types/style";
import { UI_BTN_GHOST_CLS, UI_BTN_PRIMARY_CLS, UI_INPUT_CLS, UI_SELECT_CLS } from "../common/FormControls";
import {
  formatParaLocationLabel,
  linkedScopeText,
  formatSameNameSyncNotice,
  type GlobalFieldInventoryGroup,
} from "./fixedZoneSelectorModel";
import {
  countNonOverlappingOccurrencesBefore,
  fieldSpotId,
  isTitleResult,
  prepareFieldEdit,
  type FieldIndex,
  type FieldSpot,
} from "./studioFieldMutations";
import { validateAsciiFieldKey } from "./useStudioFixedZoneFields";

interface Props {
  view: FixedZoneTextView;
  fieldPlan: StudioFieldPlan;
  index: FieldIndex;
  spot: FieldSpot;
  groups: readonly GlobalFieldInventoryGroup[];
  applying: boolean;
  onApply: (plan: StudioFieldPlan) => Promise<boolean>;
  onCancel: () => void;
}

function visibleLiteral(text: string) {
  if (text === "") return "空单元格";
  return text.trim() ? text : `空白（${Array.from(text).length} 个字符）`;
}

function LocationList({ spots, view }: { spots: FieldSpot[]; view: FixedZoneTextView }) {
  return (
    <ol className="mt-1 max-h-32 overflow-y-auto list-decimal pl-5 text-xs leading-5 text-slate-600">
      {spots.map(spot => (
        <li key={fieldSpotId(spot)}>
          {formatParaLocationLabel(spot.para, view.hfScopes)}，第 {spot.charStart + 1} 字符
          <span className="block text-blue-800">{linkedScopeText(view, spot.para)}</span>
          {spot.para.altPairingStatus === "paired" && "（含配对分支）"}
        </li>
      ))}
    </ol>
  );
}

/** Keep the adjacent source PDF and workbench scroll positions unchanged. */
export function revealFieldCard(card: HTMLElement | null | undefined) {
  const panel = card?.closest<HTMLElement>('[role="tabpanel"]');
  if (!card || !panel) return;
  const viewport = panel.getBoundingClientRect();
  const box = card.getBoundingClientRect();
  if (box.top < viewport.top || box.bottom > viewport.bottom) {
    panel.scrollTop += box.top - viewport.top - 8;
  }
}

export function StudioFieldEditor({
  view, fieldPlan, index, spot, groups, applying, onApply, onCancel,
}: Props) {
  const groupId = useId();
  const editor = useRef<HTMLDivElement>(null);
  const originalKey = spot.current?.fieldKey;
  const currentLabel = groups.find(g => g.fieldKey === originalKey)?.label;
  const [name, setName] = useState(currentLabel && currentLabel !== originalKey ? currentLabel : "");
  const [rawKey, setRawKey] = useState(originalKey ?? "");
  const [reuse, setReuse] = useState(false);
  const [all, setAll] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [decision, setDecision] = useState<"clear" | "text">();
  const [text, setText] = useState("");
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);

  const fieldKey = rawKey.trim();
  const existing = fieldKey !== originalKey ? groups.find(g => g.fieldKey === fieldKey) : undefined;
  const peers = originalKey ? index.byKey.get(originalKey) ?? [] : [];
  const targets = all ? peers : [spot];
  const saved = targets.filter(t => t.savedKey);
  const replacement = decision === "clear" ? "" : decision === "text" && text.length ? text : undefined;
  const literal = spot.literal;
  const label = existing ? existing.label ?? fieldKey : name.trim() || fieldKey;
  const invalid = !removing && validateAsciiFieldKey(rawKey);
  const plan = invalid || prepareFieldEdit(view, fieldPlan, index, spot, all, removing
    ? { kind: "remove", replacement }
    : { kind: "set", fieldKey, label, reuse });
  const blocked = busy || applying;

  useEffect(() => {
    revealFieldCard(editor.current);
    editor.current?.focus({ preventScroll: true });
  }, []);

  const changeKey = (value: string) => {
    setRawKey(value);
    setReuse(false);
    setFailed(false);
  };

  async function apply() {
    if (typeof plan === "string" || pending.current || applying) return;
    setFailed(false);
    pending.current = true;
    setBusy(true);
    try {
      if (await onApply(plan)) onCancel();
      else setFailed(true);
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  return (
    <div
      ref={editor}
      tabIndex={-1}
      data-testid="fz-manual-selection-bar"
      aria-label="填写项编辑"
      className="rounded-lg bg-blue-50/70 border border-blue-200 p-3 text-xs text-slate-700 leading-5 space-y-2.5 [overflow-wrap:anywhere] focus-visible:outline-blue-500"
    >
      <fieldset className="min-w-0 space-y-2.5" disabled={blocked}>
        <div className="flex items-center justify-between gap-1">
          <h4 className="font-semibold text-[13px] text-slate-900">
            {removing ? "移除填写项" : originalKey ? "编辑填写项" : "新建填写项"}
          </h4>
          {originalKey && (
            <button
              type="button"
              data-testid="fz-remove-start"
              disabled={blocked}
              onClick={() => { setRemoving(!removing); setDecision(undefined); setFailed(false); }}
              className={removing ? "text-blue-700" : "text-red-700 hover:underline cursor-pointer"}
            >
              {removing ? "返回编辑" : "移除"}
            </button>
          )}
        </div>
        {isTitleResult(spot.para, spot) && !originalKey && (
          <p className="rounded-md bg-white px-2 py-1.5 text-slate-700" role="note">
            此处当前跟随 Word 文档标题。应用后仅此处使用所选填写项，页眉及其他标题域仍保持原关联。
          </p>
        )}
        {peers.length > 1 && (
          <fieldset className="flex flex-wrap gap-x-3 gap-y-1">
            <legend className="sr-only">修改范围</legend>
            {[false, true].map(linked => (
              <label key={String(linked)} className="flex items-center gap-1 cursor-pointer">
                <input
                  type="radio" name={groupId + "-scope"} checked={linked === all}
                  data-testid={linked ? "fz-edit-all" : "fz-edit-one"}
                  onChange={() => { setAll(linked); setDecision(undefined); setReuse(false); }}
                />
                {linked ? `全部 ${peers.length} 处` : "仅此处"}
              </label>
            ))}
          </fieldset>
        )}
        {removing ? (
          saved.length > 0 && (
            <fieldset className="space-y-1.5">
              <legend>有 {saved.length} 处原文仅含占位符，无法恢复旧文字。</legend>
              <label className="flex items-center gap-1 cursor-pointer">
                <input
                  type="radio" name={groupId + "-replace"} data-testid="fz-replacement-clear"
                  checked={decision === "clear"} onChange={() => setDecision("clear")}
                />
                清空这些位置
              </label>
              <label className="flex items-center gap-1 cursor-pointer">
                <input
                  type="radio" name={groupId + "-replace"} data-testid="fz-replacement-text"
                  checked={decision === "text"} onChange={() => setDecision("text")}
                />
                改为固定文字
              </label>
              {decision === "text" && (
                <input
                  className={UI_INPUT_CLS} data-testid="fz-replacement-input"
                  aria-label="替换文字" value={text} onChange={event => setText(event.target.value)}
                />
              )}
            </fieldset>
          )
        ) : (
          <>
            <label className="block">
              显示名称
              <input
                className={UI_INPUT_CLS}
                data-testid="fz-manual-label-input"
                value={existing ? label : name}
                placeholder="留空时显示键名"
                disabled={Boolean(existing)}
                onChange={event => setName(event.target.value)}
              />
            </label>
            <label className="block">
              键名
              <input
                className={`${UI_INPUT_CLS} font-mono`}
                data-testid="fz-manual-key-input"
                value={rawKey} placeholder="英文字母开头"
                onChange={event => changeKey(event.target.value)}
                autoComplete="off" spellCheck={false}
              />
            </label>
            {groups.some(group => group.fieldKey !== originalKey) && (
              <select
                aria-label="关联已有填写项"
                data-testid="fz-reuse-key"
                className={UI_SELECT_CLS}
                value={existing?.fieldKey ?? ""}
                onChange={event => changeKey(event.target.value)}
              >
                <option value="">关联已有填写项…</option>
                {groups.filter(group => group.fieldKey !== originalKey).map(group => (
                  <option key={group.fieldKey} value={group.fieldKey}>
                    {group.label && group.label !== group.fieldKey ? group.label + " " : ""}{group.fieldKey}
                  </option>
                ))}
              </select>
            )}
            {existing && (
              <div className="rounded-md bg-amber-50 p-2 text-amber-900">
                <p data-testid="fz-same-name-sync-notice">
                  {formatSameNameSyncNotice(fieldKey, groups) ?? "模板中已有此键名。"}
                </p>
                <LocationList spots={index.byKey.get(fieldKey) ?? []} view={view} />
                <label className="mt-1 flex items-start gap-1.5 cursor-pointer">
                  <input
                    className="mt-1 shrink-0" type="checkbox" data-testid="fz-reuse-confirm"
                    checked={reuse} onChange={event => setReuse(event.target.checked)}
                  />
                  确认共用键名、名称和填写值，合计 {existing.occurrenceCount + targets.length} 处
                </label>
              </div>
            )}
          </>
        )}
        <div data-testid="fz-change-preview" className="rounded-md bg-white px-2 py-1.5 space-y-1">
          <div>
            <span className="text-slate-500">当前　</span>
            <span className="whitespace-pre-wrap">
              {spot.current?.rawToken ?? visibleLiteral(literal)}
            </span>
            {!originalKey && literal && (
              <span>（第 {countNonOverlappingOccurrencesBefore(spot.para.text, literal, spot.charStart) + 1} 处）</span>
            )}
          </div>
          <div className="text-blue-800 whitespace-pre-wrap">
            <span className="text-slate-500">改为　</span>
            {removing ? (
              <>
                {saved.length > 0 && (replacement === undefined ? "待选择" : replacement === "" ? "清空" : visibleLiteral(replacement))}
                {saved.length < targets.length && (
                  <span>{saved.length > 0 && "，"}{all ? "本次标记的位置恢复各自原文" : `恢复${visibleLiteral(literal)}`}</span>
                )}
              </>
            ) : fieldKey && !invalid ? `${label} {{${fieldKey}}}` : "待输入键名"}
          </div>
          <LocationList spots={targets} view={view} />
          {peers.length > 1 && !all && <p>其余 {peers.length - 1} 处保留原键名和名称。</p>}
        </div>
        {typeof plan === "string" && rawKey && (removing || !existing || reuse) && <p role="status" className="text-amber-900">{plan}</p>}
      </fieldset>
      {failed && <p role="alert" className="text-red-700">更改未应用，请核对上方提示后重试。</p>}
      <div className="flex gap-1.5">
        <button
          type="button"
          data-testid="fz-manual-apply-btn"
          disabled={blocked || typeof plan === "string"}
          className={`${UI_BTN_PRIMARY_CLS} flex-1`}
          onClick={() => void apply()}
        >
          {blocked ? "正在应用…" : removing ? "确认移除" : originalKey ? "确认修改" : "确认标记"}
        </button>
        <button type="button" disabled={blocked} className={UI_BTN_GHOST_CLS} onClick={onCancel}>取消</button>
      </div>
    </div>
  );
}
