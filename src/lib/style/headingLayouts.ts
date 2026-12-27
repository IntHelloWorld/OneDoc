import type { DocBlock } from "../../types/document";
import type { HeadingLayout } from "../../types/layouts";
import { isPlainObject } from "./pointer";

export type Heading = Extract<DocBlock, { type: "heading" }>;
export const MAX_HEADING_LAYOUTS = 64;
export const MAX_LAYOUT_TWIPS = 31680;

export function isParagraphLine(value: unknown): boolean {
  return isPlainObject(value) && Object.keys(value).length === 2 &&
    Object.hasOwn(value, "rule") && Object.hasOwn(value, "value") &&
    (value.rule === "exact" || value.rule === "atLeast" || value.rule === "auto") &&
    typeof value.value === "number" && Number.isInteger(value.value) &&
    value.value >= 1 && value.value <= MAX_LAYOUT_TWIPS;
}

export const LAYOUT_METRICS = {
  beforeTwips: "段前",
  afterTwips: "段后",
  leftTwips: "左缩进",
  hangingTwips: "悬挂缩进",
} as const;
export type HeadingMetric = keyof typeof LAYOUT_METRICS;
export const METRIC_KEYS = Object.keys(LAYOUT_METRICS) as HeadingMetric[];

export function isLayoutId(id: unknown): id is string {
  return typeof id === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(id);
}

export function isLayoutName(name: unknown): name is string {
  return typeof name === "string" && name.length > 0 && name.trim() === name &&
    [...name].length <= 64 && !/[\p{Cc}\p{Cs}]/u.test(name);
}

const ALLOWED = new Set(["id", "level", "name", "paragraphLayoutRef", ...METRIC_KEYS]);

export function validateHeadingLayouts(value: unknown): string | null {
  if (value === undefined) return null;
  if (!Array.isArray(value) || value.length > MAX_HEADING_LAYOUTS) {
    return "标题版式必须是数组，最多 64 项";
  }
  const ids = new Set<string>();
  const names = new Set<string>();
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item) ||
        Object.keys(item).some((key) => !ALLOWED.has(key))) {
      return "标题版式包含无效字段";
    }
    const { id, name, level, paragraphLayoutRef } = item;
    if (!isLayoutId(id) || ids.has(id)) return "标题版式标识无效或重复";
    if (![1, 2, 3, 4].includes(level)) return "标题版式只能用于 1–4 级标题";
    if (!isLayoutName(name)) {
      return "版式名称需为 1–64 个字符，不能含控制字符或首尾空格";
    }
    const key = `${level}:${name}`;
    if (names.has(key)) return "同一级的标题版式不能重名";
    names.add(key);
    ids.add(id);
    if (paragraphLayoutRef !== undefined && !isLayoutId(paragraphLayoutRef)) {
      return "标题版式引用的段落版式标识无效";
    }
    if (!paragraphLayoutRef && !METRIC_KEYS.some((field) => item[field] !== undefined)) {
      return "至少设置一项段距或缩进，或选择基础段落版式";
    }
    for (const field of METRIC_KEYS) {
      const metric = item[field];
      if (metric === undefined) continue;
      const min = field === "leftTwips" ? -MAX_LAYOUT_TWIPS : 0;
      if (!Number.isInteger(metric) || metric < min || metric > MAX_LAYOUT_TWIPS) {
        return `${LAYOUT_METRICS[field]}需为 ${min} 至 ${MAX_LAYOUT_TWIPS} 的整数（缇）`;
      }
    }
  }
  return null;
}

export function resolveHeadingLayout(
  heading: Pick<Heading, "level" | "layoutRef">,
  layouts: readonly HeadingLayout[] | undefined
): HeadingLayout | undefined {
  if (heading.layoutRef === undefined) return undefined;
  return layouts?.find((layout) => layout.id === heading.layoutRef && layout.level === heading.level);
}

export function headingLayoutIssue(
  blocks: readonly DocBlock[],
  layouts: readonly HeadingLayout[] | undefined,
  remedy = "请重新选择或恢复继承"
): string | null {
  for (const block of blocks) {
    if (block.type === "heading" && block.layoutRef !== undefined && !resolveHeadingLayout(block, layouts)) {
      return `H${block.level} 标题引用的版式 “${block.layoutRef}” 不存在或级别不符，${remedy}`;
    }
  }
  return null;
}

export function withHeadingLayout(
  heading: Heading,
  level: Heading["level"],
  layoutRef: string
): Heading {
  const next = { ...heading, level };
  if (layoutRef) next.layoutRef = layoutRef;
  else delete next.layoutRef;
  return next;
}
