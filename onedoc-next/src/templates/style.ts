import { templateSchema, type Font, type Group, type Template } from "../model";

export const roleNames: Record<Group, string> = {
  title: "文档标题", heading1: "一级标题", heading2: "二级标题", heading3: "三级标题",
  body: "正文", table: "表格", figureCaption: "图题", tableCaption: "表题",
};
export const roles = Object.keys(roleNames) as Group[];
export const sections = { ...roleNames, numbering: "自动编号", page: "页面设置" };
export type Section = keyof typeof sections;
export const alignment = { left: "左对齐", center: "居中", right: "右对齐", justify: "两端对齐" };
export const outlines = { none: "无编号", decimal: "多级数字", chinese: "中文序号" };
export const borders = { grid: "全框线", horizontal: "横线", none: "无边框" };
export const paperSizes = { a4: "A4", letter: "Letter" };
export const states = { pending: "待确认", confirmed: "已确认", unused: "未使用" };

export function progress(review: Template["review"]) {
  const applicable = roles.filter(k => review[k] !== "unused");
  const confirmed = applicable.filter(k => review[k] === "confirmed").length;
  return { confirmed, total: applicable.length, pending: applicable.length - confirmed };
}

function display(n: number) {
  return Number.isFinite(n) ? String(n) : "—";
}

function fontText(font: Font) {
  return [font.cjk, font.latin, display(font.sizePt) + " 磅",
    ...(font.bold ? ["加粗"] : []), alignment[font.align]].join(" · ");
}

export function describeSection(t: Template, section: Section) {
  const { groups, numbering, page } = t;
  switch (section) {
    case "numbering":
      return [outlines[numbering.headings], numbering.figures ? "图 1" : "图题无编号",
        numbering.tables ? "表 1" : "表题无编号"].join(" · ");
    case "page":
      return paperSizes[page.paper] + " · 上右下左 " +
        [page.topMm, page.rightMm, page.bottomMm, page.leftMm].map(display).join(" / ") + " 毫米";
    case "table": {
      const { header, cell, border } = groups.table;
      return "表头 " + fontText(header) + "\n内容 " + fontText(cell) + " · " + borders[border];
    }
    case "body":
      return fontText(groups.body.font) + "\n" + display(groups.body.lineSpacing)
        + " 倍行距 · 首行 " + display(groups.body.firstLineChars) + " 字符 · 段前后 "
        + display(groups.body.beforePt) + " / " + display(groups.body.afterPt) + " 磅";
    case "heading1":
    case "heading2":
    case "heading3": {
      const item = groups[section];
      return fontText(item.font) + "\n缩进 " + display(item.indentPt) + " 磅 · 段前后 "
        + display(item.beforePt) + " / " + display(item.afterPt) + " 磅";
    }
    case "title":
    case "figureCaption":
    case "tableCaption": return fontText(groups[section]);
  }
}

const problems: Record<string, string> = {
  cjk: "请填写中文字体名称，首尾不留空格，最多 80 个字符。",
  latin: "请填写西文字体名称，首尾不留空格，最多 80 个字符。",
  sizePt: "字号应为 5 至 72 磅，按 0.5 磅递增。",
  indentPt: "标题缩进应为 0 至 72 磅的整数。",
  beforePt: "段前间距应为 0 至 144 磅的整数。",
  afterPt: "段后间距应为 0 至 144 磅的整数。",
  firstLineChars: "首行缩进应为 0 至 8 个字符。",
  lineSpacing: "行距应在 1 至 3 倍之间。",
};

export function templateErrors(template: Template) {
  const errors = new Map<Section, string>();
  const parsed = templateSchema.safeParse(template);
  if (parsed.success) return errors;
  for (const issue of parsed.error.issues) {
    const [section, field] = issue.path;
    if (section === "page") {
      errors.set("page", field ? "页边距应为 0 至 100 毫米的整数。" : "页面宽高都要留出至少 50 毫米的正文区域。");
    } else if (section === "groups" && typeof field === "string" && Object.hasOwn(roleNames, field)) {
      const key = String(issue.path.at(-1));
      if (!errors.has(field as Group)) errors.set(field as Group, problems[key] ?? "格式设置无效。");
    } else {
      throw new Error("模板的固定字段无效。");
    }
  }
  return errors;
}

export function validateName(name: string, choices: Template[], targetId?: string) {
  if (!name || name.trim() !== name || Array.from(name).length > 80 || /[\p{Cc}\p{Cs}\uFFFE\uFFFF]/u.test(name)) {
    return "名称应为 1 至 80 个字符，首尾不留空格。";
  }
  if (choices.some(entry => entry.id !== targetId && entry.name.toLowerCase() === name.toLowerCase())) {
    return "已有同名模板，请换一个名称。";
  }
  return "";
}
