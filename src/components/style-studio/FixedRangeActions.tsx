import { LockKeyhole, LockKeyholeOpen } from "lucide-react";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { getModalStackDepth, ModalDialog } from "../common/ModalDialog";
import { UI_BTN_COBALT_CLS, UI_BTN_SECONDARY_CLS } from "../common/FormControls";
import type { DirectEditorContext } from "./DirectContentEditor";
import { STALE_TARGET } from "./directEditTarget";
import { fixedItemLabel, fixedRangePlan, type FixedChoice } from "./fixedRangePlan";
import type { RailFeedback } from "./useWordRailGesture";

interface Proposal {
  choice: FixedChoice;
  content: DirectEditorContext["content"];
  range: readonly [string, string];
  current(): boolean;
  commit: DirectEditorContext["commit"];
  trigger: HTMLButtonElement;
}

export function FixedRangeActions({ editor, feedback }: {
  editor: DirectEditorContext;
  feedback: RailFeedback;
}) {
  const { selection, assignable, canAssign } = feedback;
  const [pending, setPending] = useState<Proposal>();
  const [miss, setMiss] = useState<typeof selection>();
  const plan = useMemo(() => selection && assignable ? fixedRangePlan(editor.content,selection) : undefined,
    [selection, assignable, editor.content]);

  function propose(choice: FixedChoice, trigger: HTMLButtonElement) {
    if (!selection || pending || editor.disabled || getModalStackDepth()) return;
    if (!canAssign?.()) {
      setMiss(selection);
      return;
    }
    setPending({
      choice, trigger, content: editor.content, commit: editor.commit, current: canAssign,
      range: [selection.anchor.unit.owner.blockId,selection.focus.unit.owner.blockId],
    });
  }

  function close() {
    setPending(undefined);
    pending?.trigger.focus({ preventScroll: true });
  }

  const issue = selection && miss === selection ? STALE_TARGET : plan?.issue;
  return <>
    {issue ? <span role="status" className="shrink-0 px-1.5 text-slate-600">{issue}</span>
      : plan?.choices.map(choice =>
        <button key={choice.action} type="button" data-testid={"studio-fixed-"+choice.action}
          disabled={editor.disabled} onClick={e => propose(choice,e.currentTarget)}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-md px-2 py-1.5 font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-40">
          {choice.action === "release" ? <LockKeyholeOpen size={14} /> : <LockKeyhole size={14} />}
          {choice.label}
        </button>)}
    {pending && <Review pending={pending} editor={editor} close={close} />}
  </>;
}

function Review({ pending, editor, close }: {
  pending: Proposal;
  editor: DirectEditorContext;
  close(): void;
}) {
  const { choice, current } = pending;
  const { affected, request, label, ordinary, expand, previous } = choice;
  const prefix = request.edge === "prefix";
  const count = request.ids.length;
  const [adjusted, setAdjusted] = useState(!expand);
  const [error, setError] = useState("");
  const cancel = useRef<HTMLButtonElement>(null);
  const invalid = useRef(false);
  const { onOpenChange, disabled } = editor;
  const fields = useMemo(() => {
    const { form } = pending.content;
    const rows = new Map<string,string[]>();
    if (form) {
      const definitions = new Map(form.definitions.map(d => [d.key,d.label]));
      for (const { key, blockId, cell } of form.occurrences) {
        const labels = rows.get(blockId) ?? [];
        labels.push(definitions.get(key)! + (cell ? "（第 "+(cell.row+1)+" 行第 "+(cell.col+1)+" 列）" : ""));
        rows.set(blockId,labels);
      }
    }
    return rows;
  }, [pending.content]);
  const retained = affected.some(item => fields.has(item.id));
  useLayoutEffect(() => {
    cancel.current?.focus();
    onOpenChange?.(true);
    return () => onOpenChange?.(false);
  }, [onOpenChange]);
  useLayoutEffect(() => {
    if (disabled || pending.content !== editor.content) invalid.current = true;
  }, [disabled,pending.content,editor.content]);

  function confirm() {
    try {
      if (invalid.current || disabled || getModalStackDepth() !== 1 || !current()) throw Error(STALE_TARGET);
      if (!adjusted) {
        setAdjusted(true);
        return;
      }
      pending.commit(request,pending.range);
      close();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }

  return <ModalDialog open layer="stacked" size="md" ariaLabel={label} onClose={close} closeOnBackdropClick={false}>
    <div className="flex max-h-[85vh] flex-col gap-3 whitespace-normal p-5 text-sm text-slate-800" data-testid="studio-fixed-review">
      <h2 className="text-base font-semibold">{label}</h2>
      <p className="leading-6">
        {prefix ? "开头" : "结尾"}固定内容从 {previous} 项变为 {count} 项，正文保留 {ordinary} 项。
        {count ? "模板作者仍可修改。用此模板新建文档后，固定内容及版式将受保护。" : "这些内容将恢复为正文。"}
      </p>
      {retained && <p className="rounded-lg bg-blue-50 px-3 py-2 leading-5 text-blue-900" data-testid="studio-fixed-fields">
        以下填写项及其关联将保留。新建文档后，即使内容固定，也可填写这些值。
      </p>}
      {expand && <p className="rounded-lg bg-amber-50 px-3 py-2 leading-5 text-amber-950">
        {adjusted ? "已按完整对象调整选区，请核对以下范围。" : expand}
      </p>}
      <ol className="min-h-0 overflow-y-auto rounded-lg border border-slate-200 text-xs" aria-label="完整范围">
        {affected.map((b,i) => {
          const position = prefix ? i : affected.length-1-i;
          const fixed = position < count;
          const kept = fixed && position < previous;
          const number = (prefix ? 0 : pending.content.blocks.length-affected.length) + i + 1;
          const labels = fields.get(b.id);
          return <li key={b.id} className="flex items-baseline gap-2 border-b border-slate-100 px-3 py-2 last:border-0">
            <span className="min-w-5 text-right tabular-nums text-slate-500">{number}</span>
            <span className="min-w-0 flex-1 break-words">{fixedItemLabel(b)}
              {labels && <span className="mt-1 block text-blue-700">保留填写项　{labels.join("、")}</span>}
            </span>
            <span className={kept ? "text-slate-500" : fixed ? "text-blue-700" : "text-emerald-700"}>
              {kept ? "保持固定" : fixed ? "将固定" : "将解除"}
            </span>
          </li>;
        })}
      </ol>
      {error && <span role="alert" className="text-rose-700">{error}</span>}
      <div className="flex justify-end gap-2">
        <button type="button" className={UI_BTN_SECONDARY_CLS} ref={cancel} onClick={close}
          data-testid="studio-fixed-cancel">取消</button>
        <button type="button" className={UI_BTN_COBALT_CLS} onClick={confirm} disabled={!!error || disabled}
          data-testid={adjusted ? "studio-fixed-confirm" : "studio-fixed-expand"}>
          {!adjusted ? "改选完整对象" : count ? "确认固定范围" : "确认解除固定"}
        </button>
      </div>
    </div>
  </ModalDialog>;
}
