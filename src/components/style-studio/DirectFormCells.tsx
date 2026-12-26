import { Grid2X2Check, LockKeyhole } from "lucide-react";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { UI_BTN_COBALT_CLS, UI_BTN_SECONDARY_CLS, UI_INPUT_CLS, UI_SELECT_CLS } from "../common/FormControls";
import { getModalStackDepth, ModalDialog } from "../common/ModalDialog";
import { cellOperations, changesForCells, fixedGrid, permissionCells, type PermissionCell } from "./directCellPlan";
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
  cells: PermissionCell[];
  trigger: HTMLButtonElement;
}

function location(target: EditTarget) {
  return target.cell && (target.cell.row+1) + "-" + (target.cell.col+1);
}

export function DirectFormCells(props: Props) {
  const { editor, target, sheet, pageCurrent, canEdit } = props;
  const [session, setSession] = useState<Session>();
  const [issue, setIssue] = useState("");
  if (!editor.commitCells || !fixedGrid(editor.content, target)) return null;
  const header = target.block.type === "table" && !!target.block.headers.length && target.cell?.row === 0;
  function open(trigger: HTMLButtonElement) {
    if (getModalStackDepth() || editor.disabled || header) return;
    try {
      if (!pageCurrent() || !canEdit()) throw Error(STALE_TARGET);
      const cells = permissionCells(editor.content,target,sheet);
      setSession({ ...props, cells, trigger });
      setIssue("");
    } catch (error) {
      setIssue(String(error));
    }
  }
  function close() {
    setSession(undefined);
    session?.trigger.focus({ preventScroll: true });
  }
  return <>
    {header ? <span className="inline-flex items-center gap-1 text-slate-600"><LockKeyhole size={13} />固定表头</span>
      : <button type="button" data-testid="studio-cells-open" disabled={editor.disabled}
          className="inline-flex shrink-0 items-center gap-1 rounded-md bg-blue-50 px-2 py-1.5 font-medium text-blue-800 hover:bg-blue-100"
          onClick={e => open(e.currentTarget)}>
          <Grid2X2Check size={14} />允许填写单元格
        </button>}
    {issue && <span role="alert" className="text-red-700">{issue}</span>}
    {session && <Permissions session={session} editor={editor} close={close} />}
  </>;
}

const pageSize = 12;
function Permissions({ session, editor, close }: { session: Session; editor: DirectEditorContext; close(): void }) {
  const { cells, target } = session;
  const { content, commitCells } = session.editor;
  const focus = location(target);
  const [selected, setSelected] = useState(() => new Set(cells.flatMap(c => c.lines
    .filter(line => line.bound || (!line.locked && c.id === focus && c.lines.length === 1)).map(line => line.id))));
  const [index, setIndex] = useState(() => Math.floor(Math.max(0,cells.findIndex(c => c.id === focus))/pageSize));
  const [link, setLink] = useState("independent");
  const [name, setName] = useState("");
  const [initial, setInitial] = useState("");
  const [issue, setIssue] = useState("");
  const invalid = useRef(false);
  const cancel = useRef<HTMLButtonElement>(null);
  const changes = useMemo(() => changesForCells(cells,selected),[cells,selected]);
  const additions = changes.filter(change => !change.line.bound).length;
  const { onOpenChange } = editor;
  useLayoutEffect(() => {
    onOpenChange?.(true);
    cancel.current?.focus();
    return () => onOpenChange?.(false);
  }, [onOpenChange]);
  useLayoutEffect(() => {
    if (editor.disabled || editor.content !== content) invalid.current = true;
  }, [editor.disabled, editor.content, content]);

  function toggle(ids: string[], check: boolean) {
    const next = new Set(selected);
    for (const id of ids) {
      if (check) next.add(id);
      else next.delete(id);
    }
    setSelected(next);
    setIssue("");
  }

  function confirm() {
    try {
      if (invalid.current || !commitCells || getModalStackDepth() !== 1 ||
          !session.canEdit() || !session.pageCurrent()) throw Error(STALE_TARGET);
      const operations = cellOperations(content,target,changes,link,name,initial);
      commitCells(operations);
      invalid.current = true;
      close();
    } catch (error) {
      setIssue(error instanceof Error ? error.message : String(error));
    }
  }

  const groups = content.form?.definitions ?? [];
  const linked = groups.find(d => d.key === link);
  return <ModalDialog open layer="stacked" size="lg" ariaLabel="允许填写单元格" onClose={close} closeOnBackdropClick={false}>
    <div data-testid="studio-cells-dialog" className="flex max-h-[88vh] flex-col gap-3 whitespace-normal p-5 text-sm text-slate-800">
      <h2 className="font-semibold">允许填写单元格</h2>
      <p className="text-xs leading-5 text-slate-600">
        勾选后，新文档可填写该段，长文字会自动换行。取消勾选可恢复固定原文。表头、未勾选的文字和表格版式保持固定。
      </p>
      <div className="min-h-24 flex-1 divide-y divide-slate-100 overflow-y-auto rounded-lg border border-slate-200">
        {cells.slice(index*pageSize,(index+1)*pageSize).map(cell => {
          const editable = cell.lines.filter(line => !line.locked).map(line => line.id);
          const visible = editable.length ? editable : cell.lines.map(line => line.id);
          const count = visible.filter(id => selected.has(id)).length;
          const partial = count > 0 && count < visible.length;
          const all = count > 0 && count === visible.length;
          const hasPartial = cell.lines.some(line => line.partial) || partial;
          return <div key={cell.id} className={"px-3 py-2 " + (count ? "bg-blue-50/60" : "")}>
            <label className="flex cursor-pointer items-center gap-2 text-xs">
              <input type="checkbox" data-testid={"studio-cells-origin-" + cell.id} disabled={!editable.length}
                ref={el => { if (el) el.indeterminate = partial; }}
                checked={all} onChange={e => toggle(editable,e.target.checked)} />
              <span className="font-medium">{cell.label}</span>
              {cell.merged && <span className="text-slate-500">合并</span>}
              {cell.id === focus && <span className="text-blue-700">当前</span>}
              <span className="ml-auto text-slate-600">{hasPartial ? "部分可填" : count ? "可填写" : "固定"}</span>
            </label>
            {cell.lines.map((line,i) => <label key={line.id} className="ml-5 mt-1 flex items-baseline gap-2 text-xs text-slate-600">
              {cell.lines.length > 1 && <>
                <input type="checkbox" data-testid={"studio-cells-paragraph-" + line.id} disabled={!!line.locked}
                  checked={selected.has(line.id)} onChange={e => toggle([line.id],e.target.checked)} />
                <span className="shrink-0">第 {i+1} 段</span>
              </>}
              <span className="whitespace-pre-wrap break-all">{line.text || "空白"}</span>
              {line.locked && <span>{line.locked}</span>}
              {line.bound && <span className="ml-auto text-blue-700">
                {selected.has(line.id) ? groups.find(d => d.key === line.bound!.key)?.label : "恢复固定"}
              </span>}
            </label>)}
          </div>;
        })}
      </div>
      {cells.length > pageSize && <div className="flex items-center justify-center gap-3 text-xs text-slate-600">
        <button type="button" disabled={!index} onClick={() => setIndex(index-1)}>上一组</button>
        <span>{index+1} / {Math.ceil(cells.length/pageSize)}</span>
        <button type="button" disabled={(index+1)*pageSize >= cells.length} onClick={() => setIndex(index+1)}>下一组</button>
      </div>}
      {additions > 0 && <div className="space-y-2 text-xs">
        <label className="block">填写方式
          <select data-testid="studio-cells-link" value={link} onChange={e => setLink(e.target.value)} className={UI_SELECT_CLS}>
            <option value="independent">各段单独填写</option>
            <option value="shared">共用一个新填写项</option>
            {groups.map((d,i) => <option key={d.key} value={d.key}>关联已有填写项 {i+1} · {d.label}</option>)}
          </select>
        </label>
        {linked ? <p>与「{linked.label}」同步。初始值为{linked.initial || "空白"}。</p> :
          <div className="grid grid-cols-2 gap-3">
            <label>名称<input className={UI_INPUT_CLS} value={name} maxLength={80} data-testid="studio-cells-label"
              onChange={e => setName(e.target.value)} placeholder={additions > 1 && link === "independent" ? "自动附加行列和段号" : "如调查说明"} /></label>
            <label>初始值（选填）<input className={UI_INPUT_CLS} value={initial} maxLength={4096}
              data-testid="studio-cells-initial" onChange={e => setInitial(e.target.value)} placeholder="默认留空" /></label>
          </div>}
      </div>}
      {issue && <p role="alert" className="text-xs text-red-700">{issue}</p>}
      <div className="flex items-center gap-2">
        <span role="status" className="mr-auto text-xs text-slate-600">新增 {additions} 处 · 恢复固定 {changes.length-additions} 处</span>
        <button type="button" ref={cancel} className={UI_BTN_SECONDARY_CLS} onClick={close}>取消</button>
        <button type="button" className={UI_BTN_COBALT_CLS} data-testid="studio-cells-confirm"
          disabled={!changes.length || editor.disabled} onClick={confirm}>应用权限</button>
      </div>
    </div>
  </ModalDialog>;
}
