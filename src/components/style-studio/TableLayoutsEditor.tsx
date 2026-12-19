import { useState } from "react";
import { createPortal } from "react-dom";
import { Pencil, Plus, Trash2 } from "lucide-react";
import type { TableLayout, TableCellRule, TableRowRule } from "../../types/layouts";
import type { DocBlock } from "../../types/document";
import { MAX_TABLE_LAYOUTS, tableLayoutIssue, validateTableLayouts } from "../../lib/style/tableLayouts";
import { ModalDialog } from "../common/ModalDialog";
import { UI_INPUT_CLS, UI_SELECT_CLS } from "../common/FormControls";
import { Field, Flag, Metric, setField } from "./LayoutFields";
import { BoxFields, CellFields, RowFields } from "./TableLayoutFields";

interface Props {
  layouts: TableLayout[];
  blocks: DocBlock[];
  onChange: (next: TableLayout[]) => void;
}

const action = "inline-flex items-center gap-1 rounded px-2 py-1.5 text-blue-700 hover:bg-blue-50 disabled:opacity-40";
const title = "font-medium text-slate-800";
const tabNames = { table: "尺寸和边框", defaults: "默认行和单元格", rows: "指定行", cells: "指定单元格" };
type Tab = keyof typeof tabNames;
type Rule = TableCellRule | TableRowRule;

function position(rule: Rule): number {
  return rule.row * 64 + ("col" in rule ? rule.col : 0);
}

function ruleName(rule: Rule): string {
  return "col" in rule ? `第 ${rule.row + 1} 行 · 第 ${rule.col + 1} 列` : `第 ${rule.row + 1} 行`;
}

interface RuleProps {
  scope: "rows" | "cells";
  layout: TableLayout;
  onChange: (layout: TableLayout) => void;
}

function Rules({ scope, layout, onChange }: RuleProps) {
  const [index, setIndex] = useState(0);
  const [row, setRow] = useState("1");
  const [col, setCol] = useState("1");
  const rules = layout[scope] ?? [];
  const current = rules[index];
  const cells = scope === "cells";
  const r = Number(row) - 1;
  const c = Number(col) - 1;
  const valid = Number.isInteger(r) && r >= 0 && r < 4096 && (!cells || (
    Number.isInteger(c) && c >= 0 && c < 64
  ));
  const candidate: Rule = cells ? { row: r, col: c, style: {} } : { row: r, style: {} };
  const existing = rules.findIndex(it => position(it) === position(candidate));

  function update(next: Rule[], selected: number) {
    if (scope === "cells") {
      const cellRules = next.filter((it): it is TableCellRule => "col" in it);
      if (cellRules.length !== next.length) throw new Error("Expected cell rules");
      onChange(setField(layout, scope, cellRules.length ? cellRules : undefined));
    } else {
      if (!next.every((it): it is TableRowRule => !("col" in it))) throw new Error("Expected row rules");
      onChange(setField(layout, scope, next.length ? next : undefined));
    }
    setIndex(selected);
  }

  function add() {
    if (existing !== -1) return setIndex(existing);
    const next = [...rules, candidate].sort((a, b) => position(a) - position(b));
    update(next, next.indexOf(candidate));
  }

  function edit(value: Rule) {
    update(rules.map((rule, i) => i === index ? value : rule), index);
  }

  return <div className="space-y-3">
    <p className="leading-5 text-slate-500">
      从第 1 行、第 1 列开始计数，包含表头和空列。合并单元格按所在行的起始列定位。
    </p>
    <div className="flex items-end gap-2">
      <div className="w-24"><Field label="行号">
        <input type="number" className={UI_INPUT_CLS} min={1} max={4096} value={row}
          onChange={e => setRow(e.target.value)} />
      </Field></div>
      {cells && <div className="w-24"><Field label="列号">
        <input type="number" className={UI_INPUT_CLS} min={1} max={64} value={col}
          onChange={e => setCol(e.target.value)} />
      </Field></div>}
      <button type="button" className={action} onClick={add}
        disabled={!valid || (existing === -1 && rules.length >= 4096)}>
        {existing === -1 ? "添加规则" : "定位规则"}
      </button>
    </div>
    {current && <>
      <div className="flex items-center gap-2">
        <select aria-label="正在编辑的规则" className={UI_SELECT_CLS} value={index}
          onChange={e => setIndex(Number(e.target.value))}>
          {rules.map((it, i) => <option key={position(it)} value={i}>
            {ruleName(it)}{Object.keys(it.style).length ? "" : "（待设置）"}
          </option>)}
        </select>
        <button type="button" className="shrink-0 px-2 py-1 text-rose-700"
          onClick={() => update(rules.filter((_, i) => i !== index), Math.max(0, index - 1))}>
          删除规则
        </button>
      </div>
      {"col" in current
        ? <CellFields value={current.style} onChange={style => edit({ ...current, style })} />
        : <RowFields value={current.style} onChange={style => edit({ ...current, style })} />}
    </>}
  </div>;
}

interface FormProps extends Props {
  initial: TableLayout;
  onClose: () => void;
}

function LayoutForm({ initial, blocks, layouts, onClose, onChange }: FormProps) {
  const [value, setValue] = useState(initial);
  const [columns, setColumns] = useState(initial.columnTwips?.join(", ") ?? "");
  const [tab, setTab] = useState<Tab>("table");
  const [source, setSource] = useState<string>();
  const editing = layouts.some(it => it.id === initial.id);
  const next = editing ? layouts.map(it => it.id === initial.id ? value : it) : [...layouts, value];
  const used = blocks.filter(block => block.type === "table" && block.grid?.layoutRef === initial.id);
  const issue = validateTableLayouts(next) ?? tableLayoutIssue(used, next, "请核对列宽数量");
  const total = value.columnTwips?.reduce((sum, n) => sum + n, 0);
  const bind = <K extends keyof TableLayout>(key: K) => ({
    value: value[key], onChange: (v: TableLayout[K]) => setValue(setField(value, key, v)),
  });

  function changeColumns(raw: string) {
    setColumns(raw);
    const widths = raw.trim() === "" ? undefined :
      raw.trim().split(/[,，]/).map(s => /^\d+$/.test(s.trim()) ? Number(s) : NaN);
    bind("columnTwips").onChange(widths);
  }

  // Changing an existing identifier would orphan body and snippet references.
  function checkSource(raw: string): { layout?: TableLayout; error?: string } {
    let input: unknown;
    try { input = JSON.parse(raw); }
    catch { return { error: "请输入一份完整的表格版式 JSON 对象" }; }
    const error = validateTableLayouts([input]);
    if (error) return { error };
    const layout = input as TableLayout;
    if (editing && layout.id !== initial.id) return { error: "不可修改已保存的版式标识" };
    if (!editing && layouts.some(it => it.id === layout.id)) return { error: "版式标识已存在" };
    return { layout };
  }
  const checked = source === undefined ? undefined : checkSource(source);

  return createPortal(
    <ModalDialog open onClose={onClose} size="lg" layer="stacked" ariaLabel="编辑表格版式" closeOnBackdropClick={false}>
      <div className="flex max-h-[88vh] flex-col text-xs text-slate-700">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3">
          <h3 className="text-sm font-semibold text-slate-900">{editing ? "编辑" : "新建"}表格版式</h3>
          {source === undefined && <button type="button" className={action}
            disabled={Boolean(value.columnTwips?.some(Number.isNaN))}
            onClick={() => setSource(JSON.stringify(value, null, 2))}>编辑 JSON</button>}
        </div>
        <div className="min-h-0 space-y-4 overflow-y-auto px-5 py-4">
          {source !== undefined ? (
            <Field label="版式数据 · 行列从 0 开始计数">
              <textarea className="h-[43vh] w-full rounded-lg border border-slate-200 p-3 font-mono text-xs"
                spellCheck={false} value={source} onChange={e => setSource(e.target.value)} />
            </Field>
          ) : <>
            <div className="grid grid-cols-[1fr_auto] items-end gap-3">
              <Field label="表格版式名称">
                <input className={UI_INPUT_CLS} value={value.name} placeholder="例如 数据汇总表"
                  onChange={e => bind("name").onChange(e.target.value)} />
              </Field>
              <span className="pb-1.5 text-slate-500">尺寸以缇为单位 · 20 缇 = 1 磅</span>
            </div>
            <div className="flex flex-wrap gap-1 border-b border-slate-200 pb-2">
              {(Object.keys(tabNames) as Tab[]).map(key =>
                <button key={key} type="button" className={action + (tab === key ? " bg-blue-50 font-medium" : "")}
                  aria-pressed={tab === key} onClick={() => setTab(key)}>
                  {tabNames[key]}
                  {(key === "rows" || key === "cells") && ` (${value[key]?.length ?? 0})`}
                </button>
              )}
            </div>
            {tab === "table" && <>
              <div className="grid grid-cols-[1fr_2fr] gap-3">
                <Metric label="首选总宽" placeholder="0 为 Word 自动" {...bind("widthTwips")} />
                <Field label="各列宽度 · 用逗号隔开">
                  <input className={UI_INPUT_CLS} placeholder="留空按原列宽比例分配"
                    value={columns} onChange={e => changeColumns(e.target.value)} />
                </Field>
              </div>
              {total !== undefined && Number.isFinite(total) && total > 0 && value.columnTwips?.every(n => n > 0) &&
                <div>
                  <div aria-hidden className="flex h-3 overflow-hidden rounded bg-blue-100">
                    {value.columnTwips?.map((n, i) => <div key={i} style={{ flex: n }}
                      className="border-r border-white odd:bg-blue-300" />)}
                  </div>
                  <p className="mt-1 text-slate-500">{value.columnTwips?.length} 列 · 合计 {total} 缇</p>
                </div>}
              <div className="grid grid-cols-3 gap-2">
                <Flag label="固定列宽" {...bind("fixed")} />
                <Flag label="跨页重复表头" {...bind("repeatHeader")} />
                <Flag label="最小表后间距" {...bind("compactAfter")} />
              </div>
              <BoxFields table value={value} onChange={setValue} />
            </>}
            {tab === "defaults" && <RowFields value={value.rowDefaults ?? {}}
              onChange={row => bind("rowDefaults").onChange(Object.keys(row).length ? row : undefined)} />}
            {(tab === "rows" || tab === "cells") && <Rules key={tab} scope={tab} layout={value} onChange={setValue} />}
          </>}
        </div>
        <div className="flex items-center gap-2 border-t border-slate-200 bg-slate-50 px-5 py-3">
          <span role="status" className="flex-1 text-amber-800">
            {source !== undefined ? checked?.error : issue}
          </span>
          {source !== undefined ? <>
            <button type="button" className={action} onClick={() => setSource(undefined)}>放弃数据更改</button>
            <button type="button" className={action} disabled={!checked?.layout} onClick={() => {
              if (!checked?.layout) return;
              setValue(checked.layout);
              setColumns(checked.layout.columnTwips?.join(", ") ?? "");
              setTab("table");
              setSource(undefined);
            }}>载入到表单</button>
          </> : <>
            <button type="button" className={action} onClick={onClose}>取消</button>
            <button type="button" className="rounded-md bg-blue-600 px-3 py-2 text-white disabled:opacity-40"
              disabled={!!issue} onClick={() => onChange(next)}>保存表格版式</button>
          </>}
        </div>
      </div>
    </ModalDialog>, document.body
  );
}

export function TableLayoutsEditor({ layouts, blocks, onChange }: Props) {
  const [editing, setEditing] = useState<TableLayout>();
  return <section aria-label="表格版式库" className="mt-3 space-y-2 rounded-xl border border-slate-200 bg-white p-3 text-xs">
    <div className="flex flex-wrap items-center justify-between">
      <h4 className={title}>表格版式</h4>
      <button type="button" className={action} disabled={layouts.length >= MAX_TABLE_LAYOUTS}
        onClick={() => setEditing({ id: crypto.randomUUID(), name: "" })}>
        <Plus className="size-3.5" />新建表格版式
      </button>
    </div>
    <p className="text-[11px] leading-4 text-slate-500">
      双击正文网格表格选择版式。未指定版式的表格沿用上方设置。
    </p>
    {layouts.map(layout => {
      const used = blocks.some(block => block.type === "table" && block.grid?.layoutRef === layout.id);
      return <div key={layout.id} className="flex items-center gap-1 border-t border-slate-100 pt-2">
        <button type="button" className="flex min-w-0 flex-1 items-center gap-1 rounded text-left hover:bg-slate-50"
          aria-label={`编辑表格版式 ${layout.name}`} onClick={() => setEditing(layout)}>
          <span className="truncate">{layout.name}</span>
          <Pencil className="size-3 shrink-0 text-slate-400" />
          {layout.columnTwips && <span className="ml-auto shrink-0 text-slate-500">{layout.columnTwips.length} 列</span>}
        </button>
        <button type="button" className="rounded p-1.5 text-slate-500 hover:text-rose-700 disabled:opacity-40"
          aria-label={`删除表格版式 ${layout.name}`} disabled={used}
          title={used ? "已有表格使用此版式，请先将表格恢复为继承" : "删除版式"}
          onClick={() => onChange(layouts.filter(it => it.id !== layout.id))}>
          <Trash2 className="size-3.5" />
        </button>
      </div>;
    })}
    {editing && <LayoutForm initial={editing} layouts={layouts} blocks={blocks}
      onClose={() => setEditing(undefined)} onChange={next => { onChange(next); setEditing(undefined); }} />}
  </section>;
}
