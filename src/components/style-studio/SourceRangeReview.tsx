import { Fragment, useLayoutEffect, useRef, useState } from "react";
import { LockKeyhole, Plus, ScanLine, X } from "lucide-react";
import type { RailRange } from "../../lib/studioPageMap/selection";
import { confirmStudioSourceRange, discardStudioSourceRange, reviewStudioSourceRange } from "../../lib/tauri";
import type { StudioSourceRangeRequest, StudioSourceRangeReview, StudioSourceRegion } from "../../types/studioCompare";
import type { StudioDirectChanges } from "../../types/studioPageMap";
import type { StyleProfile } from "../../types/style";
import { UI_BTN_COBALT_CLS, UI_BTN_SECONDARY_CLS } from "../common/FormControls";
import { getModalStackDepth, ModalDialog } from "../common/ModalDialog";
import type { RailWindow } from "./studioWordPages";
import type { RailFeedback } from "./useWordRailGesture";

const stale = "原稿或页面已更新，请重新定位并选择。";
const limit = 256;

function issue(range: RailRange) {
  if ([range.anchor, range.focus].some(p => p.fragment && p.fragment.kind !== p.unit.kind)) {
    return "请在页边选择完整段落或整表，图片将随所在段落一起保留。";
  }
  const first = range.units[0]?.owner.childIndex;
  if (!Number.isSafeInteger(first) || first < 0 || range.units.some(({ owner, complete }, i) =>
    !complete || owner.zone !== "source" || owner.childIndex !== first + i)) {
    return "所选内容不连续，请重新选择相邻的完整段落或表格。";
  }
  if (range.units.some(({ owner }) => owner.unit?.kind === "boundary")) {
    return "所选范围包含分页符或分节符，请在同一段连续正文内重选。";
  }
}

function describe(range: RailRange): StudioSourceRegion {
  return {
    startChildIdx: range.units[0].owner.childIndex,
    endChildIdxExclusive: range.units.at(-1)!.owner.childIndex + 1,
    tables: range.units.filter(unit => unit.kind === "table").length,
  };
}

function same(a: StudioSourceRegion, b: StudioSourceRegion) {
  return a?.startChildIdx === b.startChildIdx && a.endChildIdxExclusive === b.endChildIdxExclusive
    && a.tables === b.tables;
}

function conflict(span: StudioSourceRegion, saved: Saved[]) {
  if (saved.length >= limit) return "已达到 256 处上限，请移除一处后再选。";
  for (const { review } of saved) {
    const gap = Math.max(span.startChildIdx - review.endChildIdxExclusive,
      review.startChildIdx - span.endChildIdxExclusive);
    if (gap < 0) return "与已添加的可写区重叠，请调整范围或移除原选区。";
    if (gap === 0) return "相邻内容请合并为一处，或在中间留下固定内容。";
  }
}

function checkReview(result: StudioSourceRangeReview, saved: Saved[], current?: StudioSourceRegion) {
  const ordered: StudioSourceRegion[] = saved.map(s => s.review);
  if (current) ordered.push(current);
  ordered.sort((a,b) => a.startChildIdx - b.startChildIdx);
  if (typeof result?.reviewId !== "string" || !result.reviewId.trim() ||
      !ordered.length || !same(result, current ?? ordered[0]) ||
      !Number.isSafeInteger(result.totalChildren) || result.totalChildren < ordered.at(-1)!.endChildIdxExclusive ||
      saved.some(s => s.review.totalChildren !== result.totalChildren || result.reviewId === s.review.reviewId) ||
      (ordered.length === 1 ? result.regions !== undefined :
        !Array.isArray(result.regions) || result.regions.length !== ordered.length ||
        ordered.some((r,i) => !same(result.regions![i], r)))) throw Error(stale);
  if (ordered.length === 1 && result.startChildIdx === 0 && result.endChildIdxExclusive === result.totalChildren) {
    throw Error("已选中全部原稿。全文可写时，请使用普通制模入口。");
  }
}

type Outcome = { review: StudioSourceRangeReview } | { error: string } | "checking" | "confirming";
type Pending = { source: StudioSourceRangeRequest; reviewId?: string; current(): boolean };
type Saved = {
  review: StudioSourceRangeReview;
  page: number;
  environment: string;
  request: Pick<Pending, "source" | "reviewId">;
};

/** A late reply still belongs to the initiating selection. Never discard a
 * successful confirmation after transfer to the draft's undo history. */
function discard(request?: Saved["request"]) {
  if (!request?.reviewId) return;
  const { sessionId, fieldRevision } = request.source;
  const { reviewId } = request;
  request.reviewId = undefined;
  void discardStudioSourceRange(sessionId, fieldRevision, reviewId).catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    if (!message.startsWith("[STUDIO_PAGE_STALE]")) console.error("无法释放原稿划区授权", error);
  });
}

export interface SourceDraft {
  profile: StyleProfile;
  headingNumberingMode?: string;
  accept(changes: StudioDirectChanges): void;
}

const ordinal = (r: StudioSourceRegion) => "第 " + (r.startChildIdx + 1) +
  (r.endChildIdxExclusive > r.startChildIdx + 1 ? " 至 " + r.endChildIdxExclusive : "") + " 项";

/** A reference never grants edit authority. Only a validated native draft can leave this review. */
export function SourceRangeReview({ available, sheet, live, feedback, draft }: {
  available: boolean; sheet?: RailWindow; live(sheet: RailWindow): boolean; feedback: RailFeedback; draft: SourceDraft;
}) {
  const removed = useRef<RailRange>(undefined);
  const selection = feedback.selection === removed.current ? undefined : feedback.selection;
  const { sourceCurrent } = feedback;
  const [outcome, setOutcome] = useState<Outcome>();
  const [saved, setSaved] = useState<Saved[]>([]);
  const receipts = useRef<Saved[]>([]);
  const pending = useRef<Pending>(undefined);
  const trigger = useRef<HTMLButtonElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  const invalid = selection && issue(selection);
  const span = selection && !invalid ? describe(selection) : undefined;
  const already = span && saved.some(s => same(s.review, span));
  const current = already ? undefined : span;
  const reason = invalid ?? (current && conflict(current, saved));
  const count = saved.length + (current ? 1 : 0);
  const disabled = !sheet || !count || !!feedback.dragging || (!!selection && !sourceCurrent) || !!reason || !!outcome;
  const hint = !sheet ? "只选一处时仅能编辑正文。要填写固定文字或表格，请选至少两处不相邻的正文。"
    : reason ?? (saved.length ? current ? "检查时会包括当前选区。要继续选下一处，请先添加这一处。"
      : "可再选一处不相邻的正文，或检查已添加的可写区。点击 × 可移除选区。"
      : selection ? "只写正文可直接检查。要填写固定内容，请先添加这一处，再选一处不相邻的正文。"
      : "点击段落，或沿左侧页边条拖选多段。未选内容会固定，要填的文字或表格请留在固定区。");

  function replace(next: Saved[]) {
    receipts.current = next;
    setSaved(next);
  }

  function clear() {
    for (const item of receipts.current) discard(item.request);
    receipts.current = [];
  }

  useLayoutEffect(() => {
    setSaved([]);
    return clear;
  }, [draft.profile, draft.headingNumberingMode]);

  useLayoutEffect(() => {
    setOutcome(undefined);
    const identity = sheet?.pages[0].identity;
    // A new print window has its own revision, PDF and generation. The input,
    // session, field revision and Word environment must still be identical.
    if (identity && receipts.current.some(({ request: { source }, environment }) =>
      source.sessionId !== identity.sessionId || source.fieldRevision !== identity.fieldRevision ||
      source.inputSha256 !== identity.inputSha256 || environment !== identity.environmentSha256)) {
      clear();
      setSaved([]);
      setOutcome({ error: stale });
    }
    return () => {
      discard(pending.current);
      pending.current = undefined;
    };
  }, [sheet, selection, draft.profile, draft.headingNumberingMode]);

  useLayoutEffect(() => {
    if (outcome) close.current?.focus({ preventScroll: true });
    else if (restoreFocus.current) {
      restoreFocus.current = false;
      trigger.current?.focus({ preventScroll: true });
    }
  }, [outcome]);

  function dismiss() {
    discard(pending.current);
    pending.current = undefined;
    restoreFocus.current = true;
    setOutcome(undefined);
  }

  function fail(request: Pending, error: unknown) {
    discard(request);
    if (pending.current !== request) return;
    pending.current = undefined;
    const message = error instanceof Error ? error.message : String(error);
    setOutcome({ error: !request.current() || message.startsWith("[STUDIO_PAGE_STALE]") ? stale : message });
  }

  async function inspect(retain = false) {
    if (!sheet || disabled || (retain && !current) || pending.current || getModalStackDepth()) return;
    const verified = selection && sheet.rail.range(selection.anchor, selection.focus);
    const valid = () => live(sheet) && (!selection || !!sourceCurrent?.());
    if (!valid() || (selection && (!verified || verified.units.length !== selection.units.length ||
        verified.units.some((unit, i) => unit !== selection.units[i])))) return setOutcome({ error: stale });
    const { sessionId, revision, fieldRevision, generation, inputSha256, pdfSha256, environmentSha256 } = sheet.pages[0].identity;
    const source: StudioSourceRangeRequest = {
      sessionId, revision, fieldRevision, generation, inputSha256, pdfSha256,
      children: current ? verified!.units.map(unit => unit.owner.childIndex) : [],
      ...(retain && { retain: true }),
      ...(saved.length && { retained: saved.map(item => item.review.reviewId) }),
    };
    const request: Pending = { source, current: valid };
    pending.current = request;
    setOutcome("checking");
    try {
      const result = await reviewStudioSourceRange(source);
      if (typeof result?.reviewId === "string" && result.reviewId.trim() &&
          !saved.some(item => item.review.reviewId === result.reviewId)) request.reviewId = result.reviewId;
      if (pending.current !== request) return discard(request);
      if (!valid()) throw Error(stale);
      checkReview(result, saved, current);
      if (retain) {
        const page = verified!.units[0].pieces[0].pageNumber;
        // Do not retain a closed-over rail, canvas or gesture between windows.
        replace([...saved, { page, environment: environmentSha256, review: result,
          request: { source, reviewId: result.reviewId } }].sort((a,b) => a.review.startChildIdx - b.review.startChildIdx));
        pending.current = undefined;
        restoreFocus.current = true;
        setOutcome(undefined);
      } else setOutcome({ review: result });
    } catch (error) {
      fail(request, error);
    }
  }

  const review = outcome && typeof outcome === "object" && "review" in outcome ? outcome.review : undefined;
  async function confirm() {
    const request = pending.current;
    if (!review || !request || request.reviewId !== review.reviewId || getModalStackDepth() !== 1) return;
    if (!request.current()) return fail(request, stale);
    setOutcome("confirming");
    try {
      const result = await confirmStudioSourceRange({
        source: request.source, review, effectiveProfile: draft.profile,
        ...(draft.headingNumberingMode && { headingNumberingMode: draft.headingNumberingMode }),
      });
      if (pending.current !== request) return;
      if (!request.current() || getModalStackDepth() !== 1 ||
          typeof result?.sourceRange !== "string" || !result.sourceRange.trim() ||
          result.sourceRegionCount !== review.regions?.length ||
          typeof result.baseHash !== "string" || !/^[a-f0-9]{64}$/.test(result.baseHash) ||
          !Array.isArray(result.operations) || result.operations.length) throw Error(stale);
      request.reviewId = undefined;
      try {
        draft.accept({ sourceRange: result.sourceRange, baseHash: result.baseHash, operations: [],
          ...(result.sourceRegionCount !== undefined && { sourceRegionCount: result.sourceRegionCount }) });
      } catch (error) {
        request.reviewId = review.reviewId;
        throw error;
      }
      pending.current = undefined;
      clear();
      setSaved([]);
      setOutcome(undefined);
    } catch (error) {
      fail(request, error);
    }
  }

  if (!available) return null;
  return <>
    <div className="shrink-0 border-b border-blue-100 bg-blue-50 px-4 py-1.5 text-xs text-blue-950">
      <div className="grid grid-cols-1 items-center gap-x-3 min-[560px]:grid-cols-[minmax(0,1fr)_auto]">
        {saved.length > 0 ? <ul className="flex h-9 items-center gap-1 overflow-x-auto whitespace-nowrap"
          aria-label="已添加的可写区" data-testid="studio-source-range-list">
          {saved.map(item => <li key={item.review.reviewId}>
            <button type="button" className="flex items-center gap-1 rounded-md border border-blue-200 bg-white px-2 py-1 text-blue-900 hover:bg-blue-100"
              disabled={!!outcome} aria-label={"移除第 " + item.page + " 页" + ordinal(item.review)} onClick={() => {
                if (pending.current) return;
                if (span && same(span, item.review)) {
                  removed.current = selection;
                  feedback.clearSourceSelection?.();
                }
                discard(item.request);
                replace(saved.filter(s => s !== item));
              }}>
              第 {item.page} 页 · {ordinal(item.review)}<X size={13} />
            </button>
          </li>)}
        </ul> : <p className="h-9 truncate font-medium leading-9">
          {!sheet ? "点击「选择可写区」开始划区" : span ? "当前选中 · " + ordinal(span) : "选择可写的正文，其他内容固定"}
        </p>}
        <div className="flex h-9 items-center gap-2">
          <button type="button" data-testid="studio-source-range-add" disabled={disabled || !current}
            className={UI_BTN_SECONDARY_CLS} onClick={() => void inspect(true)}>
            <Plus size={15} />添加这一处
          </button>
          <button type="button" data-testid="studio-source-range-check" ref={trigger}
            className={UI_BTN_COBALT_CLS} disabled={disabled}
            onClick={() => void inspect()}><ScanLine size={15} />检查可写区{count > 0 && "（" + count + " 处）"}</button>
        </div>
      </div>
      <p role="status" className={"h-10 leading-5 md:h-5 " + (reason ? "text-amber-900" : "text-blue-900")}>{hint}</p>
    </div>
    <ModalDialog open={!!outcome} onClose={dismiss} layer="stacked" size="md"
      ariaLabel="检查可写区" panelClassName="max-h-[85vh] overflow-y-auto p-5 text-sm text-slate-800">
      <h2 className="text-base font-semibold">检查可写区</h2>
      <div className="my-4">
        {outcome === "checking" ? <p role="status">正在核对原稿和选区边界…</p>
          : outcome === "confirming" ? <p role="status">正在保留固定内容并转换选中的正文…</p>
          : outcome && ("error" in outcome
            ? <p role="alert" data-testid="studio-source-range-error"
                className="break-words rounded-lg bg-amber-50 p-3 text-amber-950">{outcome.error}</p>
            : <Summary review={outcome.review} />)}
      </div>
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" ref={close} onClick={dismiss} data-testid="studio-source-range-cancel"
          className={UI_BTN_SECONDARY_CLS}>{outcome === "checking" ? "取消检查" : outcome === "confirming" ? "取消生成" : "返回原稿"}</button>
        {review && <button type="button" onClick={() => void confirm()} data-testid="studio-source-range-confirm"
          className={UI_BTN_COBALT_CLS}>固定选区外内容并生成草稿</button>}
      </div>
    </ModalDialog>
  </>;
}

function Summary({ review }: { review: StudioSourceRangeReview }) {
  const spans = review.regions ?? [review];
  const fixed = (label: string, count: number) =>
    <li className="flex items-center gap-2 px-3 py-2 text-slate-600">
      <LockKeyhole size={14} />{label}<span className="ml-auto">{count ? count + " 项拟固定" : "无内容"}</span>
    </li>;
  return <div data-testid="studio-source-range-review">
    <ol className="overflow-hidden rounded-lg border border-slate-200">
      {spans.map((span, i) => {
        const length = span.endChildIdxExclusive - span.startChildIdx;
        return <Fragment key={span.startChildIdx}>
          {fixed(i ? "两处之间" : "选区之前", span.startChildIdx - (i ? spans[i - 1].endChildIdxExclusive : 0))}
          <li className="bg-blue-50 px-3 py-3 text-blue-950">
            <div className="flex flex-wrap items-center justify-between gap-2 font-medium">
              <span>可写区 · {ordinal(span)}</span>
              <span>{length} 项{span.tables > 0 && "，含 " + span.tables + " 张整表"}</span>
            </div>
            <p className="mt-1 text-xs text-blue-800">选中内容将保留，作为可编辑的正文。</p>
          </li>
        </Fragment>;
      })}
      {fixed("选区之后", review.totalChildren - spans.at(-1)!.endChildIdxExclusive)}
    </ol>
    <p className="mt-3 text-sm leading-6 text-slate-800">{spans.length === 1
      ? "只选一处时，仅正文可编辑。若要填写固定文字或表格，请返回原稿，添加当前选区，再选一处不相邻的正文。"
      : "生成草稿后，可编辑可写区内的正文。要设置填写项，请选择固定区内的短文字或单元格。"}</p>
    <p className="mt-2 text-xs leading-5 text-slate-600">选区外保留原稿版式。生成草稿不会修改原稿，也不会自动保存模板。</p>
  </div>;
}
