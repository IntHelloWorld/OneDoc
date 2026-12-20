import { parseJsonPointer } from "./pointer";

const SECTION_LABELS: Record<string, string> = {
  page: "页面设置",
  headerFooter: "页眉页脚",
  colors: "配色方案",
  typography: "排版样式",
  numbering: "标题编号",
  table: "表格样式",
};

const ROLE_LABELS: Record<string, string> = {
  title: "主标题",
  subtitle: "副标题",
  h1: "一级标题",
  h2: "二级标题",
  h3: "三级标题",
  h4: "四级标题",
  body: "正文",
  quote: "引用框",
  caption: "图表题注",
  tableHeader: "表头",
  tableCell: "表格单元格",
};

const FIELD_LABELS: Record<string, string> = {
  headingLayouts: "标题版式",
  tableLayouts: "表格版式",
  paragraphLayouts: "段落版式",
  picturePlacement: "图片版式",
  size: "纸张规格",
  widthMm: "纸张宽度 (mm)",
  heightMm: "纸张高度 (mm)",
  marginTopMm: "上边距 (mm)",
  marginBottomMm: "下边距 (mm)",
  marginLeftMm: "左边距 (mm)",
  marginRightMm: "右边距 (mm)",
  docGridType: "文档网格类型",
  docGridLinePitchPt: "文档网格行跨度 (pt)",
  docGridCharSpacePt: "文档网格字符跨度 (pt)",
  headerDistanceMm: "页眉距边界 (mm)",
  footerDistanceMm: "页脚距边界 (mm)",
  gutterMm: "装订线宽度 (mm)",
  showHeader: "显示页眉",
  headerText: "页眉文字",
  headerBorderBottom: "页眉底线",
  showFooter: "显示页脚",
  footerText: "页脚文字",
  showPageNumber: "显示页码",
  pageNumberFormat: "页码格式",
  pageNumberAlign: "页码对齐",
  differentFirstPage: "首页不同",
  differentOddEven: "奇偶页不同",
  evenHeaderText: "偶数页页眉",
  firstPageHeaderText: "首页页眉",
  firstPageFooterText: "首页页脚",
  evenFooterAlign: "偶数页页脚对齐",
  evenPageNumberAlign: "偶数页页码对齐",
  pageNumberSizePt: "页码字号 (pt)",
  pageNumberFont: "页码字体",
  fontZh: "中文字体",
  fontEn: "英文字体",
  sizePt: "字号 (pt)",
  bold: "加粗",
  italic: "斜体",
  color: "文字颜色",
  align: "对齐方式",
  lineSpacingRule: "行距模式",
  lineSpacingValue: "行距值",
  spaceBeforePt: "段前间距 (pt)",
  spaceAfterPt: "段后间距 (pt)",
  firstLineIndentChars: "首行缩进 (字符)",
  keepWithNext: "与下段同页",
  borderBottom: "下边框",
  backgroundColor: "背景色",
  enabled: "启用状态",
  h1Pattern: "一级编号格式",
  h2Pattern: "二级编号格式",
  h3Pattern: "三级编号格式",
  h4Pattern: "四级编号格式",
  schemeId: "编号方案",
  suffix: "编号间隔",
  unnumberedTitles: "免编号标题名单",
  exportMode: "导出编号模式",
  style: "风格",
  borderColor: "边框颜色",
  headerBg: "表头背景色",
  headerTextColor: "表头文字色",
  zebraBg: "斑马纹底色",
  repeatHeader: "跨页重复表头",
  cellPaddingPt: "单元格内边距 (pt)",
  primary: "主色",
  accent: "强调色",
  text: "正文色",
  muted: "辅助文字色",
  border: "边框色",
  tableHeaderBg: "表头底色",
  tableZebraBg: "隔行底色",
  calloutBg: "提示框底色",
};

/** Generate a concise human-readable Chinese label for a StyleProfile JSON Pointer. */
export function getStylePointerLabel(pointer: string): string {
  const tokens = parseJsonPointer(pointer);
  if (!tokens || tokens.length === 0) return pointer;

  if (tokens[0] === "typography" && tokens.length >= 3) {
    const roleLabel = ROLE_LABELS[tokens[1]] ?? tokens[1];
    const fieldLabel = FIELD_LABELS[tokens[2]] ?? tokens.slice(2).join(".");
    return `${roleLabel} · ${fieldLabel}`;
  }
  if (tokens.length >= 2) {
    const secLabel = SECTION_LABELS[tokens[0]] ?? tokens[0];
    const fieldLabel = FIELD_LABELS[tokens[1]] ?? tokens.slice(1).join(".");
    return `${secLabel} · ${fieldLabel}`;
  }
  return FIELD_LABELS[tokens[0]] ?? pointer;
}
