import { useEffect, useRef, useState } from "react";
import { multiBodyOwnerId } from "../../lib/multiBodyPolicy";
import { mergeRuns } from "../../lib/odxml/inlineRuns";
import { cancelAutoSaveTimer, scheduleAutoSaveIfNeeded } from "../../store/services/autoSaveController";
import { useAppStore } from "../../store/useAppStore";
import type { DocBlock, MultiBodyOperation, TextRun } from "../../types/document";
import type { MultiBodyKey } from "../../types/style";
import { ModalDialog } from "../common/ModalDialog";
import { WritingTextEditor } from "./WritingFields";

export type MultiBodyDraft = { key: MultiBodyKey; label: string } & (
  | { mode: "source"; ownerId: string; xml: string }
  | { mode: "field"; fieldKey: string; before?: string }
  | { mode: "paragraph"; ownerId: string; before: Extract<DocBlock, { type: "paragraph" }> }
);

export function draftError(message: string): string {
  const state = useAppStore.getState();
  const owners = state.activeNativeTemplate!.multiBody!.policy.owners;
  const labels = new Map<string, string>();
  let writable = 0;
  let fixed = 0;
  for (const owner of owners) {
    labels.set(owner.id, owner.kind === "fixed" ? "固定内容 " + ++fixed : "正文 " + ++writable);
  }
  const counts = new Map<string, number>();
  for (const block of state.document.blocks) {
    const owner = multiBodyOwnerId(block.id)!;
    const position = (counts.get(owner) ?? 0) + 1;
    counts.set(owner, position);
    labels.set(block.id, labels.get(owner) + " · 第 " + position + " 块");
  }
  return message.replace(/^(?:operations\[\d+\]\s*)?(?:\[OD_[A-Z_]+\]\s*)?/, "")
    .replace(/(?:b_[0-9a-f]{32}_[0-9a-f]{32}|[rfo]_[0-9a-f]{32})/g, id => labels.get(id) ?? "指定位置");
}

/** Drafts retain the exact captured key and never enter the recovery or save channels. */
export function MultiBodyEditor({ draft, onClose }: { draft: MultiBodyDraft; onClose: () => void }) {
  const [text, setText] = useState(draft.mode === "source" ? draft.xml :
    draft.mode === "field" ? draft.before ?? "" : "");
  const [runs, setRuns] = useState<TextRun[]>(draft.mode === "paragraph" ? draft.before.runs : []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const editor = useRef<HTMLDivElement>(null);
  useEffect(() => {
    cancelAutoSaveTimer();
    editor.current?.querySelector<HTMLElement>("textarea,input")?.focus();
    return () => {
      const session = useAppStore.getState().activeNativeTemplate?.multiBody;
      if (session?.key.sessionId === draft.key.sessionId && !session.pending) {
        scheduleAutoSaveIfNeeded(useAppStore.getState);
      }
    };
  }, [draft.key.sessionId]);

  async function commit() {
    const state = useAppStore.getState();
    const operation: MultiBodyOperation = draft.mode === "paragraph"
      ? { kind: "replace", ownerId: draft.ownerId, before: draft.before, after: { ...draft.before, runs: mergeRuns(runs) } }
      : draft.mode === "source"
        ? { kind: "source", ownerId: draft.ownerId, xml: text }
        : { kind: "field", fieldKey: draft.fieldKey,
          ...(draft.before !== undefined && { before: draft.before }), ...(text && { after: text }) };
    setBusy(true);
    setError("");
    const applied = await state.editMultiBody(draft.key, [operation], draft.mode === "paragraph",
      message => setError(draftError(message)));
    if (applied) {
      onClose();
    } else {
      setBusy(false);
    }
  }

  return (
    <ModalDialog open onClose={onClose} closeDisabled={busy} closeOnBackdropClick={false}
      ariaLabel={draft.label} size={draft.mode === "source" ? "full" : "lg"}>
      <div ref={editor} data-testid={draft.mode === "source" ? "multi-body-source" : "multi-body-edit"}
        className="max-h-[88vh] space-y-4 overflow-auto p-6 text-sm text-slate-900">
        <h2 className="text-base font-semibold">{draft.label}</h2>
        {draft.mode === "source" ? <>
          <p className="text-xs text-slate-600">只可修改本区域中已有块的内容。请保留区域、块标识、类型和顺序，填写项需单独编辑。</p>
          <textarea aria-label="区域源码" value={text} onChange={e => setText(e.target.value)}
            spellCheck={false} disabled={busy}
            className="block h-[50vh] w-full rounded-md border border-slate-300 p-3 font-mono text-xs" />
        </> : draft.mode === "field" ? (
          <input aria-label={draft.label} value={text} onChange={e => setText(e.target.value)}
            disabled={busy} className="w-full rounded-md border border-slate-300 px-3 py-2" />
        ) : <WritingTextEditor label={draft.label} runs={runs} onChange={setRuns} disabled={busy} />}
        {error && <p role="alert" className="break-words text-sm text-red-700">{error}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" disabled={busy} onClick={onClose}
            className="rounded-md px-4 py-2 hover:bg-slate-100">取消</button>
          <button type="button" disabled={busy} onClick={() => void commit()}
            className="rounded-md bg-blue-600 px-4 py-2 text-white hover:bg-blue-700 disabled:opacity-50">应用修改</button>
        </div>
      </div>
    </ModalDialog>
  );
}
