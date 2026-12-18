import { assertNever } from "../../lib/assertNever";
import type { SourceFormatOrigin, SourceFormatProperty, SourcePropertyKey } from "../../types/sourceFormat";
import type { StyleProfile } from "../../types/style";
import type { TypographyRole } from "./styleStudioHelpers";

const fields = {
  fontZh: ["字体", "东亚字体"],
  fontEn: ["字体", "西文字体"],
  sizePt: ["字体", "字号"],
  bold: ["字体", "加粗"],
  italic: ["字体", "斜体"],
  color: ["字体", "文字颜色"],
  align: ["段落", "对齐方式"],
  firstLineIndentChars: ["段落", "首行缩进"],
  firstLineIndent: ["段落", "首行距离"],
  lineSpacingRule: ["段落", "行距模式"],
  lineSpacingValue: ["段落", "行距值"],
  spaceBeforePt: ["段落", "段前间距"],
  spaceAfterPt: ["段落", "段后间距"],
  spaceBeforeLines: ["段落", "段前行数"],
  spaceAfterLines: ["段落", "段后行数"],
  leftIndent: ["段落", "左缩进"],
  rightIndent: ["段落", "右缩进"],
  hangingIndent: ["段落", "悬挂缩进"],
  keepWithNext: ["分页与网格", "与下段同页"],
  keepLines: ["分页与网格", "段中不分页"],
  pageBreakBefore: ["分页与网格", "段前分页"],
  widowControl: ["分页与网格", "孤行控制"],
  snapToGrid: ["分页与网格", "对齐网格"],
  gridType: ["分页与网格", "文档网格"],
  gridLinePitch: ["分页与网格", "网格行距"],
  numId: ["编号", "编号 ID"],
  ilvl: ["编号", "编号层级"],
  numFormat: ["编号", "编号类型"],
  numText: ["编号", "编号格式"],
} as const satisfies Record<SourcePropertyKey, [string, string]>;

const origins: Record<SourceFormatOrigin, string> = {
  paragraph: "段落直接设置", run: "文字直接设置",
  paragraphStyle: "段落样式", characterStyle: "字符样式",
  numbering: "编号定义", docDefaults: "文档默认值",
  section: "节设置", tableStyle: "表格样式", theme: "文档主题",
};

const words: Partial<Record<SourcePropertyKey, Record<string, string>>> = {
  align: {
    left: "左对齐", right: "右对齐", center: "居中", both: "两端对齐",
    justify: "两端对齐", start: "起始端对齐", end: "末端对齐", distribute: "分散对齐",
  },
  lineSpacingRule: {
    auto: "多倍行距", multiple: "多倍行距", exact: "固定磅值", atLeast: "最小磅值",
  },
  gridType: {
    default: "无网格", none: "无网格", lines: "行网格",
    linesAndChars: "行和字符", snapToChars: "字符网格",
  },
  numFormat: {
    decimal: "阿拉伯数字", upperRoman: "大写罗马数字", lowerRoman: "小写罗马数字",
    chineseCounting: "中文数字", upperLetter: "大写字母", lowerLetter: "小写字母",
    bullet: "项目符号", none: "无",
  },
};

const units = {
  halfPoint: [2, "磅", "半磅"],
  twip: [20, "磅", "twip"],
  hundredthChar: [100, "字符", "1/100 字符"],
  hundredthLine: [100, "行", "1/100 行"],
  line240: [240, "倍", "1/240 行"],
} as const;

function translate(key: SourcePropertyKey, raw: string): string {
  if (key === "color") return raw === "auto" ? "自动" : raw.toUpperCase();
  if (key === "numId" && raw === "0") return "取消编号";
  if (key === "ilvl" && /^[0-8]$/.test(raw)) return `第 ${Number(raw) + 1} 级`;
  const options = words[key];
  return options && Object.hasOwn(options, raw) ? options[raw] : raw;
}

function sourceValue({ status, raw, unit, key }: SourceFormatProperty): string {
  if (status === "mixed") return "混合";
  if (status === "unknown" || raw === undefined) return "未知";
  if (!unit) return translate(key, raw);
  if (unit === "boolean") return raw === "true" ? "是" : raw === "false" ? "否" : "未知";
  const n = Number(raw);
  if (!raw.trim() || !Number.isFinite(n)) return "未知";
  // Preserve recurring decimals exactly, even with the native-unit view closed.
  if (unit === "line240" && n % 3 !== 0) return `${raw}/240 倍`;
  const [divisor, label] = units[unit];
  return `${n / divisor} ${label}`;
}

function rawValue({ raw, unit }: SourceFormatProperty): string | undefined {
  if (raw === undefined || !unit || unit === "boolean") return raw;
  return `${raw} (${units[unit][2]})`;
}

function templateValue(draft: StyleProfile, role: TypographyRole, key: SourcePropertyKey) {
  const spec = draft.typography[role];
  switch (key) {
    case "fontZh":
    case "fontEn":
    case "color":
    case "align":
    case "lineSpacingRule":
      return translate(key, spec[key]);
    case "gridType":
      return draft.page.docGridType === undefined ? undefined : translate(key, draft.page.docGridType);
    case "gridLinePitch":
      return draft.page.docGridLinePitchPt === undefined ? undefined : `${draft.page.docGridLinePitchPt} 磅`;
    case "sizePt":
    case "spaceBeforePt":
    case "spaceAfterPt":
      return `${spec[key]} 磅`;
    case "lineSpacingValue":
      return `${spec[key]} ${spec.lineSpacingRule === "multiple" ? "倍" : "磅"}`;
    case "firstLineIndentChars":
      return `${spec[key]} 字符`;
    case "bold":
    case "italic":
    case "keepWithNext":
      return spec[key] === undefined ? undefined : spec[key] ? "是" : "否";
    case "numText":
      if (role !== "h1" && role !== "h2" && role !== "h3" && role !== "h4") return "不适用";
      if (!draft.numbering.enabled) return "编号未启用";
      return draft.numbering[`${role}Pattern`] || "不参与编号";
    case "spaceBeforeLines":
    case "spaceAfterLines":
      return { limitation: "仅支持磅值" };
    case "firstLineIndent":
      return { limitation: "仅支持字符" };
    case "numId":
    case "ilvl":
    case "numFormat":
    case "hangingIndent":
    case "leftIndent":
    case "rightIndent":
    case "keepLines":
    case "pageBreakBefore":
    case "widowControl":
    case "snapToGrid":
      return { limitation: "不支持" };
    default:
      return assertNever(key);
  }
}

function limitation({ key, raw, status }: SourceFormatProperty): string | undefined {
  if (status !== "known") return;
  if (key === "align" && raw && !["left", "right", "center", "both", "justify"].includes(raw)) {
    return "模板不支持这种对齐方式。";
  }
  if (key === "color" && raw === "auto") return "模板只支持指定颜色。";
  if (key === "numText") return "Word 编号与模板编号使用不同的格式。";
}

export function sourceFormatRows(
  properties: SourceFormatProperty[],
  draft: StyleProfile,
  role: TypographyRole | ""
) {
  const byKey = new Map(properties.map(property => [property.key, property]));
  return (Object.keys(fields) as SourcePropertyKey[]).flatMap(key => {
    const property = byKey.get(key);
    if (!property) return [];
    const [group, label] = fields[key];
    const source = sourceValue(property);
    const setting = role && templateValue(draft, role, key);
    const template = typeof setting === "object" ? setting.limitation : setting ?? "未设置";
    const note = limitation(property);
    const origin = [
      property.origin && origins[property.origin],
      property.styleId, property.themeRef && `主题 ${property.themeRef}`,
    ].filter(Boolean).join(" ");
    const different = Boolean(role && typeof setting === "string" && source !== setting &&
      !note && property.status === "known" && source !== "未知");
    return [{
      group, label, property, origin, source, raw: rawValue(property),
      template: role ? template : "—", different, note,
    }];
  });
}
