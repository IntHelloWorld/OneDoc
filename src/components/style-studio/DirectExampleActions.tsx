import { BookOpen, Eraser, RotateCcw, Trash2 } from "lucide-react";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ExampleAction, StudioDirectContent, StudioDirectOperation } from "../../types/studioPageMap";
import { getModalStackDepth, ModalDialog } from "../common/ModalDialog";
import { UI_BTN_COBALT_CLS, UI_BTN_DANGER_CLS, UI_BTN_SECONDARY_CLS } from "../common/FormControls";
import type { DirectEditorContext } from "./DirectContentEditor";
import { STALE_TARGET } from "./directEditTarget";
import { examplePlan } from "./directExamplePlan";
import { fixedItemLabel } from "./fixedRangePlan";
import type { RailFeedback } from "./useWordRailGesture";

type Operation = Extract<StudioDirectOperation, { type:"setExamples" }>;
interface Proposal {
  request: Operation;
  snapshot: StudioDirectContent;
  trigger: HTMLButtonElement;
  current(): boolean;
  commit: DirectEditorContext["commit"];
  range: readonly [string,string];
}

const choices = {
  mark: { label:"仅作示例", icon:BookOpen, description:"模板会保留原文和图片。新建文档会跳过这些内容，正文为空时保留可编辑的空段落。" },
  restore: { label:"恢复为正文", icon:RotateCcw, description:"新建文档将包含这些内容。此前解除的填写项和固定范围不会自动恢复。" },
  neutral: { label:"替换为通用示例", icon:Eraser, description:"替换示例中的文字、图片和表格数据，保留模板样式、表格结构和示例用途。文档中其他位置使用的相同图片仍会保留。" },
  remove: { label:"删除示例", icon:Trash2, description:"从模板中删除这些示例。正文为空时保留可编辑的空段落，其他位置使用的相同图片仍会保留。" },
} satisfies Record<ExampleAction,{ label:string; icon:typeof BookOpen; description:string }>;

function choice(content: StudioDirectContent, action: ExampleAction) {
  if (content.nativeFixed && action === "restore") {
    return { ...choices.restore, label:"恢复为初始内容", description:"新建文档会带入这些内容。已创建的文档不受影响。" };
  }
  if (content.nativeFixed && action === "mark") {
    return { ...choices.mark, description:"完整示例和导出的模板会保留所选内容。新建文档将跳过这些内容，空的写作区会保留可编辑的空段落。其他位置用到的相同图片仍会保留。" };
  }
  return choices[action];
}

export function DirectExampleActions({ editor, feedback }: { editor: DirectEditorContext; feedback: RailFeedback }) {
  const { selection, assignable, canAssign } = feedback;
  const [pending, setPending] = useState<Proposal>();
  const [miss, setMiss] = useState<typeof selection>();
  const plan = useMemo(() => selection && assignable ? examplePlan(editor.content,selection) : undefined,
    [selection,assignable,editor.content]);

  function propose(request: Operation, trigger: HTMLButtonElement) {
    if (!selection || editor.disabled || pending || getModalStackDepth()) return;
    if (!canAssign?.()) {
      setMiss(selection);
      return;
    }
    setPending({
      request, snapshot:editor.content, trigger, current:canAssign, commit:editor.commit,
      range:[selection.anchor.unit.owner.blockId,selection.focus.unit.owner.blockId],
    });
  }

  function close() {
    pending?.trigger.focus({ preventScroll:true });
    setPending(undefined);
  }

  const issue = miss && miss === selection ? STALE_TARGET : plan?.issue;
  return <>
    {issue && <span role="status" className="shrink-0 text-slate-600">{issue}</span>}
    {plan?.requests.map(op => {
      const { label, icon: Icon } = choice(editor.content,op.action);
      return <button key={op.action} type="button" disabled={editor.disabled}
        className="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1.5 font-medium text-teal-800 hover:bg-teal-50 disabled:opacity-40"
        data-testid={"studio-example-"+op.action} onClick={e => propose(op,e.currentTarget)}>
        <Icon size={14} />{label}
      </button>;
    })}
    {pending && <Review pending={pending} editor={editor} close={close} />}
  </>;
}

function Review({ pending, editor, close }: { pending: Proposal; editor: DirectEditorContext; close():void }) {
  const { request, snapshot } = pending;
  const { index, ids, unlockIds, unbindIds, action } = request;
  const { form } = snapshot;
  const { label, description } = choice(snapshot,action);
  const [error, setError] = useState("");
  const cancel = useRef<HTMLButtonElement>(null);
  const invalid = useRef(false);
  const { onOpenChange, disabled } = editor;
  useLayoutEffect(() => {
    cancel.current?.focus();
    onOpenChange?.(true);
    return () => onOpenChange?.(false);
  }, [onOpenChange]);
  useLayoutEffect(() => {
    if (disabled || editor.content !== snapshot) invalid.current = true;
  }, [disabled,editor.content,snapshot]);
  const locked = new Set(unlockIds);
  const affected = new Set(unbindIds);
  const bindings = new Map<string,string[]>();
  if (form) {
    const labels = new Map(form.definitions.map(d => [d.key,d.label]));
    for (const at of form.occurrences) {
      if (!affected.has(at.occurrenceId)) continue;
      const rows = bindings.get(at.blockId) ?? [];
      const cell = at.cell ? "（第 "+(at.cell.row+1)+" 行第 "+(at.cell.col+1)+" 列）" : "";
      rows.push(labels.get(at.key)! + cell);
      bindings.set(at.blockId,rows);
    }
  }

  function confirm() {
    try {
      if (invalid.current || disabled || getModalStackDepth() !== 1 || !pending.current()) throw Error(STALE_TARGET);
      pending.commit(request,pending.range);
      close();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }

  return <ModalDialog open ariaLabel={label} onClose={close} closeOnBackdropClick={false} size="md" layer="stacked">
    <div className="flex max-h-[85vh] flex-col gap-3 whitespace-normal p-5 text-sm text-slate-800" data-testid="studio-example-review">
      <h2 className="text-base font-semibold">{label}</h2>
      <p className="leading-6">{description}</p>
      {!!bindings.size && <p className="rounded-lg bg-amber-50 p-3 text-amber-950">
        将解除以下填写位置。仅在此处使用的填写项将删除，其他关联位置保留并清空关联初值。
      </p>}
      <p className="font-medium">请确认以下 {ids.length} 项完整内容，包括整段文字、整张表格和图片。</p>
      <ol className="min-h-0 overflow-y-auto rounded-lg border border-slate-200 text-xs" aria-label="示例范围">
        {snapshot.blocks.slice(index,index+ids.length).map(block =>
          <li key={block.id} className="space-y-1 break-words border-b border-slate-100 px-3 py-2 last:border-0">
            {block.type === "image" && <img src={block.src} alt="所选示例图片" className="mb-1 max-h-16" />}
            <p>{fixedItemLabel(block)}</p>
            {locked.has(block.id) && <p className="text-amber-900">解除固定</p>}
            {bindings.has(block.id) && <p className="text-amber-900">解除填写位置　{bindings.get(block.id)!.join("、")}</p>}
          </li>)}
      </ol>
      {error && <p role="alert" className="text-rose-700">{error}</p>}
      <div className="flex justify-end gap-2">
        <button type="button" ref={cancel} onClick={close} className={UI_BTN_SECONDARY_CLS} data-testid="studio-example-cancel">取消</button>
        <button type="button" onClick={confirm} disabled={disabled || !!error} data-testid="studio-example-confirm"
          className={action === "remove" ? UI_BTN_DANGER_CLS : UI_BTN_COBALT_CLS}>确认{label}</button>
      </div>
    </div>
  </ModalDialog>;
}
