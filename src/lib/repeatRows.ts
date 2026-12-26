import type { DocBlock, RepeatRow } from "../types/document";
import type { WritingFieldForm, WritingPolicy } from "../types/style";
import { deepEqual } from "./style/pointer";
import { resolveTableGrid, TableGridError } from "./tableGrid";
import { validSingleLine } from "./writingFields";

type Table = Extract<DocBlock, { type:"table" }>;
type Binding = WritingFieldForm["occurrences"][number] & { start?: number; end?: number };
type Edges = Pick<WritingPolicy, "prefixIds" | "suffixIds">;

const invalid = "[OD_PROTECTED] 表格的重复行或填写权限无效，请重新打开文档。";
const maxPayload = 8 * 1024 * 1024;
const encoder = new TextEncoder();

export function patternFields(occurrences: readonly Binding[], id: string, row: number) {
  // Detached occurrences are already in reading order. The authoring
  // graph also carries source offsets and can be built out of order.
  return occurrences.filter(o => o.blockId === id && o.cell?.row === row)
    .sort((a,b) => a.cell!.col-b.cell!.col || (a.start ?? 0)-(b.start ?? 0) || (a.end ?? 0)-(b.end ?? 0));
}

export function patternIssue(block: Table, pattern: number, before: number, extra: number) {
  const offset = Number(!!block.headers.length);
  const height = block.rows.length + offset;
  if (!block.grid || block.caption !== undefined || !Number.isSafeInteger(pattern) || pattern < offset || pattern >= height) {
    return "请选择表头下方的完整数据行。";
  }
  if (!Number.isSafeInteger(before) || before <= pattern || before > height) return "新增位置必须在样板行之后。";
  const width = offset ? block.headers.length : block.rows[0].length;
  if (height + extra > 4096 || (height + extra) * width > 65536) return "新增行会超过表格行列上限。";
  for (const cell of block.grid.cells ?? []) {
    const bottom = cell.row + (cell.rowSpan ?? 1);
    if ((cell.rowSpan && cell.row <= pattern && pattern < bottom) || (cell.row < before && before < bottom)) {
      return "纵向合并涉及样板行或跨越新增位置，请选择其他数据行或位置。";
    }
  }
  if (extra) {
    const layout = resolveTableGrid(block)!;
    let total = 0;
    for (const [i,origins] of layout.cells.entries()) {
      const row = i < offset ? block.headers : block.rows[i-offset];
      let count = 0;
      for (const cell of origins) {
        if (!cell) continue;
        count += cell.rowSpan ?? 1;
        if (cell.paragraphs) count += row[cell.col].split("\n").length - 1;
      }
      total += count * (i === pattern ? 1 + extra : 1);
    }
    if (total > 65536) return "新增行会超过表格段落上限。";
  }
}

/** Retain insertion order. Canonicalize only the keys inside each value map. */
export function repeatRowsJson(rows: RepeatRow[]) {
  return JSON.stringify(rows.map(({ id, values }) => ({
    id, values: Object.fromEntries(Object.keys(values).sort().map(key => [key,values[key]])),
  })));
}

function dictionary(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/** Validate the host and every logical instance before publishing a snapshot.
 * The grid and its field runs are the immutable template for all extra rows. */
export function repeatIssue(blocks: DocBlock[], edges?: Edges, form?: WritingFieldForm): string | null {
  const rules = form?.repeatRows;
  if (rules !== undefined && (!Array.isArray(rules) || !rules.length || !edges || !form)) return invalid;
  if (rules === undefined) {
    return blocks.some(b => b.type === "table" && b.grid?.repeatRows !== undefined) ? invalid : null;
  }
  let next = 0;
  const ids = new Set<string>();
  let bytes = 0;
  const fixed = new Set([...edges!.prefixIds,...edges!.suffixIds]);
  try {
    for (const block of blocks) {
      const rule = rules[next];
      const rows = block.type === "table" ? block.grid?.repeatRows : undefined;
      if (rule?.blockId !== block.id) {
        if (rows !== undefined) return invalid;
        continue;
      }
      next++;
      if (!dictionary(rule) || Object.keys(rule).length !== 4 || block.type !== "table" ||
          !fixed.has(block.id) || !Array.isArray(rule.occurrenceIds) || !rule.occurrenceIds.length ||
          (rows !== undefined && (!Array.isArray(rows) || !rows.length))) return invalid;
      const issue = patternIssue(block,rule.patternRow,rule.beforeRow,rows?.length ?? 1);
      if (issue) return "[OD_PROTECTED] " + issue;
      const fields = patternFields(form!.occurrences,block.id,rule.patternRow);
      if (!deepEqual(rule.occurrenceIds, fields.map(f => f.occurrenceId))) return invalid;
      if (!rows) continue;
      const pattern = block.rowRuns?.[rule.patternRow - Number(!!block.headers.length)];
      if (!pattern) return invalid;
      bytes += encoder.encode(JSON.stringify(pattern)).length * rows.length;
      const keys = new Map<string, number>();
      for (const field of fields) keys.set(field.key,(keys.get(field.key) ?? 0)+1);
      for (const row of rows) {
        if (!dictionary(row) || Object.keys(row).length !== 2 || typeof row.id !== "string" ||
            !/^r_[a-f0-9]{32}$/.test(row.id) || ids.has(row.id) || !dictionary(row.values)) return invalid;
        ids.add(row.id);
        for (const [key,value] of Object.entries(row.values)) {
          const occurrences = keys.get(key);
          if (!occurrences || !value || !validSingleLine(value,4096)) return invalid;
          bytes += encoder.encode(value).length * occurrences;
        }
        if (bytes > maxPayload) return "[OD_PROTECTED] 新增行数据超过 8 MiB。";
      }
    }
  } catch (error) {
    if (error instanceof TableGridError) return invalid;
    throw error;
  }
  return next === rules.length ? null : invalid;
}

/** Called only for a locally issued row command or a trusted history entry.
 * Undo may remove the last row, and redo restores its exact identity. */
export function sameFixedSkeleton(before: DocBlock[], after: DocBlock[], reviewedBatch = false) {
  let changed = false;
  return before.length === after.length && before.every((old,i) => {
    const next = after[i];
    if (deepEqual(old,next)) return true;
    if ((changed && !reviewedBatch) || old.type !== "table" || next.type !== "table" || !old.grid || !next.grid) return false;
    changed = true;
    const { repeatRows:a = [], ...left } = old.grid;
    const { repeatRows:b = [], ...right } = next.grid;
    const shared = Math.min(a.length,b.length);
    if (!deepEqual({ ...old,grid:left },{ ...next,grid:right })) return false;
    // Only the exact replay of a structured proposal or its recorded
    // history transition can change several approved values together.
    if (reviewedBatch) return a.slice(0,shared).every((row,j) => row.id === b[j].id);
    if (Math.abs(a.length-b.length) > 1) return false;
    const tail = a[shared] ?? b[shared];
    if (tail && Object.keys(tail.values).length) return false;
    let valueChanged = false;
    for (let j = 0; j < shared; j++) {
      if (a[j].id !== b[j].id) return false;
      const oldValues = a[j].values;
      const nextValues = b[j].values;
      if (oldValues === nextValues) continue;
      for (const key of new Set([...Object.keys(oldValues),...Object.keys(nextValues)])) {
        if (oldValues[key] === nextValues[key]) continue;
        if (tail || valueChanged) return false;
        valueChanged = true;
      }
    }
    return true;
  });
}
