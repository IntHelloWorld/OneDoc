import { useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from "react";
import { editTextRuns, mergeRuns, runsListEqual, sliceTextRuns } from "../../lib/odxml/inlineRuns";
import { resolveTableGrid } from "../../lib/tableGrid";
import type { DocBlock, TextRun } from "../../types/document";
import { boundary, type EditTarget, type TextPosition } from "./directEditTarget";

export interface ReadBlock {
  read(id: string): DocBlock;
}

const field = "rounded-md border border-slate-300 bg-white px-2 py-1.5 text-sm text-slate-900 focus:border-blue-600 focus:outline-blue-600";

function validate(text: string, prior = "") {
  if (/[\x00-\x08\x0b-\x1f\x7f-\x9f\u2028\u2029\ufffe\uffff]|\p{Surrogate}/u.test(text)) {
    throw Error("请移除无效字符，再确认修改。");
  }
  if (text.replace(/[^\n\t]/g,"") !== prior.replace(/[^\n\t]/g,"")) {
    throw Error(prior ? "请保留原有的换行和制表符。" : "请输入单行文字。要另起一段，请再插入一个段落。");
  }
}

// Match the native replay check on unambiguous unchanged ends. When
// identical text overlaps, only the actual selection decides what survived.
function unchangedEnds(old: string, text: string) {
  const limit = Math.min(old.length,text.length);
  let prefix = 0;
  let suffix = 0;
  while (prefix < limit && old[prefix] === text[prefix]) prefix++;
  while (suffix < limit && old.at(-1-suffix) === text.at(-1-suffix)) suffix++;
  if (prefix && /[\uD800-\uDBFF]/.test(old[prefix-1])) prefix--;
  if (suffix && /[\uDC00-\uDFFF]/.test(old[old.length-suffix])) suffix--;
  return { prefix: Math.min(prefix,limit-suffix), suffix: Math.min(suffix,limit-prefix) };
}

function replacement(old: string, text: string, caret: number, selection?: TextPosition) {
  // The post-input caret and removed length distinguish Delete from Backspace.
  if (!selection || selection.start === selection.end) return { caret };
  const { start,end } = selection;
  if (caret <= start || old.slice(0,start) !== text.slice(0,start) || old.slice(end) !== text.slice(caret)) {
    return { caret,selection };
  }
  // Trim only inside the explicit selection. A full paste of XB over AB
  // must keep B's own style, even if the preceding A was styled differently.
  const { prefix,suffix } = unchangedEnds(old.slice(start,end),text.slice(start,caret));
  if (!boundary(old,start+prefix) || !boundary(text,start+prefix) ||
      !boundary(old,end-suffix) || !boundary(text,caret-suffix)) return { caret,selection };
  return { caret: caret-suffix, selection: { start:start+prefix,end:end-suffix } };
}

function validateFormatting(old: string, text: string, before: TextRun[], after: TextRun[]) {
  const { prefix,suffix } = unchangedEnds(old,text);
  const slice = (runs: TextRun[],start: number,end: number) => mergeRuns(sliceTextRuns(runs,start,end));
  const marks = (runs: TextRun[]) => mergeRuns(runs.map(r => ({ ...r,text:r.text.replace(/[^\n\t]/g,"") })));
  if (!runsListEqual(slice(before,0,prefix),slice(after,0,prefix)) ||
      !runsListEqual(slice(before,old.length-suffix,old.length),slice(after,text.length-suffix,text.length)) ||
      !runsListEqual(marks(before),marks(after))) {
    throw Error("这次修改会改变保留文字或换行的格式，请分次修改。");
  }
}

/** IME candidate changes stay in the textarea. Only its final replacement
 * inherits formatting from the originally selected range. */
export function DirectTextField({ target, ref }: { target?: EditTarget; ref: Ref<ReadBlock> }) {
  const input = useRef<HTMLTextAreaElement>(null);
  const initial = target?.text;
  const original = initial?.runs.map(r => r.text).join("") ?? "";
  const [value,setValue] = useState(original);
  const runs = useRef(initial?.runs ?? []);
  const composition = useRef(false);
  const before = useRef<TextPosition | undefined>(initial?.selection);
  const [issue,setIssue] = useState("");

  useLayoutEffect(() => {
    const el = input.current!;
    el.focus();
    const { start, end } = initial?.selection ?? { start: 0, end: 0 };
    el.setSelectionRange(start,end);
    function capture() {
      if (!composition.current) before.current = { start: el.selectionStart, end: el.selectionEnd };
    }
    el.addEventListener("beforeinput",capture);
    return () => el.removeEventListener("beforeinput",capture);
  }, [initial]);

  function accept(el: HTMLTextAreaElement) {
    const text = el.value;
    setValue(text);
    if (composition.current) return;
    const selection = before.current;
    before.current = undefined;
    const old = runs.current.map(r => r.text).join("");
    if (selection && (!boundary(old,selection.start) || !boundary(old,selection.end))) {
      setValue(old);
      setIssue("请选择完整字符后再编辑。");
      return;
    }
    setIssue("");
    runs.current = !old && original && initial
      ? editTextRuns(initial.runs,text)
      : editTextRuns(runs.current,text,replacement(old,text,el.selectionStart,selection));
  }

  useImperativeHandle(ref,() => ({
    read(id) {
      if (composition.current) throw Error("请先完成输入。");
      if (issue) throw Error(issue);
      validate(value,original);
      if (!target) return { type: "paragraph", id, runs: [{ text: value }] };
      if (!initial || value === original) throw Error("文字没有变化。");
      if ((target.block.type === "title" || target.block.type === "subtitle" ||
           target.block.type === "heading") && !value.trim()) throw Error("标题不能为空。");
      validateFormatting(original,value,initial.runs,runs.current);
      return initial.update(runs.current);
    },
  }));

  return <div>
    <label className="block text-xs text-slate-600">
      {target ? initial?.selection ? "已选中页面上的文字，可在这里调整选区。" : "在这里放置光标或选择要替换的文字。"
        : "输入一段文字，留空可插入空段落。"}
      <textarea className={field+" mt-2 w-full resize-y leading-7"} ref={input}
        data-testid="studio-edit-text" aria-label="文字内容" rows={5}
        value={value} onChange={event => accept(event.currentTarget)}
        onCompositionStart={event => {
          composition.current = true;
          const el = event.currentTarget;
          before.current = { start: el.selectionStart, end: el.selectionEnd };
        }}
        onCompositionEnd={event => { composition.current = false; accept(event.currentTarget); }} />
    </label>
    {issue && <div role="alert" className="text-xs text-red-700">{issue}</div>}
  </div>;
}

// Keep large inserts bounded in the view. Both dimensions are validated
// before allocating the dense matrix or writing any input to the draft.
const pageSize = 6;
export function DirectTableField({ ref }: { ref: Ref<ReadBlock> }) {
  const [rows,setRows] = useState("2");
  const [cols,setCols] = useState("2");
  const [page,setPage] = useState(0);
  const [values] = useState(() => new Map<string,string>());
  const height = Number(rows);
  const width = Number(cols);
  const valid = Number.isInteger(height) && height >= 1 && height <= 4096 &&
    Number.isInteger(width) && width >= 1 && width <= 64 && width*height <= 65536;
  const note = "请选择 1–4096 行、1–64 列，总格数不超过 65536。";
  const first = page*pageSize;
  const key = (r: number, c: number) => r+"-"+c;
  useImperativeHandle(ref,() => ({
    read(id) {
      if (!valid) throw Error(note);
      const rows = Array.from({ length: height },(_,r) => Array.from({ length: width },(_,c) => {
        const text = values.get(key(r,c)) ?? "";
        validate(text);
        return text;
      }));
      const table = { type: "table" as const, id, headers: [], rows, grid: {} };
      resolveTableGrid(table);
      return table;
    },
  }));

  return <>
    <div className="flex flex-wrap items-center gap-3">
      <label>行数 <input type="number" min={1} max={4096} className={field+" w-20"}
        data-testid="studio-edit-rows" value={rows} onChange={e => { setRows(e.target.value); setPage(0); }} /></label>
      <label>列数 <input type="number" min={1} max={64} className={field+" w-16"}
        data-testid="studio-edit-cols" value={cols} onChange={e => { setCols(e.target.value); setPage(0); }} /></label>
    </div>
    {!valid ? <div role="alert" className="text-xs text-red-700">{note}</div> : <>
      <div className="overflow-auto">
        <table className="w-full border-collapse"><tbody>
          {Array.from({ length: Math.min(pageSize,height-first) },(_,i) => first+i).map(r =>
            <tr key={r}>{Array.from({ length: width },(_,c) =>
              <td key={c} className="border border-slate-300">
                <input data-testid="studio-edit-cell" data-row={r} data-col={c}
                  aria-label={"第 "+(r+1)+" 行第 "+(c+1)+" 列"} className="w-full min-w-24 px-2 py-1.5"
                  defaultValue={values.get(key(r,c)) ?? ""}
                  onChange={e => values.set(key(r,c),e.target.value)} />
              </td>)}</tr>)}
        </tbody></table>
      </div>
      {height > pageSize && <div className="flex items-center gap-3 text-xs">
        <button type="button" disabled={!page} className="text-blue-700 disabled:text-slate-400"
          onClick={() => setPage(page-1)}>上一组</button>
        第 {first+1} 至 {Math.min(height,first+pageSize)} 行
        <button type="button" disabled={first+pageSize >= height} className="text-blue-700 disabled:text-slate-400"
          onClick={() => setPage(page+1)}>下一组</button>
      </div>}
    </>}
  </>;
}
