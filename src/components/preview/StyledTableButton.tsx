import { Table2 } from "lucide-react";
import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { createStyledTable } from "../../lib/style/reusableTables";
import { isMultiBodyWriting, writingRevision } from "../../lib/writingPolicy";
import { useActiveStyle, useAppStore } from "../../store/useAppStore";
import type { TableLayout } from "../../types/layouts";
import { UI_BTN_COBALT_CLS, UI_BTN_SECONDARY_CLS } from "../common/FormControls";
import { getModalStackDepth, ModalDialog } from "../common/ModalDialog";

function parse(data: string) {
  const lines = data.replace(/\r\n?/g, "\n").replace(/\n$/, "").split("\n", 4097);
  if (lines.length > 4096) throw Error("表头和数据合计最多 4096 行。");
  const [headers, ...rows] = lines.map(line => line.split("\t", 65));
  return { headers, rows };
}

function proposed(layouts: TableLayout[], layoutId: string, data: string, caption: string) {
  try {
    const values = { ...parse(data), caption };
    return { table: createStyledTable(layouts, layoutId, values, "preview") };
  } catch (error) {
    return { issue: error instanceof Error ? error.message : String(error) };
  }
}

export function StyledTableButton() {
  const style = useActiveStyle();
  const supported = useAppStore(s => s.activeFileKind === "od" && !isMultiBodyWriting(s) && !s.pendingDiff);
  const [opened, setOpened] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  if (!supported || !style.tableLayouts?.some(layout => layout.reuse)) return null;
  return <>
    <button ref={button} type="button" data-testid="insert-styled-table"
      className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1 hover:border-blue-300 hover:text-blue-700"
      onClick={() => { if (!getModalStackDepth()) setOpened(true); }}>
      <Table2 size={13} />按版式建表
    </button>
    {opened && <NewTableDialog layouts={style.tableLayouts} close={() => {
      setOpened(false);
      button.current?.focus({ preventScroll:true });
    }} />}
  </>;
}

function NewTableDialog({ layouts, close }: { layouts: TableLayout[]; close(): void }) {
  const [snapshot] = useState(() => {
    const state = useAppStore.getState();
    return {
      document:state.document, activeFilePath:state.activeFilePath, selectedBlockIds:state.selectedBlockIds,
      effectiveStyle:state.effectiveStyle, revision:writingRevision(state),
    };
  });
  const choices = layouts.filter(layout => layout.reuse);
  const [layoutId,setLayout] = useState(choices[0].id);
  const [data,setData] = useState("");
  const [caption,setCaption] = useState("");
  const [error,setError] = useState("");
  const selected = choices.find(layout => layout.id === layoutId);
  const { table, issue } = useMemo(() => proposed(layouts,layoutId,data,caption), [layouts,layoutId,data,caption]);
  const input = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => { input.current?.focus(); }, []);

  function confirm() {
    if (!table || getModalStackDepth() !== 1) return;
    const state = useAppStore.getState();
    if (state.activeFileKind !== "od" || state.pendingDiff || isMultiBodyWriting(state) ||
        state.document !== snapshot.document || state.activeFilePath !== snapshot.activeFilePath ||
        state.selectedBlockIds !== snapshot.selectedBlockIds || state.effectiveStyle !== snapshot.effectiveStyle ||
        writingRevision(state) !== snapshot.revision) {
      setError("文档、插入位置或版式已变化，请关闭后重新建表。");
      return;
    }
    state.insertBlockAfterSelected({ ...table, id: "table-" + crypto.randomUUID() });
    if (state.document === useAppStore.getState().document) {
      setError("当前位置不允许插入表格。请在可编辑的正文中重新选择位置。");
      return;
    }
    close();
  }

  function handleKey(event: KeyboardEvent<HTMLFormElement>) {
    // Leave Escape to the shared modal stack, except during IME composition.
    if (event.key === "Escape" && !event.nativeEvent.isComposing) return;
    event.stopPropagation();
    if (event.key !== "Tab" || event.defaultPrevented) return;
    const controls = event.currentTarget.querySelectorAll<HTMLElement>("select, input, textarea, button:not([disabled])");
    const first = controls[0], last = controls[controls.length - 1];
    if (event.target === (event.shiftKey ? first : last)) {
      event.preventDefault();
      (event.shiftKey ? last : first).focus();
    }
  }

  // Fixed positioning inside the scaled page would be relative to the page, below its zoom controls.
  return createPortal(<ModalDialog open ariaLabel="按版式建表" onClose={close} closeOnBackdropClick={false}
    size="lg" layer="stacked" backdropClassName="no-print">
    <form className="flex max-h-[calc(100dvh-2.5rem)] flex-col gap-3 p-5 text-sm text-slate-800"
      onKeyDown={handleKey} onPaste={event => event.stopPropagation()} onInput={event => event.stopPropagation()}
      onChange={event => event.stopPropagation()} onWheel={event => event.stopPropagation()}
      onSubmit={event => { event.preventDefault(); event.stopPropagation(); confirm(); }}>
      <h2 className="shrink-0 text-base font-semibold">按版式建表</h2>
      <div className="min-h-0 space-y-3 overflow-y-auto overscroll-contain p-1">
        <div className="grid grid-cols-2 gap-3">
          <label>表格版式
            <select className="mt-1 block w-full rounded-md border border-slate-300 p-2" value={layoutId}
              data-testid="styled-table-layout" onChange={event => setLayout(event.target.value)}>
              {choices.map(layout => <option key={layout.id} value={layout.id}>{layout.name}</option>)}
            </select>
          </label>
          <label>题注（可选）
            <input className="mt-1 block w-full rounded-md border border-slate-300 p-2" value={caption}
              data-testid="styled-table-caption" onChange={event => setCaption(event.target.value)} />
          </label>
        </div>
        <p className="text-xs text-slate-600">
          {selected?.columnTwips ? "固定 " + selected.columnTwips.length + " 列" : "列数随表头调整"}
          {" · "}数据行数可增减 · 题注位于表格上方
        </p>
        <label className="block">粘贴表格数据，第一行为表头
          <textarea ref={input} rows={5} wrap="off" spellCheck={false}
            className="mt-1 block w-full rounded-md border border-slate-300 p-2 font-mono text-xs leading-6"
            data-testid="styled-table-data" placeholder="从电子表格复制，或用 Tab 分列、回车换行"
            value={data} onChange={event => setData(event.target.value)}
            onKeyDown={event => {
              if (event.key !== "Tab" || event.shiftKey || event.ctrlKey || event.altKey) return;
              event.preventDefault();
              const el = event.currentTarget;
              el.setRangeText("\t", el.selectionStart, el.selectionEnd, "end");
              setData(el.value);
            }} />
        </label>
        {table && <>
          <p className="text-xs text-slate-600">表头下方共 {table.rows.length} 行数据 · {table.headers.length} 列</p>
          {table.rows.length * table.headers.length <= 80 && <div className="max-h-48 overflow-auto rounded-lg border border-slate-200">
            <table aria-label="数据预览" className="min-w-full whitespace-pre text-left text-sm text-slate-900">
              {table.caption && <caption className="p-2 font-medium">{table.caption}</caption>}
              <thead className="sticky top-0 bg-slate-100"><tr>
                {table.headers.map((value,col) => <th key={col} className="px-3 py-2">{value}</th>)}
              </tr></thead>
              <tbody>{table.rows.map((row,index) => <tr key={index} className="border-t border-slate-200">
                {row.map((value,col) => <td key={col} className="px-3 py-2">{value}</td>)}
              </tr>)}</tbody>
            </table>
          </div>}
        </>}
        {(error || (data && issue)) && <p role="alert" className="text-rose-700">{error || issue}</p>}
      </div>
      <div className="flex shrink-0 justify-end gap-2">
        <button type="button" onClick={close} className={UI_BTN_SECONDARY_CLS}>取消</button>
        <button type="submit" data-testid="styled-table-confirm" disabled={!table || !!error}
          className={UI_BTN_COBALT_CLS}>插入表格</button>
      </div>
    </form>
  </ModalDialog>, document.body);
}
