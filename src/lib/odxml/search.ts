import type { DocBlock } from "../../types/document";
import type { HeadingNumbering } from "../../types/style";
import { assertNever } from "../assertNever";
import { computeHeadingDisplay } from "../numbering/index";
import { resolveTableGrid } from "../tableGrid";
import { buildVirtualOutlineFromAst } from "./outlineSlice";

export function extractSearchSnippet(
  text: string,
  matchStart: number,
  matchLength: number,
  maxLen = 120
): string {
  const clean = text.replace(/\s+/g, " ");
  if (clean.length <= maxLen) return clean;
  const approxIdx = Math.max(0, Math.min(clean.length - 1, matchStart));
  const halfBefore = 40;
  const start = Math.max(0, approxIdx - halfBefore);
  const end = Math.min(clean.length, start + Math.max(maxLen, matchLength + 20));
  const prefix = start > 0 ? "..." : "";
  const suffix = end < clean.length ? "..." : "";
  return `${prefix}${clean.slice(start, end)}${suffix}`;
}

export interface DocumentSearchHit {
  line: number;
  sectionId: string | null;
  sectionTitle: string | null;
  snippet: string;
}

export function searchCurrentDocument(params: {
  xml: string;
  blocks: DocBlock[];
  lineMap: Map<string, [number, number]>;
  numbering: HeadingNumbering;
  corruptError: string | null;
  query: string;
  regex: boolean;
  caseSensitive: boolean;
  maxResults: number;
}): { hits: DocumentSearchHit[]; truncated: boolean; error?: string } {
  const {
    xml,
    blocks,
    lineMap,
    numbering,
    corruptError,
    query,
    regex,
    caseSensitive,
    maxResults,
  } = params;

  let matcherRe: RegExp | null = null;
  const needle = caseSensitive ? query : query.toLowerCase();
  if (regex) {
    try {
      matcherRe = new RegExp(query, caseSensitive ? "" : "i");
    } catch (e) {
      return {
        hits: [],
        truncated: false,
        error: `正则表达式语法错误: ${e instanceof Error ? e.message : String(e)}`,
      };
    }
  }

  const findMatch = (
    text: string
  ): { index: number; length: number } | null => {
    if (!text) return null;
    if (matcherRe) {
      const m = text.match(matcherRe);
      if (!m || m.index === undefined) return null;
      return { index: m.index, length: m[0].length };
    }
    const hay = caseSensitive ? text : text.toLowerCase();
    const idx = hay.indexOf(needle);
    return idx === -1 ? null : { index: idx, length: needle.length };
  };

  const hits: DocumentSearchHit[] = [];
  let truncated = false;

  const pushHit = (
    line: number,
    sectionId: string | null,
    sectionTitle: string | null,
    text: string,
    match: { index: number; length: number }
  ): boolean => {
    if (hits.length >= maxResults) {
      truncated = true;
      return false;
    }
    hits.push({
      line,
      sectionId,
      sectionTitle,
      snippet: extractSearchSnippet(text, match.index, match.length),
    });
    return true;
  };

  if (corruptError) {
    const rawLines = xml.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
    for (let i = 0; i < rawLines.length; i++) {
      const m = findMatch(rawLines[i]);
      if (m && !pushHit(i + 1, null, null, rawLines[i], m)) break;
    }
    return { hits, truncated };
  }

  const outline = buildVirtualOutlineFromAst(blocks, lineMap, numbering);
  const sectionById = new Map(outline.map((s) => [s.sectionId, s]));
  const headingDisplay = numbering.enabled
    ? computeHeadingDisplay(blocks, numbering)
    : null;

  const preambleSection = sectionById.get("__preamble__");
  let currentSectionId: string | null = preambleSection ? "__preamble__" : null;
  let currentSectionTitle: string | null = preambleSection?.displayTitle ?? null;

  for (const block of blocks) {
    if (block.type === "heading") {
      const sec = sectionById.get(block.id);
      if (sec) {
        currentSectionId = sec.sectionId;
        currentSectionTitle = sec.displayTitle;
      } else {
        const disp = headingDisplay?.get(block.id);
        const prefix = numbering.enabled ? disp?.prefix ?? "" : block.numPrefix ?? "";
        const cleanText = numbering.enabled ? disp?.text ?? block.text : block.text;
        currentSectionId = block.id;
        currentSectionTitle = `${prefix}${cleanText}`;
      }
    }

    const startLine = lineMap.get(block.id)?.[0] ?? 1;

    switch (block.type) {
      case "title":
      case "subtitle": {
        const m = findMatch(block.text);
        if (m && !pushHit(startLine, currentSectionId, currentSectionTitle, block.text, m)) {
          return { hits, truncated };
        }
        break;
      }
      case "heading": {
        const disp = headingDisplay?.get(block.id);
        const displayNumber = numbering.enabled
          ? disp?.prefix ?? ""
          : block.numPrefix ?? "";
        const cleanText = numbering.enabled
          ? disp?.text ?? block.text
          : block.text;
        const searchable = `${displayNumber}${cleanText}`;
        const m = findMatch(searchable);
        if (m && !pushHit(startLine, currentSectionId, currentSectionTitle, searchable, m)) {
          return { hits, truncated };
        }
        break;
      }
      case "paragraph": {
        if (block.artwork?.kind === "inline") break;
        const text = block.runs.map((r) => r.text).join("");
        const m = findMatch(text);
        if (m && !pushHit(startLine, currentSectionId, currentSectionTitle, text, m)) {
          return { hits, truncated };
        }
        break;
      }
      case "list": {
        for (let idx = 0; idx < block.items.length; idx++) {
          const itemText = block.items[idx].map((r) => r.text).join("");
          const m = findMatch(itemText);
          if (
            m &&
            !pushHit(
              startLine + 1 + idx,
              currentSectionId,
              currentSectionTitle,
              itemText,
              m
            )
          ) {
            return { hits, truncated };
          }
        }
        break;
      }
      case "quote": {
        const text = block.title ? `${block.title}: ${block.text}` : block.text;
        const m = findMatch(text);
        if (m && !pushHit(startLine, currentSectionId, currentSectionTitle, text, m)) {
          return { hits, truncated };
        }
        break;
      }
      case "code_block": {
        const codeLines = block.code.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
        for (let k = 0; k < codeLines.length; k++) {
          const m = findMatch(codeLines[k]);
          if (
            m &&
            !pushHit(
              startLine + k,
              currentSectionId,
              currentSectionTitle,
              codeLines[k],
              m
            )
          ) {
            return { hits, truncated };
          }
        }
        break;
      }
      case "table": {
        const grid = resolveTableGrid(block);
        const rowTextAt = (values: string[], index: number) =>
          (grid ? values.filter((_, col) => grid.cells[index][col]) : values).join(" | ");
        let rowOffset = 1;
        if (block.caption !== undefined && block.caption !== "") {
          const m = findMatch(block.caption);
          if (
            m &&
            !pushHit(
              startLine + rowOffset,
              currentSectionId,
              currentSectionTitle,
              block.caption,
              m
            )
          ) {
            return { hits, truncated };
          }
          rowOffset += 1;
        }
        if (block.headers.length > 0) {
          const headerLineText = rowTextAt(block.headers, 0);
          const m = findMatch(headerLineText);
          if (
            m &&
            !pushHit(
              startLine + rowOffset + 1,
              currentSectionId,
              currentSectionTitle,
              headerLineText,
              m
            )
          ) {
            return { hits, truncated };
          }
          rowOffset += 3;
        }
        rowOffset += 1; // <tbody>
        for (let r = 0; r < block.rows.length; r++) {
          const rowText = rowTextAt(block.rows[r], r + Number(block.headers.length > 0));
          const m = findMatch(rowText);
          if (
            m &&
            !pushHit(
              startLine + rowOffset + r,
              currentSectionId,
              currentSectionTitle,
              rowText,
              m
            )
          ) {
            return { hits, truncated };
          }
        }
        break;
      }
      case "image": {
        const text = [block.layout?.text, block.caption, block.alt, block.src]
          .filter(Boolean)
          .join(" | ");
        const m = findMatch(text);
        if (m && !pushHit(startLine, currentSectionId, currentSectionTitle, text, m)) {
          return { hits, truncated };
        }
        break;
      }
      case "toc": {
        const text = block.title ?? "目 录";
        const m = findMatch(text);
        if (m && !pushHit(startLine, currentSectionId, currentSectionTitle, text, m)) {
          return { hits, truncated };
        }
        break;
      }
      case "section_break": {
        const text = block.label ?? "";
        const m = findMatch(text);
        if (m && !pushHit(startLine, currentSectionId, currentSectionTitle, text, m)) {
          return { hits, truncated };
        }
        break;
      }
      case "divider":
      case "page_break":
        break;
      default:
        assertNever(block, "searchCurrentDocument");
    }
  }

  return { hits, truncated };
}
