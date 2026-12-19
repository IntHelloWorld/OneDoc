import { useState } from "react";
import { Pencil, Plus, Trash2 } from "lucide-react";
import {
  LAYOUT_METRICS, MAX_HEADING_LAYOUTS, METRIC_KEYS, validateHeadingLayouts,
  type HeadingMetric,
} from "../../lib/style/headingLayouts";
import type { DocBlock } from "../../types/document";
import type { HeadingLayout, ParagraphLayout } from "../../types/layouts";

interface Props {
  level: HeadingLayout["level"];
  layouts: HeadingLayout[];
  blocks: readonly DocBlock[];
  paragraphs?: readonly ParagraphLayout[];
  onChange: (layouts: HeadingLayout[]) => void;
}

const inputClass = "w-full min-w-0 rounded-md border border-slate-200 bg-white px-2 py-1.5 text-xs text-slate-900 focus:border-blue-500 focus:outline-none";

function LayoutForm({
  initial, layouts, paragraphs, onSave, onCancel,
}: {
  initial: HeadingLayout;
  paragraphs: readonly ParagraphLayout[];
  layouts: HeadingLayout[];
  onSave: Props["onChange"];
  onCancel: () => void;
}) {
  const [name, setName] = useState(initial.name);
  const [base, setBase] = useState(initial.paragraphLayoutRef ?? "");
  const [values, setValues] = useState<Partial<Record<HeadingMetric, string>>>(() =>
    Object.fromEntries(METRIC_KEYS.map(key => [key, initial[key]?.toString() ?? ""]))
  );
  const next: HeadingLayout = { id: initial.id, level: initial.level, name: name.trim() };
  if (base) next.paragraphLayoutRef = base;
  for (const key of METRIC_KEYS) {
    const raw = values[key]?.trim();
    if (raw) next[key] = /^-?\d+$/.test(raw) ? Number(raw) : Number.NaN;
  }
  const updated = layouts.some(entry => entry.id === next.id)
    ? layouts.map(entry => entry.id === next.id ? next : entry)
    : [...layouts, next];
  const unresolved = !!base && !paragraphs.some(item => item.id === base);
  const error = unresolved ? "请选择存在的基础段落版式" : validateHeadingLayouts(updated);

  return (
    <div role="group" aria-label="编辑标题版式" className="space-y-2 pt-1">
      <label className="block space-y-1">
        <span>版式名称</span>
        <input autoFocus className={inputClass} value={name}
          placeholder="例如：章末标题" onChange={e => setName(e.target.value)} />
      </label>
      {(paragraphs.length > 0 || base) && (
        <label className="block space-y-1">
          <span>基础段落版式</span>
          <select className={inputClass} value={base} onChange={e => setBase(e.target.value)}>
            <option value="">沿用标题样式</option>
            {unresolved && <option value={base} disabled>版式已删除</option>}
            {paragraphs.map(layout => <option key={layout.id} value={layout.id}>
              {layout.name}{paragraphs.some(p => p.id !== layout.id && p.name === layout.name) && ` (${layout.id})`}
            </option>)}
          </select>
        </label>
      )}
      <p className="text-[11px] leading-4 text-slate-500">
        单位为缇（20 缇 = 1 磅）。留空继承原格式，填 0 取消该项间距或缩进。
      </p>
      <div className="grid grid-cols-2 gap-x-2 gap-y-1.5">
        {METRIC_KEYS.map(key => {
          const raw = values[key] ?? "";
          return (
            <label key={key} className="min-w-0 space-y-1">
              <span className="flex flex-wrap justify-between gap-0.5">
                {LAYOUT_METRICS[key]}
                {/^-?\d+$/.test(raw) && Number.isSafeInteger(Number(raw)) && (
                  <span className="text-[10px] tabular-nums text-slate-500">{Number(raw) / 20} 磅</span>
                )}
              </span>
              <input className={inputClass} inputMode="numeric" placeholder="继承"
                aria-label={`${LAYOUT_METRICS[key]}（缇）`} value={raw}
                onChange={e => setValues({ ...values, [key]: e.target.value })} />
            </label>
          );
        })}
      </div>
      {error && name.trim() && <p role="alert" className="text-[11px] text-amber-800">{error}</p>}
      <div className="flex items-center justify-end gap-2">
        <button type="button" onClick={onCancel} className="rounded px-2 py-1.5 hover:bg-slate-100">取消</button>
        <button type="button" disabled={!!error} onClick={() => onSave(updated)}
          className="rounded-md bg-blue-600 px-3 py-1.5 font-medium text-white disabled:opacity-40">
          确认版式
        </button>
      </div>
    </div>
  );
}

export function HeadingLayoutsEditor({ level, layouts, paragraphs = [], blocks, onChange }: Props) {
  const [editing, setEditing] = useState<HeadingLayout>();
  const choices = layouts.filter(layout => layout.level === level);
  return (
    <section aria-label={`H${level} 标题版式`} className="space-y-2 rounded-lg border border-slate-200 bg-white p-2">
      <div className="flex flex-wrap items-center justify-between gap-1">
        <h4 className="font-medium text-slate-800">H{level} 标题版式</h4>
        {!editing && (
          <button type="button" disabled={layouts.length >= MAX_HEADING_LAYOUTS}
            className="inline-flex items-center gap-1 rounded-md px-1 py-1 text-blue-700 hover:bg-blue-50 disabled:opacity-40"
            onClick={() => setEditing({ id: crypto.randomUUID(), level, name: "" })}>
            <Plus className="size-3.5" />新建版式
          </button>
        )}
      </div>
      {editing ? (
        <LayoutForm initial={editing} layouts={layouts} paragraphs={paragraphs} onCancel={() => setEditing(undefined)}
          onSave={next => { onChange(next); setEditing(undefined); }} />
      ) : (
        <>
          <p className="text-[11px] leading-4 text-slate-500">
            双击正文标题选择版式。未选择的标题沿用原格式。
          </p>
          {choices.map(layout => {
            const used = blocks.some(block => block.type === "heading" && block.layoutRef === layout.id);
            return (
              <div key={layout.id} className="flex items-center gap-1 border-t border-slate-100 pt-1.5">
                <button type="button" className="min-w-0 flex-1 rounded text-left hover:bg-slate-50"
                  aria-label={`编辑版式 ${layout.name}`} onClick={() => setEditing(layout)}>
                  <span className="flex items-center gap-1 font-medium text-slate-800">
                    <span className="truncate">{layout.name}</span>
                    <Pencil className="size-3 shrink-0 text-slate-400" />
                  </span>
                  <span className="text-[10px] leading-4 text-slate-500">
                    {METRIC_KEYS.filter(k => layout[k] !== undefined)
                      .map(k => `${LAYOUT_METRICS[k]} ${layout[k]} 缇`).join(" · ")}
                  </span>
                </button>
                <button type="button" aria-label={`删除版式 ${layout.name}`}
                  disabled={used} title={used ? "已有标题使用此版式，请先将标题恢复为继承" : "删除版式"}
                  className="shrink-0 rounded p-1.5 text-slate-500 hover:bg-rose-50 hover:text-rose-700 disabled:opacity-30"
                  onClick={() => onChange(layouts.filter(item => item.id !== layout.id))}>
                  <Trash2 className="size-3.5" />
                </button>
              </div>
            );
          })}
        </>
      )}
    </section>
  );
}
