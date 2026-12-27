import type { CSSProperties, ReactNode } from "react";
import { parseLegacyCellRuns } from "../../lib/markdown/inlineRuns";
import { buildFontFamily, specToCss } from "../../lib/style";
import { paragraphSpacingCss } from "../../lib/style/cssMapper";
import { automaticCellTextColor, resolveTableLayout, resolveTableStyles } from "../../lib/style/tableLayouts";
import { resolveTableGrid, splitCellParagraphs } from "../../lib/tableGrid";
import type { DocBlock, TableGridCell, TextRun } from "../../types/document";
import type { TableBorder, TableBorders, TableCellStyle } from "../../types/layouts";
import type { StyleProfile } from "../../types/style";
import { renderHighlightedText, renderRuns } from "./InlineRenderers";
import { RowValues, useRepeatRule } from "./WritingFields";
import type { HighlightConfig } from "./previewHelpers";

interface TableContentProps {
  block: Extract<DocBlock, { type: "table" }>;
  style: StyleProfile;
  highlight?: HighlightConfig;
  renderInput?: (cell: TableGridCell, runs: TextRun[]) => ReactNode;
}

function gap(count: number | undefined) {
  if (!count) return null;
  return (
    <td
      aria-hidden="true"
      colSpan={count}
      style={{ visibility: "hidden", padding: 0, border: "none" }}
    />
  );
}

function borderCss(border?: TableBorder) {
  if (!border?.size) return "none";
  const color = border.color === undefined || border.color === "auto" ? "currentColor" : border.color;
  return `${border.size / 8}pt solid ${color}`;
}

function fillCss(fill?: string) {
  return fill === undefined || fill === "none" ? "transparent" : fill;
}

function cellBox(
  origin: TableGridCell, cell: TableCellStyle, borders: TableBorders | undefined,
  height: number, width: number, bottomEdge?: TableBorder
): CSSProperties {
  const { row, col, rowSpan = 1, colSpan = 1 } = origin;
  const { top = 0, right = 0, bottom = 0, left = 0 } = cell.margins ?? {};
  const autospace = [cell.autoSpaceDE && "ideograph-alpha", cell.autoSpaceDN && "ideograph-numeric"]
    .filter(Boolean).join(" ");
  return {
    backgroundColor: fillCss(cell.fill),
    padding: `${top / 20}pt ${right / 20}pt ${bottom / 20}pt ${left / 20}pt`,
    verticalAlign: cell.verticalAlign === "center" ? "middle" : cell.verticalAlign ?? "top",
    overflowWrap: cell.wordWrap === false ? "normal" : "anywhere",
    hangingPunctuation: cell.overflowPunct === undefined ? undefined : cell.overflowPunct ? "allow-end" : "none",
    textAutospace: cell.autoSpaceDE === undefined && cell.autoSpaceDN === undefined
      ? undefined : autospace || "no-autospace",
    borderTop: borderCss(cell.borders?.top ?? (row === 0 ? borders?.top : borders?.insideH)),
    borderRight: borderCss(cell.borders?.right ?? (col + colSpan === width ? borders?.right : borders?.insideV)),
    borderBottom: borderCss(bottomEdge ?? (row + rowSpan === height ? borders?.bottom : borders?.insideH)),
    borderLeft: borderCss(cell.borders?.left ?? (col === 0 ? borders?.left : borders?.insideV)),
  };
}

export function TableContent({ block, style, highlight, renderInput }: TableContentProps) {
  const rule = useRepeatRule(block.id);
  const layout = resolveTableGrid(block);
  const named = resolveTableLayout(block, style.tableLayouts);
  const styles = named && layout && resolveTableStyles(named, layout.rows.length, layout.cells[0].length);
  const mode = style.table.style;
  const borderColor = style.table.borderColor || "#CBD5E1";
  const padV = Math.max(3, style.table.cellPaddingPt);
  const padH = Math.max(6, style.table.cellPaddingPt * 1.4);
  const colCount = layout ? layout.cells[0].length : Math.max(
    block.headers.length,
    ...block.rows.map((r) => r.length),
    block.colWidths?.length ?? 0,
    1
  );
  const weights = !named?.columnTwips && block.colWidths?.length
    ? Array.from({ length: colCount }, (_, ci) => {
        const raw = block.colWidths?.[ci] ?? 1;
        return Number.isFinite(raw) && raw > 0 ? raw : 1;
      })
    : [];
  const weightSum = weights.reduce((a, b) => a + b, 0);
  const widths = named?.columnTwips?.map(width => `${width / 20}pt`) ??
    weights.map(weight => `${((weight / weightSum) * 100).toFixed(2)}%`);
  const twips = named?.widthTwips ?? named?.columnTwips?.reduce((sum, value) => sum + value, 0);
  const vertical = mode === "grid" ? `0.75pt solid ${borderColor}` : "none";
  const outer = `${mode === "three_line" ? 1.5 : 0.75}pt solid ${borderColor}`;
  const tableStyle: CSSProperties = {
    width: twips === undefined ? "100%" : twips === 0 ? "auto" : `${twips / 20}pt`,
    minWidth: renderInput ? colCount * 84 : undefined,
    borderCollapse: "collapse",
    tableLayout: named?.fixed === false ? "auto" : layout || weightSum > 0 ? "fixed" : undefined,
    marginInline: named && !named.inheritAlignment ? "auto" : undefined,
    marginTop: "6pt",
    marginBottom: named?.compactAfter ? "0.05pt" : "10pt",
    borderTop: named ? "none" : outer,
    borderBottom: named ? "none" : outer,
    borderLeft: layout ? "none" : vertical,
    borderRight: layout ? "none" : vertical,
  };
  const headerBg = mode === "three_line" || !style.table.headerBg
    ? "transparent" : style.table.headerBg;
  const headerColor = headerBg === "transparent"
    ? style.typography.tableHeader.color
    : style.table.headerTextColor || "#FFFFFF";

  function renderRow(values: string[], bodyIndex?: number, instance?: string) {
    const header = bodyIndex === undefined;
    const index = header ? 0 : bodyIndex + Number(block.headers.length > 0);
    const spec = layout?.rows[index];
    const rich = header ? block.headerRuns : block.rowRuns?.[bodyIndex];
    const Cell = header ? "th" : "td";
    const typography = header ? style.typography.tableHeader : style.typography.tableCell;
    const { lineHeight, marginTop, marginBottom } = specToCss(typography, false);
    const paragraphCss = named ? { lineHeight, marginTop, marginBottom } : { margin: 0 };
    const backgroundColor = header ? headerBg
      : mode === "zebra" && bodyIndex % 2 === 1 && style.table.zebraBg
        ? style.table.zebraBg : "transparent";
    const borderBottom = header ? `0.75pt solid ${borderColor}`
      : mode === "three_line" ? "none" : `0.5pt solid ${borderColor}`;
    const rowStyle = { backgroundColor, borderBottom };
    const row = styles?.row(index);
    // Browsers treat a row's height as its minimum, even for a Word exact rule.
    const rowBox: CSSProperties | undefined = row ? {
      height: row.heightTwips !== undefined && row.heightRule !== "auto"
        ? `${row.heightTwips / 20}pt` : undefined,
      breakInside: row.cantSplit ? "avoid" : undefined,
    } : undefined;
    return (
      <tr key={index} data-repeat-instance={instance} style={layout ? rowBox : rowStyle}>
        {gap(spec?.before)}
        {values.map((text, col) => {
          const origin = layout?.cells[index][col];
          if (layout && !origin) return null;
          const runs = rich?.[col]?.length ? rich[col]
            : origin ? [{ text }] : parseLegacyCellRuns(text);
          const cell = styles?.cell(index, col);
          // An HTML rowspan has only one box. Its lower edge belongs to the last continuation.
          const bottom = origin?.rowSpan
            ? styles?.cell(index + origin.rowSpan - 1, col).borders?.bottom : cell?.borders?.bottom;
          const cellStyle: CSSProperties = {
            ...(named?.preferredCellTwips && { width: `${named.preferredCellTwips[col] / 20}pt` }),
            ...(layout && { whiteSpace: "pre-wrap", overflowWrap: "anywhere" }),
            fontFamily: buildFontFamily(typography),
            fontSize: `${typography.sizePt}pt`,
            fontWeight: header || named ? (typography.bold ? 700 : 400) : undefined,
            fontStyle: named && typography.italic ? "italic" : undefined,
            color: named?.autoTextColor && cell ? automaticCellTextColor(cell)
              : header && !named ? headerColor : typography.color,
            textAlign: (cell?.align ?? block.colAligns?.[col] ??
              (named?.inheritCellAlignment ? "start" : typography.align)) as CSSProperties["textAlign"],
            ...(origin && cell && layout
              ? cellBox(origin, cell, named?.borders, layout.rows.length, colCount, bottom)
              : {
                  ...(layout && rowStyle),
                  padding: `${padV}pt ${padH}pt`,
                  borderLeft: vertical,
                  borderRight: vertical,
                }),
          };
          const paragraphs = origin?.paragraphs ? splitCellParagraphs(runs) : cell ? [runs] : undefined;
          return (
            <Cell
              key={col}
              style={cellStyle}
              colSpan={origin?.colSpan}
              rowSpan={origin?.rowSpan}
            >
              {origin && renderInput
                ? renderInput(origin, runs)
                : paragraphs
                  ? paragraphs.map((paragraph, i) => (
                      <p key={i} style={{
                        ...paragraphCss, ...(cell && paragraphSpacingCss(cell)),
                        backgroundColor: cell && fillCss(cell.paragraphFill),
                      }}>
                        {paragraph.some(run => run.text) ? renderRuns(paragraph, highlight) : <br />}
                      </p>
                    ))
                  : renderRuns(runs, highlight)}
            </Cell>
          );
        })}
        {gap(spec?.after)}
      </tr>
    );
  }

  // HTML clips row spans at row-group boundaries. Keep crossing headers
  // in the body's row group, with their semantic th elements intact.
  const header = block.headers.length ? renderRow(block.headers) : undefined;
  const crossesHeader = layout?.cells[0].some((cell) => cell?.rowSpan);
  const body = block.rows.map((row,index) => renderRow(row,index));
  if (block.grid?.repeatRows) {
    if (!rule || renderInput) throw Error("Unverified repeated table rows");
    const offset = Number(!!header);
    const row = rule.patternRow - offset;
    const copies = block.grid.repeatRows.map(instance =>
      <RowValues key={instance.id} row={instance} ids={rule.occurrenceIds}>
        {renderRow(block.rows[row],row,instance.id)}
      </RowValues>);
    body.splice(rule.beforeRow - offset,0,...copies);
  }
  return (
    <div className={named?.compactAfter ? "mt-2" : "my-2"}>
      {block.grid?.layoutRef && !named && !renderInput && (
        <div role="alert" className="no-print text-xs text-amber-800">
          表格版式 “{block.grid.layoutRef}” 不存在或与列数不符，请双击表格重新选择。
        </div>
      )}
      {block.caption && (
        <div style={specToCss(style.typography.caption, false)}>
          {renderHighlightedText(block.caption, highlight)}
        </div>
      )}
      <table style={tableStyle}>
        {widths.length > 0 && (
          <colgroup>
            {widths.map((width, col) => <col key={col} style={{ width }} />)}
          </colgroup>
        )}
        {header && !crossesHeader && (
          <thead style={named && !named.repeatHeader ? { display: "table-row-group" } : undefined}>
            {header}
          </thead>
        )}
        <tbody>
          {crossesHeader && header}
          {body}
        </tbody>
      </table>
    </div>
  );
}
