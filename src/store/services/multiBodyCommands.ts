import { replaceAllInDocumentBlocks } from "../../lib/docSearch";
import { multiBodyOwnerId } from "../../lib/multiBodyPolicy";
import { findMultiBodyText, multiBodyText } from "../../lib/multiBodyText";
import { hasAnyRunFormatting } from "../../lib/odxml/inlineRuns";
import { deepEqual } from "../../lib/style/pointer";
import { STALE_WRITING_ERROR } from "../../lib/writingPolicy";
import type { DocBlock, MultiBodyGap, MultiBodyOperation, TextRun } from "../../types/document";
import type { MultiBodyKey } from "../../types/style";
import type { AppState, StoreGet } from "../types";
import { sessionFor } from "./multiBodySession";
import { previewMultiBody } from "./multiBodyTransaction";

export type MultiBodyCommand =
  | { action: "paste"; gap: MultiBodyGap; read: () => Promise<string> }
  | { action: "image"; gap: MultiBodyGap; read: () => Promise<string>; alt: string }
  | { action: "move"; gap: MultiBodyGap; blockId: string }
  | { action: "copy"; blockIds: string[]; write: (text: string) => Promise<void> }
  | { action: "cut"; ownerId: string; blockIds: string[]; write: (text: string) => Promise<void> }
  | { action: "remove"; ownerId: string; blockIds: string[] }
  | { action: "replaceAll"; ownerId: string; find: string; replace: string; caseSensitive?: boolean };

const BOUNDARY = "请在一个可写区域内选择内容，不能越过固定内容。";

/** The clipboard carries neither block identities nor writable markers. */
function selectedText(state: AppState, blocks: DocBlock[]): string {
  const { document, templateSnapshot, activeNativeTemplate } = state;
  const selected = new Set(blocks.map(block => block.id));
  return multiBodyText(document, activeNativeTemplate!.multiBody!.policy, templateSnapshot.numbering)
    .blocks.filter(block => selected.has(block.id)).map(block => block.text).join("\n");
}

/** Repeated "after" insertions address one existing anchor in reverse order. */
export function insertions(gap: MultiBodyGap, blocks: DocBlock[]): MultiBodyOperation[] {
  const ordered = gap.side === "after" ? [...blocks].reverse() : blocks;
  return ordered.map(block => ({ kind: "insert", ...gap, block }));
}

// Legacy search leaves an empty text run so a plain editor has an input.
// Strict ODXML uses an empty vector and omits redundant rich cell matrices.
function canonicalReplacement(block: DocBlock): DocBlock {
  const clean = (runs: TextRun[]) =>
    runs.length === 1 && !runs[0].text && !hasAnyRunFormatting(runs) ? [] : runs;
  const rich = (runs: TextRun[]) => runs.length > 1 || hasAnyRunFormatting(runs);
  if (block.type === "paragraph") return { ...block, runs: clean(block.runs) };
  if (block.type === "list") return { ...block, items: block.items.map(clean) };
  if (block.type === "table") {
    const result = { ...block };
    if (!result.caption?.trim()) delete result.caption;
    if (block.headerRuns?.some(rich)) result.headerRuns = block.headerRuns.map(clean);
    else delete result.headerRuns;
    if (block.rowRuns?.some(row => row.some(rich))) result.rowRuns = block.rowRuns.map(row => row.map(clean));
    else delete result.rowRuns;
    return result;
  }
  if (block.type === "image") {
    const result = { ...block };
    if (!result.alt?.trim()) delete result.alt;
    if (!result.caption?.trim()) delete result.caption;
    return result;
  }
  if (block.type === "quote" || block.type === "toc") {
    const result = { ...block };
    if (!result.title?.trim()) delete result.title;
    return result;
  }
  return block;
}

export async function runMultiBodyCommand(
  get: StoreGet, key: MultiBodyKey, command: MultiBodyCommand
): Promise<boolean> {
  const state = get();
  try {
    const session = sessionFor(state);
    if (!deepEqual(session.key, key)) throw new Error(STALE_WRITING_ERROR);
    if (command.action !== "copy" && (session.recovery || session.recoveryIssue || session.pending)) {
      throw new Error("请先处理恢复草稿或完成审阅。");
    }
    const { blocks } = state.document;
    let operations: MultiBodyOperation[];
    if ("gap" in command) {
      const gap = { ...command.gap };
      if (!session.policy.owners.some(o => o.id === gap.ownerId && o.kind === "writable") ||
          !blocks.some(b => b.id === gap.anchorId && multiBodyOwnerId(b.id) === gap.ownerId) ||
          (gap.side !== "before" && gap.side !== "after")) throw new Error(BOUNDARY);
      if (command.action === "move") {
        const before = blocks.find(b => b.id === command.blockId);
        if (!before) throw new Error(BOUNDARY);
        operations = [{ kind: "move", ...gap, before }];
      } else if (command.action === "image") {
        operations = insertions(gap, [{
          type: "image", id: "", ...(command.alt.trim() && { alt: command.alt }), src: await command.read(),
        }]);
      } else {
        const text = await command.read();
        if (!text || text.includes("\uFFFC")) throw new Error("请粘贴不含字段标记的纯文本。");
        operations = insertions(gap, text.split(/\r\n?|\n/).map(line => ({
          type: "paragraph", id: "", runs: line ? [{ text: line }] : [],
        })));
      }
    } else if (command.action === "replaceAll") {
      const { ownerId, find, replace, caseSensitive = false } = command;
      if (!session.policy.owners.some(o => o.id === ownerId && o.kind === "writable")) throw new Error(BOUNDARY);
      const projected = multiBodyText(state.document, session.policy, state.templateSnapshot.numbering);
      const matches = findMultiBodyText(projected, find, caseSensitive)
        .filter(hit => multiBodyOwnerId(hit.blockId) === ownerId);
      if (!matches.length) return false;
      const unsupported = "查找结果含有自动编号、填写项或无法直接改写的文字，未执行替换。";
      if (matches.some(hit => projected.occurrences.some(field => field.blockId === hit.blockId &&
          field.start < hit.end && field.end > hit.start))) throw new Error(unsupported);
      const ids = new Set(matches.map(hit => hit.blockId));
      // The ordinary replacer also searches metadata (image alt text and section
      // headers). Restrict it to projected hits, then compare the complete result.
      const local = blocks.filter(b => ids.has(b.id));
      const result = replaceAllInDocumentBlocks({ ...state.document, blocks: local }, find, replace, caseSensitive);
      if (result.totalCount !== matches.length) throw new Error(unsupported);
      operations = result.doc.blocks.flatMap((after, i) => deepEqual(local[i], after)
        ? [] : [{ kind: "replace", ownerId, before: local[i], after: canonicalReplacement(after) }]);
      if (!operations.length) return false;
      const preview = previewMultiBody(session.policy, state.document, operations);
      const revised = multiBodyText(preview.doc, session.policy, state.templateSnapshot.numbering);
      const expected = new Map(projected.blocks.map(block => [block.id, block.text]));
      for (const hit of matches.reverse()) {
        const text = expected.get(hit.blockId)!;
        expected.set(hit.blockId, text.slice(0, hit.start) + replace + text.slice(hit.end));
      }
      if (revised.blocks.some(block => block.text !== expected.get(block.id))) throw new Error(unsupported);
    } else {
      const ids = new Set(command.blockIds);
      const selected = blocks.filter(b => ids.has(b.id));
      if (!selected.length || ids.size !== command.blockIds.length || ids.size !== selected.length) throw new Error(BOUNDARY);
      if (command.action === "copy") {
        await command.write(selectedText(state, selected));
        return true;
      }
      const { ownerId } = command;
      operations = selected.map(before => ({ kind: "remove", ownerId, before }));
      if (command.action === "cut") {
        previewMultiBody(session.policy, state.document, operations);
        await command.write(selectedText(state, selected));
      }
    }
    // Do not turn delayed reads into commands for a newer generation.
    if (!deepEqual(get().activeNativeTemplate?.multiBody?.key, key)) throw new Error(STALE_WRITING_ERROR);
    return await state.editMultiBody(key, operations);
  } catch (error) {
    if (get().activeNativeTemplate?.multiBody?.key.sessionId === key.sessionId) {
      get().showToast("error", String(error));
    }
    return false;
  }
}
