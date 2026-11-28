export interface PageSetup {
  size: "A4" | "B5" | "Letter" | string;
  widthMm: number;
  heightMm: number;
  marginTopMm: number;
  marginBottomMm: number;
  marginLeftMm: number;
  marginRightMm: number;
}

export interface HeaderFooterConfig {
  showHeader: boolean;
  headerText: string;
  headerBorderBottom: boolean;
  showFooter: boolean;
  footerText: string;
  showPageNumber: boolean;
  pageNumberFormat: "plain" | "dash" | "of_total" | string;
  pageNumberAlign: "left" | "center" | "right" | string;
  differentFirstPage?: boolean;
  differentOddEven?: boolean;
  evenHeaderText?: string;
  firstPageHeaderText?: string;
  firstPageFooterText?: string;
}

export interface ColorPalette {
  primary: string;
  accent: string;
  text: string;
  muted: string;
  border: string;
  tableHeaderBg: string;
  tableZebraBg: string;
  calloutBg: string;
}

export interface TextStyleSpec {
  fontZh: string;
  fontEn: string;
  sizePt: number;
  bold: boolean;
  italic: boolean;
  color: string;
  align: "left" | "center" | "right" | "justify" | string;
  lineSpacingRule: "multiple" | "exact" | string;
  lineSpacingValue: number;
  spaceBeforePt: number;
  spaceAfterPt: number;
  firstLineIndentChars: number;
  keepWithNext?: boolean;
  borderBottom?: boolean;
  backgroundColor?: string;
}

export interface TypographySet {
  title: TextStyleSpec;
  subtitle: TextStyleSpec;
  h1: TextStyleSpec;
  h2: TextStyleSpec;
  h3: TextStyleSpec;
  h4: TextStyleSpec;
  body: TextStyleSpec;
  quote: TextStyleSpec;
  caption: TextStyleSpec;
  tableHeader: TextStyleSpec;
  tableCell: TextStyleSpec;
}

export interface HeadingNumbering {
  /**
   * 编号规范管理开关（供 AI 写作参考、Lint 合规定检与确定性一键重排使用）。
   * 编译与预览渲染阶段永不自动注入编号前缀，标题始终直接输出 `numPrefix + text`。
   * 为 `false` 时，Lint 编号合规检查与 `renumberDocumentHeadings` 默认均为 no-op（保留交叉引用检查）。
   */
  enabled: boolean;
  /** 一级标题编号模板（留空表示该级不受管，不校验且重排时保留原有前缀） */
  h1Pattern: string;
  /** 二级标题编号模板（留空表示该级不受管） */
  h2Pattern: string;
  /** 三级标题编号模板（留空表示该级不受管） */
  h3Pattern: string;
  /** 四级标题编号模板（留空表示该级不受管） */
  h4Pattern: string;
}

export interface TableStyleSpec {
  style: "three_line" | "zebra" | "grid" | string;
  borderColor: string;
  headerBg: string;
  headerTextColor: string;
  zebraBg: string;
  repeatHeader: boolean;
  cellPaddingPt: number;
}

export interface StyleProfile {
  schemaVersion?: number;
  id: string;
  name: string;
  description: string;
  category: "report" | "gov" | "academic" | "bid" | "custom" | string;
  page: PageSetup;
  headerFooter: HeaderFooterConfig;
  colors: ColorPalette;
  typography: TypographySet;
  numbering: HeadingNumbering;
  table: TableStyleSpec;
}

export interface OdStyleFile {
  format: "onedoc-style";
  schemaVersion: number;
  profile: StyleProfile;
}

/** Flat RFC 6901 JSON Pointer map, e.g. { "/headerFooter/headerText": "XX标书" } */
export type DocStyleOverrides = Record<string, unknown>;

export interface StyleOverrideConflict {
  pointer: string;
  label: string;
  oldTemplateValue: unknown;
  newTemplateValue: unknown;
  overrideValue: unknown;
}

export type InferredRole =
  | "title"
  | "subtitle"
  | "h1"
  | "h2"
  | "h3"
  | "h4"
  | "body"
  | "quote"
  | "caption"
  | "ignore";

export interface InferredRoleCluster {
  clusterId: string;
  suggestedRole: InferredRole | string;
  confidence: number;
  paragraphCount: number;
  sampleTexts: string[];
  spec: TextStyleSpec;
  detectedNumberingPattern?: string | null;
}

export interface DocxStyleAnalysis {
  profile: StyleProfile;
  summary: string[];
  clusters: InferredRoleCluster[];
  warnings: string[];
}

export interface ExtractedStyleResult {
  profile: StyleProfile;
  summary: string[];
}
