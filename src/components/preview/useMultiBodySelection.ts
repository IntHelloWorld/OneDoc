import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { multiBodyOwnerId } from "../../lib/multiBodyPolicy";
import type { MultiBodyText, MultiBodyTextBlock } from "../../lib/multiBodyText";
import { useAppStore } from "../../store/useAppStore";
import type { MultiBodySession } from "../../types/style";
import { isTextParagraph, useMultiBodyBlockActions } from "./usePreviewBlockActions";
import type { InlineDraft } from "./MultiBodyInline";

interface SelectionRange {
  blocks: MultiBodyTextBlock[];
  start: number;
  end: number;
}

function contents(root: HTMLElement) {
  return Array.from(root.querySelectorAll<HTMLElement>("[data-writer-content]"));
}

function element(root: HTMLElement, id: string) {
  return root.querySelector<HTMLElement>('[data-block-id="' + id + '"]');
}

// Only projected text can leave the writer. Match DOM text nodes in reading order,
// accounting for synthetic separators between e.g. table cells and list items.
function offset(content: HTMLElement, node: Node, position: number, text: string, edge: number) {
  if (!content.contains(node)) return edge;
  const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT);
  let start = 0;
  let current: Node | null;
  while ((current = walker.nextNode())) {
    const value = current.textContent!;
    const index = text.indexOf(value, start);
    if (index < 0) continue;
    if (node === current) return index + position;
    if (node.contains(current) && node.childNodes[position]?.contains(current)) return index;
    start = index + value.length;
  }
  return start;
}

function readRange(root: HTMLElement, projected: MultiBodyText): SelectionRange | undefined {
  const selection = window.getSelection();
  if (!selection?.rangeCount || selection.isCollapsed) return;
  const range = selection.getRangeAt(0);
  if (!range.intersectsNode(root)) return;
  const nodes = contents(root);
  const start = nodes.findIndex(node => range.intersectsNode(node));
  if (start < 0) return;
  let end = nodes.length - 1;
  while (end > start && !range.intersectsNode(nodes[end])) end--;
  const blocks = projected.blocks.slice(start, end + 1);
  const last = blocks[blocks.length - 1];
  return {
    blocks,
    start: offset(nodes[start], range.startContainer, range.startOffset, blocks[0].text, 0),
    end: offset(nodes[end], range.endContainer, range.endOffset, last.text, last.text.length),
  };
}

function plainText({ blocks, start, end }: SelectionRange) {
  return blocks.map((block, i) => block.text.slice(i ? 0 : start, i === blocks.length - 1 ? end : undefined)).join("\n");
}

function select(root: HTMLElement, from: number, to: number) {
  const nodes = contents(root);
  const range = document.createRange();
  range.setStartBefore(nodes[Math.min(from, to)]);
  range.setEndAfter(nodes[Math.max(from, to)]);
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
}

/** Block navigation is keyed by issued IDs. Visual order is only used for one gesture. */
export function useMultiBodySelection(projected: MultiBodyText, session: MultiBodySession) {
  const root = useRef<HTMLElement>(null);
  const [feedback, message] = useState("");
  const [inline, setInline] = useState<InlineDraft>();
  const actions = useMultiBodyBlockActions(session, message);
  const selected = useAppStore(s => s.selectedBlockIds);
  const request = useAppStore(s => s.scrollToBlockId);
  const { blocks } = projected;
  const anchor = useRef<string | undefined>(undefined);
  const caret = useRef(new Map<string, number>());
  const inputOpen = !!inline;
  const generation = useRef(session.key.generation);
  const restoreFocus = useRef<string | undefined>(undefined);

  function focus(id: string, center = false) {
    const target = root.current && element(root.current, id);
    if (!target) return;
    target.focus({ preventScroll: true });
    target.scrollIntoView?.({ block: center ? "center" : "nearest" });
  }

  function point(id: string) {
    const state = useAppStore.getState();
    if (state.selectedBlockIds.length !== 1 || state.selectedBlockIds[0] !== id) {
      state.toggleBlockSelection(id);
    }
  }

  useLayoutEffect(() => {
    if (!inputOpen && restoreFocus.current) {
      focus(restoreFocus.current);
      restoreFocus.current = undefined;
    }
  }, [inputOpen]);

  useLayoutEffect(() => {
    if (request && !inputOpen) {
      window.getSelection()?.removeAllRanges();
      anchor.current = undefined;
      focus(request.id, true);
    }
  }, [request]);

  useLayoutEffect(() => {
    if (generation.current === session.key.generation) return;
    generation.current = session.key.generation;
    anchor.current = undefined;
    window.getSelection()?.removeAllRanges();
    message("");
    if (session.selection.length && !inputOpen && !session.pending &&
        !document.querySelector('[aria-modal="true"]') &&
        !document.activeElement?.matches("input,textarea")) focus(session.selection[0]);
  }, [session, inputOpen]);

  function start(block: MultiBodyTextBlock, location?: number, insert = "") {
    if (!actions.permitted([block])) return;
    const before = useAppStore.getState().document.blocks.find(b => b.id === block.id)!;
    if (before.type !== "paragraph") {
      message("请使用本段正文的源码编辑。");
      return;
    }
    if (!isTextParagraph(before)) {
      message("含填写项、图形或公式的段落请使用编辑段落按钮。");
      return;
    }
    if (useAppStore.getState().findReplaceOpen) useAppStore.getState().setFindReplaceOpen(false);
    message("");
    point(block.id);
    window.getSelection()?.removeAllRanges();
    const position = Math.min(location ?? caret.current.get(block.id) ?? block.text.length, block.text.length);
    const initial = block.text.slice(0, position) + insert + block.text.slice(position);
    setInline({ key: session.key, ownerId: block.ownerId, before, initial, offset: position + insert.length });
  }

  function finish(id: string, position: number, direction?: number, split?: boolean) {
    setInline(undefined);
    message("");
    caret.current.set(id, position);
    const state = useAppStore.getState();
    const index = state.document.blocks.findIndex(block => block.id === id);
    const next = state.document.blocks[index + (direction ?? 0)];
    const target = next?.id ?? id;
    if (direction && next && isTextParagraph(next)) {
      caret.current.set(target, direction < 0 ? next.runs.map(run => run.text).join("").length : 0);
      const session = state.activeNativeTemplate?.multiBody;
      if (split && inline && session && multiBodyOwnerId(next.id) === inline.ownerId &&
          !blocks.some(block => block.id === next.id)) {
        setInline({ key: session.key, ownerId: inline.ownerId, before: next, offset: 0,
          initial: next.runs.map(run => run.text).join("") });
        return;
      }
    }
    point(target);
    restoreFocus.current = target;
  }

  function click(block: MultiBodyTextBlock) {
    if (readRange(root.current!, projected)) return;
    anchor.current = undefined;
    point(block.id);
    message("");
    const selection = window.getSelection();
    const content = element(root.current!, block.id)?.querySelector<HTMLElement>("[data-writer-content]");
    if (content && selection?.anchorNode && content.contains(selection.anchorNode)) {
      caret.current.set(block.id, offset(content, selection.anchorNode, selection.anchorOffset, block.text, 0));
    }
  }

  function keyDown(e: KeyboardEvent) {
    if (inputOpen || e.defaultPrevented || e.isComposing || e.keyCode === 229 ||
        document.querySelector('[aria-modal="true"]')) return;
    const target = e.target as HTMLElement;
    if (target.closest?.("button, input, textarea, a, [contenteditable=true]")) return;
    const mod = e.ctrlKey || e.metaKey;
    const rootEl = root.current;
    if (!rootEl) return;
    const all = mod && e.key.toLowerCase() === "a";
    const inside = target instanceof Node && rootEl.contains(target);
    const range = readRange(rootEl, projected);
    if (!inside && !(target === document.body && (all || range))) return;
    const id = target.closest<HTMLElement>("[data-block-id]")?.dataset.blockId;
    const index = Math.max(0, blocks.findIndex(block => block.id === id));
    const block = blocks[index];
    if (all) {
      e.preventDefault();
      if (!inside) rootEl.focus({ preventScroll: true });
      anchor.current = blocks[0].id;
      select(rootEl, 0, blocks.length - 1);
      return;
    }
    const direction = e.key === "ArrowDown" || e.key === "ArrowRight" ? 1 :
      e.key === "ArrowUp" || e.key === "ArrowLeft" ? -1 : 0;
    if (direction || e.key === "Home" || e.key === "End") {
      e.preventDefault();
      const next = direction ? index + direction : e.key === "Home" ? 0 : blocks.length - 1;
      if (!blocks[next]) return;
      if (e.altKey && direction) {
        if (range && (!actions.permitted(range.blocks) || range.blocks.length !== 1 ||
            range.blocks[0].id !== block.id)) return;
        void actions.move(block, blocks[next], direction < 0 ? "before" : "after");
        return;
      }
      const origin = anchor.current ?? block.id;
      anchor.current = e.shiftKey ? origin : undefined;
      window.getSelection()?.removeAllRanges();
      message("");
      point(blocks[next].id);
      focus(blocks[next].id);
      if (e.shiftKey) select(rootEl, blocks.findIndex(value => value.id === origin), next);
      return;
    }
    if (mod || e.altKey) return;
    const remove = e.key === "Backspace" || e.key === "Delete";
    if (e.key === "Escape") {
      window.getSelection()?.removeAllRanges();
      message("");
    } else if (remove || e.key === "Enter" || e.key.length === 1) {
      e.preventDefault();
      if (range) {
        void actions.replace(range.blocks, remove ? "" : e.key === "Enter" ? "\n" : e.key, range.start, range.end);
      } else if (remove) {
        if (actions.permitted([block])) message("请先选中要删除的文字，不能跨段删除。");
      } else if (id) start(block, undefined, e.key === "Enter" ? "" : e.key);
      else message("请先选择需要编辑的段落。");
    }
  }

  // Chromium may dispatch clipboard events on body after a pointer drag.
  useEffect(() => {
    if (inputOpen) return;
    const clipboard = (e: ClipboardEvent) => {
      const article = root.current;
      if (!article || !e.clipboardData || (e.target as Element)?.closest?.("input,textarea,[contenteditable=true]")) return;
      const range = readRange(article, projected);
      const target = (e.target as Element)?.closest?.("[data-block-id]") as HTMLElement | null;
      if (!range && (!target || !article.contains(target))) return;
      e.preventDefault();
      const block = blocks.find(value => value.id === target?.dataset.blockId);
      if (e.type === "paste") {
        const text = e.clipboardData.getData("text/plain");
        if (!text) return;
        if (range) void actions.replace(range.blocks, text, range.start, range.end);
        else if (block) {
          const at = Math.min(caret.current.get(block.id) ?? block.text.length, block.text.length);
          void actions.replace([block], text, at, at);
        }
        return;
      }
      if (e.type === "cut") {
        if (!range) { message("请先选中要剪切的文字。"); return; }
        if (!actions.permitted(range.blocks)) return;
        const full = !range.start && range.end === range.blocks[range.blocks.length - 1].text.length;
        if (full) {
          void useAppStore.getState().runMultiBodyCommand(session.key, {
            action: "cut", ownerId: range.blocks[0].ownerId, blockIds: range.blocks.map(b => b.id),
            write: async text => e.clipboardData!.setData("text/plain", text),
          });
          return;
        }
        const original = useAppStore.getState().document.blocks.find(b => b.id === range.blocks[0].id)!;
        if (range.blocks.length !== 1 || !isTextParagraph(original)) {
          message("请在一个纯文本段落中剪切文字，或选择完整段落。");
          return;
        }
        void actions.replace(range.blocks, "", range.start, range.end);
      }
      e.clipboardData.setData("text/plain", range ? plainText(range) : block!.text);
    };
    const beforeInput = (e: Event) => {
      if (!root.current?.contains(e.target as Node)) return;
      e.preventDefault();
      const range = readRange(root.current, projected);
      if (!range || actions.permitted(range.blocks)) message("请先进入可编辑的正文段落。");
    };
    document.addEventListener("copy", clipboard);
    document.addEventListener("cut", clipboard);
    document.addEventListener("paste", clipboard);
    document.addEventListener("beforeinput", beforeInput);
    document.addEventListener("keydown", keyDown);
    return () => {
      document.removeEventListener("copy", clipboard);
      document.removeEventListener("cut", clipboard);
      document.removeEventListener("paste", clipboard);
      document.removeEventListener("beforeinput", beforeInput);
      document.removeEventListener("keydown", keyDown);
    };
  }, [actions, projected, inputOpen, session, blocks]);

  return { root, feedback, message, selected, inline, actions, start, finish, click };
}
