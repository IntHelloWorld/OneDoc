import type { FileKind } from "../types/workspace";
import { isLayoutId } from "./style/headingLayouts";
import type {
  DocBlock,
  TableGrid,
  TableGridCell,
  TableGridRow,
  TextRun,
} from "../types/document";

type TableBlock = Extract<DocBlock, { type: "table" }>;

export function tableGridIssue(kind: FileKind | "welcome", blocks: readonly DocBlock[]): string | undefined {
  if (kind !== "od" && blocks.some(b => b.type === "table" && b.grid !== undefined)) {
    return "网格表格需要使用 .od 文档才能保留合并、错列和段落设置。";
  }
}

export interface TableGridLayout {
  rows: TableGridRow[];
  /** Dense, header first. Only origins have a value. */
  cells: (TableGridCell | undefined)[][];
}

export class TableGridError extends Error {
  readonly row?: number;

  constructor(reason: string, row?: number) {
    super("表格网格" + (row === undefined ? "" : "第 " + (row + 1) + " 行") + reason);
    this.row = row;
  }
}

function boundedCount(value: number | undefined, base: 0 | 1, max: number, row: number): number {
  if (value === undefined) return base;
  if (!Number.isSafeInteger(value) || value <= base || value > max) {
    throw new TableGridError("的跨格或错列数量无效", row);
  }
  return value;
}

/**
 * Read one physical origin for each free slot, shared by ODXML and the dense
 * document model. Each column tracks the exclusive end of its active span.
 */
export function placeTableGrid(
  height: number,
  width: number,
  readRow: (row: number) => TableGridRow,
  readOrigin: (row: number, col: number, physical: number) => TableGridCell
): TableGridLayout {
  if (
    !Number.isInteger(width) || width < 1 || width > 64 ||
    !Number.isInteger(height) || height < 1 || height > 4096 ||
    height * width > 65536
  ) {
    throw new TableGridError("须包含 1–64 列、1–4096 行，且总格数不超过 65536");
  }

  const until = new Uint16Array(width);
  const rows: TableGridRow[] = [];
  const cells: TableGridLayout["cells"] = [];
  for (let row = 0; row < height; row++) {
    const spec = readRow(row);
    const start = boundedCount(spec.before, 0, width, row);
    const end = width - boundedCount(spec.after, 0, width, row);
    if (start >= end) throw new TableGridError("不能省略整行", row);
    rows.push(spec);

    const origins = Array<TableGridCell | undefined>(width).fill(undefined);
    let physical = 0;
    for (let col = 0; col < width; col++) {
      if (col < start || col >= end) {
        if (until[col] > row) throw new TableGridError("的错列与跨行单元格重叠", row);
        continue;
      }
      if (until[col] > row) continue;
      const cell = readOrigin(row, col, physical++);
      const stop = col + boundedCount(cell.colSpan, 1, end - col, row);
      const bottom = row + boundedCount(cell.rowSpan, 1, height - row, row);
      for (let c = col; c < stop; c++) {
        if (until[c] > row) throw new TableGridError("的跨格单元格重叠", row);
        until[c] = bottom;
      }
      origins[col] = cell;
    }
    cells.push(origins);
  }
  return { rows, cells };
}

function checkRecord(value: object, allowed: string[]): void {
  if (
    !value || typeof value !== "object" || Array.isArray(value) ||
    Object.keys(value).some((key) => !allowed.includes(key))
  ) {
    throw new TableGridError("包含无效的描述字段");
  }
}

function resolveSparseGrid(grid: TableGrid, height: number, width: number): TableGridLayout {
  checkRecord(grid, ["layoutRef", "rows", "cells", "repeatRows"]);
  if (grid.layoutRef !== undefined && !isLayoutId(grid.layoutRef)) {
    throw new TableGridError("的版式标识无效");
  }
  const { rows = [], cells = [] } = grid;
  if (
    !Array.isArray(rows) || !Array.isArray(cells) ||
    (grid.rows !== undefined && (!rows.length || rows.length > height)) ||
    (grid.cells !== undefined && (!cells.length || cells.length > width * height))
  ) {
    throw new TableGridError("的行或单元格描述数量无效");
  }

  // Consuming sorted exceptions only at visible origins rejects duplicates,
  // invalid indices and declarations targeting a covered or omitted slot.
  let nextRow = 0;
  let nextCell = 0;
  const layout = placeTableGrid(height, width, (row) => {
    const spec = rows[nextRow];
    if (spec?.row !== row) return { row };
    checkRecord(spec, ["row", "before", "after"]);
    if (spec.before === undefined && spec.after === undefined) {
      throw new TableGridError("缺少错列数量", row);
    }
    nextRow++;
    return spec;
  }, (row, col) => {
    const cell = cells[nextCell];
    if (cell?.row !== row || cell.col !== col) return { row, col };
    checkRecord(cell, ["row", "col", "rowSpan", "colSpan", "paragraphs"]);
    if (cell.paragraphs !== undefined && cell.paragraphs !== true) {
      throw new TableGridError("的段落标记无效", row);
    }
    if (!cell.paragraphs && cell.colSpan === undefined && cell.rowSpan === undefined) {
      throw new TableGridError("缺少跨格数量或段落标记", row);
    }
    nextCell++;
    return cell;
  });
  if (nextRow !== rows.length || nextCell !== cells.length) {
    throw new TableGridError("存在无效、冲突或未按行列排序的索引");
  }
  return layout;
}

export const MAX_TABLE_GRID_PARAGRAPHS = 65_536;

/** Validate grid tables before writing, normalizing or presenting their cells. */
export function resolveTableGrid(block: TableBlock): TableGridLayout | undefined {
  if (block.grid === undefined) return undefined;
  if (!Array.isArray(block.headers) || !Array.isArray(block.rows)) {
    throw new TableGridError("缺少表头或数据行数组");
  }
  const header = block.headers.length > 0 ? 1 : 0;
  const width = header ? block.headers.length : block.rows[0]?.length;
  const height = block.rows.length + header;
  const layout = resolveSparseGrid(block.grid, height, width);
  if (
    (block.headerRuns !== undefined &&
      (!Array.isArray(block.headerRuns) || block.headerRuns.length !== block.headers.length)) ||
    (block.rowRuns !== undefined &&
      (!Array.isArray(block.rowRuns) || block.rowRuns.length !== block.rows.length))
  ) {
    throw new TableGridError("的富文本矩阵与文本尺寸不一致");
  }
  let paragraphs = 0;
  for (let row = 0; row < height; row++) {
    const values = row < header ? block.headers : block.rows[row - header];
    const rich = row < header ? block.headerRuns : block.rowRuns?.[row - header];
    const hasRich = row < header ? block.headerRuns !== undefined : block.rowRuns !== undefined;
    if (
      !Array.isArray(values) || values.length !== width ||
      (hasRich && (!Array.isArray(rich) || rich.length !== width))
    ) {
      throw new TableGridError("的列数与网格宽度不一致", row);
    }
    for (let col = 0; col < width; col++) {
      const cell = layout.cells[row][col];
      const text = values[col];
      const runs = rich?.[col];
      if (typeof text !== "string" || (hasRich && !Array.isArray(runs))) {
        throw new TableGridError("的文本矩阵或富文本矩阵存在空缺", row);
      }
      if (!cell && (text !== "" || runs?.length)) {
        throw new TableGridError("的省略或覆盖位置不能含有文本或格式", row);
      }
      if (cell) {
        paragraphs += cell.rowSpan ?? 1;
        if (cell.paragraphs) {
          for (let i = 0; i < text.length; i++) if (text[i] === "\n") paragraphs++;
        }
        if (paragraphs > MAX_TABLE_GRID_PARAGRAPHS) throw new TableGridError("的段落数超出范围", row);
      }
      if (cell?.paragraphs && (!text.includes("\n") || text.includes("\r"))) {
        throw new TableGridError("的多段单元格须用 LF 分隔段落", row);
      }
      if (runs) {
        let offset = 0;
        for (const run of runs) {
          if (typeof run?.text !== "string" || run.math !== undefined) {
            throw new TableGridError("的富文本无效或包含公式", row);
          }
          if (!text.startsWith(run.text, offset)) {
            throw new TableGridError("的富文本与单元格文本不一致", row);
          }
          offset += run.text.length;
        }
        if (offset !== text.length) throw new TableGridError("的富文本与单元格文本不一致", row);
      }
    }
  }
  return layout;
}

/** Split on paragraph boundaries even inside a formatted run. Empty paragraphs survive. */
export function splitCellParagraphs(runs: TextRun[]): TextRun[][] {
  const paragraphs: TextRun[][] = [[]];
  for (const run of runs) {
    const parts = run.text.split("\n");
    for (let i = 0; i < parts.length; i++) {
      if (i > 0) paragraphs.push([]);
      if (parts[i]) paragraphs[paragraphs.length - 1].push({ ...run, text: parts[i] });
    }
  }
  return paragraphs;
}

/** Edit origins only. The edited runs own both representations of a cell's text. */
export function editTableGrid(
  block: TableBlock,
  replace: (cell: TableGridCell, text: string, runs: TextRun[]) => TextRun[] | undefined,
  newlines: "preserve" | "paragraph" = "preserve"
): TableBlock {
  const layout = resolveTableGrid(block);
  if (!layout || !block.grid) throw new TableGridError("编辑目标已失效");
  const next: TableBlock = {
    ...block,
    headers: block.headers.slice(),
    rows: block.rows.map((row) => row.slice()),
    ...(block.headerRuns && { headerRuns: block.headerRuns.slice() }),
    ...(block.rowRuns && { rowRuns: block.rowRuns.map((row) => row.slice()) }),
  };
  const cells: TableGridCell[] = [];
  const header = block.headers.length ? 1 : 0;
  let changed = false;
  for (const [index, origins] of layout.cells.entries()) {
    const text = index < header ? next.headers : next.rows[index - header];
    const rich = index < header ? next.headerRuns : next.rowRuns?.[index - header];
    for (const origin of origins) {
      if (!origin) continue;
      const { col } = origin;
      const old = text[col];
      const runs = replace(origin, old, rich ? rich[col] : [{ text: old }]);
      let cell = origin;
      if (runs) {
        const value = runs.map((run) => run.text).join("");
        if (old !== value) {
          changed = true;
          text[col] = value;
          if (rich) rich[col] = runs;
          // Preserve existing soft breaks. A fresh Enter in a one-line cell
          // creates a physical paragraph, while search preserves the source mode.
          const paragraphs = value.includes("\n") &&
            (origin.paragraphs || (newlines === "paragraph" && !old.includes("\n")));
          cell = { ...origin };
          if (paragraphs) cell.paragraphs = true;
          else delete cell.paragraphs;
        }
      }
      if (cell.colSpan || cell.rowSpan || cell.paragraphs) cells.push(cell);
    }
  }
  if (!changed) return block;
  const grid = { ...block.grid };
  if (cells.length) grid.cells = cells;
  else delete grid.cells;
  // An explicit empty grid keeps cells literal and editable after the last split is removed.
  next.grid = grid;
  resolveTableGrid(next);
  return next;
}

/** Apply sorted, disjoint edits without flattening styles or rescanning every run per match. */
export function replaceTableCellRanges(
  runs: TextRun[],
  ranges: { start: number; end: number }[],
  replacement: string
): TextRun[] {
  const result: TextRun[] = [];
  let offset = 0;
  let next = 0;
  let skipTo = 0;
  for (const run of runs) {
    const start = offset;
    offset += run.text.length;
    let text = "";
    while (next < ranges.length) {
      const match = ranges[next];
      // A replacement inherits its first character's style. Typing at a
      // boundary continues the preceding run.
      if (match.start > offset || (match.start === offset && match.end > offset)) break;
      text += run.text.slice(Math.max(0, skipTo - start), match.start - start) + replacement;
      skipTo = match.end;
      next++;
    }
    text += run.text.slice(Math.max(0, skipTo - start));
    if (text) result.push({ ...run, text });
  }
  if (next !== ranges.length || skipTo > offset) throw new TableGridError("编辑范围越界");
  return result;
}
