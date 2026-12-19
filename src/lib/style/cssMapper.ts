import type { CSSProperties } from "react";
import type { DocBlock } from "../../types/document";
import type { HeadingLayout, HeadingNumbering, StyleProfile, TextStyleSpec } from "../../types/style";
import type { ComputedHeadingDisplay } from "../numbering/planner";

export type HeadingDisplayMap =
  | Map<string, string>
  | Map<string, ComputedHeadingDisplay>;

/**
 * Resolve the display prefix for a single heading block:
 * - When `numbering?.enabled === true`: strictly uses `computedDisplay` (ignoring any legacy `numPrefix`).
 * - When `numbering?.enabled === false` or omitted: uses `computedDisplay` if present, else `block.numPrefix`.
 */
export function getHeadingDisplayPrefix(
  block: Pick<Extract<DocBlock, { type: "heading" }>, "id" | "numPrefix">,
  computedDisplay?: HeadingDisplayMap,
  numbering?: HeadingNumbering
): string {
  const entry = computedDisplay?.get(block.id);
  const computedPrefix = typeof entry === "string" ? entry : entry?.prefix;

  if (numbering?.enabled) {
    return computedPrefix ?? "";
  }
  if (computedDisplay) {
    return computedPrefix ?? block.numPrefix ?? "";
  }
  return block.numPrefix ?? "";
}

/**
 * Canonical heading display text combining resolved prefix and clean heading text.
 * Accepts either a `Map<string, string>` prefix map or `Map<string, ComputedHeadingDisplay>`
 * (from `computeHeadingDisplay`) so residual handwritten prefixes cannot cause double numbering.
 */
export function getHeadingDisplayText(
  block: Pick<Extract<DocBlock, { type: "heading" }>, "id" | "numPrefix" | "text">,
  computedDisplay?: HeadingDisplayMap,
  numbering?: HeadingNumbering
): string {
  const entry = computedDisplay?.get(block.id);
  const prefix = getHeadingDisplayPrefix(block, computedDisplay, numbering);
  const cleanText =
    typeof entry === "object" && entry !== null ? entry.text : block.text;
  return `${prefix}${cleanText}`;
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
    spec.lineSpacingRule === "exact" || spec.lineSpacingRule === "atLeast"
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

export function headingLayoutCss(layout?: HeadingLayout): CSSProperties {
  const css: CSSProperties = {};
  if (layout?.beforeTwips !== undefined) css.marginTop = `${layout.beforeTwips / 20}pt`;
  if (layout?.afterTwips !== undefined) css.marginBottom = `${layout.afterTwips / 20}pt`;
  if (layout?.leftTwips !== undefined) css.marginLeft = `${layout.leftTwips / 20}pt`;
  if (layout?.hangingTwips !== undefined) css.textIndent = `${-layout.hangingTwips / 20}pt`;
  return css;
}
