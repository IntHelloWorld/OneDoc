import { useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { ArrowDown, ArrowUp, Replace, X } from "lucide-react";
import { findMultiBodyText, type MultiBodyText, type MultiBodyTextRange } from "../../lib/multiBodyText";
import { useAppStore } from "../../store/useAppStore";
import type { MultiBodySession } from "../../types/style";
import { LOCKED_SELECTION } from "./usePreviewBlockActions";

/** Use CSS highlights instead of rewriting runs, including a match across linked values. */
function showMatch(root: HTMLElement, match: MultiBodyTextRange, text: string) {
  const block = root.querySelector<HTMLElement>('[data-block-id="' + match.blockId + '"]')!;
  const content = block.querySelector<HTMLElement>("[data-writer-content]")!;
  block.dataset.findStart = String(match.start);
  const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  let cursor = 0;
  let target: HTMLElement = block;
  let current: Node | null;
  let started = false;
  while ((current = walker.nextNode())) {
    const value = current.textContent!;
    const position = text.indexOf(value, cursor);
    if (position < 0) continue;
    cursor = position + value.length;
    if (!started && cursor > match.start) {
      range.setStart(current, Math.max(0, match.start - position));
      target = current.parentElement!;
      started = true;
    }
    if (started && cursor >= match.end) {
      range.setEnd(current, Math.max(0, match.end - position));
      if (typeof Highlight !== "undefined") CSS.highlights.set("writer-match", new Highlight(range));
      break;
    }
  }
  target.scrollIntoView?.({ block: "center", inline: "nearest" });
  // A single paragraph can be longer than the viewport. Center the first
  // highlighted line rather than the paragraph or the entire table.
  const scroll = root.closest<HTMLElement>("[data-writer-scroll]");
  const first = range.getClientRects?.()[0];
  if (scroll && first) {
    const viewport = scroll.getBoundingClientRect();
    scroll.scrollTop += first.top + first.height / 2 - (viewport.top + viewport.height / 2);
  }
  return () => {
    if (typeof Highlight !== "undefined") CSS.highlights.delete("writer-match");
    delete block.dataset.findStart;
  };
}

export function MultiBodyFind({ projected, root, session, feedback }: {
  projected: MultiBodyText;
  root: RefObject<HTMLElement | null>;
  session: MultiBodySession;
  feedback: (message: string) => void;
}) {
  const mode = useAppStore(s => s.findReplaceMode);
  const open = useAppStore(s => s.setFindReplaceOpen);
  const query = useAppStore(s => s.findQuery);
  const setQuery = useAppStore(s => s.setFindQuery);
  const replacement = useAppStore(s => s.replaceQuery);
  const setReplacement = useAppStore(s => s.setReplaceQuery);
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [index, setIndex] = useState(0);
  const matches = useMemo(() => findMultiBodyText(projected, query, caseSensitive), [projected, query, caseSensitive]);
  const input = useRef<HTMLInputElement>(null);
  const position = Math.min(index, matches.length - 1);
  const match = matches[position];
  const readOnly = !!(session.pending || session.recovery || session.recoveryIssue);

  useLayoutEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, [mode]);
  useLayoutEffect(() => {
    if (!root.current || !match) return;
    const block = projected.blocks.find(b => b.id === match.blockId)!;
    return showMatch(root.current, match, block.text);
  }, [root, match, projected]);

  function close() {
    open(false);
    feedback("");
    if (match) useAppStore.getState().requestScrollToBlock(match.blockId);
  }
  function advance(direction: number) {
    if (matches.length) setIndex((position + direction + matches.length) % matches.length);
  }
  async function replaceAll() {
    const ids = new Set(matches.map(item => item.blockId));
    const targets = projected.blocks.filter(block => ids.has(block.id));
    if (!targets.length || readOnly) return;
    if (targets.some(block => block.fixed || block.ownerId !== targets[0].ownerId)) {
      feedback(LOCKED_SELECTION);
      return;
    }
    if (matches.some(item => projected.occurrences.some(field => field.blockId === item.blockId &&
        field.start < item.end && field.end > item.start))) {
      feedback("查找结果包含填写项，请在文档顶部单独填写。");
      return;
    }
    const ok = await useAppStore.getState().runMultiBodyCommand(session.key, {
      action: "replaceAll", find: query, replace: replacement, caseSensitive, ownerId: targets[0].ownerId,
    });
    if (ok) setIndex(0);
  }

  return (
    <div role="search" className="flex flex-wrap items-center gap-2 border-b border-slate-200 bg-white px-4 py-2 text-xs text-slate-700"
      onKeyDown={e => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === "Enter") { e.preventDefault(); advance(e.shiftKey ? -1 : 1); }
        if (e.key === "Escape") { e.preventDefault(); close(); }
      }}>
      <input ref={input} aria-label="查找文档文字" placeholder="查找正文、固定内容和填写值"
        data-testid="multi-body-find" value={query}
        className="min-w-28 max-w-72 flex-1 rounded border border-slate-300 px-2 py-1.5"
        onChange={e => { setQuery(e.target.value); setIndex(0); feedback(""); }} />
      <span aria-live="polite" data-testid="multi-body-results">{position + 1} / {matches.length}</span>
      <button type="button" aria-label="上一个结果" disabled={!match} onClick={() => advance(-1)}><ArrowUp size={16} /></button>
      <button type="button" aria-label="下一个结果" disabled={!match} onClick={() => advance(1)}><ArrowDown size={16} /></button>
      <button type="button" aria-pressed={caseSensitive} aria-label="区分大小写"
        className="rounded p-1 aria-pressed:bg-blue-100" onClick={() => {
          setCaseSensitive(!caseSensitive);
          setIndex(0);
        }}>Aa</button>
      {!readOnly && <button type="button" aria-label="切换替换栏" className="rounded p-1 hover:bg-slate-100"
        onClick={() => open(true, mode === "find" ? "replace" : "find")}><Replace size={15} /></button>}
      {mode === "replace" && !readOnly && <>
        <input aria-label="替换为" placeholder="替换为" value={replacement}
          className="min-w-24 max-w-60 flex-1 rounded border border-slate-300 px-2 py-1.5"
          onChange={e => setReplacement(e.target.value)} />
        <button type="button" disabled={!match || query === replacement} onClick={() => void replaceAll()}
          className="rounded px-2 py-1.5 text-blue-700 hover:bg-blue-50 disabled:text-slate-400">全部替换</button>
      </>}
      <button type="button" aria-label="关闭查找" onClick={close}><X size={16} /></button>
    </div>
  );
}
