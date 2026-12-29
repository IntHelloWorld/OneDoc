import { useEffect, useMemo, useState } from "react";
import {
  ChevronDown, ChevronRight, ClipboardCopy, FileDown, FileText, Files, HardDrive, LayoutTemplate, ListTree, PanelsTopLeft,
  Save, Settings, TriangleAlert, X,
} from "lucide-react";
import { openWorkspace, type Workspace } from "./desktop";
import { assertNever, type DocBlock, type Template } from "./model";
import { useAssistant } from "./assistant/useAssistant";
import { PiSettings, usePiConnection } from "./agent/PiSettings";
import { AgentButton, AgentPanel } from "./agent/AgentPanel";
import { useAgent } from "./agent/useAgent";
import { AssistantButton, AssistantPanel } from "./assistant/AssistantPanel";
import { ConnectionSettings } from "./assistant/ConnectionSettings";
import { CloseGuard } from "./dialogs";
import { TemplateEditor, TemplateList } from "./templates/TemplateEditor";
import { useTemplateEditor } from "./templates/useTemplateEditor";
import { DocumentList, useWriterShortcuts, WriterDialogs, WriterNotice, WritingDesk } from "./writer/WritingDesk";
import { useWriter } from "./writer/useWriter";
import { numberBlocks } from "./numbering";
import { WordPreview, useWordPreview } from "./WordPreview";

type Screen = "documents" | "templates" | "settings";

function Block({ block, label }: { block: DocBlock; label?: string }) {
  const prefix = label && <span className="block-label">{label} </span>;
  switch (block.type) {
    case "title": return <h1>{block.text}</h1>;
    case "heading": {
      const Heading = (["h2", "h3", "h4"] as const)[block.level - 1];
      return <Heading>{prefix}{block.text}</Heading>;
    }
    case "paragraph": return <p>{block.text}</p>;
    case "list": {
      const List = block.ordered ? "ol" : "ul";
      return <List>{block.items.map((item, i) => <li key={i}>{item}</li>)}</List>;
    }
    case "table": return <table>
      {(label || block.caption) && <caption>{prefix}{block.caption}</caption>}
      <thead><tr>{block.rows[0].map((cell, i) => <th key={i}>{cell}</th>)}</tr></thead>
      <tbody>{block.rows.slice(1).map((row, i) =>
        <tr key={i}>{row.map((cell, j) => <td key={j}>{cell}</td>)}</tr>,
      )}</tbody>
    </table>;
    case "image": return <figure>
      <img src={`data:${block.mime};base64,${block.data}`} alt={block.caption} />
      {(label || block.caption) && <figcaption>{prefix}{block.caption}</figcaption>}
    </figure>;
    default: return assertNever(block);
  }
}

function Outline({ blocks, labels, jump }: {
  blocks: DocBlock[]; labels: ReadonlyMap<string, string>; jump: (id: string) => void;
}) {
  const headings = blocks.filter(block => block.type === "heading");
  if (!headings.length) return null;
  return <nav className="outline" aria-label="文档大纲">
    <h2><ListTree size={15} />文档大纲</h2>
    {headings.map(heading => (
      <button
        key={heading.id}
        className={`level-${heading.level}`}
        onClick={() => jump(heading.id)}
      >{labels.has(heading.id) && <span>{labels.get(heading.id)}</span>}{heading.text || "未填写标题"}</button>
    ))}
  </nav>;
}

function Storage({ paths }: { paths: Workspace["paths"] }) {
  return <section className="details" aria-label="设置">
    <div className="eyebrow"><HardDrive size={16} />本机存储</div>
    <h1>数据位置</h1>
    <p>OneDoc Next 在本机单独存放文档、样式模板和恢复数据。</p>
    <dl>
      <div><dt>我的文档</dt><dd>{paths.documents}</dd></div>
      <div><dt>样式模板</dt><dd>{paths.templates}</dd></div>
      <div><dt>恢复目录</dt><dd>{paths.recovery}</dd></div>
    </dl>
  </section>;
}

function PresetPicker({ value, choices, onChange, disabled }: {
  value: Template;
  choices: Template[];
  disabled: boolean;
  onChange: (next: Template) => void;
}) {
  const current = choices.find(t => t.id === value.id);
  const same = current === value || JSON.stringify(current) === JSON.stringify(value);
  return <label className="preset-picker">
    <LayoutTemplate size={16} />
    <select disabled={disabled} aria-label="选择样式模板" value={same ? value.id : ""} onChange={event => {
      const next = choices.find(template => template.id === event.target.value);
      if (!next) throw new Error("模板不存在");
      onChange(next);
    }}>
      {!same && <option value="" disabled>{value.name}（文档版本）</option>}
      {choices.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
    </select>
    <ChevronDown size={14} />
  </label>;
}

export function Library({ workspace }: { workspace: Workspace }) {
  const editor = useTemplateEditor(workspace);
  const writer = useWriter(workspace);
  const assistant = useAssistant(writer);
  const pi = usePiConnection();
  const [screen, setScreen] = useState<Screen>("documents");
  const [sample, setSample] = useState(false);
  const [sampleTemplate, setSampleTemplate] = useState(workspace.sample.template);
  const example = useMemo(() => ({ ...workspace.sample, template: sampleTemplate }), [workspace, sampleTemplate]);
  const sampleLabels = useMemo(() => numberBlocks(example.blocks, sampleTemplate.numbering), [example, sampleTemplate]);
  const current = sample ? example : writer.doc;
  const labels = sample ? sampleLabels : writer.labels;
  const [print, setPrint] = useState(false);
  const preview = useWordPreview(current);
  const [delivering, setDelivering] = useState(false);
  const writing = screen === "documents";
  const agent = useAgent(writer, pi.client, writing && !sample && !print && !assistant.visible);
  function toggleAssistant() {
    if (agent.visible) agent.toggle();
    assistant.toggle();
  }
  function toggleAgent() {
    if (assistant.job) assistant.reject();
    if (assistant.visible) assistant.toggle();
    agent.toggle();
  }
  useWriterShortcuts(writer, writing && !sample && !delivering);
  const open = (showSample: boolean) => {
    setSample(showSample);
    setScreen("documents");
    setPrint(false);
  };
  const showWord = () => {
    setPrint(true);
    if (preview.phase === "empty") void preview.refresh();
  };
  const dirty: string[] = [];
  if (editor.dirty || editor.naming) dirty.push("样式模板");
  if (writer.dirty || writer.copyName !== undefined || writer.paste !== undefined) dirty.push("当前文档");

  return <div className={"shell screen-" + screen}>
    <CloseGuard dirty={dirty} busy={editor.saving || writer.busy || delivering} />
    <WriterDialogs writer={writer} />
    <aside className="sidebar">
      <div className="brand"><img src="/onedoc.svg" alt="" />OneDoc <span>Next</span></div>
      <nav className="navigation" aria-label="工作区">
        <button data-action="documents" aria-current={writing ? "page" : undefined} onClick={() => open(false)}>
          <Files size={18} />我的文档
        </button>
        <button data-action="templates" aria-current={screen === "templates" ? "page" : undefined}
          onClick={() => {
            setScreen("templates");
            if (editor.preview.phase === "empty" && !editor.errors.size) void editor.preview.refresh();
          }}><LayoutTemplate size={18} />样式模板</button>
      </nav>
      <div className="side-content">
        {screen === "templates" ? <TemplateList editor={editor} /> : <>
          <DocumentList writer={writer} sample={sample} writing={writing} sampleName={workspace.sample.name} show={open} />
          {writing && !print && <Outline blocks={current.blocks} labels={labels}
            jump={sample ? id => document.getElementById("block-" + id)!.focus() : writer.jump} />}
        </>}
      </div>
      <button data-action="settings" aria-current={screen === "settings" ? "page" : undefined}
        onClick={() => setScreen("settings")}><Settings size={18} />设置</button>
    </aside>
    <main>
      {screen === "templates" && <TemplateEditor editor={editor} sampleName={workspace.sample.name} />}
      {screen === "settings" && <>
        <header><span>设置</span></header>
        <div className="canvas settings-canvas">
          <PiSettings connection={pi} />
          <ConnectionSettings provider={assistant.provider} change={provider => {
            assistant.configure(provider);
            if (provider) {
              if (!assistant.visible) toggleAssistant();
              open(false);
            }
          }} />
          <Storage paths={workspace.paths} />
        </div>
      </>}
      {writing && <>
        <header className="document-header">
          {sample ? <>
            <span>我的文档</span><ChevronRight size={15} />
            <strong>{current.name}</strong><span className="tag">只读示例</span>
          </> : <>
            <input className="document-name" aria-label="文档名称" value={current.name} title={current.name}
              placeholder="文档名称" aria-invalid={!writer.nameValid} readOnly={writer.busy}
              onChange={e => writer.rename(e.currentTarget.value)} />
            <span className="file-state" role="status">{writer.operation ||
              (writer.dirty ? "未保存" : writer.revision ? "已保存" : "新文档")}</span>
          </>}
          <div className="display-mode">
            <button data-action="structure" aria-pressed={!print} onClick={() => setPrint(false)}>
              <FileText size={15} />{sample ? "正文结构" : "编辑正文"}
            </button>
            <button data-action="word" aria-pressed={print} onClick={showWord}
              disabled={!current.blocks.length || writer.busy}>
              <PanelsTopLeft size={15} />Word 预览
            </button>
          </div>
          <PresetPicker value={current.template} choices={editor.choices} disabled={writer.busy}
            onChange={sample ? setSampleTemplate : writer.applyTemplate} />
          {!sample && <button className="primary save-button" data-action="save-document"
            disabled={writer.busy} onClick={() => void writer.save()} title="保存 (Ctrl+S)">
            <Save size={16} />保存
          </button>}
        </header>
        {!sample && <WriterNotice writer={writer} />}
        {print ? <WordPreview preview={preview} disabled={writer.busy || delivering}
          delivery={sample ? undefined : {
            document: current, selected: writer.selected, back: () => setPrint(false), onActivity: setDelivering,
          }}
        /> :
          sample ? <div className="canvas">
            <article data-document="sample" className="sheet">
              {current.blocks.map(block =>
                <div key={block.id} id={"block-" + block.id} data-block-id={block.id} tabIndex={-1}>
                  <Block block={block} label={labels.get(block.id)} />
                </div>,
              )}
            </article>
          </div> : <WritingDesk writer={writer} openSample={() => open(true)}
            extra={<>
              <AssistantButton assistant={assistant} toggle={toggleAssistant} />
              <AgentButton state={agent} toggle={toggleAgent} />
            </>}
            panel={agent.visible ? <AgentPanel state={agent} profile={pi.client ? pi.view.profile : undefined} issue={pi.view.issue}
              settings={() => setScreen("settings")} /> :
              <AssistantPanel assistant={assistant} busy={writer.busy} settings={() => setScreen("settings")} />}
          />}
        {!print && <footer>
          <span>{current.blocks.length} 个内容块</span>
          <span>{current.template.page.paper.toUpperCase()}</span>
          {sample ? <span>正文结构 · 实际分页请查看 Word 预览</span>
            : writer.selected ? <button onClick={writer.clearSelection} data-action="clear-selection">
              已选第 {writer.selected.first + 1} 至 {writer.selected.last + 1} 块<X size={13} />
            </button> : <span>{current.blocks.length ? "回车分段 · Shift + 回车换行 · 点击块号选择" : "正文结构"}</span>}
          {!sample && current.blocks.length > 0 &&
            <button className="delivery-link" data-action="preview-delivery" onClick={showWord} disabled={writer.busy}>
              {writer.selected ? <><ClipboardCopy size={14} />预览并复制</> : <><FileDown size={14} />预览并导出</>}
            </button>}
        </footer>}
      </>}
    </main>
  </div>;
}

export function App() {
  const [workspace, setWorkspace] = useState<Workspace>();
  const [error, setError] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    openWorkspace().then(setWorkspace, (reason: unknown) =>
      setError(reason instanceof Error ? reason.message : String(reason)),
    );
  }, [attempt]);

  if (workspace) return <Library workspace={workspace} />;
  if (error !== undefined) return <div className="notice" role="alert">
    <TriangleAlert /><h1>无法打开文档库</h1><p>{error}</p>
    <button className="primary" onClick={() => {
      setError(undefined);
      setAttempt(value => value + 1);
    }}>重试</button>
  </div>;
  return <div className="notice" role="status">正在打开本地文档库…</div>;
}
