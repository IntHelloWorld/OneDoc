import { ArrowRight, LockKeyhole, LockKeyholeOpen, RefreshCw } from "lucide-react";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { reviewStudioRange } from "../../lib/tauri";
import type { DocBlock } from "../../types/document";
import type { StudioRangeEdit, StudioRangeImpact, StudioRangeReply } from "../../types/studioCompare";
import { getModalStackDepth, ModalDialog } from "../common/ModalDialog";
import { UI_BTN_COBALT_CLS, UI_BTN_SECONDARY_CLS } from "../common/FormControls";
import type { DirectEditorContext } from "./DirectContentEditor";
import { STALE_TARGET } from "./directEditTarget";
import { FixedRangeActions } from "./FixedRangeActions";
import { fixedItemLabel } from "./fixedRangePlan";
import { checkImpact, interiorPlan } from "./interiorRangePlan";
import type { RailFeedback } from "./useWordRailGesture";

interface Proposal {
  label:string;
  edit:StudioRangeEdit;
  editor:DirectEditorContext;
  source:NonNullable<DirectEditorContext["rangeSource"]>;
  range:NonNullable<RailFeedback["selection"]>;
  current():boolean;
  trigger:HTMLButtonElement;
}

type Review = Extract<StudioRangeReply,{type:"review"}>;
type Props = { editor:DirectEditorContext; feedback:RailFeedback };

export function InteriorRangeActions({ editor,feedback }:Props) {
  const { selection,assignable,canReview } = feedback;
  const canAssign = assignable ? feedback.canAssign : canReview;
  const { rangeSource:source,refreshRangePage,content } = editor;
  const available = !!source || !!refreshRangePage;
  const [pending,setPending] = useState<Proposal>();
  const [stale,setStale] = useState<typeof selection>();
  const plan = useMemo(() => available && selection && canAssign ? interiorPlan(content,selection) : undefined,
    [available,selection,canAssign,content]);

  function close(expired = false) {
    if (expired) setStale(pending?.range);
    pending?.trigger.focus({ preventScroll:true });
    setPending(undefined);
  }

  if (!plan && !pending) return content.owners ? null : <FixedRangeActions editor={editor} feedback={feedback} />;
  const issue = selection && stale === selection ? STALE_TARGET : plan && "issue" in plan ? plan.issue : undefined;
  return <>
    {issue ? <span role="status" className="shrink-0 px-1.5 text-slate-600">{issue}</span>
      : plan && "edit" in plan && <button type="button" disabled={editor.disabled || !!pending}
        className="inline-flex shrink-0 items-center gap-1.5 rounded-md px-2 py-1.5 font-medium text-blue-700 hover:bg-blue-50 disabled:opacity-50"
        data-testid={"studio-interior-"+(refreshRangePage ? "refresh" : plan.edit.type)}
        title={refreshRangePage && "此页来自缓存，请刷新本页并重新选择要调整的范围。"}
        onClick={event => {
          if (!selection || getModalStackDepth()) return;
          if (!canAssign?.()) return setStale(selection);
          if (refreshRangePage) return refreshRangePage();
          if (source) setPending({ ...plan,editor,source,range:selection,current:canAssign,trigger:event.currentTarget });
        }}>
        {refreshRangePage ? <RefreshCw size={14} />
          : plan.edit.type === "release" ? <LockKeyholeOpen size={14} /> : <LockKeyhole size={14} />}
        {refreshRangePage ? "刷新本页后重选 · "+plan.label : plan.label}
      </button>}
    {pending && <RangeReview proposal={pending} close={close}
      invalid={editor.disabled || pending.editor.content !== content || pending.range !== selection} />}
  </>;
}

function RangeReview({ proposal,close,invalid }:{
  proposal:Proposal;
  close(expired?:boolean):void;
  invalid:boolean;
}) {
  const { source,edit,current,label,editor,range } = proposal;
  const [review,setReview] = useState<Review>();
  const [error,setError] = useState("");
  const [busy,setBusy] = useState(false);
  const cancel = useRef<HTMLButtonElement>(null);
  const live = useRef(false);
  const expired = useRef(false);
  const consumed = useRef(false);
  function check() {
    if (!live.current || expired.current || !current() || getModalStackDepth() !== 1) throw Error(STALE_TARGET);
  }
  function fail(reason:unknown) {
    if (!live.current) return;
    const message = reason instanceof Error ? reason.message : String(reason);
    if (message.includes("STUDIO_PAGE_STALE") || message === STALE_TARGET) expired.current = true;
    setError(expired.current ? STALE_TARGET : message);
  }
  useLayoutEffect(() => {
    if (invalid) expired.current = true;
  },[invalid]);
  useLayoutEffect(() => {
    live.current = true;
    cancel.current?.focus();
    editor.onOpenChange?.(true);
    let retired = false;
    let reviewId:string | undefined;
    function discard() {
      if (reviewId && !consumed.current) {
        const action = { type:"cancel" as const,reviewId };
        reviewId = undefined;
        void reviewStudioRange({ ...source,action }).catch((reason:unknown) => {
          // Confirm can consume this one-shot handle even when policy refuses
          // the change. Reprinting can also retire it before cleanup runs.
          const message = reason instanceof Error ? reason.message : String(reason);
          if (!message.startsWith("[STUDIO_PAGE_STALE]")) console.error(reason);
        });
      }
    }
    // The discarded strict mount must never start a native review. If the
    // user closes during preparation, release even a late review handle.
    queueMicrotask(async () => {
      if (retired) return;
      try {
        check();
        const result = await reviewStudioRange({ ...source,action:edit });
        if (result.type !== "review" || typeof result.reviewId !== "string" || !result.reviewId) throw Error(STALE_TARGET);
        reviewId = result.reviewId;
        if (retired) return discard();
        check();
        checkImpact(editor.content,edit,result.impact);
        setReview(result);
      } catch (reason) {
        if (!retired) fail(reason);
      }
    });
    return () => {
      live.current = false;
      retired = true;
      discard();
      editor.onOpenChange?.(false);
    };
  },[proposal]);

  async function confirm() {
    if (!review || busy || error) return;
    setBusy(true);
    try {
      check();
      const result = await reviewStudioRange({ ...source,action:{
        type:"confirm", reviewId:review.reviewId, impact:review.impact,
      } });
      if (result.type !== "confirmed" || typeof result.receipt !== "string" || !result.receipt) throw Error(STALE_TARGET);
      consumed.current = true;
      check();
      editor.commit({ type:"applyRange",receipt:result.receipt },
        [range.anchor.unit.owner.blockId,range.focus.unit.owner.blockId]);
      close();
    } catch (reason) {
      fail(reason);
    } finally {
      if (live.current) setBusy(false);
    }
  }

  function dismiss() { if (!busy) close(expired.current); }
  return <ModalDialog open layer="stacked" size="lg" ariaLabel={label} onClose={dismiss} closeOnBackdropClick={false}>
    <div className="flex max-h-[86vh] flex-col gap-3 whitespace-normal p-5 text-sm text-slate-800" data-testid="studio-interior-review">
      <h2 className="text-base font-semibold">{label}</h2>
      {invalid || error ? <p role="alert" className="rounded-lg bg-amber-50 px-3 py-2 text-amber-950">
        {invalid ? STALE_TARGET : error}
      </p> : !review ? <p role="status">正在核对当前排版和全部关联位置…</p> :
        <Impact proposal={proposal} impact={review.impact} />}
      <div className="flex shrink-0 justify-end gap-2">
        <button type="button" data-testid="studio-interior-cancel" className={UI_BTN_SECONDARY_CLS}
          ref={cancel} disabled={busy} onClick={dismiss}>{error || invalid ? "返回重选" : "取消"}</button>
        <button type="button" data-testid="studio-interior-confirm" className={UI_BTN_COBALT_CLS}
          disabled={invalid || !!error || busy || !review} onClick={() => void confirm()}>
          {busy ? "正在确认…" : "确认"+label}
        </button>
      </div>
    </div>
  </ModalDialog>;
}

function item(block:DocBlock) {
  if (block.type === "section_break") return "分节符";
  if (block.type === "toc") return "目录";
  if (block.type === "list") return "列表";
  if (block.type === "quote") return block.text;
  if (block.type === "code_block") return block.code;
  if (block.type === "divider") return "分隔线";
  return fixedItemLabel(block);
}

function Impact({ proposal,impact }:{ proposal:Proposal; impact:StudioRangeImpact }) {
  const { blocks,form,owners } = proposal.editor.content;
  const { moves,tableIds,anchorIds,sectionIds,occurrenceIds,retiredOwnerIds,singleWritableSpan } = impact;
  const positions = new Map(blocks.map((b,i) => [b.id,i]));
  const fields = new Map(form?.definitions.map(d => [d.key,d.label]));
  const refs = new Map(form?.occurrences.map(o => [o.occurrenceId,o]));
  const groups = new Map(owners?.map(o => [o.id,o]));
  const names = new Map<string,string>();
  const name = (owner:string,fixed:boolean) => {
    if (!names.has(owner)) names.set(owner,(fixed ? "固定" : "正文")+" "+(names.size+1));
    return names.get(owner)!;
  };
  const selected = new Set(proposal.edit.ids);
  const objects = new Map([...tableIds.map(id => [id,"整张表格"] as const),
    ...anchorIds.map(id => [id,"图片与锚点"] as const), ...sectionIds.map(id => [id,"分节"] as const)]);
  for (const o of groups.values()) name(o.id,o.fixed);
  for (const m of moves) { name(m.fromOwner,m.wasFixed); name(m.toOwner,m.nowFixed); }
  return <>
    <p className="leading-6">按完整内容核对选中的 {selected.size} 项。文档中的位置不变，模板作者仍可编辑。
      {singleWritableSpan ? "解除后仅余一处正文。另存为新模板前需确认内容可由单正文格式保留。"
        : "新建文档后可在固定内容两侧分别写作。保存时将另存为新模板。"}
    </p>
    <p className="rounded-lg bg-blue-50 px-3 py-2 text-xs leading-5 text-blue-900">
      {moves.length} 项归属变化 · 表格 {tableIds.length} · 图片锚点 {anchorIds.length} · 分节 {sectionIds.length} · 关联填写位置 {occurrenceIds.length}
      {!!retiredOwnerIds.length && <span className="block">合并后不再独立的范围 {retiredOwnerIds.map(id => names.get(id)).join("、")}</span>}
    </p>
    <div className="min-h-0 overflow-y-auto rounded-lg border border-slate-200 text-xs">
      <ol aria-label="归属变化">
        {moves.map(m => {
          const pos = positions.get(m.blockId)!;
          return <li key={m.blockId} className="flex items-center gap-3 border-b border-slate-100 p-2 last:border-0">
            <div className="min-w-0 flex-1">
              <span className="text-slate-500">第 {pos+1} 项 {selected.has(m.blockId) && "· 选中"} {objects.get(m.blockId)}</span>
              <p className="mt-1 line-clamp-2 break-all leading-5">{item(blocks[pos])}</p>
            </div>
            <span className="flex shrink-0 items-center gap-2 text-slate-600">
              {names.get(m.fromOwner)}<ArrowRight size={14} aria-label="改为" />
              <strong className={m.nowFixed ? "text-amber-800" : "text-blue-700"}>{names.get(m.toOwner)}</strong>
            </span>
          </li>;
        })}
      </ol>
      {!!occurrenceIds.length && <section className="space-y-1 border-t border-slate-200 bg-slate-50 p-3">
        <h3 className="font-medium">保留以下填写项及其关联</h3>
        {occurrenceIds.map(id => {
          const at = refs.get(id)!;
          return <p key={id}>{fields.get(at.key)} · 第 {positions.get(at.blockId)! + 1} 项
            {at.cell && " · 第 "+(at.cell.row+1)+" 行第 "+(at.cell.col+1)+" 列"}</p>;
        })}
      </section>}
    </div>
  </>;
}
