import { useLayoutEffect, useRef, useState } from "react";
import { applyFixedZoneFieldRewrites, inspectFixedZoneTextView } from "../../lib/tauri";
import type { StudioZoneSelection, TemplateFieldDef } from "../../types/style";
import { ModalDialog } from "../common/ModalDialog";
import { useStudioConfirmationFocus } from "./StudioUnsavedExitDialog";
import type { DocxBodyStructureReport } from "../../types/studioCompare";
import {
  checkSavedFields, checkStoryChanges, needsStoryCheck, planRangeFields,
  type RangeFieldPlan, type SessionMarks,
} from "./studioRangeFields";
import type { ZoningChange } from "./useStudioZoning";

interface ChangePlan {
  change: ZoningChange;
  removed: string[];
  fields?: RangeFieldPlan;
}

interface GuardOptions {
  identity: string;
  sessionId?: string;
  marks?: SessionMarks;
  report?: DocxBodyStructureReport | null;
  savedFields?: readonly TemplateFieldDef[];
  onRebased: (marks: SessionMarks | undefined) => void;
  setBusy: (busy: boolean) => void;
}

export function useStudioRangeGuard({
  identity, sessionId, marks, report, savedFields, onRebased, setBusy,
}: GuardOptions) {
  const [pending, setPending] = useState<ChangePlan | null>(null);
  const [error, setError] = useState("");
  const generation = useRef(0);
  const locked = useRef(false);

  useLayoutEffect(() => {
    setPending(null);
    setBusy(false);
    setError("");
    locked.current = false;
    return () => { generation.current++; };
  }, [identity, sessionId, setBusy]);

  async function run(operation: (current: () => boolean) => Promise<void>) {
    const token = generation.current;
    const current = () => generation.current === token;
    locked.current = true;
    setBusy(true);
    try {
      await operation(current);
    } catch (err) {
      if (current()) setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (current()) {
        setBusy(false);
        locked.current = false;
      }
    }
  }

  async function commit(plan: ChangePlan, current: () => boolean) {
    const { change, fields } = plan;
    if (!fields || !marks) {
      if (!change.commit()) throw Error("范围已变化，请重新选择。");
      return;
    }
    if (!sessionId) throw Error("范文会话已结束，请重新打开。");
    const next = change.nextSelection;
    const retained = next && fields.retained.length
      ? { zone: next, batches: fields.retained } : undefined;
    const replay = (value?: SessionMarks) => applyFixedZoneFieldRewrites({
      sessionId, zoneSelection: value?.zone, replay: value?.batches ?? [], ops: [],
    });
    await replay(retained);
    if (!current()) return;
    if (!change.commit()) {
      await replay(marks);
      throw Error("范围已变化，请重新选择。");
    }
    // Batch both state updates in one turn so a single undo restores both.
    onRebased(retained);
  }

  function beforeChange(change: ZoningChange): boolean {
    if (locked.current || pending) return false;
    setError("");
    const next = change.nextSelection;
    const previous = change.previousSelection;
    const replacingSaved = !previous && !!next && !!savedFields?.length;
    if (JSON.stringify(next) === JSON.stringify(previous) && !change.affectedFieldKeys.length) {
      return true;
    }
    const removed = new Set(change.affectedFieldKeys);
    const checkStories = needsStoryCheck(report, next);
    if (!marks && !replacingSaved && !checkStories) {
      if (!change.disjoint && !removed.size) return true;
      setPending({ change, removed: [...removed] });
      return false;
    }

    void run(async current => {
      if (!sessionId) throw Error("请等待参考范文加载完成，再调整正文范围。");
      const inspect = (zoneSelection: StudioZoneSelection) =>
        inspectFixedZoneTextView({ sessionId, zoneSelection });
      const original = marks?.zone ?? previous;
      const [from, to] = await Promise.all([
        original ? inspect(original) : undefined,
        next ? inspect(next) : undefined,
      ]);
      if (!current()) return;
      if (replacingSaved) checkSavedFields(savedFields, to, removed);
      if (report && checkStories && next) checkStoryChanges(report, next, from, to, removed);
      const fields = marks && from ? planRangeFields(marks, from, next, to) : undefined;
      for (const name of fields?.removed ?? []) removed.add(name);
      const plan = { change, removed: [...removed], fields };
      if (removed.size || change.disjoint) setPending(plan);
      else await commit(plan, current);
    });
    return false;
  }

  function confirm() {
    if (!pending || locked.current) return;
    setPending(null);
    void run(current => commit(pending, current));
  }

  return { error, beforeChange, pending, confirm, cancel: () => setPending(null) };
}

function rangeLabel(zone?: StudioZoneSelection) {
  if (zone?.mode === "styleOnly") return "仅使用样式";
  if (zone?.mode !== "userTopLevelRange") return "未划分正文";
  const start = zone.startChildIdx + 1;
  const end = zone.endChildIdxExclusive;
  return start === end ? "第 " + start + " 项" : "第 " + start + " 至 " + end + " 项";
}

export function StudioRangeConfirmation({ guard }: { guard: ReturnType<typeof useStudioRangeGuard> }) {
  const plan = guard.pending;
  const cancel = useStudioConfirmationFocus(Boolean(plan));
  if (!plan) return null;
  const { change, removed } = plan;
  return (
    <ModalDialog open onClose={guard.cancel} layer="confirm" size="md"
      ariaLabelledBy="studio-change-title" panelClassName="w-full max-w-md p-6">
      <h2 id="studio-change-title" className="font-semibold text-slate-900">确认调整正文范围？</h2>
      <div className="mt-3 space-y-3 text-sm leading-6 text-slate-600">
        <p>{rangeLabel(change.previousSelection)} → {rangeLabel(change.nextSelection)}</p>
        {change.disjoint && <p>新范围与原正文没有重叠。确认后将用新范围替换原正文范围。</p>}
        {removed.length > 0 && (
          <div className="rounded-lg bg-amber-50 p-3 text-amber-900">
            <p>以下填写项在新范围内将失去部分或全部固定位置。</p>
            <ul className="mt-1 max-h-40 list-inside list-disc overflow-auto break-all">
              {removed.map(name => <li key={name}>{name}</li>)}
            </ul>
          </div>
        )}
        <p>只修改模板草稿，原文件保持不变。可撤销本次调整。</p>
      </div>
      <div className="mt-6 flex justify-end gap-3 text-sm">
        <button ref={cancel} type="button" onClick={guard.cancel}
          className="rounded-md border border-slate-200 px-4 py-2">取消</button>
        <button type="button" data-testid="studio-confirm-range-change" onClick={guard.confirm}
          className="rounded-md bg-blue-600 px-4 py-2 text-white hover:bg-blue-700">确认调整</button>
      </div>
    </ModalDialog>
  );
}
