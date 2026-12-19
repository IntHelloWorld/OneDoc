import type { CSSProperties, ReactNode } from "react";
import { parseLegacyCellRuns } from "../../lib/markdown/inlineRuns";
import { buildFontFamily, specToCss } from "../../lib/style";
import { resolveTableGrid, splitCellParagraphs } from "../../lib/tableGrid";
import type { DocBlock, TableGridCell, TextRun } from "../../types/document";
import type { StyleProfile } from "../../types/style";
import { renderHighlightedText, renderRuns } from "./InlineRenderers";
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

export function TableContent({ block, style, highlight, renderInput }: TableContentProps) {
  const layout = resolveTableGrid(block);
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
  const weights = block.colWidths?.length
    ? Array.from({ length: colCount }, (_, ci) => {
        const raw = block.colWidths?.[ci] ?? 1;
        return Number.isFinite(raw) && raw > 0 ? raw : 1;
      })
    : [];
  const weightSum = weights.reduce((a, b) => a + b, 0);
  const vertical = mode === "grid" ? `0.75pt solid ${borderColor}` : "none";
  const outer = `${mode === "three_line" ? 1.5 : 0.75}pt solid ${borderColor}`;
  const tableStyle: CSSProperties = {
    width: "100%",
    minWidth: renderInput ? colCount * 84 : undefined,
    borderCollapse: "collapse",
    tableLayout: layout || weightSum > 0 ? "fixed" : undefined,
    marginTop: "6pt",
    marginBottom: "10pt",
    borderTop: outer,
    borderBottom: outer,
    borderLeft: layout ? "none" : vertical,
    borderRight: layout ? "none" : vertical,
  };
  const headerBg = mode === "three_line" || !style.table.headerBg
    ? "transparent" : style.table.headerBg;
  const headerColor = headerBg === "transparent"
    ? style.typography.tableHeader.color
    : style.table.headerTextColor || "#FFFFFF";

  function renderRow(values: string[], bodyIndex?: number) {
    const header = bodyIndex === undefined;
    const index = header ? 0 : bodyIndex + Number(block.headers.length > 0);
    const spec = layout?.rows[index];
    const rich = header ? block.headerRuns : block.rowRuns?.[bodyIndex];
    const Cell = header ? "th" : "td";
    const typography = header ? style.typography.tableHeader : style.typography.tableCell;
    const backgroundColor = header ? headerBg
      : mode === "zebra" && bodyIndex % 2 === 1 && style.table.zebraBg
        ? style.table.zebraBg : "transparent";
    const borderBottom = header ? `0.75pt solid ${borderColor}`
      : mode === "three_line" ? "none" : `0.5pt solid ${borderColor}`;
    const rowStyle = { backgroundColor, borderBottom };
    return (
      <tr key={index} style={layout ? undefined : rowStyle}>
        {gap(spec?.before)}
        {values.map((text, col) => {
          const origin = layout?.cells[index][col];
          if (layout && !origin) return null;
          const runs = rich?.[col]?.length ? rich[col]
            : origin ? [{ text }] : parseLegacyCellRuns(text);
          const cellStyle: CSSProperties = {
            ...(layout && { ...rowStyle, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }),
            fontFamily: buildFontFamily(typography),
            fontSize: `${typography.sizePt}pt`,
            fontWeight: header ? (typography.bold ? 700 : 400) : undefined,
            color: header ? headerColor : typography.color,
            textAlign: block.colAligns?.[col] ?? typography.align as CSSProperties["textAlign"],
            padding: `${padV}pt ${padH}pt`,
            borderLeft: vertical,
            borderRight: vertical,
          };
          return (
            <Cell
              key={col}
              style={cellStyle}
              colSpan={origin?.colSpan}
              rowSpan={origin?.rowSpan}
            >
              {origin && renderInput
                ? renderInput(origin, runs)
                : origin?.paragraphs
                  ? splitCellParagraphs(runs).map((paragraph, i) => (
                      <p key={i} style={{ margin: 0 }}>
                        {paragraph.length ? renderRuns(paragraph, highlight) : <br />}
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
  return (
    <div className="my-2">
      {block.caption && (
        <div style={specToCss(style.typography.caption, false)}>
          {renderHighlightedText(block.caption, highlight)}
        </div>
      )}
      <table style={tableStyle}>
        {weightSum > 0 && (
          <colgroup>
            {weights.map((weight, col) => (
              <col key={col} style={{ width: `${((weight / weightSum) * 100).toFixed(2)}%` }} />
            ))}
          </colgroup>
        )}
        {header && !crossesHeader && <thead>{header}</thead>}
        <tbody>
          {crossesHeader && header}
          {block.rows.map(renderRow)}
        </tbody>
      </table>
    </div>
  );
}
