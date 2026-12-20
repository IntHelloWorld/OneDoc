import type { DocBlock, DocDocument, TextRun } from "../types/document";
import { withHeadingRuns } from "./headingRuns";
import { mergeRuns } from "./odxml/inlineRuns";
import { assertPictureLayout } from "./odxml/pictureLayout";
import { assertNever } from "./assertNever";
import { editTableGrid, replaceTableCellRanges } from "./tableGrid";

export type MatchField =
  | "title"
  | "subtitle"
  | "heading"
  | "paragraph"
  | "quote_title"
  | "quote_text"
  | "list_item"
  | "code"
  | "table_caption"
  | "table_header"
  | "table_cell"
  | "image_text"
  | "image_caption";

export interface FindMatch {
  id: string;
  blockId: string;
  field: MatchField;
  itemIndex?: number;
  colIndex?: number;
  start: number;
  end: number;
}

export function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function replaceTextCount(
  source: string,
  find: string,
  replace: string,
  caseSensitive: boolean
): { next: string; count: number } {
  if (!find || !source) return { next: source, count: 0 };
  const flags = caseSensitive ? "g" : "gi";
  const re = new RegExp(escapeRegExp(find), flags);
  let count = 0;
  const next = source.replace(re, () => {
    count++;
    return replace;
  });
  return { next, count };
}

export function findAllRanges(
  text: string,
  query: string,
  caseSensitive: boolean
): { start: number; end: number }[] {
  if (!text || !query) return [];
  const re = new RegExp(escapeRegExp(query), caseSensitive ? "g" : "gi");
  const ranges: { start: number; end: number }[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (m[0].length === 0) break;
    ranges.push({ start: m.index, end: m.index + m[0].length });
  }
  return ranges;
}

// Text search can cross ordinary styling boundaries, but must neither match
// within an equation or bound value nor join its two sides. Keep document offsets.
function findRunRanges(runs: TextRun[], query: string, caseSensitive: boolean) {
  let text = "";
  let offset = 0;
  const ranges: { start: number; end: number }[] = [];
  const flush = () => {
    for (const { start, end } of findAllRanges(text, query, caseSensitive)) {
      ranges.push({ start: offset + start, end: offset + end });
    }
    offset += text.length;
    text = "";
  };
  for (const run of runs) {
    if (run.math || run.fieldRef !== undefined) {
      flush();
      offset += run.text.length;
    } else {
      text += run.text;
    }
  }
  flush();
  return ranges;
}

export function collectDocumentMatches(
  doc: DocDocument,
  query: string,
  caseSensitive: boolean
): FindMatch[] {
  const trimmed = query.trim();
  if (!trimmed) return [];

  const matches: FindMatch[] = [];
  const pushFromText = (
    text: string | TextRun[] | undefined,
    blockId: string,
    field: MatchField,
    itemIndex?: number,
    colIndex?: number
  ) => {
    if (!text) return;
    const ranges = Array.isArray(text)
      ? findRunRanges(text, query, caseSensitive)
      : findAllRanges(text, query, caseSensitive);
    ranges.forEach((r, idx) => {
      matches.push({
        id: `${blockId}:${field}:${itemIndex ?? ""}:${colIndex ?? ""}:${idx}`,
        blockId,
        field,
        itemIndex,
        colIndex,
        start: r.start,
        end: r.end,
      });
    });
  };

  for (const b of doc.blocks) {
    switch (b.type) {
      case "title":
        pushFromText(b.text, b.id, "title");
        break;
      case "subtitle":
        pushFromText(b.text, b.id, "subtitle");
        break;
      case "heading":
        pushFromText(b.text, b.id, "heading");
        break;
      case "paragraph":
        if (b.artwork?.kind !== "inline") pushFromText(b.runs, b.id, "paragraph");
        break;
      case "quote":
        pushFromText(b.title, b.id, "quote_title");
        pushFromText(b.text, b.id, "quote_text");
        break;
      case "list":
        b.items.forEach((runs, idx) => {
          pushFromText(runs, b.id, "list_item", idx);
        });
        break;
      case "code_block":
        pushFromText(b.code, b.id, "code");
        break;
      case "table":
        pushFromText(b.caption, b.id, "table_caption");
        b.headers.forEach((h, ci) => {
          const text = b.headerRuns?.[ci]?.length
            ? b.headerRuns[ci]
            : h;
          pushFromText(text, b.id, "table_header", undefined, ci);
        });
        b.rows.forEach((row, ri) => {
          row.forEach((cell, ci) => {
            const text = b.rowRuns?.[ri]?.[ci]?.length
              ? b.rowRuns[ri][ci]
              : cell;
            pushFromText(text, b.id, "table_cell", ri, ci);
          });
        });
        break;
      case "image":
        pushFromText(b.layout?.text, b.id, "image_text");
        pushFromText(b.caption, b.id, "image_caption");
        break;
      case "divider":
      case "page_break":
      case "toc":
      case "section_break":
        break;
      default:
        assertNever(b, "collectDocumentMatches");
    }
  }

  return matches;
}

export function replaceInRuns(
  runs: TextRun[],
  start: number,
  end: number,
  replacement: string
): TextRun[] {
  const next: TextRun[] = [];
  let pos = 0;
  let inserted = false;

  for (const run of runs) {
    const runStart = pos;
    const runEnd = pos + run.text.length;
    pos = runEnd;

    if (runEnd <= start || runStart >= end) {
      next.push(run);
      continue;
    }
    if (run.math) throw new Error("请在公式编辑器中修改公式");

    const localStart = Math.max(0, start - runStart);
    const localEnd = Math.min(run.text.length, end - runStart);
    const before = run.text.slice(0, localStart);
    const after = run.text.slice(localEnd);

    if (!inserted) {
      inserted = true;
      const mergedText = `${before}${replacement}${after}`;
      if (mergedText.length > 0) {
        next.push({ ...run, text: mergedText });
      }
    } else {
      const remaining = `${before}${after}`;
      if (remaining.length > 0) {
        next.push({ ...run, text: remaining });
      }
    }
  }

  return next.length > 0 ? next : [{ text: "" }];
}

function editPictureText(image: Extract<DocBlock, { type: "image" }>, edit: (value: string) => string) {
  if (!image.layout?.text) return image;
  const { text, ...layout } = image.layout;
  const next = edit(text);
  if (next === text) return image;
  const updated = { ...image, layout: next ? { ...layout, text: next } : layout };
  assertPictureLayout(updated);
  return updated;
}

export function applySingleMatchReplace(
  doc: DocDocument,
  match: FindMatch,
  replacement: string
): DocDocument {
  const spliceText = (src: string) =>
    `${src.slice(0, match.start)}${replacement}${src.slice(match.end)}`;

  const nextBlocks: DocBlock[] = doc.blocks.map((b) => {
    if (b.id !== match.blockId) return b;

    switch (b.type) {
      case "title":
      case "subtitle":
        return { ...b, text: spliceText(b.text) };
      case "heading":
        return b.runs
          ? withHeadingRuns(b, replaceInRuns(b.runs, match.start, match.end, replacement))
          : { ...b, text: spliceText(b.text) };
      case "paragraph":
        if (b.artwork?.kind === "inline") return b;
        return {
          ...b,
          runs: replaceInRuns(b.runs, match.start, match.end, replacement),
        };
      case "quote":
        if (match.field === "quote_title" && b.title !== undefined) {
          return { ...b, title: spliceText(b.title) };
        }
        return { ...b, text: spliceText(b.text) };
      case "list": {
        const idx = match.itemIndex ?? -1;
        return {
          ...b,
          items: b.items.map((runs, i) =>
            i === idx ? replaceInRuns(runs, match.start, match.end, replacement) : runs
          ),
        };
      }
      case "code_block":
        return { ...b, code: spliceText(b.code) };
      case "table": {
        if (match.field === "table_caption" && b.caption !== undefined) {
          return { ...b, caption: spliceText(b.caption) };
        }
        if (b.grid !== undefined) {
          const row = match.field === "table_header" && b.headers.length > 0
            ? 0
            : match.field === "table_cell" && match.itemIndex !== undefined && match.itemIndex >= 0
              ? match.itemIndex + Number(b.headers.length > 0)
              : undefined;
          return editTableGrid(b, (cell, _text, runs) => {
            if (cell.row !== row || cell.col !== match.colIndex) return;
            return replaceTableCellRanges(runs, [match], replacement);
          });
        }
        if (match.field === "table_header" && match.colIndex !== undefined) {
          const ci = match.colIndex;
          const nextHeaderRuns = b.headerRuns
            ? b.headerRuns.map((runs, idx) =>
                idx === ci
                  ? replaceInRuns(runs, match.start, match.end, replacement)
                  : runs
              )
            : undefined;
          const nextHeaders = b.headers.map((h, idx) => {
            if (idx !== ci) return h;
            if (nextHeaderRuns?.[ci]) {
              return nextHeaderRuns[ci].map((r) => r.text).join("");
            }
            return spliceText(h);
          });
          return {
            ...b,
            headers: nextHeaders,
            ...(nextHeaderRuns ? { headerRuns: nextHeaderRuns } : {}),
          };
        }
        if (
          match.field === "table_cell" &&
          match.itemIndex !== undefined &&
          match.colIndex !== undefined
        ) {
          const ri = match.itemIndex;
          const ci = match.colIndex;
          const nextRowRuns = b.rowRuns
            ? b.rowRuns.map((row, rIdx) =>
                rIdx === ri
                  ? row.map((runs, cIdx) =>
                      cIdx === ci
                        ? replaceInRuns(runs, match.start, match.end, replacement)
                        : runs
                    )
                  : row
              )
            : undefined;
          const nextRows = b.rows.map((row, rIdx) =>
            rIdx === ri
              ? row.map((cell, cIdx) => {
                  if (cIdx !== ci) return cell;
                  if (nextRowRuns?.[ri]?.[ci]) {
                    return nextRowRuns[ri][ci].map((r) => r.text).join("");
                  }
                  return spliceText(cell);
                })
              : row
          );
          return {
            ...b,
            rows: nextRows,
            ...(nextRowRuns ? { rowRuns: nextRowRuns } : {}),
          };
        }
        return b;
      }
      case "image":
        if (match.field === "image_text") return editPictureText(b, spliceText);
        if (match.field === "image_caption" && b.caption !== undefined) {
          return { ...b, caption: spliceText(b.caption) };
        }
        return b;
      case "divider":
      case "page_break":
      case "toc":
      case "section_break":
        return b;
      default:
        return assertNever(b, "applySingleMatchReplace");
    }
  });

  const titleBlock = nextBlocks.find((b) => b.type === "title");
  return {
    ...doc,
    title: titleBlock && titleBlock.type === "title" ? titleBlock.text : doc.title,
    blocks: nextBlocks,
  };
}

export function replaceAllInDocumentBlocks(
  doc: DocDocument,
  find: string,
  replace: string,
  caseSensitive: boolean
): { doc: DocDocument; totalCount: number } {
  if (!find) return { doc, totalCount: 0 };

  let totalCount = 0;
  const rep = (text: string): string => {
    const res = replaceTextCount(text, find, replace, caseSensitive);
    totalCount += res.count;
    return res.next;
  };

  // Search the same text as collectDocumentMatches, even across explicit
  // font boundaries. Each new fragment inherits its first matched character.
  const repRuns = (runs: TextRun[]): TextRun[] => {
    const ranges = findRunRanges(runs, find, caseSensitive);
    if (!ranges.length) return runs;
    totalCount += ranges.length;
    let offset = 0;
    let next = 0;
    let skipTo = 0;
    const updated = runs.map(run => {
      const start = offset;
      offset += run.text.length;
      if (run.math || run.fieldRef !== undefined) return run;
      let text = "";
      while (next < ranges.length && ranges[next].start < offset) {
        const match = ranges[next++];
        text += run.text.slice(Math.max(0, skipTo - start), match.start - start) + replace;
        skipTo = match.end;
      }
      return { ...run, text: text + run.text.slice(Math.max(0, skipTo - start)) };
    });
    const merged = mergeRuns(updated);
    return merged.length ? merged : [{ text: "" }];
  };
  const repCell = (text: string, runs?: TextRun[]) =>
    runs?.length ? runs.map(run => run.text).join("") : rep(text);

  const nextBlocks: DocBlock[] = doc.blocks.map((b) => {
    switch (b.type) {
      case "title":
      case "subtitle":
        return { ...b, text: rep(b.text) };
      case "heading": {
        if (!b.runs) return { ...b, text: rep(b.text) };
        const runs = repRuns(b.runs);
        return runs === b.runs ? b : withHeadingRuns(b, runs);
      }
      case "paragraph":
        return b.artwork?.kind === "inline" ? b : { ...b, runs: repRuns(b.runs) };
      case "list":
        return { ...b, items: b.items.map(repRuns) };
      case "quote":
        return {
          ...b,
          ...(b.title !== undefined ? { title: rep(b.title) } : {}),
          text: rep(b.text),
        };
      case "code_block":
        return { ...b, code: rep(b.code) };
      case "table": {
        if (b.grid !== undefined) {
          const table = editTableGrid(b, (_cell, _text, runs) => {
            const ranges = findRunRanges(runs, find, caseSensitive);
            if (!ranges.length) return;
            totalCount += ranges.length;
            return replaceTableCellRanges(runs, ranges, replace);
          });
          return b.caption === undefined ? table : { ...table, caption: rep(b.caption) };
        }
        const headerRuns = b.headerRuns?.map(repRuns);
        const rowRuns = b.rowRuns?.map(row => row.map(repRuns));
        return {
          ...b,
          ...(b.caption !== undefined ? { caption: rep(b.caption) } : {}),
          headers: b.headers.map((text, col) => repCell(text, headerRuns?.[col])),
          rows: b.rows.map((row, i) => row.map((text, col) => repCell(text, rowRuns?.[i]?.[col]))),
          ...(headerRuns && { headerRuns }),
          ...(rowRuns && { rowRuns }),
        };
      }
      case "image":
        return {
          ...editPictureText(b, rep),
          ...(b.alt !== undefined ? { alt: rep(b.alt) } : {}),
          ...(b.caption !== undefined ? { caption: rep(b.caption) } : {}),
        };
      case "toc":
        return {
          ...b,
          ...(b.title !== undefined ? { title: rep(b.title) } : {}),
        };
      case "section_break":
        return {
          ...b,
          ...(b.headerText !== undefined ? { headerText: rep(b.headerText) } : {}),
          ...(b.footerText !== undefined ? { footerText: rep(b.footerText) } : {}),
          ...(b.label !== undefined ? { label: rep(b.label) } : {}),
        };
      case "divider":
      case "page_break":
        return b;
      default:
        return assertNever(b, "replaceAllInDocumentBlocks");
    }
  });

  if (totalCount === 0) {
    return { doc, totalCount: 0 };
  }

  const nextTitleBlock = nextBlocks.find((b) => b.type === "title");
  const nextTitle =
    nextTitleBlock && nextTitleBlock.type === "title"
      ? nextTitleBlock.text
      : doc.title;

  return {
    doc: { ...doc, title: nextTitle, blocks: nextBlocks },
    totalCount,
  };
}
