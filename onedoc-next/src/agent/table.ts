import type { ToolInputs } from "../../agent-sidecar/src/tools";
import { assertNever, type DocBlock } from "../model";
import { Refusal } from "./projection";

type Table = Extract<DocBlock, { type: "table" }>;
type Operation = ToolInputs["edit_table"];
// A slot points back to its original one-based coordinate. Zero denotes a new
// slot. Equal or empty rows cannot be distinguished by their text alone.
export type Axes = { rows: number[]; columns: number[] };
export type TableDifference =
  | {
    kind: "cell"; row: number; column: number; oldRow: number; oldColumn: number;
    oldValue: string; newValue: string;
  }
  | { kind: "insert_row" | "insert_column" | "delete_row" | "delete_column"; index: number; values: string[] };

function numbered(length: number) {
  return Array.from({ length }, (_, i) => i + 1);
}

function initial(table: Table): Axes {
  return { rows: numbered(table.rows.length), columns: numbered(table.rows[0].length) };
}

function requireRead(condition: boolean) {
  if (!condition) throw new Refusal("SCOPE");
}

function requireShape(condition: boolean) {
  if (!condition) throw new Refusal("INVALID");
}

// The host receives only strictly parsed input. Check the snapshot-dependent
// preconditions against ONE revision before creating any edited row.
export function changeTable(
  block: Table, op: Operation, observed: ReadonlySet<number>, prior?: Axes,
) {
  const height = block.rows.length;
  const width = block.rows[0].length;
  if (op.op === "set_cells") {
    for (const { row, column, oldValue, newValue } of op.cells) {
      requireShape(row <= height && column <= width);
      requireRead(observed.has(row));
      requireShape(block.rows[row - 1][column - 1] === oldValue && oldValue !== newValue);
    }
    const rows = block.rows.map(row => row.slice());
    const cells = op.cells.map(({ row, column, newValue }) => {
      rows[row - 1][column - 1] = newValue;
      return { row, column };
    });
    return { block: { ...block, rows }, axes: prior, changed: { op: op.op, cells } };
  }

  const rows = block.rows.slice();
  const current = prior ?? initial(block);
  const axes = { rows: current.rows.slice(), columns: current.columns.slice() };
  switch (op.op) {
    case "insert_row":
    case "delete_row": {
      const { row } = op;
      if (op.op === "insert_row") {
        requireShape(row > 1 && row <= height + 1 && height < 1000 && op.values.length === width);
      } else {
        requireShape(row > 1 && row <= height && height > 2);
      }
      // For append the last row anchors the end of the current table.
      requireRead(observed.has(1) && observed.has(Math.min(row, height)));
      if (op.op === "insert_row") {
        rows.splice(row - 1, 0, op.values.slice());
        axes.rows.splice(row - 1, 0, 0);
      } else {
        rows.splice(row - 1, 1);
        axes.rows.splice(row - 1, 1);
      }
      return { block: { ...block, rows }, axes, changed: { op: op.op, row } };
    }
    case "insert_column":
    case "delete_column": {
      const { column } = op;
      requireRead(observed.size === height);
      if (op.op === "insert_column") {
        requireShape(column <= width + 1 && width < 63 && op.values.length === height);
        axes.columns.splice(column - 1, 0, 0);
      } else {
        requireShape(column <= width && width > 1);
        axes.columns.splice(column - 1, 1);
      }
      const updated = rows.map((row, index) => {
        const copy = row.slice();
        if (op.op === "insert_column") copy.splice(column - 1, 0, op.values[index]);
        else copy.splice(column - 1, 1);
        return copy;
      });
      return { block: { ...block, rows: updated }, axes, changed: { op: op.op, column } };
    }
    default: return assertNever(op);
  }
}

// Compare the two full tables by surviving coordinates. An inserted row that
// was later removed leaves no trace. Deletions always show the original values.
export function compareTable(before: Table, after: Table, axes: Axes = initial(before)) {
  const changes: TableDifference[] = [];
  const keptRows = new Set(axes.rows);
  const keptColumns = new Set(axes.columns);
  for (const [r, values] of before.rows.entries()) {
    if (!keptRows.has(r + 1)) changes.push({ kind: "delete_row", index: r + 1, values });
  }
  for (const c of before.rows[0].keys()) {
    if (!keptColumns.has(c + 1)) {
      changes.push({ kind: "delete_column", index: c + 1, values: before.rows.map(row => row[c]) });
    }
  }
  for (const [c, original] of axes.columns.entries()) {
    if (!original) changes.push({ kind: "insert_column", index: c + 1, values: after.rows.map(row => row[c]) });
  }
  for (const [r, oldRow] of axes.rows.entries()) {
    const values = after.rows[r];
    if (!oldRow) {
      changes.push({ kind: "insert_row", index: r + 1, values });
      continue;
    }
    for (const [c, oldColumn] of axes.columns.entries()) {
      if (!oldColumn) continue;
      const oldValue = before.rows[oldRow - 1][oldColumn - 1];
      const newValue = values[c];
      if (oldValue !== newValue) {
        changes.push({ kind: "cell", row: r + 1, column: c + 1, oldRow, oldColumn, oldValue, newValue });
      }
    }
  }
  return changes;
}
