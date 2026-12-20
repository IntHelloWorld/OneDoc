import type { DocBlock, VirtualSectionInfo } from "../../types/document";
import type { HeadingNumbering } from "../../types/style";
import { assertNever } from "../assertNever";
import { sha256HexUtf8 } from "../crypto/canonicalHash";
import { computeHeadingDisplay } from "../numbering/index";
import { parseOdXmlInternal } from "./converter";

// ============================================================================
// Virtual Section Outline, Slice Reading & Optimistic-Lock Section Editing
// ============================================================================

export interface VirtualOutlineSection extends VirtualSectionInfo {
  displayNumber: string;
}

export interface AstSliceContext {
  blocks: DocBlock[];
  lineMap: Map<string, [number, number]>;
  numbering?: HeadingNumbering;
}

export function computeOdXmlRevision(xml: string, writingRevision?: string): string {
  const normalized = xml.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const input = writingRevision ? JSON.stringify([writingRevision, normalized]) : normalized;
  return `rev_${sha256HexUtf8(input).slice(0, 12)}`;
}

function countBlockChars(block: DocBlock): number {
  switch (block.type) {
    case "title":
    case "subtitle":
      return block.text.length;
    case "heading":
      return (block.numPrefix?.length ?? 0) + block.text.length;
    case "paragraph":
      return block.runs.reduce((sum, r) => sum + r.text.length, 0);
    case "list":
      return block.items.reduce(
        (sum, it) => sum + it.reduce((s, r) => s + r.text.length, 0),
        0
      );
    case "quote":
      return (block.title?.length ?? 0) + block.text.length;
    case "code_block":
      return block.code.length;
    case "table":
      return (
        (block.caption?.length ?? 0) +
        block.headers.reduce((s, h) => s + h.length, 0) +
        block.rows.reduce(
          (s, row) => s + row.reduce((rs, c) => rs + c.length, 0),
          0
        )
      );
    case "image":
      return (block.layout?.text?.length ?? 0) + (block.caption?.length ?? 0) + (block.alt?.length ?? 0);
    case "toc":
      return block.title?.length ?? 0;
    case "section_break":
      return block.label?.length ?? 0;
    case "divider":
    case "page_break":
      return 0;
    default:
      return assertNever(block, "countBlockChars");
  }
}

function buildVirtualOutlineFromItems(
  items: { block: DocBlock; startLine: number; endLine: number }[],
  numbering?: HeadingNumbering
): VirtualOutlineSection[] {
  if (items.length === 0) return [];

  const computedDisplay = numbering?.enabled
    ? computeHeadingDisplay(
        items.map((x) => x.block),
        numbering
      )
    : null;

  const sections: VirtualOutlineSection[] = [];

  const firstHeadingIdx = items.findIndex((x) => x.block.type === "heading");
  const preambleEndIdx = firstHeadingIdx === -1 ? items.length : firstHeadingIdx;
  if (preambleEndIdx > 0) {
    const preSlice = items.slice(0, preambleEndIdx);
    const titleBlock = preSlice.find((x) => x.block.type === "title")?.block;
    const preTitle =
      titleBlock && titleBlock.type === "title" && titleBlock.text.trim()
        ? titleBlock.text.trim()
        : "文档头部";
    sections.push({
      sectionId: "__preamble__",
      level: 0,
      displayNumber: "",
      title: preTitle,
      displayTitle: preTitle,
      startLine: preSlice[0].startLine,
      endLine: preSlice[preSlice.length - 1].endLine,
      blockCount: preSlice.length,
      charCount: preSlice.reduce((sum, x) => sum + countBlockChars(x.block), 0),
      blockIds: preSlice.map((x) => x.block.id),
    });
  }

  for (let i = 0; i < items.length; i++) {
    const cur = items[i];
    if (cur.block.type !== "heading") continue;

    const h = cur.block;
    let endIdx = items.length - 1;
    for (let j = i + 1; j < items.length; j++) {
      const nextBlock = items[j].block;
      if (nextBlock.type === "heading" && nextBlock.level <= h.level) {
        endIdx = j - 1;
        break;
      }
    }

    const slice = items.slice(i, endIdx + 1);
    const displayEntry = computedDisplay?.get(h.id);
    const displayNumber = numbering?.enabled
      ? displayEntry?.prefix ?? ""
      : h.numPrefix ?? "";
    const cleanTitle = numbering?.enabled
      ? displayEntry?.text ?? h.text
      : h.text;
    const displayTitle = `${displayNumber}${cleanTitle}`;
    sections.push({
      sectionId: h.id,
      level: h.level,
      displayNumber,
      numPrefix: displayNumber || undefined,
      title: cleanTitle,
      displayTitle,
      startLine: slice[0].startLine,
      endLine: slice[slice.length - 1].endLine,
      blockCount: slice.length,
      charCount: slice.reduce((sum, x) => sum + countBlockChars(x.block), 0),
      blockIds: slice.map((x) => x.block.id),
    });
  }

  return sections;
}

/**
 * Build a virtual section outline directly from `blocks + lineMap` (without re-parsing XML),
 * computing `displayNumber` via `computeHeadingNumbers` when `numbering` is supplied.
 */
export function buildVirtualOutlineFromAst(
  blocks: DocBlock[],
  lineMap: Map<string, [number, number]>,
  numbering?: HeadingNumbering
): VirtualOutlineSection[] {
  if (blocks.length === 0) return [];
  const items = blocks.map((block) => {
    const span = lineMap.get(block.id);
    return {
      block,
      startLine: span ? span[0] : 0,
      endLine: span ? span[1] : 0,
    };
  });
  return buildVirtualOutlineFromItems(items, numbering);
}

/**
 * Locate the 1-based `[startLine, endLine]` span for a section or single block ID
 * directly from `blocks + lineMap`.
 */
export function findLineRangeInAst(
  blocks: DocBlock[],
  lineMap: Map<string, [number, number]>,
  sectionId: string,
  numbering?: HeadingNumbering
): { startLine: number; endLine: number } | null {
  const outline = buildVirtualOutlineFromAst(blocks, lineMap, numbering);
  const sec = outline.find((s) => s.sectionId === sectionId);
  if (sec && sec.startLine > 0 && sec.endLine >= sec.startLine) {
    return { startLine: sec.startLine, endLine: sec.endLine };
  }
  const span = lineMap.get(sectionId);
  if (span && span[0] > 0 && span[1] >= span[0]) {
    return { startLine: span[0], endLine: span[1] };
  }
  return null;
}

/**
 * Build a virtual section outline over `doc.xml`, aligning positional ID-less elements
 * with `blocks` when provided and computing `displayNumber` when `numbering` is supplied.
 */
export function buildVirtualOutline(
  xml: string,
  blocks?: DocBlock[],
  numbering?: HeadingNumbering
): VirtualOutlineSection[] {
  const parsed = parseOdXmlInternal(xml);
  if (parsed.error) return [];

  const blockLookup = new Map<string, DocBlock>();
  if (blocks) {
    for (const b of blocks) {
      blockLookup.set(b.id, b);
    }
  }

  const canAlignByIndex =
    Boolean(blocks) &&
    parsed.items.length === blocks!.length &&
    parsed.items.every((it, idx) => it.block.type === blocks![idx].type);

  const items = parsed.items.map((item, idx) => ({
    block:
      blockLookup.get(item.block.id) ??
      (canAlignByIndex ? blocks![idx] : item.block),
    startLine: item.startLine,
    endLine: item.endLine,
  }));

  return buildVirtualOutlineFromItems(items, numbering);
}

export interface ReadOdXmlSliceOptions {
  writingRevision?: string;
  sectionId?: string;
  startLine?: number;
  endLine?: number;
  ast?: AstSliceContext;
}

export interface ReadOdXmlSliceResult {
  content: string;
  startLine: number;
  endLine: number;
  totalLines: number;
  /**
   * Optimistic-lock revision token:
   * - When `opts.sectionId` is provided: hash of **that section slice** (so edits to unrelated sections do not trigger false conflicts).
   * - When `opts.sectionId` is omitted: hash of the entire `doc.xml` document.
   */
  revision: string;
  /** Whole-document revision hash (always computed over full `doc.xml`) */
  docRevision: string;
  error?: string;
}

function findLineRangeForSectionOrBlock(
  xml: string,
  sectionId: string,
  ast?: AstSliceContext
): { startLine: number; endLine: number } | null {
  if (ast) {
    return findLineRangeInAst(
      ast.blocks,
      ast.lineMap,
      sectionId,
      ast.numbering
    );
  }
  const outline = buildVirtualOutline(xml);
  const sec = outline.find((s) => s.sectionId === sectionId);
  if (sec) {
    return { startLine: sec.startLine, endLine: sec.endLine };
  }
  const parsed = parseOdXmlInternal(xml);
  if (!parsed.error) {
    const blk = parsed.items.find((x) => x.block.id === sectionId);
    if (blk) {
      return { startLine: blk.startLine, endLine: blk.endLine };
    }
  }
  return null;
}

/**
 * Read a 1-based inclusive line slice or virtual section slice from `doc.xml`,
 * returning an optimistic-lock `revision` token scoped to the section (when `sectionId`
 * is specified) or to the whole document (otherwise), plus `docRevision`.
 */
export function readOdXmlSlice(
  xml: string,
  opts?: ReadOdXmlSliceOptions
): ReadOdXmlSliceResult {
  const normXml = xml.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const lines = normXml.split("\n");
  const totalLines = lines.length;
  const docRevision = computeOdXmlRevision(normXml, opts?.writingRevision);

  let startLine = 1;
  let endLine = totalLines;
  let sectionRange: { startLine: number; endLine: number } | null = null;

  if (opts?.sectionId) {
    sectionRange = findLineRangeForSectionOrBlock(
      normXml,
      opts.sectionId,
      opts.ast
    );
    if (!sectionRange) {
      return {
        content: "",
        startLine: 0,
        endLine: 0,
        totalLines,
        revision: docRevision,
        docRevision,
        error: `未找到指定的章节或区块 ID: "${opts.sectionId}"`,
      };
    }
    startLine = sectionRange.startLine;
    endLine = sectionRange.endLine;
  }

  if (opts?.startLine !== undefined) {
    startLine = Math.max(startLine, Math.floor(opts.startLine));
  }
  if (opts?.endLine !== undefined) {
    endLine = Math.min(endLine, Math.floor(opts.endLine));
  }

  startLine = Math.max(1, Math.min(startLine, totalLines));
  endLine = Math.max(startLine, Math.min(endLine, totalLines));

  const content = lines.slice(startLine - 1, endLine).join("\n");
  const revision = sectionRange
    ? computeOdXmlRevision(
        lines
          .slice(sectionRange.startLine - 1, sectionRange.endLine)
          .join("\n"),
        opts?.writingRevision && JSON.stringify([opts.writingRevision, opts.sectionId])
      )
    : docRevision;

  return {
    content,
    startLine,
    endLine,
    totalLines,
    revision,
    docRevision,
  };
}

/**
 * Convenience helper for reading an XML slice using precomputed `blocks + lineMap`.
 */
export function readOdXmlSliceFromAst(
  xml: string,
  blocks: DocBlock[],
  lineMap: Map<string, [number, number]>,
  opts?: Omit<ReadOdXmlSliceOptions, "ast">,
  numbering?: HeadingNumbering
): ReadOdXmlSliceResult {
  return readOdXmlSlice(xml, {
    ...opts,
    ast: { blocks, lineMap, numbering },
  });
}
