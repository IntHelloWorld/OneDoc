import type { DocBlock } from "../../types/document";
import type {
  TableBorder, TableBorders, TableCellStyle, TableLayout, TableMargins, TableRowStyle, TableReuse, TableRunRule,
} from "../../types/layouts";
import { runTypographyError } from "../odxml/runTypography";
import { isLayoutId, isLayoutName, isParagraphLine, MAX_LAYOUT_TWIPS } from "./headingLayouts";
import { isPlainObject } from "./pointer";
import { parseHexRgb } from "./color";

type Table = Extract<DocBlock, { type: "table" }>;
export const MAX_TABLE_LAYOUTS = 32;

type Check = (value: unknown) => boolean;
type Checks<T> = Record<keyof T, Check>;

/** Only supplied fields participate in inheritance. Empty records and unknown keys are invalid. */
function validFields<T>(value: unknown, checks: Checks<T>): value is Record<string, unknown> {
  if (!isPlainObject(value)) return false;
  const keys = Object.keys(value);
  return keys.length > 0 && keys.every(key => Object.hasOwn(checks, key) && checks[key as keyof T](value[key]));
}

function integer(value: unknown, max: number): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= max;
}

const twips: Check = value => integer(value, MAX_LAYOUT_TWIPS);
const flag: Check = value => typeof value === "boolean";
const color: Check = value => typeof value === "string" && /^#[0-9a-fA-F]{6}$/.test(value);
const fill: Check = value => value === "none" || color(value);
const margins: Check = value => validFields<TableMargins>(value, {
  top: twips, right: twips, bottom: twips, left: twips,
});
const border: Check = value => validFields<TableBorder>(value, {
  size: size => integer(size, 96) && size !== 1,
  suppression: mode => mode === "none",
  color: ink => ink === "auto" || color(ink),
}) && Object.hasOwn(value, "size") && (value.size === 0 || !Object.hasOwn(value, "suppression"));
const outer = { top: border, right: border, bottom: border, left: border };

const cellStyle: Check = value => validFields<TableCellStyle>(value, {
  margins,
  borders: edges => validFields(edges, outer),
  fill,
  paragraphFill: fill,
  beforeTwips: twips,
  afterTwips: twips,
  line: isParagraphLine,
  mark: item => !runTypographyError(item),
  verticalAlign: align => align === "top" || align === "center" || align === "bottom",
  align: align => align === "left" || align === "center" || align === "right" || align === "justify",
  endMarkBold: flag, endMarkItalic: flag,
  wordWrap: flag, autoSpaceDE: flag, autoSpaceDN: flag, overflowPunct: flag,
});
const rowStyle: Check = value => validFields<TableRowStyle>(value, {
  placement: side => side === "left" || side === "center" || side === "right",
  heightTwips: twips,
  heightRule: rule => rule === "atLeast" || rule === "exact" || rule === "auto",
  cantSplit: flag,
  cell: cellStyle,
});

function validRules(value: unknown, cells: boolean): boolean {
  if (!Array.isArray(value) || !value.length || value.length > 4096) return false;
  let previous = -1;
  for (const rule of value) {
    if (!isPlainObject(rule) || !integer(rule.row, 4095)) return false;
    let index = rule.row * 64;
    if (cells) {
      if (!integer(rule.col, 63) || !cellStyle(rule.style) || Object.keys(rule).length !== 3) return false;
      index += rule.col;
    } else if (!rowStyle(rule.style) || Object.keys(rule).length !== 2) return false;
    if (index <= previous) return false;
    previous = index;
  }
  return true;
}

function validColumns(value: unknown): boolean {
  if (!Array.isArray(value) || !value.length || value.length > 64) return false;
  let sum = 0;
  for (const width of value) {
    if (!integer(width, MAX_LAYOUT_TWIPS) || !width) return false;
    sum += width;
  }
  return sum <= MAX_LAYOUT_TWIPS;
}

function validPattern(value: unknown): value is TableReuse {
  if (!isPlainObject(value) || !integer(value.columns, 64) || !value.columns ||
      !integer(value.bodyRows, 4095) || (value.bodyRows + 1) * value.columns > 65536) return false;
  if (!Object.hasOwn(value, "runs")) return Object.keys(value).length === 2;
  if (Object.keys(value).length !== 3 || !Array.isArray(value.runs) ||
      !value.runs.length || value.runs.length > 4096) return false;
  let previous = -1;
  for (const rule of value.runs) {
    if (!isPlainObject(rule)) return false;
    const { row, col, ...format } = rule;
    if (!integer(row, value.bodyRows) || !integer(col, value.columns - 1)
        || row * 64 + col <= previous || !validFields<Omit<TableRunRule, "row" | "col">>(format, {
          bold: flag, italic: flag, underline: flag, color, typography: item => !runTypographyError(item),
        })) return false;
    previous = row * 64 + col;
  }
  return true;
}

const layoutChecks: Checks<Omit<TableLayout, "id" | "name">> = {
  reuse: validPattern,
  widthTwips: twips,
  indentTwips: twips,
  columnTwips: validColumns,
  preferredCellTwips: validColumns,
  autoTextColor: flag,
  inheritAlignment: flag,
  inheritCellAlignment: flag,
  fixed: flag, repeatHeader: flag, compactAfter: flag,
  margins,
  borders: edges => validFields<TableBorders>(edges, { ...outer, insideH: border, insideV: border }),
  rowDefaults: rowStyle,
  rows: rows => validRules(rows, false),
  cells: cells => validRules(cells, true),
};

export function validateTableLayouts(value: unknown): string | null {
  if (value === undefined) return null;
  if (!Array.isArray(value) || !value.length || value.length > MAX_TABLE_LAYOUTS) {
    return "表格版式应包含 1–32 项，未设置时请省略该字段";
  }
  const ids = new Set<string>();
  for (const item of value) {
    if (!isPlainObject(item)) return "表格版式必须是对象";
    const { id, name, ...settings } = item;
    if (!isLayoutId(id) || ids.has(id)) return "表格版式标识无效或重复";
    ids.add(id);
    if (!isLayoutName(name)) {
      return "表格版式名称需为 1–64 个字符，不能含控制字符或首尾空格";
    }
    if (!Object.keys(settings).some(k => k !== "reuse")) return "请至少设置一项表格版式属性";
    for (const [key, option] of Object.entries(settings)) {
      if (!Object.hasOwn(layoutChecks, key)) return `表格版式包含未知属性 “${key}”`;
      if (!layoutChecks[key as keyof typeof layoutChecks](option)) {
        if (key === "columnTwips") return "表格版式列宽须为 1–64 个正整数，总宽不超过 31680 缇";
        if (key === "rows" || key === "cells") {
          return "表格版式的行或单元格规则无效，请检查样式、坐标和顺序，坐标不能重复";
        }
        return `表格版式 “${name}” 的属性 “${key}” 无效`;
      }
    }
    const layout = item as unknown as TableLayout;
    const { reuse: pattern, preferredCellTwips, columnTwips, fixed, widthTwips } = layout;
    if (preferredCellTwips) {
      const total = (widths: number[]) => widths.reduce((sum, n) => sum + n, 0);
      if (!fixed || !columnTwips || preferredCellTwips.length !== columnTwips.length ||
          preferredCellTwips.every((n, i) => n === columnTwips[i]) ||
          total(preferredCellTwips) !== total(columnTwips) ||
          (widthTwips && widthTwips !== total(columnTwips))) {
        return "首选单元格宽度必须与固定网格列数、总宽相同，并具有独立的宽度分配";
      }
    }
    if (pattern && !fitsColumns(pattern.columns, layout)) {
      return "可复用表格的行列数与版式不一致";
    }
  }
  return null;
}

function fitsColumns(columns: number, layout: TableLayout) {
  if (layout.columnTwips) return layout.columnTwips.length === columns;
  return layout.widthTwips === undefined || layout.widthTwips === 0 || layout.widthTwips >= columns;
}

export function fitsTableLayout(table: Table, layout: TableLayout): boolean {
  const columns = table.headers.length || table.rows[0]?.length;
  if (!columns) return false;
  if (layout.preferredCellTwips && (table.grid?.rows?.length ||
      table.grid?.cells?.some(c => c.colSpan !== undefined || c.rowSpan !== undefined))) return false;
  return fitsColumns(columns, layout);
}

/** Same relative luminance conversion and threshold as ooxml::color. */
export function automaticCellTextColor(cell: TableCellStyle): string {
  const fill = cell.paragraphFill && cell.paragraphFill !== "none" ? cell.paragraphFill : cell.fill;
  const rgb = fill && parseHexRgb(fill);
  if (!rgb) return "#000000";
  const [r, g, b] = rgb.map(channel => {
    const value = channel / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b < 0.4 ? "#FFFFFF" : "#000000";
}

export function resolveTableLayout(table: Table, layouts?: readonly TableLayout[]): TableLayout | undefined {
  const ref = table.grid?.layoutRef;
  if (ref === undefined) return undefined;
  return layouts?.find(layout => layout.id === ref && fitsTableLayout(table, layout));
}

export function tableLayoutIssue(
  blocks: readonly DocBlock[],
  layouts: readonly TableLayout[] | undefined,
  remedy = "请重新选择或恢复继承"
): string | null {
  for (const block of blocks) {
    if (block.type !== "table" || block.grid?.layoutRef === undefined) continue;
    if (!resolveTableLayout(block, layouts)) {
      return `表格引用的版式 “${block.grid.layoutRef}” 不存在或与列数不符，${remedy}`;
    }
  }
  return null;
}

export function withTableLayout(table: Table, ref: string): Table {
  if (!table.grid || (ref && !isLayoutId(ref))) throw new Error("无效的表格网格或版式标识");
  if ((table.grid.layoutRef ?? "") === ref) return table;
  const grid = { ...table.grid };
  if (ref) grid.layoutRef = ref;
  else delete grid.layoutRef;
  return { ...table, grid };
}

function mergeCell(base: TableCellStyle, next?: TableCellStyle): TableCellStyle {
  if (!next) return base;
  const merged = { ...base, ...next };
  if (next.margins) merged.margins = { ...base.margins, ...next.margins };
  if (next.borders) merged.borders = { ...base.borders, ...next.borders };
  return merged;
}

/** Matches TableLayout::pattern_row and pattern_column in the Word compiler. */
function patternIndex(index: number, count: number, sample: number) {
  if (index === 0 || sample === 1) return 0;
  if (index + 1 === count) return sample - 1;
  return 1 + (index - 1) % Math.max(sample - 2, 1);
}

export function tablePattern(layout: TableLayout, height: number, width: number) {
  const pattern = layout.reuse;
  return {
    row: (r: number) => pattern?.bodyRows ? patternIndex(r, height, pattern.bodyRows + 1) : r,
    col: (c: number) => pattern ? patternIndex(c, width, pattern.columns) : c,
  };
}

/** Index sparse rules once. The caller supplies physical row and logical origin column. */
export function resolveTableStyles(layout: TableLayout, height = 0, width = 0) {
  const defaults = {
    ...layout.rowDefaults,
    cell: mergeCell(layout.margins ? { margins: layout.margins } : {}, layout.rowDefaults?.cell),
  };
  const rows = new Map(layout.rows?.map(({ row, style }) => [
    row, { ...defaults, ...style, cell: mergeCell(defaults.cell, style.cell) },
  ]));
  const cells = new Map(layout.cells?.map(rule => [rule.row * 64 + rule.col, rule.style]));
  const pattern = tablePattern(layout, height, width);
  const row = (index: number) => rows.get(pattern.row(index)) ?? defaults;
  return {
    row,
    cell(index: number, col: number): TableCellStyle {
      return mergeCell(row(index).cell, cells.get(pattern.row(index) * 64 + pattern.col(col)));
    },
  };
}
