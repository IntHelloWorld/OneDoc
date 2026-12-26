import type { DocBlock, TextRun } from "../types/document";
import type { WritingFieldForm, WritingPolicy } from "../types/style";
import { deepEqual } from "./style/pointer";
import { resolveTableGrid, TableGridError } from "./tableGrid";

export const FIELD_SOURCE_ERROR = "[OD_PROTECTED] 请保留填写项的标记、顺序、位置和格式。修改内容请使用文档字段表单。";

export function validOccurrenceId(value: unknown): value is string {
  return typeof value === "string" && /^o_[0-9a-f]{32}$/.test(value);
}

export function validSingleLine(value: unknown, limit: number, strict = true): value is string {
  return typeof value === "string" && value.length <= limit &&
    (!strict || !/[\u0080-\u009f\u2028\u2029]/u.test(value)) &&
    !/[\u0000-\u001f\u007f\ufffe\uffff\ud800-\udfff]/u.test(value);
}

/** Only the immutable detached projection may describe bindings. Never accept proof text or master offsets. */
export function validWritingForm(form: WritingFieldForm, editable: string[], allowRepeat = false): boolean {
  if (!form || Object.keys(form).length !== (allowRepeat && form.repeatRows !== undefined ? 3 : 2) ||
      (!allowRepeat && form.repeatRows !== undefined) ||
      !Array.isArray(form.definitions) || !form.definitions.length || form.definitions.length > 256 ||
      !Array.isArray(form.occurrences) || !form.occurrences.length || form.occurrences.length > 1024) return false;
  const keys = new Set<string>();
  const used = new Set<string>();
  const refs = new Set<string>();
  for (const def of form.definitions) {
    if (!def || Object.keys(def).length !== 2 || typeof def.key !== "string" || !/^f_[0-9a-f]{32}$/.test(def.key) ||
        !editable.includes(def.key) || keys.has(def.key) || !validSingleLine(def.label, 80) ||
        !def.label || def.label.trim() !== def.label) return false;
    keys.add(def.key);
  }
  for (const item of form.occurrences) {
    if (!item || !keys.has(item.key) || !validOccurrenceId(item.occurrenceId) || refs.has(item.occurrenceId) ||
        typeof item.blockId !== "string" || !item.blockId || Object.keys(item).length !== (item.cell === undefined ? 3 : 4)) {
      return false;
    }
    if (item.cell !== undefined && (!item.cell || Object.keys(item.cell).length !== 2 ||
        !Number.isSafeInteger(item.cell.row) || item.cell.row < 0 ||
        !Number.isSafeInteger(item.cell.col) || item.cell.col < 0)) return false;
    used.add(item.key);
    refs.add(item.occurrenceId);
  }
  return used.size === keys.size;
}

function hasMarker(run: TextRun): boolean {
  return run.fieldRef !== undefined;
}

/** An editable host retains all explicit formatting, including neighboring cells and runs. */
export function isFieldHost(block: DocBlock): boolean {
  if (block.type === "paragraph") return block.runs.some(hasMarker);
  if (block.type !== "table") return false;
  const hasRefs = (row: TextRun[][]) => row.some(cell => cell.some(hasMarker));
  return Boolean((block.headerRuns && hasRefs(block.headerRuns)) || block.rowRuns?.some(hasRefs));
}

/** Collect only complete bound runs in reading order. Plain U+FFFC and token-like prose have no semantics. */
function readMarkers(
  blocks: DocBlock[], form?: WritingFieldForm, fixed?: ReadonlySet<string>,
): TextRun[] | undefined {
  const found: TextRun[] = [];
  function visit(block: DocBlock, runs: TextRun[], cell?: { row: number; col: number }): boolean {
    for (const run of runs) {
      if (!hasMarker(run)) continue;
      const expected = form?.occurrences[found.length];
      if (!expected || run.fieldRef !== expected.occurrenceId || run.text !== "\ufffc" || run.math !== undefined ||
          block.id !== expected.blockId || !deepEqual(cell, expected.cell)) return false;
      found.push(run);
    }
    return true;
  }

  for (const block of blocks) {
    if (block.type === "heading" && block.runs?.some(hasMarker)) return;
    if (block.type === "list" && block.items.some(item => item.some(hasMarker))) return;
    if (block.type === "table" && block.grid?.repeatRows !== undefined && !fixed?.has(block.id)) return;
    if (!isFieldHost(block)) continue;
    if (block.type === "paragraph") {
      if (block.artwork !== undefined || block.runs.some(run => run.math !== undefined) || !visit(block, block.runs)) return;
    }
    if (block.type !== "table") continue;
    const grid = resolveTableGrid(block);
    if (!grid || block.caption !== undefined) return;
    const offset = block.headers.length ? 1 : 0;
    for (const [row, origins] of grid.cells.entries()) {
      const rich = row < offset ? block.headerRuns : block.rowRuns?.[row - offset];
      if (!rich) continue;
      for (const [col, runs] of rich.entries()) {
        if (!runs.some(hasMarker)) continue;
        // Fixed blocks are compared in full. A marker in a mutable grid
        // could otherwise move between paragraphs of the same origin.
        if (!origins[col] || (origins[col].paragraphs && !fixed?.has(block.id)) ||
            !visit(block, runs, { row, col })) return;
      }
    }
  }
  return found.length === (form?.occurrences.length ?? 0) ? found : undefined;
}

/** A body edit may change adjacent text, never a marker's owner or formatting. */
export function writingMarkerIssue(
  blocks: DocBlock[], form?: WritingFieldForm, baseline?: DocBlock[],
  policy?: Pick<WritingPolicy, "prefixIds" | "suffixIds">,
): string | null {
  try {
    const fixed = policy && new Set([...policy.prefixIds, ...policy.suffixIds]);
    const markers = readMarkers(blocks, form, fixed);
    if (!markers || (form && baseline && !deepEqual(markers, readMarkers(baseline, form, fixed)))) return FIELD_SOURCE_ERROR;
    return null;
  } catch (error) {
    if (error instanceof TableGridError) return FIELD_SOURCE_ERROR;
    throw error;
  }
}

/** Same labels can have separate values. Use one consistent display name in the form and on the page. */
export function writingFieldRows(form: WritingFieldForm) {
  const labels = new Map<string, number>();
  const seen = new Map<string, number>();
  const linked = new Map<string, WritingFieldForm["occurrences"]>();
  for (const def of form.definitions) {
    labels.set(def.label, (labels.get(def.label) ?? 0) + 1);
    linked.set(def.key, []);
  }
  for (const item of form.occurrences) linked.get(item.key)!.push(item);
  return form.definitions.map(({ key, label }) => {
    let display = label;
    if (labels.get(label)! > 1) {
      let index = seen.get(label) ?? 0;
      // A literal name such as "Name（1）" already belongs to another field.
      do { display = label + "（" + (++index) + "）"; } while (labels.has(display));
      seen.set(label,index);
    }
    return {
      key,
      label: display,
      occurrences: linked.get(key)!,
    };
  });
}
