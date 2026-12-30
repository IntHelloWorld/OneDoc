import { type DocBlock, type Document } from "../model";
import { numberBlocks } from "../numbering";
import type { Readable } from "./projection";
import { compareTable, type Axes, type TableDifference } from "./table";

export type Located = { index: number; block: Readable; label?: string };
export type Change =
  | { kind: "insert"; after: Located }
  | { kind: "delete"; before: Located; at: number }
  | { kind: "edit"; before: Located; after: Located; table?: TableDifference[] }
  | { kind: "renumber"; before: Located; after: Located };

export type Review = {
  before: Document;
  after: Document;
  changes: Change[];
  permits: (current: Document) => boolean;
};

export function freeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const part of Object.values(value)) freeze(part);
  }
  return value;
}

function locate(blocks: DocBlock[], index: number, labels: ReadonlyMap<string, string>): Located {
  const block = blocks[index];
  if (block.type === "image") throw new Error("图片不可修改。");
  return { index, block, label: labels.get(block.id) };
}

// No operation moves an existing block. Walk both sequences in order. A
// deletion points between two blocks in the result, even at either boundary.
export function compare(before: Document, after: Document, axes: ReadonlyMap<string, Axes>): Change[] {
  const original = new Set(before.blocks.map(block => block.id));
  const retained = new Set(after.blocks.map(block => block.id));
  const prior = numberBlocks(before.blocks, before.template.numbering);
  const labels = numberBlocks(after.blocks, after.template.numbering);
  const changes: Change[] = [];
  let i = 0;
  let j = 0;
  while (i < before.blocks.length || j < after.blocks.length) {
    const old = before.blocks[i];
    const block = after.blocks[j];
    if (old && !retained.has(old.id)) {
      changes.push({ kind: "delete", before: locate(before.blocks, i, prior), at: j });
      i++;
      continue;
    }
    if (block && !original.has(block.id)) {
      changes.push({ kind: "insert", after: locate(after.blocks, j, labels) });
      j++;
      continue;
    }
    if (!old || !block || old.id !== block.id) throw new Error("正文顺序异常。");
    const modified = old !== block && JSON.stringify(old) !== JSON.stringify(block);
    if (modified || prior.get(block.id) !== labels.get(block.id)) {
      const positions = { before: locate(before.blocks, i, prior), after: locate(after.blocks, j, labels) };
      if (modified && block.type === "table" && old.type === "table") {
        changes.push({ kind: "edit", ...positions, table: compareTable(old, block, axes.get(block.id)) });
      } else {
        changes.push({ kind: modified ? "edit" : "renumber", ...positions });
      }
    }
    i++;
    j++;
  }
  return changes;
}

export function location(change: Change) {
  return change.kind === "delete" ? change.before : change.after;
}

export function start(change: Change) {
  return change.kind === "delete" ? change.at : change.after.index;
}

export function end(change: Change) {
  return change.kind === "delete" ? change.at : change.after.index + 1;
}
