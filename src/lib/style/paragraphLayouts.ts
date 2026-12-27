import type { DocBlock } from "../../types/document";
import type { ParagraphLayout } from "../../types/layouts";
import type { StyleProfile } from "../../types/style";
import type { FileKind } from "../../types/workspace";
import { runTypographyError } from "../odxml/runTypography";
import { headingLayoutIssue, isLayoutId, isLayoutName, isParagraphLine, MAX_LAYOUT_TWIPS } from "./headingLayouts";
import { isPlainObject } from "./pointer";
import { picturePlacementIssue } from "./picturePlacement";
import { tableLayoutIssue } from "./tableLayouts";

export const MAX_PARAGRAPH_LAYOUTS = 512;

function inRange(value: unknown, min: number): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= min && value <= MAX_LAYOUT_TWIPS;
}

function propertyIssue(key: string, value: unknown): string | null {
  switch (key) {
    case "beforeTwips":
    case "afterTwips":
    case "beforeLines":
    case "afterLines":
    case "firstLineTwips":
    case "firstLineChars":
    case "hangingTwips":
    case "hangingChars":
      return inRange(value, 0) ? null : `${key} 需为 0 至 ${MAX_LAYOUT_TWIPS} 的整数`;
    case "leftTwips":
    case "rightTwips":
    case "leftChars":
    case "rightChars":
      return inRange(value, -MAX_LAYOUT_TWIPS) ? null : `${key} 需为 -${MAX_LAYOUT_TWIPS} 至 ${MAX_LAYOUT_TWIPS} 的整数`;
    case "line":
      return isParagraphLine(value) ? null : `行距需指定模式和 1 至 ${MAX_LAYOUT_TWIPS} 的整数值`;
    case "bottomBorder":
      if (!isPlainObject(value) || Object.keys(value).length !== 4 ||
          !["style", "sizeEighthPt", "spacePt", "color"].every(key => Object.hasOwn(value, key)) ||
          value.style !== "single" || !inRange(value.sizeEighthPt, 2) || value.sizeEighthPt > 96 ||
          !inRange(value.spacePt, 0) || value.spacePt > 31 ||
          typeof value.color !== "string" || !/^#[0-9a-fA-F]{6}$/.test(value.color)) {
        return "下边框需指定单线、2–96 个八分之一磅的线宽、0–31 磅间距和 #RRGGBB 颜色";
      }
      return null;
    case "align":
      return typeof value === "string" && ["left", "center", "right", "justify"].includes(value)
        ? null : "段落对齐方式无效";
    case "textAlignment":
      return typeof value === "string" && ["auto", "baseline", "center", "top", "bottom"].includes(value)
        ? null : "文字对齐方式无效";
    case "breakHighlight":
      return value === "none" ? null : "分页符高亮仅支持显式取消 breakHighlight=none";
    case "endMarkBold":
    case "endMarkItalic":
    case "keepNext":
    case "keepLines":
    case "snapToGrid":
    case "widowControl":
    case "adjustRightInd":
    case "wordWrap":
    case "overflowPunct":
    case "autoSpaceDE":
    case "autoSpaceDN":
      return typeof value === "boolean" ? null : `${key} 须为布尔值`;
    case "fill":
      return typeof value === "string" && (value === "none" || /^#[a-f0-9]{6}$/i.test(value))
        ? null : "底纹应为 #RRGGBB 或 none";
    case "tabStopsTwips":
      if (!Array.isArray(value) || !value.length || value.length > 32) return "制表位需为 1–32 项";
      for (const [i, pos] of value.entries()) {
        if (!inRange(pos, 0) || (i > 0 && pos <= value[i - 1])) {
          return `制表位需按升序设置，不可重复，范围为 0 至 ${MAX_LAYOUT_TWIPS} 缇`;
        }
      }
      return null;
    case "mark":
      return runTypographyError(value) ?? null;
    default:
      return `不支持的属性 ${key}`;
  }
}

/** Empty collections are omitted from profiles. Only the override map accepts [] to clear the list. */
export function validateParagraphLayouts(value: unknown): string | null {
  if (value === undefined) return null;
  if (!Array.isArray(value) || !value.length || value.length > MAX_PARAGRAPH_LAYOUTS) {
    return `段落版式需为 1–${MAX_PARAGRAPH_LAYOUTS} 项`;
  }
  const ids = new Set<string>();
  for (const layout of value) {
    if (!isPlainObject(layout)) return "段落版式必须是对象";
    if (!isLayoutId(layout.id) || ids.has(layout.id)) return "段落版式标识无效或重复";
    ids.add(layout.id);
    if (!isLayoutName(layout.name)) return "版式名称需为 1–64 个字符，不能含控制字符或首尾空格";
    const settings = Object.keys(layout).filter(key => key !== "id" && key !== "name");
    if (!settings.length) return "段落版式至少需指定一项属性";
    for (const key of settings) {
      const issue = propertyIssue(key, layout[key]);
      if (issue) return `段落版式「${layout.name}」：${issue}`;
    }
    if ((layout.firstLineChars !== undefined || layout.firstLineTwips !== undefined) &&
        (layout.hangingChars !== undefined || layout.hangingTwips !== undefined)) {
      return "首行缩进与悬挂缩进不能同时设置";
    }
  }
  return null;
}

export function resolveParagraphLayout(
  layoutRef: string | undefined, layouts?: readonly ParagraphLayout[]
): ParagraphLayout | undefined {
  if (layoutRef === undefined) return undefined;
  return layouts?.find(layout => layout.id === layoutRef);
}

/** Standalone breaks and pictures may also name their host paragraph. */
export function paragraphLayoutRef(block: DocBlock): string | undefined {
  if (block.type === "paragraph" || block.type === "page_break") return block.layoutRef;
  if (block.type === "image") return block.layout?.paragraphLayoutRef;
}

export function paragraphLayoutIssue(
  blocks: readonly DocBlock[],
  layouts: readonly ParagraphLayout[] | undefined,
  remedy = "请重新选择或恢复继承"
): string | null {
  const ids = new Set(layouts?.map(layout => layout.id));
  for (const block of blocks) {
    const ref = paragraphLayoutRef(block);
    if (ref !== undefined && !ids.has(ref)) {
      const target = block.type === "image" ? "图片引用的段落版式"
        : block.type === "page_break" ? "分页符引用的段落版式" : "段落版式";
      return `${target} “${ref}” 不存在，${remedy}`;
    }
  }
  return null;
}

/** Validate bases even for heading layouts that the current document does not use. */
export function documentLayoutIssue(
  blocks: readonly DocBlock[],
  profile: Pick<StyleProfile, "headingLayouts" | "paragraphLayouts" | "tableLayouts" | "picturePlacement">,
  remedy = "请重新选择或恢复继承"
): string | null {
  for (const heading of profile.headingLayouts ?? []) {
    const ref = heading.paragraphLayoutRef;
    if (ref !== undefined && !resolveParagraphLayout(ref, profile.paragraphLayouts)) {
      return `标题版式「${heading.name}」引用的段落版式 “${ref}” 不存在，${remedy}`;
    }
  }
  return picturePlacementIssue(profile)
    ?? headingLayoutIssue(blocks, profile.headingLayouts, remedy)
    ?? paragraphLayoutIssue(blocks, profile.paragraphLayouts, remedy)
    ?? tableLayoutIssue(blocks, profile.tableLayouts, remedy);
}

/** Plain-text formats cannot retain template-local references or precise picture placement. */
export function textFileLayoutIssue(kind: FileKind | "welcome", blocks: readonly DocBlock[]): string | undefined {
  if (kind === "od") return;
  if (blocks.some(block => block.type === "image" && block.layout !== undefined)) {
    return "Markdown 和纯文本无法保留图片的精确版式和同段文字，请使用 .od 文档。";
  }
  if (blocks.some(block =>
    paragraphLayoutRef(block) !== undefined
    || (block.type === "heading" && block.layoutRef !== undefined)
    || (block.type === "table" && block.grid?.layoutRef !== undefined)
  )) return "当前文件无法保留版式引用，请在 .od 文档中使用。";
}
