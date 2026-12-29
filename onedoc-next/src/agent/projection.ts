import { assertNever, type DocBlock, type Document } from "../model";

export type Scope = "selection" | "document";
export type Range = { first: number; last: number };
export type Readable = Exclude<DocBlock, { type: "image" }>;
export type Entry = { handle: string; index: number; block: Readable };

export type Projection = {
  scope: Scope;
  entries: Entry[];
  summary: string;
};

export function project(doc: Document, scope: Scope, selected?: Range): Projection | string {
  if (scope !== "selection" && scope !== "document") return "请选择阅读范围。";
  if (scope === "selection" && !selected) return "请点击正文块号选择要阅读的内容。";
  const first = scope === "selection" ? selected!.first : 0;
  const last = scope === "selection" ? selected!.last : doc.blocks.length - 1;
  if (!doc.blocks.length) return "文档还没有正文，请先写入内容。";
  if (![first, last].every(Number.isSafeInteger) || first < 0 || last < first || last >= doc.blocks.length) {
    return "选区已失效，请重新选择。";
  }
  if (scope === "selection" && last - first >= 80) return "一次最多选择 80 个内容块。";
  const entries: Entry[] = [];
  for (let index = first; index <= last; index++) {
    const block = doc.blocks[index];
    if (block.type !== "image") entries.push({ index, block, handle: "b" + (entries.length + 1) });
  }
  if (!entries.length) return "范围内只有图片，无法阅读。";
  const range = scope === "document" ? "当前文档" :
    first === last ? "第 " + (first + 1) + " 块" : "第 " + (first + 1) + " 至 " + (last + 1) + " 块";
  return { scope, entries, summary: range + " · 可读 " + entries.length + " 块" };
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
