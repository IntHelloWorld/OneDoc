import { useEffect, useLayoutEffect, useMemo, useState, type ReactNode } from "react";
import {
  ArrowRight, BookOpenText, Check, ChevronDown, ClipboardPaste, Copy, File, FilePlus2, FileText,
  FolderClosed, List, ListOrdered, Plus, Redo2, RefreshCw, Table2, Undo2, X,
} from "lucide-react";
import { Dialog } from "../dialogs";
import { blockName, nextBlockId, textRoles, type TextRole } from "./changes";
import { EditableBlock, LocalImage } from "./EditableBlock";
import { parsePaste } from "./paste";
import type { Writer } from "./useWriter";
import "./writer.css";

type Props = { writer: Writer };

export function DocumentList({ writer: w, sample, writing, sampleName, show }: Props & {
  sample: boolean; writing: boolean; sampleName: string; show: (sample: boolean) => void;
}) {
  const current = w.doc.id;
  return <nav className="sources" aria-label="文档列表">
    <button data-action="new-document" className="new-document" disabled={w.busy}
      onClick={() => { show(false); w.create(); }}><FilePlus2 size={16} />新建文档</button>
    <div className="collection-title">
      <h2><FolderClosed size={15} />文档列表</h2>
      <button aria-label="刷新文档列表" title="刷新文档列表" disabled={w.busy} onClick={() => void w.reload()}>
        <RefreshCw size={14} />
      </button>
    </div>
    <button data-action="empty" data-document-id={current} aria-pressed={writing && !sample}
      title={w.doc.name} onClick={() => show(false)}>
      <File size={16} /><span>{w.doc.name.trim() ? w.doc.name : "未命名文档"}</span>
      {w.dirty && <i title="未保存" />}
    </button>
    {w.library.entries.filter(e => e.id !== current).map(e =>
      <button key={e.id} data-document-id={e.id} title={e.name} disabled={w.busy}
        onClick={() => { show(false); w.open(e.id); }}><FileText size={16} /><span>{e.name}</span></button>,
    )}
    <button data-action="sample" aria-pressed={writing && sample} onClick={() => show(true)}>
      <BookOpenText size={16} />{sampleName}<span className="tag">示例</span>
    </button>
    {w.library.issues.length > 0 && <details>
      <summary>有 {w.library.issues.length} 份文档无法读取</summary>
      {w.library.issues.map((issue, i) => <p key={i}>{issue}</p>)}
    </details>}
  </nav>;
}

function PasteDialog({ writer: w, initial }: Props & { initial: string }) {
  const [mode, setMode] = useState<"plain" | "markdown">("plain");
  const [value, setValue] = useState(initial);
  const parsed = useMemo(() => parsePaste(value, mode, nextBlockId), [value, mode]);
  const cancel = () => { w.setProblem(""); w.setPaste(undefined); };
  return <Dialog title="粘贴内容" onCancel={cancel}>
    <div className="paste-panel">
      <div className="display-mode">
        <button aria-pressed={mode === "plain"} onClick={() => setMode("plain")}>纯文本</button>
        <button aria-pressed={mode === "markdown"} onClick={() => setMode("markdown")}>Markdown</button>
      </div>
      <label className="dialog-field">
        <textarea rows={9} aria-label="待粘贴内容" autoFocus value={value}
          placeholder={mode === "plain" ? "在此粘贴文字，保留空行和换行" : "支持一至三级标题、列表和管道表格"}
          onChange={e => { w.setProblem(""); setValue(e.currentTarget.value); }} />
      </label>
      {value && <>
        <p data-paste-count>将{w.insertion ? "在第 " + w.insertion + " 块之后" : "在开头"}插入 {parsed.blocks.length} 个内容块</p>
        <div className="paste-roles">
          {parsed.blocks.slice(0, 16).map(b => <span key={b.id}>{blockName(b)}</span>)}
          {parsed.blocks.length > 16 && "…"}
        </div>
        {parsed.warnings.map(text => <p className="paste-warning" key={text}>{text}</p>)}
      </>}
      {w.problem && <p className="issue" role="alert">{w.problem}</p>}
      <div className="dialog-actions">
        <button className="secondary" onClick={cancel}>取消</button>
        <button className="primary" disabled={!value.length || !parsed.blocks.length}
          data-action="apply-paste" onClick={() => w.pasteBlocks(parsed.blocks)}>插入正文</button>
      </div>
    </div>
  </Dialog>;
}

function SaveCopy({ writer: w, name }: Props & { name: string }) {
  const cancel = () => { w.setCopyName(undefined); w.setProblem(""); };
  return <Dialog title="另存为新文档" onCancel={cancel} busy={w.busy}>
    <form onSubmit={event => { event.preventDefault(); void w.save(name); }}>
      <label className="dialog-field">新文档名称
        <input value={name} autoFocus readOnly={w.busy} onFocus={e => e.currentTarget.select()}
          onChange={e => w.setCopyName(e.currentTarget.value)} />
      </label>
      {w.problem && <p role="alert" className="issue">{w.problem}</p>}
      <div className="dialog-actions">
        <button className="secondary" type="button" disabled={w.busy} onClick={cancel}>取消</button>
        <button className="primary" data-action="save-copy" disabled={w.busy}>保存副本</button>
      </div>
    </form>
  </Dialog>;
}

export function WriterDialogs({ writer: w }: Props) {
  return <>
    {w.paste !== undefined && <PasteDialog writer={w} initial={w.paste} />}
    {w.copyName !== undefined && <SaveCopy writer={w} name={w.copyName} />}
    {w.dialog}
  </>;
}

export function WriterNotice({ writer: w }: Props) {
  if (!w.problem || w.copyName !== undefined || w.paste !== undefined) return null;
  return <div className="writer-notice issue" role="alert">
    {w.problem}<button onClick={() => w.setProblem("")} aria-label="关闭提示"><X size={15} /></button>
  </div>;
}

function Tools({ writer: w, extra }: Props & { extra: ReactNode }) {
  const beginPaste = () => { w.setProblem(""); w.setPaste(""); };
  const copy = () => { w.setProblem(""); w.setCopyName(Array.from(w.doc.name).slice(0, 77).join("") + " 副本"); };
  return <fieldset className="writer-tools" disabled={w.busy} aria-label="编辑工具">
    <button title="撤销 (Ctrl+Z)" aria-label="撤销" data-action="undo" disabled={!w.history.past.length} onClick={w.undo}>
      <Undo2 size={16} />
    </button>
    <button title="重做 (Ctrl+Y)" aria-label="重做" data-action="redo" disabled={!w.history.future.length} onClick={w.redo}>
      <Redo2 size={16} />
    </button>
    <i />
    <button data-action="paste" onClick={beginPaste}><ClipboardPaste size={16} />粘贴</button>
    <label className="add-text">
      <Plus size={15} />插入段落<ChevronDown size={13} />
      <select aria-label="插入段落类型" value="" onChange={e => {
        const role = e.currentTarget.value;
        if (!Object.hasOwn(textRoles, role)) throw new Error("未知段落类型");
        w.insert(role as TextRole);
      }}>
        <option value="" disabled>插入到当前块之后</option>
        {Object.entries(textRoles).map(([key, value]) => <option key={key} value={key}>{value}</option>)}
      </select>
    </label>
    <button data-action="insert-list" title="无序列表" aria-label="无序列表" onClick={() => w.insert("list")}><List size={16} /></button>
    <button data-action="insert-ordered" title="有序列表" aria-label="有序列表"
      onClick={() => w.insert("ordered")}><ListOrdered size={16} /></button>
    <button data-action="insert-table" onClick={() => w.insert("table")}><Table2 size={16} />表格</button>
    <LocalImage writer={w} />
    {extra}
    <button data-action="copy-document" onClick={copy}><Copy size={15} />另存为</button>
  </fieldset>;
}

function Blank({ writer, openSample }: Props & { openSample: () => void }) {
  return <div className="blank">
    <div className="blank-illustration" aria-hidden="true">
      <div className="paper-shadow" />
      <div className="paper-icon"><i /><i /><i /><i /></div>
      <span><Check size={20} strokeWidth={3} /></span>
    </div>
    <h1>空白文档</h1>
    <p>从一段文字开始，或粘贴已有的纯文本和 Markdown。</p>
    <div className="begin-writing">
      <button className="primary" data-action="start-writing" onClick={() => writer.insert("paragraph")}>
        开始写作<ArrowRight size={16} />
      </button>
      <button className="secondary" onClick={openSample}><BookOpenText size={16} />查看示例</button>
    </div>
  </div>;
}

export function useWriterShortcuts(w: Writer, active: boolean) {
  // Commit the matching shortcut handler before a saved or reviewed revision can receive input.
  useLayoutEffect(() => {
    if (!active) return;
    function onKey(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || document.querySelector("dialog[open]")) return;
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
      const key = event.key.toLowerCase();
      if (!["s", "z", "y"].includes(key)) return;
      if (key !== "s" && event.target instanceof HTMLElement && event.target.closest(".assistant")) return;
      event.preventDefault();
      if (w.busy) return;
      if (key === "s") {
        const before = document.activeElement;
        const field = before instanceof HTMLTextAreaElement || before instanceof HTMLInputElement ? before : undefined;
        const start = field?.selectionStart;
        const end = field?.selectionEnd;
        void w.save().then(() => requestAnimationFrame(() => {
          if (!field?.isConnected || document.activeElement !== document.body || document.querySelector("dialog[open]")) return;
          field.focus({ preventScroll: true });
          if (start != null && end != null) field.setSelectionRange(start, end);
        }));
      }
      else if (key === "y" || event.shiftKey) w.redo();
      else w.undo();
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [w, active]);
}

export function WritingDesk({ writer: w, openSample, extra, panel }: Props & {
  openSample: () => void; extra: ReactNode; panel: ReactNode;
}) {
  useLayoutEffect(() => {
    if (!w.focus) return;
    const element = document.getElementById("block-" + w.focus.id);
    if (!element) return;
    const control = element.querySelector<HTMLElement>("[data-editor]")!;
    control.focus({ preventScroll: true });
    if (control instanceof HTMLTextAreaElement) control.setSelectionRange(0, 0);
    element.scrollIntoView({ block: "nearest", behavior: "instant" });
  }, [w.focus]);

  useEffect(() => {
    function onPaste(event: ClipboardEvent) {
      if (w.busy || event.defaultPrevented || document.querySelector("dialog[open]")) return;
      if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return;
      const input = event.clipboardData?.getData("text/plain");
      if (input) {
        event.preventDefault();
        w.setProblem("");
        w.setPaste(input);
      }
    }
    document.addEventListener("paste", onPaste);
    return () => {
      document.removeEventListener("paste", onPaste);
    };
  }, [w]);

  return <>
    <Tools writer={w} extra={extra} />
    <div className="writing-area">
      <div className="canvas writer-canvas" key={w.doc.id}>
        <article className="sheet writer-sheet" data-document={w.doc.blocks.length ? "draft" : "empty"}>
          <fieldset className="editable-area" disabled={w.busy}>
            {w.doc.blocks.length === 0 ? <Blank writer={w} openSample={openSample} /> : <>
              {w.doc.blocks.map((block, index) =>
                <EditableBlock writer={w} block={block} key={block.id} index={index} />,
              )}
              <button className="append" data-action="append" onClick={() => w.insert("paragraph", true)}><Plus size={15} />添加段落</button>
            </>}
          </fieldset>
        </article>
      </div>
      {panel}
    </div>
  </>;
}
