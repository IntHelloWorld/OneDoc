import { TableProperties } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { hasAssignableHosts } from "../../lib/studioPageMap/selection";
import { captureTableLayout } from "../../lib/style/reusableTables";
import { resolveTableLayout, resolveTableStyles } from "../../lib/style/tableLayouts";
import type { DocBlock } from "../../types/document";
import type { StudioDirectContent } from "../../types/studioPageMap";
import { UI_BTN_COBALT_CLS, UI_BTN_SECONDARY_CLS } from "../common/FormControls";
import { getModalStackDepth, ModalDialog } from "../common/ModalDialog";
import type { DirectEditorContext } from "./DirectContentEditor";
import { STALE_TARGET } from "./directEditTarget";
import type { DirectStyleContext } from "./directStyleCapture";
import type { RailFeedback } from "./useWordRailGesture";

interface Capture {
  table: Extract<DocBlock, { type: "table" }>;
  content: StudioDirectContent;
  style: DirectStyleContext;
  current(): boolean;
  index: number;
  trigger: HTMLButtonElement;
}

export function DirectTableCapture({ editor, feedback }: { editor: DirectEditorContext; feedback: RailFeedback }) {
  const [pending, setPending] = useState<Capture>();
  const [error, setError] = useState("");
  const { style, content } = editor;
  const { selection, canAssign } = feedback;
  const unit = selection?.units[0];
  const index = unit?.owner.unit?.ordinal;
  const table = index !== undefined && content.blocks[index];
  const whole = selection && selection.units.length === 1 && unit?.kind === "table" &&
    [selection.anchor, selection.focus].every(point => !point.fragment || point.fragment.kind === "table");
  if (pending) return <Review pending={pending} editor={editor} close={() => {
    pending.trigger.focus({ preventScroll:true });
    setPending(undefined);
  }} />;
  if (!whole || !style || !table || table.type !== "table" || index === undefined ||
      !feedback.assignable || !canAssign || !hasAssignableHosts(selection, content)) return null;
  return <>
    <button type="button" data-testid="studio-capture-table" disabled={editor.disabled}
      className="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1.5 font-medium text-blue-700 hover:bg-blue-50"
      onClick={event => {
        if (getModalStackDepth()) return;
        if (!canAssign()) return setError(STALE_TARGET);
        setError("");
        setPending({ table, index, content, current: canAssign, style, trigger: event.currentTarget });
      }}>
      <TableProperties size={14} />保存表格版式
    </button>
    {error && <span role="alert">{error}</span>}
  </>;
}

function Review({ pending, editor, close }: { pending: Capture; editor: DirectEditorContext; close(): void }) {
  const { content, table, style, index } = pending;
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const invalid = useRef(false);
  const { disabled, onOpenChange } = editor;
  useLayoutEffect(() => {
    input.current?.focus();
    onOpenChange?.(true);
    return () => onOpenChange?.(false);
  }, [onOpenChange]);
  useLayoutEffect(() => {
    if (disabled || editor.content !== content) invalid.current = true;
  }, [disabled, editor.content, content]);

  const layout = resolveTableLayout(table, content.tableLayouts);
  const columns = table.headers.length || table.rows[0].length;
  const height = table.rows.length + Number(!!table.headers.length);
  const rules = layout && resolveTableStyles(layout, height, columns);
  const borders = Object.values(layout?.borders ?? {});
  const individual = layout?.cells?.some(rule => rule.style.borders)
    || layout?.rows?.some(rule => rule.style.cell?.borders) || layout?.rowDefaults?.cell?.borders;
  const widths = layout?.columnTwips?.map(n => (n * 25.4 / 1440).toFixed(1)).join(" / ");
  const alignment = { left: "左对齐", center: "居中", right: "右对齐", justify: "两端对齐" };
  const named = content.tableLayouts?.filter(item => item.reuse);
  function confirm() {
    try {
      if (invalid.current || disabled || getModalStackDepth() !== 1 || !pending.current()) throw Error(STALE_TARGET);
      const tableLayouts = captureTableLayout(table, content.tableLayouts, style.profile.table, name.trim(),
        "table-" + crypto.randomUUID());
      style.apply(index, table.id, { tableLayouts });
      close();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }

  return <ModalDialog open ariaLabel="保存表格版式" onClose={close} closeOnBackdropClick={false} size="md" layer="stacked">
    <form className="flex max-h-[85vh] flex-col gap-4 overflow-y-auto whitespace-normal p-5 text-sm text-slate-800"
      onSubmit={event => { event.preventDefault(); confirm(); }}>
      <h2 className="text-base font-semibold">保存表格版式</h2>
      <label>版式名称
        <input ref={input} value={name} placeholder="例如：季度销售明细" data-testid="studio-capture-table-name"
          onChange={event => { setName(event.target.value); setError(""); }}
          className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2" />
      </label>
      <div className="space-y-2 rounded-lg bg-slate-50 p-3 text-xs text-slate-700">
        <p>{widths ? "固定 " + columns + " 列，列宽（毫米）" + widths : "当前 " + columns + " 列，新表可调整列数"}
          {" · "}{(layout ? layout.repeatHeader : style.profile.table.repeatHeader) ? "跨页重复表头" : "首行作表头"}</p>
        <p>边框　{!layout ? "模板预设" : borders.length
          ? borders.filter(edge => edge.size).length + " 条可见边线规则" : "沿用原表"}
          {individual && "，含局部边框"}</p>
        {[0,1].slice(0,height).map(row => {
          const cell = rules?.cell(row,0);
          return <p className="flex items-center gap-2" key={row}>
            <span className="h-4 w-6 rounded-sm border border-slate-300"
              style={{ backgroundColor: cell?.fill === "none" ? "transparent" : cell?.fill }} />
            {row ? "数据行" : "表头"} · 首列{cell?.align ? alignment[cell.align] : "沿用段落对齐"}
            {cell?.paragraphFill && " · 保留段落底纹"}
          </p>;
        })}
        <p>沿用边框、行高、单元格对齐和各格首段开头的文字格式。题注使用模板题注样式，建表时填写。</p>
      </div>
      <p className="text-xs text-slate-600">原表和填写权限保持不变。新表使用独立单元格，不复制原表数据、合并关系或填写项。</p>
      {!!named?.length && <p className="break-words text-xs text-slate-600">已有版式　{named.map(item => item.name).join("、")}</p>}
      {error && <p role="alert" className="text-rose-700">{error}</p>}
      <div className="flex justify-end gap-2">
        <button type="button" onClick={close} className={UI_BTN_SECONDARY_CLS}>取消</button>
        <button type="submit" disabled={disabled || !name.trim()} data-testid="studio-capture-table-save"
          className={UI_BTN_COBALT_CLS}>保存版式</button>
      </div>
    </form>
  </ModalDialog>;
}
