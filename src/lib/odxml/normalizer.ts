import type {
  DocBlock,
  TextRun,
  XmlNormalizeWarning,
} from "../../types/document";
import type { StyleProfile } from "../../types/style";
import { assertNever } from "../assertNever";
import {
  computeHeadingNumbers,
  isHeadingLevelManaged,
  isUnnumberedHeadingTitle,
} from "../numbering/index";
import {
  isBlackOrNearBlackColor,
  isLightTextColor,
  isSafeColorValue,
  normalizeHexColorLower,
} from "../style/color";
import type { XmlElementNode } from "./xmlParser";

// ============================================================================
// Delta-Only Style Normalization Helpers
// ============================================================================

export function isRedundantRunColor(
  runColor: string | undefined,
  roleDefaultColor: string | undefined
): boolean {
  if (!runColor || !runColor.trim()) return false;
  const normRun = normalizeHexColorLower(runColor);
  const normDefault = normalizeHexColorLower(roleDefaultColor);
  if (normRun && normDefault && normRun === normDefault) {
    return true;
  }
  if (
    !normRun &&
    roleDefaultColor &&
    runColor.trim().toLowerCase() === roleDefaultColor.trim().toLowerCase()
  ) {
    return true;
  }
  if (!isLightTextColor(roleDefaultColor) && isBlackOrNearBlackColor(runColor)) {
    return true;
  }
  return false;
}

export function stripRedundantColorsFromRuns(
  runs: TextRun[],
  roleDefaultColor: string | undefined,
  preserveEmptyPlaceholder = true
): TextRun[] {
  const cleaned = mergeRuns(
    runs.map((r) => {
      if (r.math !== undefined) return r;
      if (!isRedundantRunColor(r.color, roleDefaultColor)) return r;
      const { color: _omit, ...rest } = r;
      return rest;
    })
  );
  if (cleaned.length > 0) return cleaned;
  return preserveEmptyPlaceholder ? [{ text: "" }] : [];
}

export function isDefaultParagraphAlign(
  align: string | undefined,
  profile: StyleProfile
): boolean {
  if (!align) return false;
  const def = profile.typography.body.align?.trim().toLowerCase();
  return Boolean(def && align.trim().toLowerCase() === def);
}

export function isDefaultImageAlign(align: string | undefined): boolean {
  return Boolean(align && align.trim().toLowerCase() === "center");
}

export interface NormalizeAgainstProfileOptions {
  migrateLegacyNum?: boolean;
}

export interface NormalizeAgainstProfileResult {
  blocks: DocBlock[];
  legacyNumMismatches: number;
}

function textRunEqual(a: TextRun, b: TextRun): boolean {
  if (a === b) return true;
  return (
    a.text === b.text &&
    a.math === b.math &&
    Boolean(a.bold) === Boolean(b.bold) &&
    Boolean(a.italic) === Boolean(b.italic) &&
    Boolean(a.underline) === Boolean(b.underline) &&
    Boolean(a.code) === Boolean(b.code) &&
    (a.color ?? undefined) === (b.color ?? undefined)
  );
}

function runsListEqual(a: TextRun[], b: TextRun[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (!textRunEqual(a[i], b[i])) return false;
  }
  return true;
}

/**
 * Normalize `DocBlock[]` against an active `StyleProfile`:
 * - Strips delta-only redundant `align` matching `profile.typography.body.align`.
 * - Strips `image.align` when `"center"`.
 * - Strips `TextRun.color` when matching the role's default color or black/near-black.
 * - Migrates legacy `heading.numPrefix` (`<num>`):
 *   - When `!profile.numbering.enabled`: merges `numPrefix` into `text` for zero visual change.
 *   - When `profile.numbering.enabled`: compares against `computeHeadingNumbers`, counts mismatches
 *     in `legacyNumMismatches`, and clears `numPrefix`.
 * - When `profile.numbering.enabled`: preserves `numbered: true` ONLY for headings matching
 *   excluded titles (`unnumberedTitles` / `NON_NUMBERED_HEADING_RE`), stripping redundant
 *   `numbered: true` everywhere else.
 */
export function normalizeBlocksAgainstProfile(
  blocks: DocBlock[],
  profile: StyleProfile,
  opts?: NormalizeAgainstProfileOptions
): NormalizeAgainstProfileResult {
  const migrateLegacyNum = opts?.migrateLegacyNum ?? true;
  const expectedNumbers =
    migrateLegacyNum && profile.numbering.enabled
      ? computeHeadingNumbers(blocks, profile.numbering)
      : null;

  let legacyNumMismatches = 0;
  let anyChanged = false;

  const normalizedBlocks: DocBlock[] = blocks.map((block) => {
    const nextBlock = ((): DocBlock => {
      switch (block.type) {
        case "heading": {
          let nextText = block.text;
          let nextNumPrefix = block.numPrefix;
          let nextNumbered = block.numbered;
          let changed = false;

          if (migrateLegacyNum && block.numPrefix) {
            if (
              !profile.numbering.enabled ||
              !isHeadingLevelManaged(block.level, profile.numbering)
            ) {
              nextText = `${block.numPrefix}${block.text}`;
              nextNumPrefix = undefined;
              changed = true;
            } else {
              const expected = expectedNumbers?.get(block.id) ?? "";
              if (block.numPrefix !== expected) {
                legacyNumMismatches++;
              }
              nextNumPrefix = undefined;
              changed = true;
            }
          }

          if (
            profile.numbering.enabled &&
            block.numbered === true &&
            !isUnnumberedHeadingTitle(nextText, block.level, profile.numbering)
          ) {
            nextNumbered = undefined;
            changed = true;
          }

          if (!changed) {
            return block;
          }

          const nextHeading: Extract<DocBlock, { type: "heading" }> = {
            type: "heading",
            id: block.id,
            level: block.level,
            text: nextText,
            ...(block.layoutRef !== undefined && { layoutRef: block.layoutRef }),
          };
          if (nextNumPrefix !== undefined) {
            nextHeading.numPrefix = nextNumPrefix;
          }
          if (nextNumbered !== undefined) {
            nextHeading.numbered = nextNumbered;
          }
          return nextHeading;
        }

        case "paragraph": {
          const dropAlign = isDefaultParagraphAlign(block.align, profile);
          const nextRuns = stripRedundantColorsFromRuns(
            block.runs,
            profile.typography.body.color,
            true
          );
          const runsChanged = !runsListEqual(block.runs, nextRuns);
          if (!dropAlign && !runsChanged) {
            return block;
          }
          const next: Extract<DocBlock, { type: "paragraph" }> = {
            ...block,
            runs: runsChanged ? nextRuns : block.runs,
          };
          if (dropAlign) {
            delete next.align;
          }
          return next;
        }

        case "list": {
          let itemsChanged = false;
          const nextItems = block.items.map((itemRuns) => {
            const cleaned = stripRedundantColorsFromRuns(
              itemRuns,
              profile.typography.body.color,
              true
            );
            if (!runsListEqual(itemRuns, cleaned)) {
              itemsChanged = true;
              return cleaned;
            }
            return itemRuns;
          });
          if (!itemsChanged) {
            return block;
          }
          return {
            ...block,
            items: nextItems,
          };
        }

        case "table": {
          let headerChanged = false;
          let nextHeaderRuns = block.headerRuns?.map((cellRuns) => {
            const cleaned = stripRedundantColorsFromRuns(
              cellRuns,
              profile.typography.tableHeader.color,
              true
            );
            if (!runsListEqual(cellRuns, cleaned)) {
              headerChanged = true;
              return cleaned;
            }
            return cellRuns;
          });
          if (
            nextHeaderRuns &&
            !nextHeaderRuns.some(
              (runs) => hasAnyRunFormatting(runs) || runs.length > 1
            )
          ) {
            nextHeaderRuns = undefined;
            headerChanged = true;
          }

          let rowsChanged = false;
          let nextRowRuns = block.rowRuns?.map((row) =>
            row.map((cellRuns) => {
              const cleaned = stripRedundantColorsFromRuns(
                cellRuns,
                profile.typography.tableCell.color,
                true
              );
              if (!runsListEqual(cellRuns, cleaned)) {
                rowsChanged = true;
                return cleaned;
              }
              return cellRuns;
            })
          );
          if (
            nextRowRuns &&
            !nextRowRuns.some((row) =>
              row.some((runs) => hasAnyRunFormatting(runs) || runs.length > 1)
            )
          ) {
            nextRowRuns = undefined;
            rowsChanged = true;
          }

          if (!headerChanged && !rowsChanged) {
            return block;
          }

          const nextTable: Extract<DocBlock, { type: "table" }> = {
            ...block,
          };
          if (nextHeaderRuns) nextTable.headerRuns = nextHeaderRuns;
          else delete nextTable.headerRuns;
          if (nextRowRuns) nextTable.rowRuns = nextRowRuns;
          else delete nextTable.rowRuns;
          return nextTable;
        }

        case "image": {
          if (!isDefaultImageAlign(block.align)) {
            return block;
          }
          const { align: _omit, ...rest } = block;
          return rest;
        }

        case "title":
        case "subtitle":
        case "quote":
        case "code_block":
        case "divider":
        case "page_break":
        case "toc":
        case "section_break":
          return block;

        default:
          return assertNever(block, "normalizeBlocksAgainstProfile");
      }
    })();

    if (nextBlock !== block) {
      anyChanged = true;
    }
    return nextBlock;
  });

  return {
    blocks: anyChanged ? normalizedBlocks : blocks,
    legacyNumMismatches,
  };
}

// ============================================================================
// Restricted XHTML Attribute Whitelist & Run Coalescing
// ============================================================================

const ALLOWED_ATTRS_BY_TAG: Record<string, Set<string>> = {
  "od-doc": new Set(["version"]),
  "od-fields": new Set([]),
  "od-field": new Set(["key"]),
  "od-title": new Set(["id"]),
  "od-subtitle": new Set(["id"]),
  h1: new Set(["id", "numbered", "layoutref"]),
  h2: new Set(["id", "numbered", "layoutref"]),
  h3: new Set(["id", "numbered", "layoutref"]),
  h4: new Set(["id", "numbered", "layoutref"]),
  num: new Set([]),
  p: new Set(["id", "align", "indent"]),
  ul: new Set(["id"]),
  ol: new Set(["id"]),
  li: new Set([]),
  blockquote: new Set(["id", "data-variant", "data-title"]),
  pre: new Set(["id", "data-lang"]),
  code: new Set([]),
  table: new Set(["id", "data-col-widths", "data-col-aligns"]),
  caption: new Set([]),
  thead: new Set([]),
  tbody: new Set([]),
  tr: new Set([]),
  th: new Set([]),
  td: new Set([]),
  figure: new Set(["id", "data-align", "data-width-mm"]),
  img: new Set(["id", "src", "alt"]),
  figcaption: new Set([]),
  "od-toc": new Set(["id", "title", "max-level"]),
  "od-section-break": new Set([
    "id",
    "break-type",
    "orientation",
    "page-number-style",
    "page-number-start",
    "different-first-page",
    "header-text",
    "footer-text",
    "label",
  ]),
  hr: new Set(["id", "data-style"]),
  "od-page-break": new Set(["id"]),
  b: new Set([]),
  strong: new Set([]),
  i: new Set([]),
  em: new Set([]),
  u: new Set([]),
  span: new Set(["color"]),
  br: new Set([]),
};

const FORBIDDEN_STYLE_ATTRS = new Set([
  "style",
  "class",
  "font",
  "face",
  "size",
  "bgcolor",
  "background",
  "border",
  "cellpadding",
  "cellspacing",
  "valign",
  "width",
  "height",
  "color",
  "align",
]);

export function checkElementAttributes(
  elem: XmlElementNode,
  warnings: XmlNormalizeWarning[],
  blockId?: string
): void {
  const allowed = ALLOWED_ATTRS_BY_TAG[elem.tag];
  for (const [attrName, attrVal] of elem.attrs.entries()) {
    if (allowed && allowed.has(attrName)) {
      if (elem.tag === "span" && attrName === "color" && !isSafeColorValue(attrVal)) {
        warnings.push({
          kind: "stripped-attribute",
          line: elem.startLine,
          blockId,
          detail: attrName,
          message: `第 ${elem.startLine} 行 <span color="${attrVal}"> 颜色值不合法，已剥离`,
        });
      }
      continue;
    }

    const reason = FORBIDDEN_STYLE_ATTRS.has(attrName)
      ? `第 ${elem.startLine} 行 <${elem.tag}> 包含禁用的样式/布局属性 "${attrName}"，已自动剥离`
      : `第 ${elem.startLine} 行 <${elem.tag}> 包含未支持的属性 "${attrName}"，已自动忽略`;

    warnings.push({
      kind: "stripped-attribute",
      line: elem.startLine,
      blockId,
      detail: attrName,
      message: reason,
    });
  }
}

export function mergeRuns(runs: TextRun[]): TextRun[] {
  const merged: TextRun[] = [];
  for (const r of runs) {
    // Formula boundaries are semantic, even between two adjacent equations.
    if (r.math !== undefined) {
      merged.push({ ...r });
      continue;
    }
    if (!r.text) continue;
    const prev = merged[merged.length - 1];
    if (
      prev &&
      prev.math === undefined &&
      Boolean(prev.bold) === Boolean(r.bold) &&
      Boolean(prev.italic) === Boolean(r.italic) &&
      Boolean(prev.underline) === Boolean(r.underline) &&
      Boolean(prev.code) === Boolean(r.code) &&
      (prev.color ?? "") === (r.color ?? "")
    ) {
      prev.text += r.text;
    } else {
      const clean: TextRun = { text: r.text };
      if (r.bold) clean.bold = true;
      if (r.italic) clean.italic = true;
      if (r.underline) clean.underline = true;
      if (r.code) clean.code = true;
      if (r.color) clean.color = r.color;
      merged.push(clean);
    }
  }
  return merged;
}

export function hasAnyRunFormatting(runs: TextRun[]): boolean {
  return runs.some(
    (r) => r.math !== undefined || r.bold || r.italic || r.underline || r.code || Boolean(r.color)
  );
}

// ============================================================================
// Deterministic Block ID Allocation
// ============================================================================

export const ID_PREFIX_BY_BLOCK_TYPE: Record<DocBlock["type"], string> = {
  title: "ttl",
  subtitle: "sub",
  heading: "s",
  paragraph: "p",
  list: "l",
  quote: "q",
  code_block: "c",
  table: "t",
  image: "img",
  toc: "toc",
  section_break: "sb",
  divider: "hr",
  page_break: "pb",
};

export class BlockIdAllocator {
  private readonly seenInDoc = new Set<string>();
  private readonly reserved = new Set<string>();
  private readonly counters = new Map<string, number>();

  constructor(declaredIds: Iterable<string>, existingIds?: Set<string>) {
    for (const id of declaredIds) {
      if (id) this.reserved.add(id);
    }
    if (existingIds) {
      for (const id of existingIds) {
        if (id) this.reserved.add(id);
      }
    }
  }

  allocateFresh(type: DocBlock["type"]): string {
    const prefix = ID_PREFIX_BY_BLOCK_TYPE[type];
    let n = this.counters.get(prefix) ?? 1;
    while (
      this.seenInDoc.has(`${prefix}${n}`) ||
      this.reserved.has(`${prefix}${n}`)
    ) {
      n++;
    }
    const id = `${prefix}${n}`;
    this.counters.set(prefix, n + 1);
    this.seenInDoc.add(id);
    this.reserved.add(id);
    return id;
  }

  resolve(
    rawId: string | undefined,
    type: DocBlock["type"],
    line: number,
    warnings: XmlNormalizeWarning[]
  ): string {
    const trimmed = (rawId ?? "").trim();
    if (!trimmed) {
      return this.allocateFresh(type);
    }
    if (this.seenInDoc.has(trimmed)) {
      const id = this.allocateFresh(type);
      warnings.push({
        kind: "duplicate-id",
        line,
        blockId: id,
        detail: trimmed,
        message: `第 ${line} 行区块 id="${trimmed}" 重复，已自动重新分配为 "${id}"`,
      });
      return id;
    }
    this.seenInDoc.add(trimmed);
    return trimmed;
  }
}
