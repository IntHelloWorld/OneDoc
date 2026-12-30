import { type DocBlock, type Document } from "../model";
import { numberBlocks } from "../numbering";
import type { Readable } from "./projection";

export type Located = { index: number; block: Readable; label?: string };
export type Change =
  | { kind: "insert"; after: Located }
  | { kind: "edit" | "renumber"; before: Located; after: Located };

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

// The review is derived once from the two documents, never from what the
// assistant claims to have done or from intermediate operations.
export function compare(before: Document, after: Document): Change[] {
  const original = new Map(before.blocks.map((block, index) => [block.id, index]));
  const prior = numberBlocks(before.blocks, before.template.numbering);
  const labels = numberBlocks(after.blocks, after.template.numbering);
  const changes: Change[] = [];
  for (const [index, block] of after.blocks.entries()) {
    const at = original.get(block.id);
    if (at === undefined) {
      changes.push({ kind: "insert", after: locate(after.blocks, index, labels) });
      continue;
    }
    const old = before.blocks[at];
    const modified = old !== block && JSON.stringify(old) !== JSON.stringify(block);
    if (!modified && prior.get(block.id) === labels.get(block.id)) continue;
    changes.push({
      kind: modified ? "edit" : "renumber",
      before: locate(before.blocks, at, prior),
      after: locate(after.blocks, index, labels),
    });
  }
  return changes;
}
