import type { DocBlock, TextRun } from "../../types/document";
import type { TableLayout, TableRunRule } from "../../types/layouts";
import type { TableStyleSpec } from "../../types/style";
import { resolveTableGrid } from "../tableGrid";
import { isPlainObject } from "./pointer";
import {
  fitsTableLayout, resolveTableLayout, tablePattern, validateTableLayouts,
} from "./tableLayouts";

type Table = Extract<DocBlock, { type: "table" }>;
export interface NewTableData {
  headers: string[];
  rows: string[][];
  caption?: string;
}

function checkLayouts(layouts?: readonly TableLayout[]) {
  const issue = validateTableLayouts(layouts);
  if (issue) throw Error(issue);
}

// A table inserted in Studio has no imported Word grid properties. Name the
// effective preset rules explicitly so a named layout keeps its borders.
function presetRules(spec: TableStyleSpec): Omit<TableLayout, "id" | "name"> {
  const three = spec.style === "three_line";
  const grid = spec.style === "grid";
  const border = (size: number) => ({ size, color: spec.borderColor });
  const vertical = border(grid ? 4 : 0);
  const outer = border(three ? 12 : grid ? 4 : 6);
  const v = Math.round(Math.max(spec.cellPaddingPt, 2) * 20);
  const h = Math.round(Math.max(spec.cellPaddingPt * 1.4, 5) * 20);
  return {
    repeatHeader: spec.repeatHeader,
    borders: { top: outer, bottom: outer, insideH: border(three ? 0 : 4),
      left: vertical, right: vertical, insideV: vertical },
    margins: { top: v, bottom: v, left: h, right: h },
    rowDefaults: { cantSplit: true, cell: { verticalAlign: "center" } },
    ...(three && { rows: [{ row: 0, style: { cell: { borders: { bottom: border(6) } } } }] }),
  };
}

/** Only style records leave this conversion. Reimport keeps the original
 * layouts in their existing order so a source replay preserves every ID. */
export function captureTableLayout(
  table: Table, layouts: readonly TableLayout[] | undefined, preset: TableStyleSpec,
  name: string, id: string,
): TableLayout[] {
  checkLayouts(layouts);
  const grid = resolveTableGrid(table);
  const existing = resolveTableLayout(table, layouts);
  if (!grid || (table.grid?.layoutRef && !existing)) throw Error("找不到原表的网格版式。");
  if (table.colWidths?.length && !existing?.columnTwips) throw Error("此表使用相对列宽，暂不支持保存为独立版式。");
  if (layouts?.some(item => item.name === name)) throw Error("已有同名表格版式，请使用其他名称。");
  const columns = grid.cells[0].length;
  const bodyRows = grid.cells.length - 1;
  const base = structuredClone(existing ?? presetRules(preset));
  const runs: TableRunRule[] = [];
  const align = table.colAligns;
  const cells = new Map(base.cells?.map(rule => [rule.row * 64 + rule.col, rule]));
  const rowAlign = new Map(base.rows?.map(rule => [rule.row, rule.style.cell?.align]));
  for (const [row, origins] of grid.cells.entries()) {
    const bodyIndex = row - Number(table.headers.length > 0);
    const rich = bodyIndex < 0 ? table.headerRuns : table.rowRuns?.[bodyIndex];
    for (const [col, origin] of origins.entries()) {
      if (!origin) continue;
      const fallback = align?.[col];
      if (fallback) {
        const key = row * 64 + col;
        const style = cells.get(key)?.style;
        const inherited = rowAlign.get(row) ?? base.rowDefaults?.cell?.align;
        if (!style?.align && !inherited) cells.set(key, { row, col, style: { ...style, align: fallback } });
      }
      const first = rich?.[col]?.[0];
      if (!first) continue;
      const rule: TableRunRule = { row, col };
      for (const mark of ["bold", "italic", "underline"] as const) {
        if (first[mark] !== undefined) rule[mark] = first[mark];
      }
      if (first.color !== undefined) rule.color = first.color;
      if (first.typography) rule.typography = structuredClone(first.typography);
      if (Object.keys(rule).length > 2) runs.push(rule);
    }
  }
  const next: TableLayout = { ...base, id, name, reuse: { columns, bodyRows, ...(runs.length > 0 && { runs }) } };
  if (cells.size) next.cells = [...cells.values()].sort((a,b) => a.row - b.row || a.col - b.col);
  const result = [...(layouts ?? []), next];
  checkLayouts(result);
  return result;
}

function plain(value: unknown): value is string {
  return typeof value === "string" && !/[\p{Cc}\p{Cs}\u2028\u2029\ufffc\ufffe\uffff]/u.test(value);
}

/** Shared by writing commands. The caller supplies a new identity, never an
 * existing table or example. All cells are literal independent origins. */
export function createStyledTable(
  layouts: readonly TableLayout[] | undefined, layoutId: string, data: NewTableData, id: string,
): Table {
  checkLayouts(layouts);
  const layout = layouts?.find(item => item.id === layoutId);
  if (!layout?.reuse) throw Error("请重新选择已保存的表格版式。");
  if (!isPlainObject(data) || Object.keys(data).some(k => !["headers","rows","caption"].includes(k))
      || (Object.hasOwn(data,"caption") && !plain(data.caption))) throw Error("请只提供表头、数据行和单行题注。");
  const { headers, rows, caption } = data;
  if (!Array.isArray(headers) || !Array.isArray(rows) || !rows.length || rows.length > 4095 ||
      !headers.length || headers.length > 64 || headers.length * (rows.length + 1) > 65536) {
    throw Error("请输入一行表头和至少一行数据，最多 64 列、4096 行，共 65536 格。");
  }
  const width = headers.length;
  const height = rows.length + 1;
  const table: Table = { type: "table", id, grid: { layoutRef: layout.id }, headers: [], rows: [] };
  for (const [index, line] of [headers, ...rows].entries()) {
    if (!Array.isArray(line) || line.length !== width) throw Error("第 " + (index + 1) + " 行列数与表头不一致。");
    for (const value of line) if (!plain(value)) throw Error("单元格只支持单行纯文本。");
    if (index === 0) table.headers = [...line];
    else table.rows.push([...line]);
  }
  if (caption) table.caption = caption;
  if (!fitsTableLayout(table, layout)) {
    if (layout.columnTwips) throw Error("此版式有固定列宽，需要 " + layout.columnTwips.length + " 列。请调整数据或切换版式。");
    throw Error("表格宽度不足，请减少列数或切换版式。");
  }
  const rules = layout.reuse.runs;
  if (rules) {
    const pattern = tablePattern(layout, height, width);
    const formats = new Map(rules.map(({row, col, ...style}) => [row * 64 + col, style]));
    const rich = (values: string[], index: number): TextRun[][] => values.map((text, col) => {
      const style = formats.get(pattern.row(index) * 64 + pattern.col(col));
      return [style ? { ...structuredClone(style), text } : { text }];
    });
    if (rules.some(r => r.row === 0)) table.headerRuns = rich(table.headers, 0);
    if (rules.some(r => r.row > 0)) table.rowRuns = table.rows.map((values,i) => rich(values,i+1));
  }
  resolveTableGrid(table);
  return table;
}
