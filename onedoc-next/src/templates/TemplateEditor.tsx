import { useLayoutEffect, useRef } from "react";
import {
  Check, CheckCircle2, ChevronDown, ChevronRight, Copy, FileText, Heading1, Heading2, Heading3,
  Image, Info, LayoutTemplate, ListOrdered, Pilcrow, RefreshCw, Save, Settings2, Table2, Text, Type,
} from "lucide-react";
import { Dialog } from "../dialogs";
import { WordPreview } from "../WordPreview";
import { FontLists, StyleFields } from "./StyleFields";
import { describeSection, roles, sections, states, type Section } from "./style";
import type { TemplateEditorState } from "./useTemplateEditor";
import "./templates.css";

type Props = { editor: TemplateEditorState };

const icons = {
  title: Type, heading1: Heading1, heading2: Heading2, heading3: Heading3, body: Pilcrow,
  table: Table2, figureCaption: Image, tableCaption: Text, numbering: ListOrdered, page: FileText,
};

export function TemplateList({ editor: e }: Props) {
  return <nav className="template-list" aria-label="模板列表">
    <h2>内置模板</h2>
    {e.presets.map(t => <button key={t.id} data-template={t.id} aria-pressed={e.draft.id === t.id}
      disabled={e.busy} onClick={() => e.select(t.id)}>
      <LayoutTemplate size={16} />{t.name}
    </button>)}
    <div className="collection-title">
      <h2>我的模板</h2>
      <button aria-label="重新读取模板库" title="重新读取模板库" onClick={e.reload} disabled={e.busy}>
        <RefreshCw size={14} />
      </button>
    </div>
    {e.catalog.entries.map(({ template: t }) => <button key={t.id} title={t.name} data-template={t.id}
      aria-pressed={e.draft.id === t.id} disabled={e.busy} onClick={() => e.select(t.id)}>
      <FileText size={16} /><span>{t.name}</span>
    </button>)}
    {!e.catalog.entries.length && <p>打开内置模板，保存副本后即可在这里继续编辑。</p>}
    {e.catalog.issues.length > 0 && <details>
      <summary>有 {e.catalog.issues.length} 项无法读取</summary>
      {e.catalog.issues.map((issue, i) => <p key={i}>{issue}</p>)}
    </details>}
    {e.problem && <p role="alert" className="issue">{e.problem}</p>}
  </nav>;
}

function SectionRow({ editor, section }: Props & { section: Section }) {
  const { draft, expand, errors } = editor;
  const expanded = editor.section === section;
  const Icon = icons[section];
  const state = section !== "numbering" && section !== "page" ? draft.review[section] : undefined;
  const summary = describeSection(draft, section);
  const row = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (expanded) row.current!.scrollIntoView({ block: "nearest" });
  }, [expanded]);

  return <div className="style-group" data-section={section} data-review={state} ref={row}>
    <button className="toggle-group" onClick={() => expand(expanded ? undefined : section)}
      aria-expanded={expanded} aria-controls={expanded ? "group-" + section : undefined}>
      <Icon size={17} />
      <strong>{sections[section]}</strong>
      {errors.has(section)
        ? <span className="issue">请检查</span>
        : state && <span className="review-mark">{state === "confirmed" && <Check size={13} />}{states[state]}</span>}
      {expanded ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
    </button>
    {expanded ? <StyleFields editor={editor} section={section} />
      : <div className="group-summary" title={summary}>
          {summary.split("\n").map(line => <span key={line}>{line}</span>)}
        </div>}
  </div>;
}

function SaveDialog({ editor: e }: Props) {
  const { naming, counts, setNaming, saving } = e;
  if (!naming) return null;
  const cancel = () => setNaming(undefined);
  return <Dialog title={naming.mode === "update" ? "保存模板更改" : "另存为新模板"} onCancel={cancel} busy={saving}>
    <form onSubmit={event => { event.preventDefault(); void e.save(); }}>
      <label className="dialog-field">模板名称
        <input autoFocus value={naming.name} readOnly={saving} onFocus={event => event.target.select()}
          onChange={event => setNaming({ ...naming, name: event.currentTarget.value, error: "" })} />
      </label>
      <p>保存格式和确认进度，示例正文不会写入模板。{counts.pending > 0 && "还有 " + counts.pending + " 组待确认。"}</p>
      {naming.error && <p role="alert" className="issue">{naming.error}</p>}
      <div className="dialog-actions">
        <button type="button" className="secondary" onClick={cancel} disabled={saving}>取消</button>
        <button type="submit" data-action="save-template" className="primary" disabled={saving}>
          {saving ? "正在保存…" : "保存模板"}
        </button>
      </div>
    </form>
  </Dialog>;
}

export function TemplateEditor({ editor: e, sampleName }: Props & { sampleName: string }) {
  const { draft, counts } = e;
  const invalid = e.errors.size > 0;
  return <>
    <header className="template-header">
      <span>样式模板</span><ChevronRight size={15} />
      <strong title={draft.name}>{draft.name}</strong>
      {!e.custom && <span className="tag">内置模板</span>}
      {e.dirty ? <small>未保存</small>
        : e.notice && <small role="status"><CheckCircle2 size={14} />{e.notice}</small>}
      <div className="template-commands">
        {e.custom && <button className="secondary" data-action="duplicate-template" disabled={e.busy || invalid}
          onClick={() => e.beginSave("create")}><Copy size={15} />另存为</button>}
        <button className="primary" data-action="name-template" disabled={e.busy || invalid}
          onClick={() => e.beginSave(e.custom ? "update" : "create")}>
          <Save size={16} />{e.custom ? "保存更改" : "保存副本"}
        </button>
      </div>
    </header>
    <div className="template-editor">
      <section className="style-panel" aria-label="模板设置">
        <div className="review-progress">
          <div><h2><Settings2 size={17} />样式确认</h2>
            <span aria-live="polite" data-progress>
              {counts.total === 0 ? "无需确认" : "已确认 " + counts.confirmed + " / " + counts.total}
            </span>
          </div>
          {counts.total > 0 && <progress aria-label="样式确认进度" value={counts.confirmed} max={counts.total} />}
          {invalid && <p className="issue">请先修正{[...e.errors.keys()].map(k => sections[k]).join("、")}的设置。</p>}
        </div>
        <fieldset className="section-list" key={draft.id} disabled={e.busy} aria-busy={e.busy}>
          <FontLists />
          {roles.map(role => <SectionRow key={role} editor={e} section={role} />)}
          <h3>全局设置</h3>
          <SectionRow editor={e} section="numbering" />
          <SectionRow editor={e} section="page" />
        </fieldset>
      </section>
      <div className="template-print">
        <div className="example-note"><Info size={15} />预览使用示例《{sampleName}》，修改格式不会改变已有文档。</div>
        <WordPreview preview={e.preview} disabled={invalid} />
      </div>
    </div>
    {e.dialog}
    <SaveDialog editor={e} />
  </>;
}
