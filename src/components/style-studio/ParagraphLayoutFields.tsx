import type { ParagraphLayout } from "../../types/layouts";
import type { RunTypography } from "../../types/document";
import { UI_INPUT_CLS } from "../common/FormControls";
import { Choice, Field, Flag, Metric, nonempty, setField, type Edit } from "./LayoutFields";

type Line = NonNullable<ParagraphLayout["line"]>;

function MarkFields({ value, onChange, bold, italic }: Edit<RunTypography> & {
  bold: Edit<boolean | undefined>; italic: Edit<boolean | undefined>;
}) {
  const count = Object.keys(value).length + [bold, italic].filter(flag => flag.value !== undefined).length;
  const scripts = { inherit: "继承 Word 样式", on: "开启", off: "关闭" };
  const bind = <K extends keyof RunTypography>(key: K) => ({
    value: value[key], onChange: (next: RunTypography[K]) => onChange(setField(value, key, next)),
  });
  return (
    <details className="rounded-lg border border-slate-200 px-3 py-2">
      <summary className="cursor-pointer font-medium">段落标记字体 · {count} 项</summary>
      <p className="my-2 leading-5 text-slate-500">用于段尾标记、空段和独立分页符。正文文字使用角色字体或选区字体。</p>
      <div className="grid grid-cols-2 gap-2">
        {([["eastAsia", "中文字体"], ["ascii", "西文字体 (ASCII)"], ["hAnsi", "扩展西文字体 (hAnsi)"]] as const)
          .map(([key, label]) => <Field key={key} label={label}>
            <input className={UI_INPUT_CLS} value={value[key] ?? ""} placeholder="继承"
              onChange={e => bind(key).onChange(e.target.value || undefined)} />
          </Field>)}
        <Choice label="字体提示" choices={{ default: "默认", eastAsia: "东亚文字" }} {...bind("hint")} />
        <Metric label="标记字号（半磅）" min={2} max={400} {...bind("sizeHalfPt")} />
        <Metric label="标记字距（缇）" min={-31680} {...bind("spacingTwips")} />
        <Flag label="段落标记加粗" {...bold} />
        <Flag label="段落标记斜体" {...italic} />
        <Choice label="标记复杂文字加粗" choices={scripts} emptyLabel="跟随普通文字" {...bind("boldCs")} />
        <Choice label="标记复杂文字斜体" choices={scripts} emptyLabel="跟随普通文字" {...bind("italicCs")} />
        <Flag label="标记与网格对齐" {...bind("snapToGrid")} />
        <Choice label="段落标记高亮" choices={{ none: "取消高亮" }} {...bind("highlight")} />
      </div>
    </details>
  );
}

const toggles = {
  keepNext: "与下段同页", keepLines: "段中不分页", widowControl: "孤行控制",
  snapToGrid: "段落与网格对齐", adjustRightInd: "自动调整右缩进",
  wordWrap: "允许西文单词中间换行", overflowPunct: "允许标点溢出边界",
  autoSpaceDE: "自动调整中西文间距", autoSpaceDN: "自动调整中文与数字间距",
} as const;

export function ParagraphFields({ value, onChange, tabs, onTabs }:
  Edit<ParagraphLayout> & { tabs: string; onTabs: (raw: string) => void }) {
  const bind = <K extends keyof ParagraphLayout>(key: K) => ({
    value: value[key], onChange: (next: ParagraphLayout[K]) => onChange(setField(value, key, next)),
  });
  const { line } = value;
  function setLine(rule?: Line["rule"]) {
    const height = rule === "auto" ? 240 : 360;
    bind("line").onChange(rule ? { rule, value: height } : undefined);
  }
  return <>
    <div className="grid grid-cols-2 gap-3">
      <Field label="段落版式名称">
        <input className={UI_INPUT_CLS} placeholder="例如 图注" value={value.name}
          onChange={e => bind("name").onChange(e.target.value)} />
      </Field>
      <Choice label="水平对齐" choices={{ left: "居左", center: "居中", right: "居右", justify: "两端对齐" }}
        {...bind("align")} />
      <Metric label="段前（缇）" {...bind("beforeTwips")} />
      <Metric label="段后（缇）" {...bind("afterTwips")} />
      <Metric label="段前（百分之一行）" {...bind("beforeLines")} />
      <Metric label="段后（百分之一行）" {...bind("afterLines")} />
      <p className="col-span-2 text-slate-500">100 表示一行。填写行数（含 0）时，优先采用行数。清空后按缇值设置。</p>
      <Choice label="行距规则" choices={{ exact: "固定值", atLeast: "最小值", auto: "多倍行距" }}
        value={line?.rule} onChange={setLine} />
      {line ? <Field label={line.rule === "auto" ? "行距值（240 为单倍）" : "行距值（缇）"}>
        <input className={UI_INPUT_CLS} type="number" min={1} max={31680}
          value={Number.isNaN(line.value) ? "" : line.value}
          onChange={e => bind("line").onChange({ ...line, value: e.target.valueAsNumber })} />
      </Field> : <span className="self-end pb-2 text-slate-500">行距沿用原样式</span>}
    </div>
    <details className="rounded-lg border border-slate-200 px-3 py-2">
      <summary className="cursor-pointer font-medium">缩进和制表位</summary>
      <p className="my-2 leading-5 text-slate-500">
        字符值以 1/100 字符为单位，同时指定时优先于缇值。首行和悬挂只能选一组。
      </p>
      <div className="grid grid-cols-2 gap-2">
        {([["left", "左缩进"], ["right", "右缩进"], ["firstLine", "首行"], ["hanging", "悬挂"]] as const)
          .flatMap(([key, name]) => (["Twips", "Chars"] as const).map(unit => (
            <Metric key={key + unit} label={name + (unit === "Twips" ? "（缇）" : "（百分之一字符）")}
              min={key === "left" || key === "right" ? -31680 : 0} {...bind(`${key}${unit}` as const)} />
          )))}
      </div>
      <div className="mt-2"><Field label="左对齐制表位（缇）">
        <input className={UI_INPUT_CLS} placeholder="从小到大，用逗号隔开" value={tabs}
          onChange={e => onTabs(e.target.value)} />
      </Field></div>
    </details>
    <MarkFields value={value.mark ?? {}} onChange={v => bind("mark").onChange(nonempty(v))}
      bold={bind("endMarkBold")} italic={bind("endMarkItalic")} />
    <details className="rounded-lg border border-slate-200 px-3 py-2">
      <summary className="cursor-pointer font-medium">分页、文字对齐和间距</summary>
      <div className="mt-3 grid grid-cols-2 gap-2">
        <Choice label="独立分页符高亮" choices={{ none: "取消高亮" }} {...bind("breakHighlight")} />
        <Choice label="文字对齐" choices={{ auto: "自动", baseline: "基线", top: "靠上", bottom: "靠下", center: "居中" }}
          {...bind("textAlignment")} />
        <Field label="段落底色">
          <input className={UI_INPUT_CLS} placeholder="#RRGGBB 或 none" value={value.fill ?? ""}
            onChange={e => bind("fill").onChange(e.target.value || undefined)} />
        </Field>
        {(Object.keys(toggles) as (keyof typeof toggles)[]).map(key =>
          <Flag key={key} label={toggles[key]} {...bind(key)} />
        )}
      </div>
    </details>
  </>;
}
