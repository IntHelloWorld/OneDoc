import type { CSSProperties } from "react";
import { withHeadingPrefix, withHeadingRuns, withHeadingText } from "../../lib/headingRuns";
import { parseInlineRuns, runsToMarkdown } from "../../lib/markdown";
import {
  isHeadingLevelManaged,
  isUnnumberedHeadingTitle,
  splitHeadingNumPrefix,
  stripAutoNumberingPrefix,
} from "../../lib/numbering";
import {
  getHeadingDisplayPrefix,
  getHeadingDisplayText,
  specToCss,
  type HeadingDisplayMap,
} from "../../lib/style";
import type { DocBlock, DocDocument, TextRun } from "../../types/document";
import type { HeadingNumbering, StyleProfile } from "../../types/style";
import { headingLayoutCss, paragraphLayoutCss } from "../../lib/style/cssMapper";
import { resolveHeadingLayout, withHeadingLayout } from "../../lib/style/headingLayouts";
import { placePicture } from "../../lib/style/picturePlacement";
import { resolveParagraphLayout } from "../../lib/style/paragraphLayouts";
import type { ArtworkEdit } from "./ParagraphArtworkEditor";

export interface HighlightConfig {
  query: string;
  caseSensitive: boolean;
  isActiveBlock: boolean;
}

export type SectionBreakBlock = Extract<DocBlock, { type: "section_break" }>;
export type ImageBlock = Extract<DocBlock, { type: "image" }>;
export type HeadingBlock = Extract<DocBlock, { type: "heading" }>;

export interface ImageEditDraft {
  alt: string;
  caption: string;
  widthMm: string;
  align: "left" | "center" | "right" | "inherit";
}

export interface SectionGroup<T> {
  key: string;
  breakBlock?: SectionBreakBlock;
  breakItem?: T;
  items: T[];
}

export function uid(prefix: string): string {
  return `${prefix}-${Math.random().toString(36).slice(2, 10)}`;
}

export function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function isEditableBlock(b: DocBlock): boolean {
  return (
    b.type === "title" ||
    b.type === "subtitle" ||
    b.type === "heading" ||
    b.type === "paragraph" ||
    b.type === "page_break" ||
    (b.type === "table" && b.grid !== undefined) ||
    (b.type === "list" && b.items.some((item) => item.some((r) => r.math))) ||
    b.type === "quote" ||
    b.type === "image"
  );
}

export function toRoman(num: number): string {
  if (num <= 0) return String(num);
  const table: [number, string][] = [
    [1000, "M"],
    [900, "CM"],
    [500, "D"],
    [400, "CD"],
    [100, "C"],
    [90, "XC"],
    [50, "L"],
    [40, "XL"],
    [10, "X"],
    [9, "IX"],
    [5, "V"],
    [4, "IV"],
    [1, "I"],
  ];
  let rem = Math.floor(num);
  let out = "";
  for (const [val, sym] of table) {
    while (rem >= val) {
      out += sym;
      rem -= val;
    }
  }
  return out;
}

export function formatSectionPageNumber(
  num: number,
  pageNumberStyle: SectionBreakBlock["pageNumberStyle"],
  format: string,
  totalPages: number
): string | null {
  if (pageNumberStyle === "none") return null;
  const base =
    pageNumberStyle === "lowerRoman"
      ? toRoman(num).toLowerCase()
      : pageNumberStyle === "upperRoman"
      ? toRoman(num)
      : String(num);
  if (format === "dash") return `— ${base} —`;
  if (format === "of_total") return `${base} / ${totalPages}`;
  return base;
}

export function pageNumberStyleLabel(
  style?: SectionBreakBlock["pageNumberStyle"]
): string {
  switch (style) {
    case "lowerRoman":
      return "小写罗马页码 (i, ii)";
    case "upperRoman":
      return "大写罗马页码 (I, II)";
    case "none":
      return "无页码";
    default:
      return "阿拉伯页码 (1, 2)";
  }
}

export function splitIntoSections<T>(
  items: T[],
  getBlock: (item: T) => DocBlock | undefined
): SectionGroup<T>[] {
  const sections: SectionGroup<T>[] = [{ key: "sec-0", items: [] }];

  for (const item of items) {
    const b = getBlock(item);
    if (b?.type === "section_break") {
      const first = sections[0];
      if (
        sections.length === 1 &&
        first.items.length === 0 &&
        !first.breakBlock
      ) {
        first.breakBlock = b;
        first.breakItem = item;
        first.key = `sec-${b.id}`;
      } else {
        sections.push({
          key: `sec-${b.id}-${sections.length}`,
          breakBlock: b,
          breakItem: item,
          items: [],
        });
      }
    } else {
      sections[sections.length - 1].items.push(item);
    }
  }

  return sections;
}

export function getInlineDiffStyle(
  block: DocBlock | undefined,
  style: StyleProfile
): CSSProperties {
  if (!block) return specToCss(style.typography.body);
  switch (block.type) {
    case "title":
      return specToCss(style.typography.title);
    case "subtitle":
      return specToCss(style.typography.subtitle);
    case "heading": {
      const spec =
        block.level === 1
          ? style.typography.h1
          : block.level === 2
          ? style.typography.h2
          : block.level === 3
          ? style.typography.h3
          : style.typography.h4;
      return {
        ...specToCss(spec),
        ...headingLayoutCss(resolveHeadingLayout(block, style.headingLayouts), style.paragraphLayouts),
      };
    }
    case "quote":
      return specToCss(style.typography.quote, false);
    case "paragraph":
      return {
        ...specToCss(style.typography.body, block.indent, block.align),
        ...paragraphLayoutCss(
          resolveParagraphLayout(block.layoutRef, style.paragraphLayouts),
          block.artwork?.kind !== "inline" && block.runs.every(run => !run.text)
        ),
      };
    default:
      return specToCss(style.typography.body);
  }
}

export function isHeadingExcludedByDefaultTitle(
  h: HeadingBlock,
  numbering: HeadingNumbering
): boolean {
  if (h.level !== 1) return false;
  const clean = stripAutoNumberingPrefix(h.text, h.level, numbering, {
    allowGenericSafe: true,
  }).text.trim();
  if (!clean) return false;
  return isUnnumberedHeadingTitle(clean, 1, numbering);
}

export function isHeadingExcludedFromNumbering(
  h: HeadingBlock,
  numbering: HeadingNumbering
): boolean {
  if (h.numbered === false) return true;
  if (
    numbering.enabled &&
    isHeadingLevelManaged(h.level, numbering) &&
    h.numbered !== true &&
    isHeadingExcludedByDefaultTitle(h, numbering)
  ) {
    return true;
  }
  return false;
}

export type InlineEditPayload =
  | { picturePlacementEdit: { original: ImageBlock; style: StyleProfile; alt: string; caption: string } }
  | { pageBreakEdit: { original: Extract<DocBlock, { type: "page_break" }>; layoutRef: string } }
  | { tableEdit: {
      original: Extract<DocBlock, { type: "table" }>;
      table: Extract<DocBlock, { type: "table" }>;
    } }
  | {
      textDraft: string;
      imageDraft: ImageEditDraft;
      heading?: {
        level: HeadingBlock["level"];
        layoutRef: string;
        preserveText: boolean;
        runs?: TextRun[];
      };
    }
  | { runRows: TextRun[][]; paragraphLayoutRef?: string; artworkEdit?: ArtworkEdit };

export function initialHeadingDraft(
  heading: HeadingBlock,
  numbering: HeadingNumbering,
  display: HeadingDisplayMap
): HeadingBlock {
  const prefix = getHeadingDisplayPrefix(heading, display, numbering);
  const body = getHeadingDisplayText(heading, display, numbering).slice(prefix.length);
  const managed = numbering.enabled && isHeadingLevelManaged(heading.level, numbering);
  return withHeadingPrefix(heading, body, managed ? "" : prefix);
}

export function getInitialTextEditDraft(
  block: DocBlock,
  numbering: HeadingNumbering,
  headingDisplayMap: HeadingDisplayMap
): string {
  if (block.type === "title" || block.type === "subtitle" || block.type === "quote") {
    return block.text;
  }
  if (block.type === "paragraph") {
    return runsToMarkdown(block.runs);
  }
  if (block.type === "heading") {
    return initialHeadingDraft(block, numbering, headingDisplayMap).text;
  }
  return "";
}

export function getInitialImageEditDraft(block: DocBlock): ImageEditDraft {
  if (block.type === "image") {
    return {
      alt: block.alt ?? "",
      caption: block.caption ?? "",
      widthMm: block.widthMm ? String(block.widthMm) : "",
      align: block.align ?? (block.layout ? "inherit" : "center"),
    };
  }
  return { alt: "", caption: "", widthMm: "", align: "center" };
}

export function applyInlineEditToDocument(
  doc: DocDocument,
  blockId: string,
  payload: InlineEditPayload,
  numbering: HeadingNumbering,
  odAssets?: Readonly<Record<string, string>>
): DocDocument {
  let nextTitle = doc.title;
  const nextBlocks = doc.blocks.map((item) => {
    if (item.id !== blockId) return item;
    if ("picturePlacementEdit" in payload) {
      const { original, style, alt, caption } = payload.picturePlacementEdit;
      if (item !== original || !style.picturePlacement) throw new Error("Picture placement target changed");
      const next = placePicture(original, style.picturePlacement, style, odAssets);
      if (alt !== (original.alt ?? "")) {
        if (alt.trim()) next.alt = alt;
        else delete next.alt;
      }
      if (caption !== (original.caption ?? "")) {
        if (caption.trim()) next.caption = caption;
        else delete next.caption;
      }
      return next;
    }
    if ("pageBreakEdit" in payload) {
      if (item !== payload.pageBreakEdit.original) throw new Error("Page break edit no longer matches its block");
      const next = { ...item };
      if (payload.pageBreakEdit.layoutRef) next.layoutRef = payload.pageBreakEdit.layoutRef;
      else delete next.layoutRef;
      return next;
    }
    if ("tableEdit" in payload) {
      if (item !== payload.tableEdit.original || item.id !== payload.tableEdit.table.id) {
        throw new Error("Table edit no longer matches its block");
      }
      return payload.tableEdit.table;
    }
    if ("runRows" in payload) {
      if (item.type === "paragraph" && payload.runRows.length === 1) {
        const next = { ...item, runs: payload.runRows[0] };
        if (payload.artworkEdit) {
          if (item !== payload.artworkEdit.original) throw new Error("Artwork edit no longer matches its paragraph");
          if (payload.artworkEdit.next) next.artwork = payload.artworkEdit.next;
          else delete next.artwork;
        }
        if (payload.paragraphLayoutRef === "") delete next.layoutRef;
        else if (payload.paragraphLayoutRef !== undefined) next.layoutRef = payload.paragraphLayoutRef;
        return next;
      }
      if (item.type === "list" && payload.runRows.length === item.items.length) {
        return { ...item, items: payload.runRows };
      }
      throw new Error("Inline text edit no longer matches its block");
    }
    const { textDraft, imageDraft } = payload;
    if (item.type === "title") {
      nextTitle = textDraft;
      return { ...item, text: textDraft };
    }
    if (item.type === "subtitle") {
      return { ...item, text: textDraft };
    }
    if (item.type === "heading") {
      const heading = payload.heading
        ? withHeadingLayout(item, payload.heading.level, payload.heading.layoutRef)
        : item;
      if (payload.heading?.preserveText) return heading;
      if (payload.heading?.runs) {
        // The OD editor supplies literal text, including manually written numbers.
        // Only a pre-existing <num> belongs outside those runs. Auto-numbered
        // labels never enter the draft, even when the source has a legacy <num>.
        const edited = withHeadingRuns(heading, payload.heading.runs);
        if (!heading.numPrefix || numbering.enabled) return edited;
        if (edited.text.startsWith(heading.numPrefix)) {
          return withHeadingPrefix(edited, edited.text.slice(heading.numPrefix.length));
        }
        const { numPrefix: _removed, ...literal } = edited;
        return literal;
      }
      const edited = withHeadingText(heading, textDraft);
      if (heading.numbered !== false && !(numbering.enabled && isHeadingLevelManaged(heading.level, numbering))) {
        const split = splitHeadingNumPrefix(edited.text, heading.level, numbering);
        if (split.matched) {
          return { ...withHeadingPrefix(edited, split.text), numPrefix: split.numPrefix };
        }
      }
      const { numPrefix: _omit, ...nextHeading } = edited;
      return nextHeading;
    }
    if (item.type === "paragraph") {
      return { ...item, runs: parseInlineRuns(textDraft) };
    }
    if (item.type === "quote") {
      return { ...item, text: textDraft };
    }
    if (item.type === "image") {
      if (item.layout) {
        const { alt: _alt, caption: _caption, align: _align, ...image } = item;
        return {
          ...image,
          ...(imageDraft.alt.trim() && { alt: imageDraft.alt }),
          ...(imageDraft.caption.trim() && { caption: imageDraft.caption }),
          ...(imageDraft.align !== "inherit" && { align: imageDraft.align }),
        };
      }
      if (imageDraft.align === "inherit") throw new Error("Image edit no longer matches its layout");
      const parsedWidth = imageDraft.widthMm.trim()
        ? Number(imageDraft.widthMm.trim())
        : undefined;
      return {
        ...item,
        alt: imageDraft.alt.trim() || undefined,
        caption: imageDraft.caption.trim() || undefined,
        widthMm:
          parsedWidth && Number.isFinite(parsedWidth) && parsedWidth > 0
            ? parsedWidth
            : undefined,
        align: imageDraft.align,
      };
    }
    return item;
  });

  return { ...doc, title: nextTitle, blocks: nextBlocks };
}
