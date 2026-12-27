import { UI_INPUT_CLS, UI_SELECT_CLS } from "../common/FormControls";
import type { TableBorder, TableBorders, TableCellStyle, TableMargins, TableRowStyle } from "../../types/layouts";
import { Choice, Field, Flag, Metric, nonempty, setField, type Edit } from "./LayoutFields";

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
  const resizeBorder = (key: Edge, size?: number) => {
    if (size === undefined) return updateBorder(key);
    const next = { ...borders?.[key], size };
    if (size !== 0) delete next.suppression;
    updateBorder(key, next);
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
        <p className="my-2 text-slate-500">线宽单位为 1/8 磅，填 2–96，留空继承。填 0 可选择 Word 的无边框处理方式。颜色留空沿用默认值。</p>
        <div className="grid grid-cols-2 gap-2">
          {(Object.keys(table ? all : sides) as Edge[]).map(key => {
            const border = borders?.[key];
            return <div key={key} className="grid grid-cols-[2fr_3fr] gap-1.5">
              <Metric label={all[key] + "线宽"} value={border?.size} max={96}
                onChange={size => resizeBorder(key, size)} />
              <Field label={all[key] + "线颜色"}>
                <input disabled={!border} className={UI_INPUT_CLS} placeholder="auto 或 #RRGGBB"
                  value={border?.color ?? ""}
                  onChange={e => border && updateBorder(key, setField(border, "color", e.target.value || undefined))} />
              </Field>
              {border?.size === 0 && <div className="col-span-2">
                <Field label={"无边框处理 · " + all[key] + "线"}>
                  <select className={UI_SELECT_CLS} value={border.suppression ?? "nil"}
                    onChange={e => updateBorder(key, setField(border, "suppression",
                      e.target.value === "none" ? "none" : undefined))}>
                    <option value="nil">隐藏（nil）</option>
                    <option value="none">无边框（none）</option>
                  </select>
                </Field>
              </div>}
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
  const mark = value.mark ?? {};
  const scripts = { inherit: "继承 Word 样式", on: "开启", off: "关闭" };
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
      <Flag label="单元格结束标记加粗" {...bind("endMarkBold")} />
      <Flag label="单元格结束标记斜体" {...bind("endMarkItalic")} />
      {(["boldCs", "italicCs"] as const).map(key => (
        <Choice key={key} label={key === "boldCs" ? "结束标记复杂文字加粗" : "结束标记复杂文字斜体"}
          choices={scripts} emptyLabel="沿用默认设置" value={mark[key]}
          onChange={next => bind("mark").onChange(nonempty(setField(mark, key, next)))} />
      ))}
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
