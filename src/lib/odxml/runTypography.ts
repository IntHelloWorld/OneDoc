import type { DocBlock, RunTypography, TextRun } from "../../types/document";
import type { FileKind } from "../../types/workspace";

// Declaration order is the canonical order inside an ODXML span, after color.
const attributeNames = {
  ascii: "font-ascii",
  hAnsi: "font-h-ansi",
  eastAsia: "font-east-asia",
  hint: "hint",
  sizeHalfPt: "size-half-pt",
  spacingTwips: "spacing-twips",
  snapToGrid: "snap-to-grid",
  highlight: "highlight",
  boldCs: "bold-cs",
  italicCs: "italic-cs",
} as const satisfies Record<keyof RunTypography, string>;

const fields = Object.keys(attributeNames) as (keyof RunTypography)[];
export const typographyAttributes = new Map<string, keyof RunTypography>(
  fields.map(field => [attributeNames[field], field])
);

export function hasRunTypography(runs: readonly TextRun[]): boolean {
  return runs.some(run => run.typography !== undefined || run.bold === false || run.italic === false);
}

/** Keep unsupported proposals and reusable snippets out of text-file history. */
export function runTypographyIssue(
  kind: FileKind | "welcome", blocks: readonly DocBlock[]
): string | undefined {
  if (kind === "od") return;
  const contains = blocks.some(block => {
    if (block.type === "heading" || block.type === "paragraph") {
      return block.runs && hasRunTypography(block.runs);
    }
    if (block.type === "list") return block.items.some(hasRunTypography);
    if (block.type === "table") {
      return block.headerRuns?.some(hasRunTypography) || block.rowRuns?.some(row => row.some(hasRunTypography));
    }
    return false;
  });
  if (contains) return "当前文件无法保留局部字体与间距，请在 .od 文档中使用。";
}

export function sameTypography(a?: RunTypography, b?: RunTypography): boolean {
  return a === b || (a !== undefined && b !== undefined && fields.every(key => a[key] === b[key]));
}

function validFontName(value: unknown): boolean {
  return typeof value === "string" && value.length > 0 && value.length <= 126 &&
    !/^\p{White_Space}|\p{White_Space}$|[\p{Cc}\p{Cs}\uFFFE\uFFFF"'<>\\,;{}]/u.test(value) &&
    Array.from(value).length <= 63;
}

/** Validate the entire DTO, including values received outside the XML parser. */
export function runTypographyError(value: unknown): string | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value) || !Object.keys(value).length) {
    return "文字排版设置必须是非空对象";
  }
  for (const [field, item] of Object.entries(value)) {
    switch (field) {
      case "ascii":
      case "hAnsi":
      case "eastAsia":
        if (!validFontName(item)) {
          return "字体名应为 1–63 个字符，首尾不能有空白，不能包含引号、尖括号、反斜杠、逗号、分号、花括号或控制字符";
        }
        break;
      case "hint":
        if (item !== "eastAsia" && item !== "default") return "字体提示须为 eastAsia 或 default";
        break;
      case "sizeHalfPt":
        if (!Number.isInteger(item) || item < 2 || item > 400) return "字号须为 1–200 磅，步长 0.5 磅";
        break;
      case "spacingTwips":
        if (!Number.isInteger(item) || item < -31680 || item > 31680) {
          return "字间距须为 -1584 至 1584 磅，步长 0.05 磅";
        }
        break;
      case "snapToGrid":
        if (typeof item !== "boolean") return "对齐文档网格须为 true 或 false";
        break;
      case "highlight":
        if (item !== "none") return "高亮仅支持显式取消 highlight=none";
        break;
      case "boldCs":
      case "italicCs":
        if (item !== "on" && item !== "off" && item !== "inherit") return "复杂文字强调仅支持 on、off 或 inherit";
        break;
      default:
        return "不支持的文字排版属性 " + field;
    }
  }
}

/** Preserve invalid lexical forms as strings so strict validation rejects them. */
export function parseTypographyAttribute(
  field: keyof RunTypography, raw: string
): { error: string } | { value: RunTypography } {
  let item: string | number | boolean = raw;
  if (field === "sizeHalfPt" && /^[0-9]+$/.test(raw)) item = Number(raw);
  if (field === "spacingTwips" && /^-?[0-9]+$/.test(raw)) item = Number(raw);
  if (field === "snapToGrid" && (raw === "true" || raw === "false")) item = raw === "true";
  const value = { [field]: item };
  const error = runTypographyError(value);
  return error ? { error } : { value };
}

export function serializeTypographyAttributes(typography: RunTypography): [string, string][] {
  const attributes: [string, string][] = [];
  for (const field of fields) {
    const value = typography[field];
    if (value !== undefined) attributes.push([attributeNames[field], String(value)]);
  }
  return attributes;
}
