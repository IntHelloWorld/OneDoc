import type { DocBlock } from "../model";

const heading = /^(#{1,3})[ \t]/;
const listMarker = /^([ \t]*)([-+*]|[0-9]{1,9}[.)])[ \t]/;
const fence = /^[ \t]*(`{3,}|~{3,})/;
const thematicBreak = (line: string) => /^(?:-{3,}|\*{3,}|_{3,})$/.test(line.replace(/[ \t]/g, ""));
const endFence = /^[ \t]*(`{3,}|~{3,})[ \t]*$/;
const markup = /!\[|\]\(|\]\[|[<>`]|\*\*|__|~~/;
const literal = "部分 Markdown 标记已按原文保留。";
const capacity = "内容超出结构识别上限，已按原文保留。";

function tableCells(line: string): string[] | undefined {
  // An escaped separator or inline code can make a naive split change the data.
  if (line.includes("\\|") || line.includes("`")) return;
  const left = line.trimStart().startsWith("|") ? line.indexOf("|") + 1 : 0;
  const right = line.trimEnd().endsWith("|") ? line.lastIndexOf("|") : line.length;
  if (left > right) return;
  const cells = line.slice(left, right).split("|", 64);
  if (cells.length > 63) return;
  return cells.map((cell, i) => {
    // Only one ASCII space adjacent to a pipe is syntactic padding.
    const before = (i > 0 || left > 0) && cell.startsWith(" ");
    const after = (i < cells.length - 1 || right < line.length) && cell.endsWith(" ");
    return cell.slice(before ? 1 : 0, after ? -1 : undefined);
  });
}

function table(lines: string[], start: number, end: number): string[][] | undefined {
  // The divider is syntax. A native table needs at least one data row.
  if (end - start < 3 || end - start > 1001) return;
  const header = tableCells(lines[start]);
  const divider = tableCells(lines[start + 1]);
  if (!header || !divider || divider.length !== header.length ||
    !divider.every(cell => /^:?-{3,}:?$/.test(cell.trim()))) return;
  const rows = [header];
  for (let i = start + 2; i < end; i++) {
    const cells = tableCells(lines[i]);
    if (!cells || cells.length !== header.length) return;
    rows.push(cells);
  }
  return rows;
}

/** Parse inert clipboard text. The editor validates the combined document before applying it. */
export function parsePaste(
  text: string,
  format: "plain" | "markdown",
  nextId: () => string,
): { blocks: DocBlock[]; warnings: string[] } {
  if (!text) return { blocks: [], warnings: [] };
  const lines = text.split(/\r\n?|\n/, 10_001);
  if (lines.length > 10_000) {
    return {
      blocks: [{ type: "paragraph", id: nextId(), text: text.replace(/\r\n?/g, "\n") }],
      warnings: [capacity],
    };
  }
  const blocks: DocBlock[] = [];
  const warnings = new Set<string>();
  // Reserve one paragraph per line, charging only additional list and table elements.
  let remaining = 100_000 - lines.length;
  const paragraphs = (start: number, end: number) => {
    for (let i = start; i < end; i++) {
      blocks.push({ type: "paragraph", id: nextId(), text: lines[i] });
    }
  };
  if (format === "plain") {
    paragraphs(0, lines.length);
    return { blocks, warnings: [] };
  }

  let i = 0;
  while (i < lines.length) {
    const start = i;
    const line = lines[i++];
    const opening = fence.exec(line)?.[1];
    if (opening) {
      while (i < lines.length) {
        const closing = endFence.exec(lines[i++])?.[1];
        if (closing && closing[0] === opening[0] && closing.length >= opening.length) break;
      }
      warnings.add("代码块已按原文保留。");
      paragraphs(start, i);
      continue;
    }

    if (thematicBreak(line)) {
      warnings.add(literal);
      paragraphs(start, i);
      continue;
    }
    if (markup.test(line)) warnings.add(literal);
    const prefix = heading.exec(line);
    if (prefix) {
      const level = prefix[1].length;
      if (level === 1 || level === 2 || level === 3) {
        blocks.push({ type: "heading", id: nextId(), level, text: line.slice(prefix[0].length) });
        continue;
      }
    }

    const first = listMarker.exec(line);
    if (first) {
      const ordered = first[2].length > 1;
      const items: string[] = [];
      let unsupported = false;
      let renumber = false;
      i = start;
      while (i < lines.length) {
        const marker = listMarker.exec(lines[i]);
        if (!marker || thematicBreak(lines[i]) || (!marker[1] && (marker[2].length > 1) !== ordered)) break;
        const item = lines[i++].slice(marker[0].length);
        if (marker[1] || /^\[[ xX]\](?:[ \t]|$)/.test(item)) unsupported = true;
        if (ordered && marker[2].slice(0, -1) !== String(items.length + 1)) renumber = true;
        if (markup.test(item)) warnings.add(literal);
        items.push(item);
      }
      if (unsupported || items.length > 1000 || remaining < 1) {
        warnings.add(unsupported ? "缩进列表和任务列表已按原文保留。" : capacity);
        paragraphs(start, i);
      } else {
        if (renumber) warnings.add("有序列表将从 1 开始连续编号。");
        remaining--;
        blocks.push({ type: "list", id: nextId(), ordered, items });
      }
      continue;
    }

    if (line.includes("|")) {
      while (i < lines.length && lines[i].includes("|") &&
        !fence.test(lines[i]) && !heading.test(lines[i]) && !listMarker.test(lines[i])) {
        if (markup.test(lines[i])) warnings.add(literal);
        i++;
      }
      const rows = table(lines, start, i);
      const cost = rows ? rows.length * (rows[0].length - 1) : 0;
      if (!rows || cost > remaining) {
        warnings.add(rows ? capacity : "无法识别的竖线表格已按原文保留，请检查表头、分隔行和列数。");
        paragraphs(start, i);
      } else {
        remaining -= cost;
        blocks.push({ type: "table", id: nextId(), rows, caption: "" });
      }
      continue;
    }

    if (/^[ \t]*(?:[#>]|-{3,}|={3,})/.test(line)) warnings.add(literal);
    paragraphs(start, i);
  }
  return { blocks, warnings: [...warnings] };
}
