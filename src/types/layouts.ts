import type { RunTypography } from "./document";

/** Independent overrides shared by ordinary paragraphs and table cells. */
export interface ParagraphSpacing {
  beforeTwips?: number;
  afterTwips?: number;
  /** Use 240ths of a line for auto and twips for exact or minimum leading. */
  line?: { rule: "auto" | "atLeast" | "exact"; value: number };
}

/** Omitted fields inherit. Chars use hundredths of a character, twips use 1/20 pt. */
export interface ParagraphLayout extends ParagraphSpacing {
  id: string;
  name: string;
  /** Hundredths of a line override twips for the corresponding side. */
  beforeLines?: number;
  afterLines?: number;
  bottomBorder?: { style: "single"; sizeEighthPt: number; spacePt: number; color: string };
  leftTwips?: number;
  rightTwips?: number;
  leftChars?: number;
  rightChars?: number;
  firstLineTwips?: number;
  firstLineChars?: number;
  hangingTwips?: number;
  hangingChars?: number;
  align?: "left" | "center" | "right" | "justify";
  keepNext?: boolean;
  keepLines?: boolean;
  snapToGrid?: boolean;
  widowControl?: boolean;
  adjustRightInd?: boolean;
  textAlignment?: "auto" | "baseline" | "center" | "top" | "bottom";
  wordWrap?: boolean;
  overflowPunct?: boolean;
  autoSpaceDE?: boolean;
  autoSpaceDN?: boolean;
  fill?: string;
  tabStopsTwips?: number[];
  /** Overrides only the paragraph mark and a standalone page-break run. */
  endMarkBold?: boolean;
  endMarkItalic?: boolean;
  mark?: RunTypography;
  /** Highlight reset on the standalone page-break run only. */
  breakHighlight?: "none";
}

/** Named, level-specific direct formatting. One twip is 1/20 pt. */
export interface HeadingLayout {
  id: string;
  name: string;
  level: 1 | 2 | 3 | 4;
  paragraphLayoutRef?: string;
  beforeTwips?: number;
  afterTwips?: number;
  leftTwips?: number;
  hangingTwips?: number;
}

/** Authored lengths are twips. Border sizes are eighths of a point. */
type TableEdge = "top" | "right" | "bottom" | "left";
export type TableMargins = Partial<Record<TableEdge, number>>;
export interface TableBorder {
  size: number;
  /** For size zero only. Omission keeps Word's original nil spelling. */
  suppression?: "none";
  color?: string;
}
export type TableBorders = Partial<Record<TableEdge | "insideH" | "insideV", TableBorder>>;

export interface TableCellStyle extends ParagraphSpacing {
  endMarkBold?: boolean;
  endMarkItalic?: boolean;
  mark?: RunTypography;
  margins?: TableMargins;
  borders?: Pick<TableBorders, TableEdge>;
  fill?: string;
  paragraphFill?: string;
  verticalAlign?: "top" | "center" | "bottom";
  align?: "left" | "center" | "right" | "justify";
  wordWrap?: boolean;
  autoSpaceDE?: boolean;
  autoSpaceDN?: boolean;
  overflowPunct?: boolean;
}

export interface TableRowStyle {
  placement?: "left" | "center" | "right";
  heightTwips?: number;
  heightRule?: "atLeast" | "exact" | "auto";
  cantSplit?: boolean;
  cell?: TableCellStyle;
}

/** Rule coordinates are zero-based, including the header row and skipped columns. */
export interface TableRowRule { row: number; style: TableRowStyle }
export interface TableCellRule { row: number; col: number; style: TableCellStyle }

/** The first run's character formatting only. Values and field references
 * never belong to a table layout. */
export interface TableRunRule {
  row: number;
  col: number;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  color?: string;
  typography?: RunTypography;
}

export interface TableReuse {
  columns: number;
  bodyRows: number;
  runs?: TableRunRule[];
}

export interface TableLayout {
  id: string;
  name: string;
  reuse?: TableReuse;
  widthTwips?: number;
  indentTwips?: number;
  columnTwips?: number[];
  /** A uniform row of Word cell preferences for a fixed, unmerged grid. */
  preferredCellTwips?: number[];
  autoTextColor?: boolean;
  inheritAlignment?: boolean;
  inheritCellAlignment?: boolean;
  fixed?: boolean;
  repeatHeader?: boolean;
  compactAfter?: boolean;
  margins?: TableMargins;
  borders?: TableBorders;
  rowDefaults?: TableRowStyle;
  rows?: TableRowRule[];
  cells?: TableCellRule[];
}
