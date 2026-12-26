import { middle } from "../../lib/studioPageMap/targets";
import { resolveTableGrid } from "../../lib/tableGrid";
import { validSingleLine } from "../../lib/writingFields";
import type { StudioDirectContent, StudioDirectOperation, StudioFieldOccurrence } from "../../types/studioPageMap";
import { isFixed, STALE_TARGET, type EditTarget } from "./directEditTarget";
import { bindPosition } from "./directFieldPlan";
import type { RailWindow } from "./studioWordPages";

export type CellOperation = Extract<StudioDirectOperation, { type: "bind" | "unbind" }>;

export interface PermissionLine {
  id: string;
  start: number;
  end: number;
  text: string;
  bound?: StudioFieldOccurrence;
  locked?: string;
  partial: boolean;
}

export interface PermissionCell {
  row: number;
  col: number;
  id: string;
  label: string;
  text: string;
  merged: boolean;
  lines: PermissionLine[];
}

export function fixedGrid(content: StudioDirectContent, target: Pick<EditTarget, "index" | "block">) {
  const { block, index } = target;
  const edges = content.protection;
  if (block.type !== "table" || !block.grid || block.caption !== undefined ||
      content.blocks[index] !== block || content.exampleIds?.includes(block.id)) return false;
  if (content.owners) return isFixed(content,block.id);
  if (!edges) return false;
  const suffix = content.blocks.length - edges.suffixIds.length;
  return edges.prefixIds.length < suffix &&
    (edges.prefixIds[index] === block.id || edges.suffixIds[index-suffix] === block.id);
}

// Use each printed cell's own evidence. A table envelope proves neither
// that all origins were measured nor that a point on their border is safe.
export function permissionCells(content: StudioDirectContent, target: EditTarget, sheet: RailWindow) {
  const { block, index } = target;
  if (block.type !== "table" || !fixedGrid(content, target)) throw Error(STALE_TARGET);
  const layout = resolveTableGrid(block)!;
  const pattern = content.form?.repeatRows?.find(r => r.blockId === block.id)?.patternRow;
  const offset = Number(!!block.headers.length);
  const verified = new Map<string, PermissionCell>();
  const definitions = new Map(content.form?.definitions.map(d => [d.key, d.label]));
  for (const { targets: map } of sheet.pages) {
    for (const fragment of map.fragments) {
      const { cell, owner } = fragment;
      if (fragment.kind !== "cell" || !cell || fragment.hint || owner.blockId !== block.id ||
          owner.unit?.ordinal !== index || owner.unit.kind !== "table") continue;
      const row = cell.row - 1;
      const col = cell.col - 1;
      const origin = layout.cells[row]?.[col];
      if (row < offset || !origin || (origin.paragraphs && content.owners) || (origin.colSpan ?? 1) !== cell.span ||
          (origin.rowSpan ?? 1) !== cell.rowSpan) continue;
      const id = cell.row + "-" + cell.col;
      if (verified.has(id)) continue;
      const point = sheet.rail.hit(map.pageNumber, middle(fragment), 0, "cell");
      if (point?.fragment !== fragment || !sheet.rail.range(point, point)?.editable) continue;
      const text = block.rows[row-offset][col];
      const fields = content.form?.occurrences.filter(at =>
        at.blockId === block.id && at.cell?.row === row && at.cell.col === col) ?? [];
      let start = 0;
      const lines = (origin.paragraphs ? text.split("\n") : [text]).map((part,i) => {
        const end = start + part.length;
        const existing = fields.filter(at => at.start >= start && at.end <= end);
        const bound = existing.length === 1 && existing[0].start === start && existing[0].end === end
          ? existing[0] : undefined;
        const partial = existing.length > 0 && !bound;
        const locked = row === pattern ? "重复行样板 · 请先取消重复行设置" : partial
          ? "局部填写项 · " + existing.map(at => definitions.get(at.key)).join("、")
          : !validSingleLine(part,part.length) ? "请用「设为填写项」选择单行范围" : undefined;
        const line = { id: id + "-" + (i+1), start, end, text: part, bound, locked, partial };
        start = end + 1;
        return line;
      });
      const label = "第 " + cell.row + " 行第 " + cell.col + " 列";
      verified.set(id, { row, col, text, id, label, lines, merged: cell.span > 1 || cell.rowSpan > 1 });
    }
  }
  if (target.cell && !verified.has((target.cell.row+1) + "-" + (target.cell.col+1))) {
    throw Error("此格不是已验证的表体起点，请选择表头下方的单元格。");
  }
  if (!verified.size) throw Error("未找到可确认的表体单元格，请重新定位。");
  return [...verified.values()].sort((a,b) => a.row-b.row || a.col-b.col);
}

export function changesForCells(cells: PermissionCell[], selected: ReadonlySet<string>) {
  return cells.flatMap(cell => cell.lines.flatMap((line,i) =>
    line.locked || !!line.bound === selected.has(line.id) ? [] : [{ cell, line, paragraph: i+1 }]));
}

export function cellOperations(
  content: StudioDirectContent, target: EditTarget, changes: ReturnType<typeof changesForCells>,
  link: string, name: string, initial: string,
): CellOperation[] {
  if (!fixedGrid(content,target)) throw Error(STALE_TARGET);
  if (content.form?.repeatRows?.some(r => r.blockId === target.block.id && changes.some(c => c.cell.row === r.patternRow))) {
    throw Error("请先取消重复行设置，再更改样板行的填写权限。");
  }
  if (!changes.length) throw Error("请先更改至少一处填写权限。");
  if (changes.length > 256) throw Error("本次更改超过 256 处，请分批设置。");
  const form = { definitions: [...(content.form?.definitions ?? [])], occurrences: [...(content.form?.occurrences ?? [])] };
  const operations: CellOperation[] = [];
  const { index, block } = target;
  const additions = changes.filter(change => !change.line.bound);
  // Bind before releasing a shared key's last existing occurrence.
  let key = link === "independent" || link === "shared" ? "" : link;
  for (const { cell, line, paragraph } of additions) {
    const suffix = additions.length > 1 && link === "independent"
      ? "（" + cell.label + (cell.lines.length > 1 ? "第 " + paragraph + " 段" : "") + "）" : "";
    if (!key && !name.trim()) throw Error("请填写名称。");
    const op = bindPosition({ ...content, form },index,{ row: cell.row, col: cell.col },
      cell.text,line,key,name.trim() + suffix,initial);
    operations.push(op);
    if (op.definition) form.definitions.push(op.definition);
    form.occurrences.push(op.occurrence);
    if (link === "shared") key = op.occurrence.key;
  }
  for (const { line } of changes) {
    if (line.bound) operations.push({ type:"unbind", index, id:block.id, occurrenceId:line.bound.occurrenceId });
  }
  return operations;
}
