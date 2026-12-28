import { useEffect, useMemo, useState } from "react";
import {
  ArrowRight, BookOpenText, Check, ChevronDown, ChevronRight, File, Files, FileText, PanelsTopLeft,
  FolderClosed, HardDrive, LayoutTemplate, ListTree, Settings, TriangleAlert,
} from "lucide-react";
import { openWorkspace, type Workspace } from "./desktop";
import { assertNever, templateSchema, type DocBlock, type Font, type Group, type Template } from "./model";
import brief from "../resources/brief.json";
import { numberBlocks } from "./numbering";
import { WordPreview, useWordPreview } from "./WordPreview";

const briefTemplate = templateSchema.parse(brief);

type Screen = "documents" | "templates" | "settings";
type Source = "empty" | "sample";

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

function Outline({ blocks, labels }: { blocks: DocBlock[]; labels: ReadonlyMap<string, string> }) {
  const headings = blocks.filter(block => block.type === "heading");
  if (!headings.length) return null;
  return <nav className="outline" aria-label="文档大纲">
    <h2><ListTree size={15} />文档大纲</h2>
    {headings.map(heading => (
      <button
        key={heading.id}
        className={`level-${heading.level}`}
        onClick={() => document.getElementById(`block-${heading.id}`)!.focus()}
      >{labels.has(heading.id) && <span>{labels.get(heading.id)}</span>}{heading.text}</button>
    ))}
  </nav>;
}

function Blank({ openSample }: { openSample: () => void }) {
  return <div className="blank">
    <div className="blank-illustration" aria-hidden="true">
      <div className="paper-shadow" />
      <div className="paper-icon"><i /><i /><i /><i /></div>
      <span><Check size={20} strokeWidth={3} /></span>
    </div>
    <h1>空白文档</h1>
    <p>打开水质监测简报，查看标题、段落和表格如何组织在一起。</p>
    <button className="primary" onClick={openSample}>
      <BookOpenText size={17} />查看示例<ArrowRight size={16} />
    </button>
  </div>;
}

const groupNames: Record<Group, string> = {
  title: "文档标题", heading1: "一级标题", heading2: "二级标题", heading3: "三级标题",
  body: "正文", table: "表格", figureCaption: "图题", tableCaption: "表题",
};
const alignment = { left: "左对齐", center: "居中", right: "右对齐", justify: "两端对齐" };
const outlines = { none: "无编号", decimal: "多级数字", chinese: "中文序号" };

function describeFont(font: Font) {
  return [font.cjk, font.latin, `${font.sizePt} 磅`, ...(font.bold ? ["加粗"] : []), alignment[font.align]].join(" · ");
}

function StyleSummary({ template }: { template: Template }) {
  const { page, groups } = template;
  return <section className="details" aria-label="样式详情">
    <div className="eyebrow"><LayoutTemplate size={16} />内置模板</div>
    <h1>{template.name}</h1>
    <dl>{(Object.keys(groupNames) as Group[]).map(key => {
      const group = groups[key];
      return <div key={key}>
        <dt>{groupNames[key]}</dt>
        <dd>{"header" in group
          ? <>表头　{describeFont(group.header)}<br />内容　{describeFont(group.cell)}</>
          : describeFont("font" in group ? group.font : group)}</dd>
      </div>;
    })}</dl>
    <h2>编号与页面</h2>
    <dl>
      <div><dt>标题编号</dt><dd>{outlines[template.numbering.headings]}</dd></div>
      <div><dt>纸张</dt><dd>{page.paper.toUpperCase()}</dd></div>
      <div><dt>页边距</dt><dd>上 {page.topMm} · 右 {page.rightMm} · 下 {page.bottomMm} · 左 {page.leftMm} 毫米</dd></div>
    </dl>
  </section>;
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

function PresetPicker({ value, report, onChange }: {
  value: Template;
  report: Template;
  onChange: (next: Template) => void;
}) {
  const choices = [report, briefTemplate];
  return <label className="preset-picker">
    <LayoutTemplate size={16} />
    <select aria-label="选择样式模板" value={value.id} onChange={event => {
      const next = choices.find(template => template.id === event.target.value);
      if (!next) throw new Error("模板不存在");
      onChange(next);
    }}>
      {choices.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
    </select>
    <ChevronDown size={14} />
  </label>;
}

const screens = { documents: "我的文档", templates: "样式模板", settings: "设置" };

export function Library({ workspace }: { workspace: Workspace }) {
  const [screen, setScreen] = useState<Screen>("documents");
  const [source, setSource] = useState<Source>("empty");
  const sample = source === "sample";
  const original = sample ? workspace.sample : workspace.document;
  const [templates, setTemplates] = useState({
    empty: workspace.document.template, sample: workspace.sample.template,
  });
  const template = templates[source];
  const current = useMemo(() => ({ ...original, template }), [original, template]);
  const labels = useMemo(() => numberBlocks(current.blocks, template.numbering), [current, template]);
  const [print, setPrint] = useState(false);
  const preview = useWordPreview(current);
  const writing = screen === "documents";
  const open = (value: Source) => {
    setSource(value);
    setScreen("documents");
    setPrint(false);
  };
  const showWord = () => {
    setPrint(true);
    if (preview.phase === "empty") void preview.refresh();
  };

  return <div className="shell">
    <aside className="sidebar">
      <div className="brand"><img src="/onedoc.svg" alt="" />OneDoc <span>Next</span></div>
      <nav className="navigation" aria-label="工作区">
        <button aria-current={writing ? "page" : undefined} onClick={() => setScreen("documents")}>
          <Files size={18} />我的文档
        </button>
        <button data-action="templates" aria-current={screen === "templates" ? "page" : undefined}
          onClick={() => setScreen("templates")}><LayoutTemplate size={18} />样式模板</button>
      </nav>
      <div className="side-content">
        <nav className="sources" aria-label="文档列表">
          <h2><FolderClosed size={15} />文档列表</h2>
          <button data-action="empty" aria-pressed={writing && !sample} onClick={() => open("empty")}>
            <File size={16} />{workspace.document.name}
          </button>
          <button data-action="sample" aria-pressed={writing && sample} onClick={() => open("sample")}>
            <FileText size={16} />{workspace.sample.name}<span className="tag">示例</span>
          </button>
        </nav>
        {writing && !print && <Outline blocks={current.blocks} labels={labels} />}
      </div>
      <button data-action="settings" aria-current={screen === "settings" ? "page" : undefined}
        onClick={() => setScreen("settings")}><Settings size={18} />设置</button>
    </aside>
    <main>
      <header>
        <span>{screens[screen]}</span>
        {writing && <>
          <ChevronRight size={15} />
          <strong>{current.name}</strong>
          {sample && <span className="tag">只读示例</span>}
          {sample && <div className="display-mode">
            <button data-action="structure" aria-pressed={!print} onClick={() => setPrint(false)}>
              <FileText size={15} />正文结构
            </button>
            <button data-action="word" aria-pressed={print} onClick={showWord}>
              <PanelsTopLeft size={15} />Word 预览
            </button>
          </div>}
        </>}
        {screen !== "settings" && <PresetPicker value={template} report={workspace.document.template}
          onChange={chosen => setTemplates({ ...templates, [source]: chosen })} />}
      </header>
      {writing && print ? <WordPreview preview={preview} /> :
      <div className="canvas" key={`${screen}-${source}`}>
        {writing && <article data-document={source} className="sheet">
          {current.blocks.length === 0
            ? <Blank openSample={() => open("sample")} />
            : current.blocks.map(block =>
              <div key={block.id} id={`block-${block.id}`} data-block-id={block.id} tabIndex={-1}>
                <Block block={block} label={labels.get(block.id)} />
              </div>,
            )}
        </article>}
        {screen === "templates" && <StyleSummary template={current.template} />}
        {screen === "settings" && <Storage paths={workspace.paths} />}
      </div>}
      {writing && !print && <footer>
        <span>{current.blocks.length} 个内容块</span>
        <span>{current.template.page.paper.toUpperCase()}</span>
        <span>{sample ? "正文结构 · 实际分页请查看 Word 预览" : "正文结构"}</span>
      </footer>}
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
