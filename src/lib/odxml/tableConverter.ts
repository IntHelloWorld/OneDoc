import type {
  DocBlock,
  TableGrid,
  TableGridCell,
  TableGridRow,
  TextRun,
  XmlNormalizeWarning,
} from "../../types/document";
import { MAX_TABLE_GRID_PARAGRAPHS, placeTableGrid, TableGridError, type TableGridLayout } from "../tableGrid";
import { collectPlainText, extractInlineRuns } from "./blockConverters";
import { checkElementAttributes } from "./normalizer";
import { hasAnyRunFormatting, mergeRuns } from "./inlineRuns";
import type { XmlElementNode, XmlNode } from "./xmlParser";

type TableBlock = Extract<DocBlock, { type: "table" }>;

interface SourceRow {
  tr: XmlElementNode;
  inThead: boolean;
  cells: XmlElementNode[];
}

export class TableXmlError extends Error {
  readonly line: number;

  constructor(line: number, reason: string) {
    super("第 " + line + " 行" + reason);
    this.line = line;
  }
}

function paragraphCount(cell: XmlElementNode): number {
  let count = 0;
  for (const node of cell.children) {
    if (node.kind === "element" && node.tag === "p") count++;
  }
  return count;
}

function usesGrid({ tr, cells }: SourceRow): boolean {
  return tr.attrs.has("data-grid-before") || tr.attrs.has("data-grid-after") ||
    cells.some((cell) =>
      cell.attrs.has("colspan") || cell.attrs.has("rowspan") || paragraphCount(cell) > 1
    );
}

function readGrid(source: SourceRow[]): { grid: TableGrid; layout: TableGridLayout } {
  // Values and placement of grid attributes are checked in the XML tokenizer.
  const first = source[0];
  const width = Number(first.tr.attrs.get("data-grid-before") ?? 0) +
    Number(first.tr.attrs.get("data-grid-after") ?? 0) +
    first.cells.reduce((n, cell) => n + Number(cell.attrs.get("colspan") ?? 1), 0);

  const rows: TableGridRow[] = [];
  const cells: TableGridCell[] = [];
  let paragraphs = 0;
  const layout = placeTableGrid(source.length, width, (row) => {
    const { tr, inThead } = source[row];
    if (inThead && row !== 0) throw new TableGridError("只能在首行使用表头", row);
    const spec: TableGridRow = { row };
    if (tr.attrs.has("data-grid-before")) spec.before = Number(tr.attrs.get("data-grid-before"));
    if (tr.attrs.has("data-grid-after")) spec.after = Number(tr.attrs.get("data-grid-after"));
    if (spec.before || spec.after) rows.push(spec);
    return spec;
  }, (row, col, physical) => {
    const el = source[row].cells[physical];
    if (!el) throw new TableGridError("缺少单元格", row);
    const spec: TableGridCell = { row, col };
    if (el.attrs.has("colspan")) spec.colSpan = Number(el.attrs.get("colspan"));
    if (el.attrs.has("rowspan")) spec.rowSpan = Number(el.attrs.get("rowspan"));
    const count = paragraphCount(el);
    paragraphs += (spec.rowSpan ?? 1) + Math.max(0, count - 1);
    if (paragraphs > MAX_TABLE_GRID_PARAGRAPHS) throw new TableGridError("的段落数超出范围", row);
    if (count > 1) spec.paragraphs = true;
    if (spec.colSpan || spec.rowSpan || spec.paragraphs) cells.push(spec);
    return spec;
  });
  const grid: TableGrid = {};
  if (rows.length) grid.rows = rows;
  if (cells.length) grid.cells = cells;
  return { grid, layout };
}

function checkInlineContent(nodes: XmlNode[], inCaption = false): void {
  for (const node of nodes) {
    if (node.kind === "text") continue;
    if (!inCaption && node.tag === "p") {
      throw new TableXmlError(node.startLine, "表格段落必须直接位于单元格内");
    }
    if (["table", "caption", "thead", "tbody", "tr", "td", "th"].includes(node.tag)) {
      throw new TableXmlError(node.startLine, "表格内不允许嵌套表格、题注、行或单元格");
    }
    checkInlineContent(node.children, inCaption);
  }
}

function readCell(
  cell: XmlElementNode,
  warnings: XmlNormalizeWarning[],
  id: string
): TextRun[] {
  checkElementAttributes(cell, warnings, id);
  if (!paragraphCount(cell)) {
    checkInlineContent(cell.children);
    return extractInlineRuns(cell.children, warnings, id);
  }

  const result: TextRun[] = [];
  let first = true;
  for (const p of cell.children) {
    if (p.kind === "text" && !p.text.trim()) continue;
    if (p.kind !== "element" || p.tag !== "p") {
      throw new TableXmlError(cell.startLine, "表格单元格内不能混用段落和行内内容");
    }
    checkElementAttributes(p, warnings, id);
    checkInlineContent(p.children);
    const runs = extractInlineRuns(p.children, warnings, id);
    if (runs.some((r) => /[\r\n]/.test(r.text))) {
      throw new TableXmlError(p.startLine, "表格单元格内的段落不能包含换行");
    }
    if (!first) result.push({ text: "\n" });
    first = false;
    for (const run of runs) result.push(run);
  }
  return mergeRuns(result);
}

function readTableRows(
  source: SourceRow[],
  id: string,
  warnings: XmlNormalizeWarning[],
  gridMode: boolean,
  exact: boolean
): TableBlock {
  const parsed = gridMode ? readGrid(source) : undefined;
  const block: TableBlock = { type: "table", id, headers: [], rows: [] };
  if (parsed) block.grid = parsed.grid;
  const bodyRuns: TextRun[][][] = [];
  let hasRichBody = false;
  for (const [index, { tr, cells, inThead }] of source.entries()) {
    if (!parsed && !cells.length) continue;
    const isHeader = !block.headers.length &&
      (inThead || (!block.rows.length && cells.every((cell) => cell.tag === "th")));
    const origins = parsed?.layout.cells[index];
    const columns = origins ? origins.length : cells.length;
    const rich: TextRun[][] = [];
    let physical = 0;
    for (let col = 0; col < columns; col++) {
      if (origins && !origins[col]) {
        rich.push([]);
        continue;
      }
      const runs = readCell(cells[physical++], warnings, id);
      rich.push(exact || parsed || runs.length ? runs : [{ text: "" }]);
    }
    if (physical !== cells.length) throw new TableXmlError(tr.startLine, "表格网格单元格过多");
    const text = rich.map((runs) => runs.map((r) => r.text).join(""));
    const formatted = rich.some((runs) => hasAnyRunFormatting(runs) || runs.length > 1);
    if (isHeader) {
      block.headers = text;
      if (formatted) block.headerRuns = rich;
    } else {
      block.rows.push(text);
      bodyRuns.push(rich);
      if (formatted) hasRichBody = true;
    }
  }
  if (hasRichBody) block.rowRuns = bodyRuns;
  return block;
}

export function convertTableElement(
  el: XmlElementNode,
  id: string,
  warnings: XmlNormalizeWarning[],
  exact = false
): TableBlock {
  let caption: string | undefined;
  const source: SourceRow[] = [];
  let misplacedLine: number | undefined;
  const children = (parent: XmlElementNode, tags: string[]) =>
    parent.children.filter((child): child is XmlElementNode => {
      if (child.kind === "element" && tags.includes(child.tag)) return true;
      if (child.kind === "element") misplacedLine ??= child.startLine;
      else if (child.text.trim()) misplacedLine ??= child.line;
      return false;
    });

  for (const child of children(el, ["caption", "thead", "tbody", "tr"])) {
    if (child.tag !== "tr") checkElementAttributes(child, warnings, id);
    if (child.tag === "caption") {
      if (caption !== undefined) misplacedLine ??= child.startLine;
      checkInlineContent(child.children, true);
      caption = collectPlainText(child.children);
      if (!exact) caption = caption.trim();
      continue;
    }
    const trs = child.tag === "tr" ? [child] : children(child, ["tr"]);
    for (const tr of trs) {
      checkElementAttributes(tr, warnings, id);
      source.push({ tr, inThead: child.tag === "thead", cells: children(tr, ["th", "td"]) });
    }
  }

  const layoutRef = el.attrs.get("data-layout-ref");
  const gridMode = layoutRef !== undefined || el.attrs.has("data-grid") || source.some(usesGrid);
  if (gridMode && !source.length) throw new TableXmlError(el.startLine, "网格表格必须包含行");
  if (gridMode && misplacedLine !== undefined) {
    throw new TableXmlError(misplacedLine, "表格网格内有未放在单元格或标题中的内容");
  }
  let tBlock: TableBlock;
  try {
    tBlock = readTableRows(source, id, warnings, gridMode, exact);
    if (tBlock.grid && layoutRef !== undefined) tBlock.grid.layoutRef = layoutRef;
  } catch (error) {
    if (!(error instanceof TableGridError)) throw error;
    const line = error.row === undefined ? el.startLine : source[error.row].tr.startLine;
    throw new TableXmlError(line, error.message);
  }

  const colWidthsRaw = el.attrs.get("data-col-widths");
  const colWidths = colWidthsRaw
    ? colWidthsRaw
        .split(",")
        .map((v) => Number(v.trim()))
        .filter((n) => Number.isFinite(n) && n > 0)
    : undefined;

  const colAlignsRaw = el.attrs.get("data-col-aligns");
  const colAligns = colAlignsRaw
    ? colAlignsRaw
        .split(",")
        .map((v) => v.trim().toLowerCase())
        .filter(
          (a): a is "left" | "center" | "right" =>
            a === "left" || a === "center" || a === "right"
        )
    : undefined;

  if (caption !== undefined && caption !== "") tBlock.caption = caption;
  if (colWidths && colWidths.length > 0) tBlock.colWidths = colWidths;
  if (colAligns && colAligns.length > 0) tBlock.colAligns = colAligns;
  return tBlock;
}
