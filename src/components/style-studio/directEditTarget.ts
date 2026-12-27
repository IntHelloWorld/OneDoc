import { withHeadingRuns } from "../../lib/headingRuns";
import type { RailRange } from "../../lib/studioPageMap/selection";
import type { PageFragment } from "../../lib/studioPageMap/targets";
import { editTableGrid, resolveTableGrid } from "../../lib/tableGrid";
import type { DocBlock, TextRun } from "../../types/document";
import type { StudioDirectContent } from "../../types/studioPageMap";

export const STALE_TARGET = "页面、选区或编辑权限已改变，请取消后重新选择。";
const unsupported = "此处包含尚不能安全编辑的结构，请选择其他段落或对象。";
const unclear = "文字位置不明确，请从页边选择整段，再在编辑框内放置光标。";
const segments = new Intl.Segmenter(undefined, { granularity: "grapheme" });

export interface TextPosition { start: number; end: number }
export interface EditTarget {
  index: number;
  block: DocBlock;
  label: string;
  /** Zero-based origin in the same header-first matrix as the native draft. */
  cell?: { row: number; col: number };
  paragraphCell?: boolean;
  text?: {
    runs: TextRun[];
    selection?: TextPosition;
    update(runs: TextRun[]): DocBlock;
  };
  wholeTable: boolean;
  removable: boolean;
}

export function isFixed(content: StudioDirectContent, id: string): boolean {
  if (content.owners) return content.owners.some(o => o.fixed && o.blockIds.includes(id));
  const edges = content.protection;
  return !!edges && (edges.prefixIds.includes(id) || edges.suffixIds.includes(id));
}

/** Native material outside the writable slot is never an editable block. */
export function isNativeText(content: StudioDirectContent, block?: DocBlock) {
  if (!block || isFixed(content, block.id) || (content.owners &&
      !content.owners.some(owner => !owner.fixed && owner.blockIds.includes(block.id)))) return false;
  return block.type === "heading" || block.type === "title" || block.type === "subtitle"
    || (block.type === "paragraph" && !block.artwork);
}

/** A fixed host can grant field access only. Word XML eligibility is checked again on replay. */
export function isNativeFieldHost(content: StudioDirectContent, block?: DocBlock) {
  if (!block || content.nativeFixed !== true || !content.owners ||
      content.owners.filter(o => !o.fixed).length < 2 || !isFixed(content,block.id)) return false;
  return (block.type === "paragraph" && !block.artwork && !block.runs.some(r => r.math !== undefined)
    && block.runs.some(r => r.text.length > 0)) ||
    (block.type === "table" && !!block.grid && !block.headers.length && block.caption === undefined);
}

export function boundary(text: string, index: number) {
  return index === text.length || segments.segment(text).containing(index)?.index === index;
}

function selection(range: RailRange, text: string): TextPosition | undefined {
  const from = range.anchor.fragment;
  const to = range.focus.fragment;
  if (!from || !to || (from.kind !== "text" && from.kind !== "mark")) return;
  for (const value of [from,to]) {
    const offsets = value.utf16;
    if (value.hint || !offsets || !Number.isSafeInteger(offsets.start) ||
        !Number.isSafeInteger(offsets.end) || offsets.start < 0 || offsets.end <= offsets.start ||
        offsets.end > text.length || !boundary(text,offsets.start) || !boundary(text,offsets.end) ||
        value.start - value.owner.paragraphStart !== offsets.start ||
        value.end - value.owner.paragraphStart !== offsets.end ||
        (value.kind === "mark" && (value.mark !== "space" || text.slice(offsets.start,offsets.end) !== " "))) {
      throw Error(unclear);
    }
  }
  return {
    start: Math.min(from.utf16!.start,to.utf16!.start),
    end: Math.max(from.utf16!.end,to.utf16!.end),
  };
}

function matchingCell(a: PageFragment["cell"], b: PageFragment["cell"]) {
  return a && b && a.row === b.row && a.col === b.col && a.span === b.span && a.rowSpan === b.rowSpan
    && a.cell === b.cell && a.table === b.table;
}

function textTarget(range: RailRange, runs: TextRun[], update: (runs: TextRun[]) => DocBlock) {
  if (runs.some(r => r.math)) throw Error(unsupported);
  const text = runs.map(r => r.text).join("");
  return { runs, update, selection: selection(range,text) };
}

/** The projection supplies a block ordinal and identity independently of
 * Word's child index. A cell needs its own verified top-left grid origin. */
export function resolveDirectTarget(content: StudioDirectContent, range: RailRange): EditTarget {
  if (!range.editable || range.units.length !== 1 || !range.units[0].complete) throw Error(STALE_TARGET);
  const { owner } = range.units[0];
  const member = owner.unit;
  if (!member || owner.zone !== "editable" || range.anchor.unit !== range.units[0] ||
    range.focus.unit !== range.units[0]) throw Error(STALE_TARGET);
  const index = member.ordinal;
  const block = content.blocks[index];
  if (!block || block.id !== owner.blockId) throw Error(STALE_TARGET);
  const from = range.anchor.fragment;
  const to = range.focus.fragment;
  if (from?.kind !== to?.kind || from?.hint || to?.hint) throw Error(unclear);
  const base = { index, block, wholeTable: false, removable: true };
  if (block.type === "table") {
    if (member.kind !== "table" || !block.grid || block.caption !== undefined) throw Error(unsupported);
    if (!from || from.kind === "table") return { ...base, label: "表格", wholeTable: true };
    const cell = from.cell;
    if (!cell || !matchingCell(cell,to?.cell)) throw Error("请只选择同一个单元格内的文字。");
    const row = cell.row - 1;
    const col = cell.col - 1;
    const origin = resolveTableGrid(block)?.cells[row]?.[col];
    if (!origin || (origin.colSpan ?? 1) !== cell.span ||
        (origin.rowSpan ?? 1) !== cell.rowSpan) throw Error("无法确认单元格的起点或合并范围，请重新定位。");
    if (origin.paragraphs && (!isFixed(content, block.id) || from.kind !== "cell")) {
      throw Error("多段单元格须在固定表格中按「单元格」定位，再设置填写权限。");
    }
    const data = row - Number(block.headers.length > 0);
    const text = data < 0 ? block.headers[col] : block.rows[data][col];
    const rich = data < 0 ? block.headerRuns?.[col] : block.rowRuns?.[data][col];
    return {
      ...base, cell: { row, col }, paragraphCell: origin.paragraphs, removable: false, label: "第 " + cell.row + " 行第 " + cell.col + " 列",
      text: textTarget(range,rich ?? [{ text }],runs => editTableGrid(block,
        c => c.row === row && c.col === col ? runs : undefined)),
    };
  }
  if (block.type === "image") {
    if (member.kind !== "picture" || member.pictureCount !== 1 || block.caption !== undefined ||
        (from && from.kind !== "picture" && from.kind !== "paragraph")) throw Error(unsupported);
    return { ...base, label: "图片", removable: block.layout?.text === undefined };
  }
  if (member.kind !== "paragraph" || member.pictureCount || from?.cell || to?.cell) throw Error(unsupported);
  if (block.type === "paragraph" && !block.artwork) {
    return { ...base, label: "段落", text: textTarget(range,block.runs,runs => ({ ...block,runs })) };
  }
  if (block.type === "heading") {
    return { ...base, label: "标题", text: textTarget(range,block.runs ?? [{ text: block.text }],
      runs => withHeadingRuns(block,runs)) };
  }
  if (block.type === "title" || block.type === "subtitle") {
    return { ...base, label: block.type === "title" ? "标题" : "副标题",
      text: textTarget(range,[{ text: block.text }],runs =>
        ({ ...block,text: runs.map(r => r.text).join("") })) };
  }
  throw Error(unsupported);
}
