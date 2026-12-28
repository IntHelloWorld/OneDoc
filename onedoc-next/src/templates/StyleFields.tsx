import type { Font, Group, Template } from "../model";
import { alignment, borders, outlines, paperSizes, roleNames, type Section } from "./style";
import type { TemplateEditorState } from "./useTemplateEditor";

function NumberField({ name, value, change, min = 0, max, step = 1 }: {
  name: string;
  value: number;
  change: (n: number) => void;
  min?: number;
  max: number;
  step?: number | "any";
}) {
  const invalid = !Number.isFinite(value) || value < min || value > max ||
    (step !== "any" && !Number.isInteger(value / step));
  return <label>{name}
    <input type="number" min={min} max={max} step={step} value={Number.isFinite(value) ? value : ""}
      aria-invalid={invalid} onChange={e => change(e.currentTarget.valueAsNumber)} />
  </label>;
}

function Choice<T extends string>({ name, values, selected, change }: {
  name: string;
  values: Record<T, string>;
  selected: T;
  change: (value: T) => void;
}) {
  return <label>{name}
    <select value={selected} onChange={e => {
      const next = e.currentTarget.value;
      if (!Object.hasOwn(values, next)) throw new Error("无效选项");
      change(next as T);
    }}>
      {(Object.keys(values) as T[]).map(key => <option key={key} value={key}>{values[key]}</option>)}
    </select>
  </label>;
}

function Toggle({ name, value, change }: {
  name: string; value: boolean; change: (checked: boolean) => void;
}) {
  return <label className="style-toggle"><input type="checkbox" checked={value}
    onChange={e => change(e.currentTarget.checked)} />{name}</label>;
}

export function FontLists() {
  return <>
    <datalist id="cjk-fonts">
      {["宋体", "黑体", "微软雅黑", "楷体", "仿宋", "等线", "新宋体"].map(v => <option key={v} value={v} />)}
    </datalist>
    <datalist id="latin-fonts">
      {["Times New Roman", "Arial", "Calibri", "Cambria", "Georgia", "Segoe UI"].map(v => <option key={v} value={v} />)}
    </datalist>
  </>;
}

function Typeface({ font, change, legend }: { font: Font; change: (next: Font) => void; legend?: string }) {
  return <fieldset className="style-fields">
    {legend && <legend>{legend}</legend>}
    <label>中文字体<input value={font.cjk} list="cjk-fonts"
      onChange={e => change({ ...font, cjk: e.currentTarget.value })} /></label>
    <label>西文字体<input value={font.latin} list="latin-fonts"
      onChange={e => change({ ...font, latin: e.currentTarget.value })} /></label>
    <NumberField name="字号（磅）" min={5} max={72} step={0.5} value={font.sizePt}
      change={sizePt => change({ ...font, sizePt })} />
    <Choice name="对齐方式" values={alignment} selected={font.align} change={align => change({ ...font, align })} />
    <Toggle name="加粗" value={font.bold} change={bold => change({ ...font, bold })} />
  </fieldset>;
}

const margins = { topMm: "上", bottomMm: "下", leftMm: "左", rightMm: "右" };

function GlobalFields({ editor, section }: { editor: TemplateEditorState; section: "numbering" | "page" }) {
  const { draft, edit } = editor;
  const { numbering, page } = draft;
  if (section === "numbering") return <div className="style-fields">
    <Choice name="标题编号" values={outlines} selected={numbering.headings}
      change={headings => edit({ ...draft, numbering: { ...numbering, headings } })} />
    <div className="number-toggles">
      <Toggle name="自动编号图题" value={numbering.figures}
        change={figures => edit({ ...draft, numbering: { ...numbering, figures } })} />
      <Toggle name="自动编号表题" value={numbering.tables}
        change={tables => edit({ ...draft, numbering: { ...numbering, tables } })} />
    </div>
  </div>;
  return <>
    <div className="style-fields">
      <Choice name="纸张" values={paperSizes} selected={page.paper}
        change={paper => edit({ ...draft, page: { ...page, paper } })} />
    </div>
    <div className="style-fields">
      {(Object.keys(margins) as (keyof typeof margins)[]).map(key =>
        <NumberField name={margins[key] + "边距（毫米）"} key={key} max={100} value={page[key]}
          change={mm => edit({ ...draft, page: { ...page, [key]: mm } })} />,
      )}
    </div>
  </>;
}

type Spacing = Pick<Template["groups"]["body"], "beforePt" | "afterPt">;

function ParagraphSpace({ value, patch }: { value: Spacing; patch: (settings: Partial<Spacing>) => void }) {
  return <>
    <NumberField name="段前（磅）" max={144} value={value.beforePt} change={beforePt => patch({ beforePt })} />
    <NumberField name="段后（磅）" max={144} value={value.afterPt} change={afterPt => patch({ afterPt })} />
  </>;
}

function RoleFields({ editor, role }: { editor: TemplateEditorState; role: Group }) {
  const { groups } = editor.draft;
  const commit = (value: typeof groups[typeof role]) => editor.changeGroup(role, { ...groups, [role]: value });
  switch (role) {
    case "title":
    case "figureCaption":
    case "tableCaption":
      return <Typeface font={groups[role]} change={commit} />;
    case "body": {
      const body = groups.body;
      return <>
        <Typeface font={body.font} change={font => commit({ ...body, font })} />
        <div className="style-fields">
          <NumberField name="行距（倍）" min={1} max={3} step="any" value={body.lineSpacing}
            change={lineSpacing => commit({ ...body, lineSpacing })} />
          <NumberField name="首行缩进（字符）" max={8} step="any" value={body.firstLineChars}
            change={firstLineChars => commit({ ...body, firstLineChars })} />
          <ParagraphSpace value={body} patch={settings => commit({ ...body, ...settings })} />
        </div>
      </>;
    }
    case "heading1":
    case "heading2":
    case "heading3": {
      const item = groups[role];
      return <>
        <Typeface font={item.font} change={font => commit({ ...item, font })} />
        <div className="style-fields">
          <ParagraphSpace value={item} patch={settings => commit({ ...item, ...settings })} />
          <NumberField name="左缩进（磅）" max={72} value={item.indentPt}
            change={indentPt => commit({ ...item, indentPt })} />
        </div>
      </>;
    }
    case "table": {
      const table = groups.table;
      return <>
        <Typeface legend="表头" font={table.header} change={header => commit({ ...table, header })} />
        <Typeface legend="数据单元格" font={table.cell} change={cell => commit({ ...table, cell })} />
        <div className="style-fields">
          <Choice name="表格边框" values={borders} selected={table.border} change={border => commit({ ...table, border })} />
        </div>
      </>;
    }
  }
}

export function StyleFields({ editor, section }: { editor: TemplateEditorState; section: Section }) {
  const role = section === "numbering" || section === "page" ? undefined : section;
  const problem = editor.errors.get(section);
  return <div className="section-content" id={"group-" + section}>
    {section === "numbering" || section === "page"
      ? <GlobalFields editor={editor} section={section} />
      : <RoleFields editor={editor} role={section} />}
    {problem && <p className="issue" role="alert">{problem}</p>}
    {role && <div className="style-actions">
      <button onClick={() => editor.restore(role)} title={"恢复" + roleNames[role] + "的预设格式"}>恢复默认</button>
      {editor.draft.review[role] === "unused"
        ? <button onClick={() => editor.review(role, "pending")}>重新启用</button>
        : <button disabled={!!problem} onClick={() => editor.review(role, "unused")}>标为未使用</button>}
      {editor.draft.review[role] === "confirmed"
        ? <button className="secondary" onClick={() => editor.review(role, "pending")}>撤销确认</button>
        : <button className="primary" disabled={!!problem} onClick={() => editor.review(role, "confirmed")}>确认本组</button>}
    </div>}
  </div>;
}
