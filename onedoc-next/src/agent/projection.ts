import { canWrite, type PiScope } from "../../agent-sidecar/src/tools";
import { assertNever, type DocBlock, type Document } from "../model";

export type Scope = PiScope;
export const writing = canWrite;
export class Refusal extends Error {}

export type Range = { first: number; last: number };
export type Readable = Exclude<DocBlock, { type: "image" }>;
export type Entry = { handle: string; index: number; block: Readable };

export type Projection = {
  scope: Scope;
  entries: Entry[];
  summary: string;
  first: number;
  end: number;
};

export function project(doc: Document, scope: Scope, selected?: Range): Projection | string {
  if (scope === "append") {
    const end = doc.blocks.length;
    return { scope, entries: [], summary: "仅在文末新增", first: end, end };
  }
  const limited = scope === "selection" || scope === "edit_selection";
  if (!limited && scope !== "document" && scope !== "edit_document") return "请选择范围。";
  if (limited && !selected) return "请点击正文块号选择内容。";
  const first = limited ? selected!.first : 0;
  const last = limited ? selected!.last : doc.blocks.length - 1;
  if (!doc.blocks.length) return "文档还没有正文。可选择「文末新增」起草。";
  if (![first, last].every(Number.isSafeInteger) || first < 0 || last < first || last >= doc.blocks.length) {
    return "选区已失效，请重新选择。";
  }
  if (limited && last - first >= 80) return "一次最多选择 80 个内容块。";
  const entries: Entry[] = [];
  for (let index = first; index <= last; index++) {
    const block = doc.blocks[index];
    if (block.type !== "image") entries.push({ index, block, handle: "b" + (entries.length + 1) });
  }
  if (!entries.length) return "范围内只有图片，无法阅读。";
  const range = !limited ? "当前文档" :
    first === last ? "第 " + (first + 1) + " 块" : "第 " + (first + 1) + " 至 " + (last + 1) + " 块";
  const summary = range + (writing(scope) ? " · 可修改 " : " · 可读 ") + entries.length + " 块";
  return { scope, entries, summary, first, end: last + 1 };
}

// Spell out every disclosed field. Never spread a document block into model data.
export function authored(block: Readable) {
  switch (block.type) {
    case "title":
    case "paragraph": return { type: block.type, text: block.text };
    case "heading": return { type: block.type, text: block.text, level: block.level };
    case "list": return { type: block.type, ordered: block.ordered, items: block.items };
    case "table": return { type: block.type, caption: block.caption, rows: block.rows };
    default: return assertNever(block);
  }
}

export function* outline(entries: Entry[]) {
  for (const [position, { handle, block }] of entries.entries()) {
    if (block.type === "title" || block.type === "heading") {
      yield { handle, position: position + 1, ...authored(block) };
    }
  }
}

function* fields(block: Readable) {
  switch (block.type) {
    case "title":
    case "heading":
    case "paragraph":
      yield { value: block.text, field: "text" };
      break;
    case "list":
      for (const [i, value] of block.items.entries()) yield { value, field: "item", item: i + 1 };
      break;
    case "table":
      yield { value: block.caption, field: "caption" };
      for (const [row, cells] of block.rows.entries()) {
        for (const [col, value] of cells.entries()) yield { value, field: "cell", row: row + 1, column: col + 1 };
      }
      break;
    default: return assertNever(block);
  }
}

function snippet(text: string, at: number, length: number) {
  let start = Math.max(0, at - 22);
  let end = Math.min(text.length, at + length + 22);
  if (start > 0 && /[\uDC00-\uDFFF]/.test(text[start])) start--;
  if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1])) end++;
  return text.slice(start, end);
}

export function* search(entries: Entry[], query: string) {
  for (const { handle, block } of entries) {
    for (const { value, ...location } of fields(block)) {
      for (let at = value.indexOf(query); at !== -1; at = value.indexOf(query, at + 1)) {
        yield { handle, ...location, offset: at + 1, snippet: snippet(value, at, query.length) };
      }
    }
  }
}
