import { assertNever, documentSchema, nameSchema, type DocBlock, type Document } from "../model";

export const nextBlockId = () => "b_" + crypto.randomUUID().replaceAll("-", "");
export const nextDocumentId = () => "doc_" + crypto.randomUUID().replaceAll("-", "");

export type History = {
  current: Document;
  past: Document[];
  future: Document[];
  serial: number;
  typing?: { field: string; time: number };
};

export function begin(document: Document, serial = 0): History {
  return { current: document, past: [], future: [], serial };
}

export function change(h: History, next: Document, field?: string, time = Date.now()): History {
  if (next === h.current) return h;
  const join = field && h.typing?.field === field && time >= h.typing.time && time - h.typing.time <= 800;
  return {
    current: next,
    past: join ? h.past : [...h.past.slice(-79), h.current],
    future: [],
    serial: h.serial + 1,
    typing: field ? { field, time } : undefined,
  };
}

export function step(h: History, direction: "undo" | "redo"): History {
  const undo = direction === "undo";
  const next = (undo ? h.past : h.future).at(-1);
  if (!next) return h;
  return {
    current: next,
    past: undo ? h.past.slice(0, -1) : [...h.past, h.current],
    future: undo ? [...h.future, h.current] : h.future.slice(0, -1),
    serial: h.serial + 1,
  };
}

export type TextBlock = Extract<DocBlock, { type: "paragraph" | "heading" | "title" }>;
export const textRoles = {
  paragraph: "正文", title: "文档标题", h1: "一级标题", h2: "二级标题", h3: "三级标题",
};
export type TextRole = keyof typeof textRoles;
export type InsertRole = TextRole | "list" | "ordered" | "table";

export function textRole(block: TextBlock): TextRole {
  if (block.type !== "heading") return block.type;
  return (["h1", "h2", "h3"] as const)[block.level - 1];
}

export function asText(role: TextRole, { id, text }: Pick<TextBlock, "id" | "text">): TextBlock {
  switch (role) {
    case "paragraph":
    case "title": return { type: role, id, text };
    case "h1": return { type: "heading", id, level: 1, text };
    case "h2": return { type: "heading", id, level: 2, text };
    case "h3": return { type: "heading", id, level: 3, text };
    default: return assertNever(role);
  }
}

export function emptyBlock(role: InsertRole): DocBlock {
  const id = nextBlockId();
  if (role === "list" || role === "ordered") return { id, type: "list", ordered: role === "ordered", items: [""] };
  if (role === "table") return { id, type: "table", rows: [["", ""], ["", ""], ["", ""]], caption: "" };
  return asText(role, { id, text: "" });
}

export function move(blocks: DocBlock[], id: string, direction: 1 | -1) {
  const index = blocks.findIndex(b => b.id === id);
  const dest = index + direction;
  if (index < 0 || !blocks[dest]) throw new Error("无法移动此内容块。");
  const next = blocks.slice();
  [next[index], next[dest]] = [next[dest], next[index]];
  return next;
}

export type Selection = { anchor: string; end: string };

export function range(blocks: DocBlock[], selection: Selection | undefined) {
  if (!selection) return;
  const a = blocks.findIndex(b => b.id === selection.anchor);
  const b = blocks.findIndex(b => b.id === selection.end);
  if (a < 0 || b < 0) return;
  return { first: Math.min(a, b), last: Math.max(a, b) };
}

export function draftError(document: Document): string | undefined {
  if (!nameSchema.safeParse(document.name).success) return "文档名应为 1 至 80 个字符，首尾不留空格。";
  const result = documentSchema.safeParse(document);
  if (result.success) return;
  const problem = result.error.issues[0];
  if (problem.code === "custom") return problem.message;
  if (document.blocks.length > 10_000) return "文档最多包含 10000 个内容块。";
  const block = problem.path[1];
  const where = typeof block === "number" ? "第 " + (block + 1) + " 个内容块" : "文档";
  return where + "的结构或文本无效，请检查格式、长度和控制字符。";
}

export function blockName(block: DocBlock): string {
  switch (block.type) {
    case "heading":
    case "title":
    case "paragraph": return textRoles[textRole(block)];
    case "list": return block.ordered ? "有序列表" : "无序列表";
    case "image": return "图片";
    case "table": return "表格";
    default: return assertNever(block);
  }
}
