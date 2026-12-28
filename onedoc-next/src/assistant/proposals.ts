import { assertNever, blockSchema, type DocBlock } from "../model";
import { nextBlockId } from "../writer/changes";

export type Aim = "draft" | "continue" | "revise";

const maxBytes = 128 * 1024;

function invalid(): never {
  throw new Error("AI 返回的内容格式或修改范围不符合要求，请重新生成。");
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// JSON.parse has already checked the grammar, but collapses duplicate keys.
// Count unquoted member separators in the original, including escaped key aliases.
// The only numeric tokens in a proposal are the three integer heading levels.
function countMembers(raw: string) {
  let count = 0;
  let quoted = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (quoted && ch === "\\") i++;
    else if (ch === '"') quoted = !quoted;
    else if (!quoted) {
      if (ch === ":") count++;
      if (/[0-9-]/.test(ch) && (!/[123]/.test(ch) || !/[\s,}]/.test(raw[i + 1]))) invalid();
    }
  }
  return count;
}

function envelope(raw: string): unknown[] {
  if (typeof raw !== "string" || raw.length > maxBytes || new TextEncoder().encode(raw).length > maxBytes) {
    invalid();
  }
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    // Native parser diagnostics can include the provider's response.
    invalid();
  }
  if (!record(value) || Object.keys(value).length !== 1 || !Object.hasOwn(value, "blocks")) invalid();
  const blocks = value.blocks;
  if (!Array.isArray(blocks) || blocks.length < 1 || blocks.length > 80) invalid();
  return blocks;
}

const controls = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
const markup = /<(?:[!?]|\/?[a-z][^<>]*>)|(?:java|vb)script\s*:|data:\s*(?:text\/html|image\/|application\/)|!\[|\]\s*\(|^\s*(?:#{1,6}\s|```|~~~)/i;

function plain(value: string, allowEmpty = false) {
  if ((!allowEmpty && !value.trim()) || controls.test(value) || markup.test(value)) invalid();
}

// Inspect compatibility forms (including full-width digits) without rewriting the proposal.
const section = /^(?:第\s*[零〇一二三四五六七八九十百千万两0-9]+\s*(?:[章节篇卷项条]|部分)|(?:chapter|section)\s+\d)/i;
const outline = /^(?:[(\[]\s*[零〇一二三四五六七八九十百千万两0-9]+\s*[)\]]|[零〇一二三四五六七八九十百千万两]+[、.):\s]|\d+(?:[、):\s]|\.(?!\d)|$)|(?:[a-z]|[ivxlcdm]+)[.)、])/i;
const caption = /^(?:表格?|图表?|table|fig(?:ure)?\.?)\s*(?:[(\[]\s*)?(?:[零〇一二三四五六七八九十百千万两0-9]|[ivxlcdm]+\b)/i;
const bullet = /^(?:[-*+]\s|[•●◦▪‣]|[①-⑳])/;

function unnumbered(text: string, kind: "heading" | "item" | "caption") {
  const trimmed = text.trimStart();
  const check = trimmed.normalize("NFKC");
  if (section.test(check) || outline.test(check) || bullet.test(trimmed) ||
    (kind === "heading" && /^\d+\.\d/.test(check)) ||
    (kind === "caption" && caption.test(check))) invalid();
}

function validateBlock(block: DocBlock, mode: Aim, index: number, target?: DocBlock) {
  if (mode === "revise" && target?.type !== block.type) invalid();
  switch (block.type) {
    case "title":
      if (mode === "continue" || (mode === "draft" && index !== 0)) invalid();
      plain(block.text);
      return;
    case "heading":
      if (target?.type === "heading" && target.level !== block.level) invalid();
      plain(block.text);
      unnumbered(block.text, "heading");
      return;
    case "paragraph":
      plain(block.text);
      return;
    case "list":
      if (target?.type === "list" &&
        (target.ordered !== block.ordered || target.items.length !== block.items.length)) invalid();
      for (const item of block.items) {
        plain(item);
        unnumbered(item, "item");
      }
      return;
    case "table":
      if (target?.type === "table" && (target.rows.length !== block.rows.length ||
        target.rows.some((row, i) => row.length !== block.rows[i].length))) invalid();
      plain(block.caption, true);
      unnumbered(block.caption, "caption");
      for (const row of block.rows) {
        for (const cell of row) plain(cell, true);
      }
      return;
    case "image": return invalid();
    default: return assertNever(block);
  }
}

export function validateReply(raw: string, mode: Aim, targets: readonly DocBlock[]): DocBlock[] {
  const values = envelope(raw);
  if (mode !== "draft" && mode !== "continue" && mode !== "revise") invalid();
  if (mode === "revise" && values.length !== targets.length) invalid();
  let members = 1; // The outer "blocks" member.
  const ids = new Set<string>();
  const blocks = values.map((item, index) => {
    if (!record(item) || Object.hasOwn(item, "id") || item.type === "image") invalid();
    const target = mode === "revise" ? targets[index] : undefined;
    const id = mode === "revise" ? target?.id : nextBlockId();
    const checked = blockSchema.safeParse({ ...item, id });
    if (!checked.success || ids.has(checked.data.id)) invalid();
    ids.add(checked.data.id);
    validateBlock(checked.data, mode, index, target);
    // No accepted role contains nested objects. Exclude the locally assigned ID.
    members += Object.keys(checked.data).length - 1;
    return checked.data;
  });
  if (members !== countMembers(raw)) invalid();
  return blocks;
}
