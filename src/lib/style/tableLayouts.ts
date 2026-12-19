import type { DocBlock } from "../../types/document";
import type {
  StyleProfile, TableBorder, TableBorders, TableCellStyle, TableLayout, TableMargins, TableRowStyle,
} from "../../types/style";
import { headingLayoutIssue, isLayoutId, MAX_LAYOUT_TWIPS } from "./headingLayouts";
import { isPlainObject } from "./pointer";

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
  color: ink => ink === "auto" || color(ink),
}) && Object.hasOwn(value, "size");
const outer = { top: border, right: border, bottom: border, left: border };

const cellStyle: Check = value => validFields<TableCellStyle>(value, {
  margins,
  borders: edges => validFields(edges, outer),
  fill,
  paragraphFill: fill,
  verticalAlign: align => align === "top" || align === "center" || align === "bottom",
  align: align => align === "left" || align === "center" || align === "right" || align === "justify",
  wordWrap: flag, autoSpaceDE: flag, autoSpaceDN: flag, overflowPunct: flag,
});
const rowStyle: Check = value => validFields<TableRowStyle>(value, {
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

const layoutChecks: Checks<Omit<TableLayout, "id" | "name">> = {
  widthTwips: twips,
  columnTwips: validColumns,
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
    if (typeof name !== "string" || !name || name.trim() !== name ||
        [...name].length > 64 || /[\p{Cc}\p{Cs}]/u.test(name)) {
      return "表格版式名称需为 1–64 个字符，不能含控制字符或首尾空格";
    }
    if (!Object.keys(settings).length) return "请至少设置一项表格版式属性";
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
  }
  return null;
}

export function fitsTableLayout(table: Table, layout: TableLayout): boolean {
  const columns = table.headers.length || table.rows[0]?.length;
  if (!columns) return false;
  if (layout.columnTwips) return layout.columnTwips.length === columns;
  return layout.widthTwips === undefined || layout.widthTwips === 0 || layout.widthTwips >= columns;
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

export function documentLayoutIssue(
  blocks: readonly DocBlock[],
  profile: Pick<StyleProfile, "headingLayouts" | "tableLayouts">,
  remedy?: string
): string | null {
  return headingLayoutIssue(blocks, profile.headingLayouts, remedy) ??
    tableLayoutIssue(blocks, profile.tableLayouts, remedy);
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

/** Index sparse rules once. The caller supplies physical row and logical origin column. */
export function resolveTableStyles(layout: TableLayout) {
  const defaults = {
    ...layout.rowDefaults,
    cell: mergeCell(layout.margins ? { margins: layout.margins } : {}, layout.rowDefaults?.cell),
  };
  const rows = new Map(layout.rows?.map(({ row, style }) => [
    row, { ...defaults, ...style, cell: mergeCell(defaults.cell, style.cell) },
  ]));
  const cells = new Map(layout.cells?.map(rule => [rule.row * 64 + rule.col, rule.style]));
  const row = (index: number) => rows.get(index) ?? defaults;
  return {
    row,
    cell(index: number, col: number): TableCellStyle {
      return mergeCell(row(index).cell, cells.get(index * 64 + col));
    },
  };
}
