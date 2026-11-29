import type { CSSProperties } from "react";
import type { DocBlock } from "../types/document";
import type { HeadingNumbering, StyleProfile, TextStyleSpec } from "../types/style";
import {
  computeHeadingNumbers,
  formatHeadingNumberByPattern,
  toChineseNumeral,
} from "./headingNumbering";

export { formatHeadingNumberByPattern, toChineseNumeral };

/**
 * Legacy-compatible helper retained for rule previews and renumber engine.
 * Pass `force = true` (or call `formatHeadingNumberByPattern`) when evaluating
 * pattern previews in Style Studio.
 */
export function formatHeadingNumber(
  level: 1 | 2 | 3 | 4,
  counters: [number, number, number, number],
  numbering: HeadingNumbering,
  force = false
): string {
  if (!force) return "";
  return formatHeadingNumberByPattern(level, counters, numbering);
}

/**
 * Compute all heading display prefixes for a block list according to `style.numbering`.
 */
export function computeDocumentHeadingPrefixes(
  blocks: DocBlock[],
  style: Pick<StyleProfile, "numbering">
): Map<string, string> {
  return computeHeadingNumbers(blocks, style.numbering);
}

/**
 * Resolve the display prefix for a single heading block:
 * - When `numbering?.enabled === true`: strictly uses `computedNumbers` (ignoring any legacy `numPrefix`).
 * - When `numbering?.enabled === false` or omitted: uses `computedNumbers` if present, else `block.numPrefix`.
 */
export function getHeadingDisplayPrefix(
  block: Pick<Extract<DocBlock, { type: "heading" }>, "id" | "numPrefix">,
  computedNumbers?: Map<string, string>,
  numbering?: HeadingNumbering
): string {
  if (numbering?.enabled) {
    return computedNumbers?.get(block.id) ?? "";
  }
  if (computedNumbers) {
    return computedNumbers.get(block.id) ?? block.numPrefix ?? "";
  }
  return block.numPrefix ?? "";
}

/**
 * Canonical heading display text combining resolved prefix and pure heading title text.
 */
export function getHeadingDisplayText(
  block: Pick<Extract<DocBlock, { type: "heading" }>, "id" | "numPrefix" | "text">,
  computedNumbers?: Map<string, string>,
  numbering?: HeadingNumbering
): string {
  return `${getHeadingDisplayPrefix(block, computedNumbers, numbering)}${block.text}`;
}

export function buildFontFamily(spec: TextStyleSpec): string {
  const en = spec.fontEn ? `"${spec.fontEn}", ` : "";
  const zh = spec.fontZh ? `"${spec.fontZh}", ` : "";
  return `${en}${zh}"Microsoft YaHei", "PingFang SC", serif, sans-serif`;
}

export function specToCss(
  spec: TextStyleSpec,
  overrideIndent?: boolean,
  overrideAlign?: string
): CSSProperties {
  const effectiveIndent =
    overrideIndent === false
      ? 0
      : overrideIndent === true
      ? spec.firstLineIndentChars > 0
        ? spec.firstLineIndentChars
        : 2
      : spec.firstLineIndentChars;

  const lineHeight =
    spec.lineSpacingRule === "exact"
      ? `${spec.lineSpacingValue}pt`
      : String(spec.lineSpacingValue);

  const alignVal = (overrideAlign ?? spec.align) as CSSProperties["textAlign"];

  return {
    fontFamily: buildFontFamily(spec),
    fontSize: `${spec.sizePt}pt`,
    fontWeight: spec.bold ? 700 : 400,
    fontStyle: spec.italic ? "italic" : "normal",
    color: spec.color,
    textAlign: alignVal,
    lineHeight,
    marginTop: `${spec.spaceBeforePt}pt`,
    marginBottom: `${spec.spaceAfterPt}pt`,
    textIndent: effectiveIndent > 0 ? `${effectiveIndent}em` : "0",
    borderBottom: spec.borderBottom ? "1px solid #CBD5E1" : undefined,
    paddingBottom: spec.borderBottom ? "4pt" : undefined,
  };
}

export function getPageSheetStyle(style: StyleProfile): CSSProperties {
  return {
    width: `${style.page.widthMm}mm`,
    minHeight: `${style.page.heightMm}mm`,
    paddingTop: `${style.page.marginTopMm}mm`,
    paddingBottom: `${style.page.marginBottomMm}mm`,
    paddingLeft: `${style.page.marginLeftMm}mm`,
    paddingRight: `${style.page.marginRightMm}mm`,
    backgroundColor: "#FFFFFF",
    color: style.colors.text,
  };
}
