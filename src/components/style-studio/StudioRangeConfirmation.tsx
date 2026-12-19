import { useLayoutEffect, useRef, useState } from "react";
import { inspectFixedZoneTextView } from "../../lib/tauri";
import type { StudioZoneSelection, TemplateFieldDef } from "../../types/style";
import { ModalDialog } from "../common/ModalDialog";
import { useStudioConfirmationFocus } from "./StudioUnsavedExitDialog";
import type { DocxBodyStructureReport } from "../../types/studioCompare";
import {
  activePlan, returnToLibrary, checkSavedFields, checkStoryChanges, needsStoryCheck, planRangeFields,
  type RangeFieldPlan,
} from "./studioRangeFields";
import type { useStudioFieldSessions } from "./useStudioFieldSessions";
import type { ZoningChange } from "./useStudioZoning";

interface ChangePlan {
  change: ZoningChange;
  removed: string[];
  fields?: RangeFieldPlan;
}

interface GuardOptions {
  identity: string;
  sessionId?: string;
  sessions: Pick<ReturnType<typeof useStudioFieldSessions>, "marks" | "apply" | "setMarks" | "revision" | "library">;
  report?: DocxBodyStructureReport | null;
  savedFields?: readonly TemplateFieldDef[];
  setBusy: (busy: boolean) => void;
}

export function useStudioRangeGuard({
  identity, sessionId, sessions, report, savedFields, setBusy,
}: GuardOptions) {
  const { marks } = sessions;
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
    const value = fields.next;
    const returning = !next && sessions.library.session;
    const view = await sessions.apply(sessionId, next, activePlan(value));
    if (!current()) return;
    if (!change.commit()) {
      const prev = marks.sessionId === sessionId ? marks : undefined;
      await sessions.apply(sessionId, prev?.zone, activePlan(prev), view.fieldRevision);
      throw Error("范围已变化，请重新选择。");
    }
    sessions.setMarks(returning ? returnToLibrary(value, returning.sessionId) : value);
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
        inspectFixedZoneTextView({ sessionId, zoneSelection, expectedFieldRevision: sessions.revision(sessionId) });
      const original = marks?.zone ?? previous;
      const [from, to] = await Promise.all([
        original ? inspect(original) : undefined,
        next ? inspect(next) : undefined,
      ]);
      if (!current()) return;
      if (replacingSaved) checkSavedFields(savedFields, to, removed);
      if (report && checkStories && next) checkStoryChanges(report, next, from, to, removed);
      let fields: RangeFieldPlan | undefined;
      if ((marks && marks.sessionId !== sessionId) || (replacingSaved && sessions.library.session)) {
        const existing = marks ?? {
          sessionId: sessions.library.session!.sessionId, ops: [], labels: [], inactiveWord: undefined,
        };
        if (existing.sessionId !== sessions.library.session?.sessionId) {
          throw Error("原文会话已变化，请重新确认填写项位置。");
        }
        const { inactiveWord, ...library } = existing;
        if (inactiveWord && inactiveWord.sessionId !== sessionId) {
          throw Error("参考范文已变化，不能恢复先前的标记。");
        }
        const resumed = inactiveWord && planRangeFields(inactiveWord, undefined, next, to);
        const saved = await inspectFixedZoneTextView({
          sessionId: existing.sessionId, expectedFieldRevision: sessions.revision(existing.sessionId),
        });
        if (!current()) return;
        const affected = [...new Set([...saved.fields.map(f => f.key),
          ...existing.ops.map(op => op.fieldKey), ...existing.labels.map(l => l.fieldKey)])];
        fields = {
          removed: affected, restored: resumed?.restored ?? [],
          locations: saved.paragraphs.flatMap(p => p.existingTokens.map(t => {
            const cell = p.rowIndex !== undefined && p.colIndex !== undefined
              ? "，第 " + (p.rowIndex + 1) + " 行，第 " + (p.colIndex + 1) + " 列" : "";
            return t.fieldKey + " · " + p.part + cell + "，段落 " + (p.paraIndex + 1) +
              "，第 " + (t.charStart + 1) + " 字符";
          })),
          next: { sessionId, zone: next, ops: [], labels: [], ...resumed?.next, library },
        };
      } else if (marks) {
        fields = planRangeFields(marks, from, next, to);
      }
      for (const name of fields?.removed ?? []) removed.add(name);
      const plan = { change, removed: [...removed], fields };
      if (removed.size || change.disjoint || fields?.restored.length) setPending(plan);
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
              {plan.fields?.locations.map((location, i) => <li key={i}>{location}</li>)}
            </ul>
          </div>
        )}
        {plan.fields?.locations.length ? (
          <p>{plan.fields.next.library && !change.previousSelection
            ? "将用范文的固定区替换模板库原有位置。请核对同名标记和显示名称，有差异时需重新标记。撤销可恢复模板库草稿。"
            : "移出的草稿标记不会写入模板。原位置重新成为固定区并核对一致后可恢复。"}</p>
        ) : null}
        {plan.fields?.restored.length ? <p>将恢复 {plan.fields.restored.join("、")}</p> : null}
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
