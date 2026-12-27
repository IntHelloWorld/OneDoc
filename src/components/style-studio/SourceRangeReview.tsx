import { LockKeyhole, ScanLine } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import type { RailRange } from "../../lib/studioPageMap/selection";
import { confirmStudioSourceRange, discardStudioSourceRange, reviewStudioSourceRange } from "../../lib/tauri";
import type { StudioSourceRangeRequest, StudioSourceRangeReview } from "../../types/studioCompare";
import type { StudioDirectChanges } from "../../types/studioPageMap";
import type { StyleProfile } from "../../types/style";
import { UI_BTN_COBALT_CLS, UI_BTN_SECONDARY_CLS } from "../common/FormControls";
import { getModalStackDepth, ModalDialog } from "../common/ModalDialog";
import type { RailWindow } from "./studioWordPages";
import type { RailFeedback } from "./useWordRailGesture";

const stale = "原稿或页面已更新，请重新定位并选择。";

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

function checkReview(result: StudioSourceRangeReview, children: number[], tables: number) {
  if (typeof result?.reviewId !== "string" || !result.reviewId.trim() ||
      result.startChildIdx !== children[0] || result.endChildIdxExclusive !== children.at(-1)! + 1
      || !Number.isSafeInteger(result.totalChildren) || result.totalChildren < result.endChildIdxExclusive
      || result.tables !== tables) throw Error(stale);
  if (result.totalChildren === children.length) throw Error("已选中全部原稿。全文可写时，请使用普通制模入口。");
  return result;
}

type Outcome = { review: StudioSourceRangeReview } | { error: string } | "checking" | "confirming";
type Pending = { source: StudioSourceRangeRequest; reviewId?: string };

/** Native discard covers both a pending review and an in-flight confirmation.
 * The original request must also own late replies after a different selection. */
function discard(request?: Pending) {
  if (!request?.reviewId) return;
  const { sessionId, fieldRevision } = request.source;
  const { reviewId } = request;
  request.reviewId = undefined;
  void discardStudioSourceRange(sessionId, fieldRevision, reviewId).catch((error: unknown) => {
    // Closing the session or replacing the print can retire the review first.
    const message = error instanceof Error ? error.message : String(error);
    if (!message.startsWith("[STUDIO_PAGE_STALE]")) console.error("无法释放原稿划区授权", error);
  });
}

export interface SourceDraft {
  profile: StyleProfile;
  headingNumberingMode?: string;
  accept(changes: StudioDirectChanges): void;
}

/** A reference never grants edit authority. Only a validated native draft can leave this review. */
export function SourceRangeReview({ sheet, feedback, draft }: {
  sheet?: RailWindow; feedback: RailFeedback; draft: SourceDraft;
}) {
  const { selection, sourceCurrent } = feedback;
  const [outcome, setOutcome] = useState<Outcome>();
  const pending = useRef<Pending>(undefined);
  const trigger = useRef<HTMLButtonElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  const reason = selection && issue(selection);
  const hint = !sheet ? "先点击「选择段落和文字」，再在页边拖选可写区。"
    : reason ?? (selection ? "核对选中内容和前后拟固定的位置。" : "在页边拖选连续的完整段落或整表，也可按 Shift 和方向键扩选。");

  useLayoutEffect(() => {
    setOutcome(undefined);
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
    setOutcome({ error: !sourceCurrent?.() || message.startsWith("[STUDIO_PAGE_STALE]") ? stale : message });
  }

  async function inspect() {
    if (!sheet || !selection || reason || pending.current || getModalStackDepth()) return;
    const verified = sheet.rail.range(selection.anchor, selection.focus);
    if (!sourceCurrent?.() || !verified || verified.units.length !== selection.units.length ||
        verified.units.some((unit, i) => unit !== selection.units[i])) return setOutcome({ error: stale });
    const { sessionId, revision, fieldRevision, generation, inputSha256, pdfSha256 } = sheet.pages[0].identity;
    const children = verified.units.map(unit => unit.owner.childIndex);
    const source = { sessionId, revision, fieldRevision, generation, inputSha256, pdfSha256, children };
    const request: Pending = { source };
    pending.current = request;
    setOutcome("checking");
    try {
      const result = await reviewStudioSourceRange(source);
      if (typeof result?.reviewId === "string" && result.reviewId.trim()) request.reviewId = result.reviewId;
      if (pending.current !== request) return discard(request);
      if (!sourceCurrent()) throw Error(stale);
      const tables = verified.units.filter(unit => unit.kind === "table").length;
      setOutcome({ review: checkReview(result, children, tables) });
    } catch (error) {
      fail(request, error);
    }
  }

  const review = outcome && typeof outcome === "object" && "review" in outcome ? outcome.review : undefined;
  async function confirm() {
    const request = pending.current;
    if (!review || !request || request.reviewId !== review.reviewId || getModalStackDepth() !== 1) return;
    if (!sourceCurrent?.()) return fail(request, stale);
    setOutcome("confirming");
    try {
      const result = await confirmStudioSourceRange({
        source: request.source, review, effectiveProfile: draft.profile,
        ...(draft.headingNumberingMode && { headingNumberingMode: draft.headingNumberingMode }),
      });
      if (pending.current !== request) return;
      if (!sourceCurrent() || getModalStackDepth() !== 1 ||
          typeof result?.sourceRange !== "string" || !result.sourceRange.trim() ||
          typeof result.baseHash !== "string" || !/^[a-f0-9]{64}$/.test(result.baseHash) ||
          !Array.isArray(result.operations) || result.operations.length) throw Error(stale);
      // Accept can synchronously unmount this dialog. Transfer ownership to
      // history before calling it, and reclaim the handle if the handoff fails.
      request.reviewId = undefined;
      try {
        draft.accept({ sourceRange: result.sourceRange, baseHash: result.baseHash, operations: [] });
      } catch (error) {
        request.reviewId = review.reviewId;
        throw error;
      }
      pending.current = undefined;
      setOutcome(undefined);
    } catch (error) {
      fail(request, error);
    }
  }

  return <>
    <div className="flex shrink-0 items-center justify-between gap-3 border-b border-blue-100 bg-blue-50 px-4 py-2 text-xs">
      <p role="status" className="truncate text-blue-950" title={hint}>{hint}</p>
      <button type="button" data-testid="studio-source-range-check" ref={trigger}
        className={UI_BTN_COBALT_CLS + " shrink-0"} disabled={!sheet || !selection || !sourceCurrent || !!reason || !!outcome}
        onClick={() => void inspect()}><ScanLine size={15} />检查可写区</button>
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
  const { startChildIdx: start, endChildIdxExclusive: end, totalChildren, tables } = review;
  const fixed = (label: string, count: number) =>
    <li className="flex items-center gap-2 px-3 py-2 text-slate-600">
      <LockKeyhole size={14} />{label}<span className="ml-auto">{count ? count + " 项拟固定" : "无内容"}</span>
    </li>;
  return <div data-testid="studio-source-range-review">
    <ol className="overflow-hidden rounded-lg border border-slate-200">
      {fixed("选区之前", start)}
      <li className="bg-blue-50 px-3 py-3 text-blue-950">
        <div className="flex flex-wrap items-center justify-between gap-2 font-medium">
          <span>可写区 · 第 {start + 1}{end > start + 1 ? " 至 " + end : ""} 项</span>
          <span>{end - start} 项{tables > 0 && "，含 " + tables + " 张整表"}</span>
        </div>
        <p className="mt-1 text-xs text-blue-800">选中内容将保留，作为可编辑的正文。</p>
      </li>
      {fixed("选区之后", totalChildren - end)}
    </ol>
    <p className="mt-3 text-xs leading-5 text-slate-600">保留选区前后的原文和版式，只转换可写区。生成草稿不会修改原稿，也不会自动保存模板。</p>
  </div>;
}
