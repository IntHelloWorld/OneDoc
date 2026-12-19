import type { ReactNode } from "react";
import { UI_INPUT_CLS, UI_SELECT_CLS } from "../common/FormControls";
import type { TableBorder, TableBorders, TableCellStyle, TableMargins, TableRowStyle } from "../../types/style";

type Edit<T> = { value: T; onChange: (next: T) => void };

export function setField<T extends object, K extends keyof T>(source: T, field: K, value: T[K]): T {
  const next = { ...source };
  if (value === undefined) delete next[field];
  else next[field] = value;
  return next;
}

function nonempty<T extends object>(value: T): T | undefined {
  return Object.keys(value).length ? value : undefined;
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="block min-w-0 space-y-1 text-xs text-slate-600">
    <span>{label}</span>{children}
  </label>;
}

export function Metric({ label, value, onChange, placeholder = "继承" }:
  Edit<number | undefined> & { label: string; placeholder?: string }) {
  return <Field label={label}>
    <input className={UI_INPUT_CLS} type="number" min={0} max={31680} step={1}
      value={value ?? ""} placeholder={placeholder}
      onChange={e => onChange(e.target.value === "" ? undefined : e.target.valueAsNumber)} />
  </Field>;
}

function Choice<T extends string>({ label, choices, value, onChange }:
  Edit<T | undefined> & { label: string; choices: Record<T, string> }) {
  return <Field label={label}>
    <select className={UI_SELECT_CLS} value={value ?? ""}
      onChange={e => onChange((Object.keys(choices) as T[]).find(key => e.target.value === key))}>
      <option value="">继承</option>
      {Object.keys(choices).map(k => <option key={k} value={k}>{choices[k as T]}</option>)}
    </select>
  </Field>;
}

export function Flag({ label, value, onChange }: Edit<boolean | undefined> & { label: string }) {
  return <Choice label={label} choices={{ on: "是", off: "否" }}
    value={value === undefined ? undefined : value ? "on" : "off"}
    onChange={next => onChange(next === undefined ? undefined : next === "on")} />;
}

const sides = { top: "上", right: "右", bottom: "下", left: "左" };
const all = { ...sides, insideH: "内部横", insideV: "内部竖" };
type Edge = keyof typeof all;

export function BoxFields<T extends { margins?: TableMargins; borders?: TableBorders }>(
  { value, onChange, table = false }: Edit<T> & { table?: boolean }
) {
  const { margins, borders } = value;
  const updateBorder = (key: Edge, next?: TableBorder) => {
    const edges = setField<TableBorders, Edge>(borders ?? {}, key, next);
    onChange(setField(value, "borders", nonempty(edges)));
  };
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-4 gap-2">
        {(Object.keys(sides) as (keyof TableMargins)[]).map(key =>
          <Metric key={key} label={sides[key] + "内边距"} value={margins?.[key]}
            onChange={n => onChange(setField(value, "margins",
              nonempty(setField<TableMargins, typeof key>(margins ?? {}, key, n))))} />
        )}
      </div>
      <details className="rounded-lg border border-slate-200 px-3 py-2">
        <summary className="cursor-pointer font-medium">边框 · {Object.keys(borders ?? {}).length} 项</summary>
        <p className="my-2 text-slate-500">线宽单位为 1/8 磅，填 2–96。0 表示无线框。颜色留空沿用默认值。</p>
        <div className="grid grid-cols-2 gap-2">
          {(Object.keys(table ? all : sides) as Edge[]).map(key => {
            const border = borders?.[key];
            return <div key={key} className="grid grid-cols-[2fr_3fr] gap-1.5">
              <Metric label={all[key] + "线宽"} value={border?.size}
                onChange={size => updateBorder(key, size === undefined ? undefined : { ...border, size })} />
              <Field label={all[key] + "线颜色"}>
                <input disabled={!border} className={UI_INPUT_CLS} placeholder="auto 或 #RRGGBB"
                  value={border?.color ?? ""}
                  onChange={e => border && updateBorder(key, setField(border, "color", e.target.value || undefined))} />
              </Field>
            </div>;
          })}
        </div>
      </details>
    </div>
  );
}

export function CellFields({ value, onChange }: Edit<TableCellStyle>) {
  const bind = <K extends keyof TableCellStyle>(key: K) => ({
    value: value[key], onChange: (v: TableCellStyle[K]) => onChange(setField(value, key, v)),
  });
  return <div className="space-y-3">
    <div className="grid grid-cols-2 gap-2">
      <Choice label="水平对齐" choices={{ left: "居左", center: "居中", right: "居右", justify: "两端对齐" }} {...bind("align")} />
      <Choice label="垂直对齐" choices={{ top: "靠上", center: "居中", bottom: "靠下" }} {...bind("verticalAlign")} />
      {(["fill", "paragraphFill"] as const).map(key => (
        <Field key={key} label={key === "fill" ? "单元格底色" : "段落底色"}>
          <input className={UI_INPUT_CLS} value={value[key] ?? ""} placeholder="#RRGGBB 或 none"
            onChange={e => bind(key).onChange(e.target.value || undefined)} />
        </Field>
      ))}
      <Flag label="允许西文单词中间换行" {...bind("wordWrap")} />
      <Flag label="允许标点溢出边界" {...bind("overflowPunct")} />
      <Flag label="自动调整中西文间距" {...bind("autoSpaceDE")} />
      <Flag label="自动调整中文与数字间距" {...bind("autoSpaceDN")} />
    </div>
    <BoxFields value={value} onChange={onChange} />
  </div>;
}

export function RowFields({ value, onChange }: Edit<TableRowStyle>) {
  return <div className="space-y-3">
    <div className="grid grid-cols-3 gap-2">
      <Metric label="行高" value={value.heightTwips}
        onChange={n => onChange(setField(value, "heightTwips", n))} />
      <Choice label="行高规则" choices={{ auto: "自动", atLeast: "最小值", exact: "固定值" }}
        value={value.heightRule} onChange={r => onChange(setField(value, "heightRule", r))} />
      <Flag label="禁止跨页断行" value={value.cantSplit}
        onChange={v => onChange(setField(value, "cantSplit", v))} />
    </div>
    <CellFields value={value.cell ?? {}} onChange={cell => onChange(setField(value, "cell", nonempty(cell)))} />
  </div>;
}
