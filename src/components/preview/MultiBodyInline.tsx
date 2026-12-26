import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Check, X } from "lucide-react";
import { editTextRuns, mergeRuns, sliceTextRuns } from "../../lib/odxml/inlineRuns";
import { cancelAutoSaveTimer, scheduleAutoSaveIfNeeded } from "../../store/services/autoSaveController";
import { useAppStore } from "../../store/useAppStore";
import type { MultiBodyOperation } from "../../types/document";
import type { MultiBodyKey } from "../../types/style";
import type { WritingParagraph } from "./usePreviewBlockActions";

export interface InlineDraft {
  key: MultiBodyKey;
  ownerId: string;
  before: WritingParagraph;
  offset: number;
  initial: string;
  selection?: { start: number; end: number };
}

interface Props {
  draft: InlineDraft;
  feedback: (message: string) => void;
  finish: (id: string, offset: number, direction?: number, split?: boolean) => void;
}

/** One local paragraph draft. Never reconstruct a whole document from contentEditable DOM. */
export function MultiBodyInline({ draft, feedback, finish }: Props) {
  const { key, ownerId, before } = draft;
  const original = before.runs.map(run => run.text).join("");
  const [value, setValue] = useState(draft.initial);
  const [busy, setBusy] = useState(false);
  const composing = useRef(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const previous = useRef(draft.initial);
  const formatted = useRef(mergeRuns(editTextRuns(before.runs, draft.initial,
    { caret: draft.offset, selection: draft.selection })));
  useLayoutEffect(() => {
    const area = input.current!;
    // While a local draft owns the caret, a toolbar click must not save the
    // previous generation, move a marker, or silently discard uncommitted input.
    const suspended: HTMLElement[] = [];
    let active = area.parentElement!;
    while (active.parentElement && active.parentElement !== document.body) {
      for (const sibling of Array.from(active.parentElement.children)) {
        if (sibling !== active && sibling instanceof HTMLElement && !sibling.inert &&
            sibling.id !== "writer-guide") {
          sibling.inert = true;
          suspended.push(sibling);
        }
      }
      active = active.parentElement;
    }
    area.focus({ preventScroll: true });
    area.setSelectionRange(draft.offset, draft.offset);
    area.scrollIntoView?.({ block: "nearest" });
    return () => { for (const sibling of suspended) sibling.inert = false; };
  }, [draft]);
  useLayoutEffect(() => {
    const area = input.current!;
    const fit = () => {
      area.style.height = "auto";
      area.style.height = Math.max(36, area.scrollHeight + 2) + "px";
    };
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, [value]);
  useEffect(() => {
    cancelAutoSaveTimer();
    return () => {
      const session = useAppStore.getState().activeNativeTemplate?.multiBody;
      if (session?.key.sessionId === key.sessionId && !session.pending) scheduleAutoSaveIfNeeded(useAppStore.getState);
    };
  }, [key.sessionId]);

  async function commit(split = false, direction?: number, save?: { saveAs: boolean }) {
    if (busy || composing.current) return;
    const state = useAppStore.getState();
    const area = input.current!;
    const caret = area.selectionStart;
    const runs = formatted.current;
    const operations: MultiBodyOperation[] = [];
    if ((split ? value.slice(0, caret) : value) !== original) {
      const left = split ? sliceTextRuns(runs, 0, caret) : runs;
      operations.push({ kind: "replace", ownerId, before, after: { ...before, runs: left } });
    }
    if (split) {
      const right = sliceTextRuns(runs, area.selectionEnd, value.length);
      operations.push({ kind: "insert", ownerId, anchorId: before.id, side: "after",
        block: { type: "paragraph", id: "", runs: right } });
    }
    if (operations.length) {
      setBusy(true);
      const ok = await state.editMultiBody(key, operations, !split, feedback);
      if (!ok) {
        setBusy(false);
        input.current?.focus();
        return;
      }
    }
    if (useAppStore.getState().activeNativeTemplate?.multiBody?.key.sessionId !== key.sessionId) return;
    finish(before.id, caret, split ? 1 : direction, split);
    if (save) await useAppStore.getState().saveActiveFile(save);
  }

  return (
    <div data-writer-inline="" className="flex flex-wrap items-start gap-1 rounded-md bg-blue-50 p-1">
      <textarea ref={input} aria-label="正文段落" data-testid="multi-body-inline" rows={1}
        className="min-w-0 flex-1 resize-none overflow-hidden rounded border border-blue-400 bg-white px-2 py-1 text-base leading-7 text-slate-900 outline-none"
        readOnly={busy} value={value} placeholder="输入正文…"
        onChange={e => {
          const text = e.target.value;
          if (text !== previous.current) {
            formatted.current = mergeRuns(editTextRuns(formatted.current, text, { caret: e.target.selectionStart }));
            previous.current = text;
          }
          setValue(text);
          feedback("");
        }}
        onCompositionStart={() => { composing.current = true; }}
        onCompositionEnd={() => { composing.current = false; }}
        onPaste={e => {
          if (e.clipboardData.getData("text/plain").includes("\uFFFC")) {
            e.preventDefault();
            feedback("请粘贴不含字段标记的纯文本。");
          }
        }}
        onDrop={e => e.preventDefault()}
        onKeyDown={e => {
          e.stopPropagation();
          if (composing.current || e.nativeEvent.isComposing || e.keyCode === 229) return;
          const mod = e.ctrlKey || e.metaKey;
          const { selectionStart: start, selectionEnd: end } = e.currentTarget;
          const atStart = !start && !end;
          const atEnd = start === value.length;
          if (e.key === "Escape") {
            e.preventDefault();
            if (!busy) finish(before.id, draft.offset);
          } else if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            void commit(!mod);
          } else if (mod && e.key.toLowerCase() === "s") {
            e.preventDefault();
            void commit(false, undefined, { saveAs: e.shiftKey });
          } else if (mod && ["f", "h", "p"].includes(e.key.toLowerCase())) {
            e.preventDefault();
            feedback("请先按 Ctrl+Enter 应用段落修改，或按 Esc 取消。");
          } else if ((atStart && e.key === "Backspace") || (atEnd && e.key === "Delete")) {
            e.preventDefault();
            feedback("已到段落边界，不能跨段删除。可用方向键移动或选择完整段落。");
          } else if (!e.shiftKey && ((atStart && e.key === "ArrowUp") || (atEnd && e.key === "ArrowDown"))) {
            e.preventDefault();
            void commit(false, e.key === "ArrowUp" ? -1 : 1);
          }
        }}
      />
      <button type="button" disabled={busy} aria-label="应用段落修改" title="应用段落修改 · Ctrl+Enter"
        className="rounded p-2 text-blue-800 hover:bg-blue-100" onClick={() => void commit()}><Check size={16} /></button>
      <button type="button" disabled={busy} aria-label="取消段落修改" title="取消段落修改 · Esc"
        className="rounded p-2 text-slate-600 hover:bg-white" onClick={() => finish(before.id, draft.offset)}><X size={16} /></button>
    </div>
  );
}
