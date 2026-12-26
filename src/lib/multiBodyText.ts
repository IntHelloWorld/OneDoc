import type { DocBlock, DocDocument, TextRun } from "../types/document";
import type { HeadingNumbering, MultiBodyPolicy } from "../types/style";
import { assertNever } from "./assertNever";
import { escapeRegExp } from "./docSearch";
import { parseLegacyCellRuns } from "./markdown/inlineRuns";
import { multiBodyOwnerId } from "./multiBodyPolicy";
import { multiBodyOutline, type OwnedHeading } from "./numbering";
import { resolveTableGrid } from "./tableGrid";

export interface MultiBodyTextBlock {
  id: string;
  ownerId: string;
  fixed: boolean;
  text: string;
  editableCount: number;
}

/** Half-open UTF-16 ranges in a single projected block, including empty fields. */
export interface MultiBodyTextRange {
  blockId: string;
  start: number;
  end: number;
}

export interface MultiBodyText {
  blocks: MultiBodyTextBlock[];
  text: string;
  editableCount: number;
  /** Half-open ranges in blocks and text. Inter-owner newlines belong to neither span. */
  spans: {
    ownerId: string;
    fixed: boolean;
    blockStart: number;
    blockEnd: number;
    start: number;
    end: number;
  }[];
  occurrences: (MultiBodyTextRange & { occurrenceId: string; fieldKey: string })[];
}

function codePoints(value: string): number {
  let count = 0;
  for (const _ of value) count++;
  return count;
}

/** Emit reading order once. A field replaces its own run even if several
 * occurrences share one key. A literal object-replacement character is prose. */
function projectBlock(
  block: DocBlock,
  ownerId: string,
  fixed: boolean,
  headings: ReadonlyMap<string, OwnedHeading>,
  fields: DocDocument["fields"],
  policy: MultiBodyPolicy,
  occurrences: MultiBodyText["occurrences"],
): MultiBodyTextBlock {
  let text = "";
  let editableCount = 0;
  function prose(value: string) {
    text += value;
    if (!fixed) editableCount += codePoints(value);
  }
  function runs(items: TextRun[]) {
    for (const run of items) {
      if (run.fieldRef === undefined) {
        prose(run.text);
        continue;
      }
      const binding = policy.form?.occurrences[occurrences.length];
      if (!binding || binding.occurrenceId !== run.fieldRef || binding.blockId !== block.id) {
        throw new Error("[OD_PROTECTED] 填写项与文档中的位置不一致。");
      }
      const value = fields?.[binding.key] ?? "";
      const start = text.length;
      text += value;
      editableCount += codePoints(value);
      occurrences.push({
        blockId: block.id, occurrenceId: run.fieldRef, fieldKey: binding.key, start, end: text.length,
      });
    }
  }

  switch (block.type) {
    case "title":
    case "subtitle":
      prose(block.text);
      break;
    case "heading": {
      const heading = headings.get(block.id);
      if (!heading) throw new Error("[OD_PROTECTED] 标题缺少编号信息。");
      text += heading.prefix;
      prose(heading.text);
      break;
    }
    case "paragraph":
      runs(block.runs);
      break;
    case "list":
      for (const [index, item] of block.items.entries()) {
        if (index) text += "\n";
        runs(item);
      }
      break;
    case "quote":
      if (block.title) {
        prose(block.title);
        text += "\n";
      }
      prose(block.text);
      break;
    case "code_block":
      prose(block.code);
      break;
    case "table": {
      if (block.caption) prose(block.caption);
      const grid = resolveTableGrid(block);
      const header = Number(block.headers.length > 0);
      for (let row = 0; row < block.rows.length + header; row++) {
        if (row || block.caption) text += "\n";
        const values = row < header ? block.headers : block.rows[row - header];
        const rich = row < header ? block.headerRuns : block.rowRuns?.[row - header];
        let first = true;
        for (const [col, value] of values.entries()) {
          if (grid && !grid.cells[row][col]) continue;
          if (!first) text += "\t";
          first = false;
          const cell = rich?.[col];
          if (cell?.length) runs(cell);
          else if (grid) prose(value);
          else runs(parseLegacyCellRuns(value));
        }
      }
      break;
    }
    case "image":
      if (block.layout?.text) prose(block.layout.text);
      if (block.caption) {
        if (text) text += "\n";
        prose(block.caption);
      }
      break;
    case "toc":
      // Generated navigation rows refer to headings already in the stream.
      if (block.title) prose(block.title);
      break;
    case "page_break":
    case "section_break":
    case "divider":
      break;
    default:
      return assertNever(block, "multi-body visible text");
  }
  return { id: block.id, ownerId, fixed, text, editableCount };
}

/** For navigation and copy only. Never infer permission from a text offset. */
export function multiBodyText(
  doc: DocDocument, policy: MultiBodyPolicy, numbering: HeadingNumbering,
): MultiBodyText {
  // The outline validates the entire instance, including marker order and
  // origin cells, even when there are no headings in the document.
  const headings = new Map(multiBodyOutline(policy, doc, numbering).map(h => [h.blockId, h]));
  const blocks: MultiBodyTextBlock[] = [];
  const spans: MultiBodyText["spans"] = [];
  const occurrences: MultiBodyText["occurrences"] = [];
  let offset = 0;
  let editableCount = 0;
  for (const owner of policy.owners) {
    const fixed = owner.kind === "fixed";
    const blockStart = blocks.length;
    const start = offset;
    while (blocks.length < doc.blocks.length) {
      const block = doc.blocks[blocks.length];
      if (multiBodyOwnerId(block.id) !== owner.id) break;
      const entry = projectBlock(block, owner.id, fixed, headings, doc.fields, policy, occurrences);
      blocks.push(entry);
      editableCount += entry.editableCount;
      offset += entry.text.length + 1;
    }
    spans.push({ ownerId: owner.id, fixed, blockStart, blockEnd: blocks.length, start, end: offset - 1 });
  }
  return { blocks, spans, occurrences, text: blocks.map(b => b.text).join("\n"), editableCount };
}

export function findMultiBodyText(
  projected: MultiBodyText, query: string, caseSensitive: boolean,
): MultiBodyTextRange[] {
  if (!query) return [];
  const pattern = new RegExp(escapeRegExp(query), caseSensitive ? "gu" : "giu");
  const matches: MultiBodyTextRange[] = [];
  for (const block of projected.blocks) {
    for (const match of block.text.matchAll(pattern)) {
      matches.push({ blockId: block.id, start: match.index, end: match.index + match[0].length });
    }
  }
  return matches;
}
