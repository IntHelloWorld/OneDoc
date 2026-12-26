import { Rows3 } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { patternFields, patternIssue } from "../../lib/repeatRows";
import { writingFieldRows } from "../../lib/writingFields";
import type { DocBlock } from "../../types/document";
import { UI_BTN_COBALT_CLS, UI_BTN_DANGER_CLS, UI_BTN_SECONDARY_CLS, UI_SELECT_CLS } from "../common/FormControls";
import { getModalStackDepth, ModalDialog } from "../common/ModalDialog";
import { fixedGrid, permissionCells, type PermissionCell } from "./directCellPlan";
import type { DirectEditorContext } from "./DirectContentEditor";
import { STALE_TARGET, type EditTarget } from "./directEditTarget";
import type { RailWindow } from "./studioWordPages";

interface Props {
  editor: DirectEditorContext;
  target: EditTarget;
  sheet: RailWindow;
  canEdit(): boolean;
  pageCurrent(): boolean;
}

interface Session extends Props {
  table: Extract<DocBlock, { type:"table" }>;
  origins: PermissionCell[];
  trigger: HTMLButtonElement;
}

export function DirectRepeatRow(props: Props) {
  const { editor, target, sheet, canEdit, pageCurrent } = props;
  const [session,setSession] = useState<Session>();
  const [issue,setIssue] = useState("");
  const { block } = target;
  if (editor.content.owners || !fixedGrid(editor.content,target) || block.type !== "table" ||
      (block.headers.length && target.cell?.row === 0)) return null;
  const rule = editor.content.form?.repeatRows?.find(r => r.blockId === block.id);
  function open(trigger: HTMLButtonElement) {
    if (editor.disabled || getModalStackDepth()) return;
    try {
      if (!canEdit() || !pageCurrent() || block.type !== "table") throw Error(STALE_TARGET);
      const origins = permissionCells(editor.content,target,sheet);
      setSession({ ...props, table:block, origins, trigger });
      setIssue("");
    } catch (error) {
      setIssue(error instanceof Error ? error.message : String(error));
    }
  }
  function close() {
    setSession(undefined);
    session?.trigger.focus({ preventScroll:true });
  }
  return <>
    <button type="button" data-testid="studio-repeat-open" className="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1.5 font-medium text-indigo-800 hover:bg-indigo-50"
      disabled={editor.disabled} onClick={event => open(event.currentTarget)}>
      <Rows3 size={14} />{rule ? "重复行 · 第 " + (rule.patternRow+1) + " 行" : "设置重复行"}
    </button>
    {issue && <span role="alert" className="text-red-700">{issue}</span>}
    {session && <RepeatDialog session={session} editor={editor} close={close} />}
  </>;
}

function RepeatDialog({ session, editor, close }: { session: Session; editor: DirectEditorContext; close(): void }) {
  const { table,target,origins } = session;
  const { content,commit } = session.editor;
  const { form } = content;
  const offset = Number(!!table.headers.length);
  const height = offset + table.rows.length;
  const approved = form?.repeatRows?.find(r => r.blockId === table.id);
  const first = origins.find(c => form?.occurrences.some(at => at.blockId === table.id && at.cell?.row === c.row));
  const [pattern,setPattern] = useState(approved?.patternRow ?? target.cell?.row ?? first?.row ?? offset);
  const [before,setBefore] = useState(approved?.beforeRow ?? pattern+1);
  const [error,setError] = useState("");
  const trigger = useRef<HTMLSelectElement>(null);
  const stale = useRef(false);
  const fields = patternFields(form?.occurrences ?? [],table.id,pattern);
  const labels = new Map(form ? writingFieldRows(form).map(f => [f.key,f.label]) : []);
  const measured = new Set(origins.filter(c => c.row === pattern).map(c => c.col));
  const issue = patternIssue(table,pattern,before,1) ??
    (!fields.length ? "请先通过「允许填写单元格」为此行指定可填写的位置。"
      : fields.some(f => !measured.has(f.cell!.col)) ? "有填写位置未能在本次排版中确认，请重新定位整张表格。" : "");
  const unchanged = approved?.patternRow === pattern && approved.beforeRow === before;
  const { onOpenChange } = editor;
  useLayoutEffect(() => {
    trigger.current?.focus();
    onOpenChange?.(true);
    return () => onOpenChange?.(false);
  }, [onOpenChange]);
  useLayoutEffect(() => {
    if (editor.disabled || editor.content !== content) stale.current = true;
  }, [editor.disabled,editor.content,content]);

  function apply(clear = false) {
    try {
      if (stale.current || getModalStackDepth() !== 1 || !session.canEdit() || !session.pageCurrent() ||
          (clear ? !approved : !!issue || unchanged)) throw Error(STALE_TARGET);
      const anchor = { index:target.index, id:table.id };
      commit(clear ? { type:"clearRepeatRow", ...anchor } : {
        type:"setRepeatRow", ...anchor, patternRow:pattern, beforeRow:before,
        occurrenceIds:fields.map(f => f.occurrenceId),
      });
      stale.current = true;
      close();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }

  function rowName(row: number) {
    const values = table.rows[row-offset].filter(s => s.trim()).join(" · ");
    return "第 " + (row+1) + " 行" + (values ? "　" + values.slice(0,32) : "　空白");
  }

  return <ModalDialog open layer="stacked" size="lg" ariaLabel="设置重复行" onClose={close} closeOnBackdropClick={false}>
    <div data-testid="studio-repeat-dialog" className="flex max-h-[85vh] flex-col gap-4 whitespace-normal p-5 text-sm text-slate-800">
      <h2 className="font-semibold">设置重复行</h2>
      <p className="text-xs leading-5 text-slate-600">
        新文档可按样板添加数据行。新增行保留固定文字和版式，所有填写位置从空白开始。同一行内的关联值一起更新，各行独立。
      </p>
      <label>样板行
        <select data-testid="studio-repeat-pattern" ref={trigger} className={UI_SELECT_CLS + " mt-1 w-full"} value={pattern}
          onChange={e => {
            const row = Number(e.target.value);
            setPattern(row);
            setBefore(row+1);
            setError("");
          }}>
          {table.rows.map((_,i) => <option key={i} value={i+offset}>{rowName(i+offset)}</option>)}
        </select>
      </label>
      <label>新增位置
        <select data-testid="studio-repeat-before" className={UI_SELECT_CLS + " mt-1 w-full"} value={before}
          onChange={e => { setBefore(Number(e.target.value)); setError(""); }}>
          {table.rows.map((_,i) => i+offset > pattern &&
            <option key={i} value={i+offset}>插在{rowName(i+offset)}之前</option>)}
          <option value={height}>表格末尾</option>
        </select>
      </label>
      {fields.length > 0 && <section className="min-h-0 space-y-2 overflow-auto rounded-lg bg-slate-50 p-3 text-xs">
        <h3 className="font-medium">每行开放 {fields.length} 处，其余内容固定</h3>
        {fields.map(at => <p key={at.occurrenceId} className="flex gap-3">
          <span className="text-slate-500">第 {at.cell!.col+1} 列</span>
          <span>{labels.get(at.key)}</span>
        </p>)}
        <p className="text-slate-500">需要更改填写位置时，请先取消重复行设置。取消后保留原表的填写项。</p>
      </section>}
      {(error || issue) && <p role="alert" className="text-xs text-amber-900">{error || issue}</p>}
      <div className="flex items-center justify-end gap-2">
        {approved && <button type="button" className={UI_BTN_DANGER_CLS + " mr-auto"}
          data-testid="studio-repeat-clear" onClick={() => apply(true)}>取消重复行设置</button>}
        <button type="button" className={UI_BTN_SECONDARY_CLS} onClick={close}>关闭</button>
        <button type="button" className={UI_BTN_COBALT_CLS} data-testid="studio-repeat-confirm"
          disabled={editor.disabled || !!issue || unchanged} onClick={() => apply()}>应用设置</button>
      </div>
    </div>
  </ModalDialog>;
}
