import type { TextRun } from "../../types/document";
import { assertRunFormatting, mergeRuns } from "../odxml/inlineRuns";
import { hasRunTypography } from "../odxml/runTypography";

type RunStyle = Omit<TextRun, "text" | "math">;

function findClosingDelimiter(input: string, fromIndex: number, delim: string): number {
  let i = fromIndex;
  while (i <= input.length - delim.length) {
    if (input[i] === "\\") {
      i += 2;
      continue;
    }
    if (input[i] === "`") {
      const endCode = input.indexOf("`", i + 1);
      if (endCode !== -1) {
        i = endCode + 1;
        continue;
      }
    }
    if (input.startsWith(delim, i)) {
      // Single '*' should not match inside '**' unless there are odd stars at end (e.g. '**a***')
      if (delim === "*") {
        const prevStar = i > fromIndex && input[i - 1] === "*";
        const nextStar = input[i + 1] === "*";
        if (!prevStar && !nextStar) {
          return i;
        }
        if (nextStar && !prevStar) {
          // Skip paired '**...**' inside '*...*'
          const innerBoldClose = findClosingDelimiter(input, i + 2, "**");
          if (innerBoldClose !== -1) {
            i = innerBoldClose + 2;
            continue;
          }
        }
      } else {
        return i;
      }
    }
    i++;
  }
  return -1;
}

function findMatchingTagClose(input: string, startAfterOpen: number, tagName: string): {
  innerEnd: number;
  afterClose: number;
} | null {
  // Literal tags inside code spans do not affect the surrounding markup.
  const token = new RegExp("`[^`]+`|<" + tagName + "(?:\\s[^>]*)?>|</" + tagName + ">", "gi");
  token.lastIndex = startAfterOpen;
  let depth = 1;
  for (let part = token.exec(input); part; part = token.exec(input)) {
    if (part[0].startsWith("`")) continue;
    depth += part[0].startsWith("</") ? -1 : 1;
    if (depth === 0) return { innerEnd: part.index, afterClose: token.lastIndex };
  }
  return null;
}

function extractColorFromSpanAttrs(attrs: string): string | undefined {
  const styleMatch = attrs.match(/style\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
  const styleBody = styleMatch?.[1] ?? styleMatch?.[2] ?? "";
  if (!styleBody) return undefined;
  const colorMatch = styleBody.match(/(?:^|;)\s*color\s*:\s*([^;]+)/i);
  const raw = colorMatch?.[1]?.trim();
  if (!raw) return undefined;
  return raw;
}

function parseInlineSegment(input: string, style: RunStyle, allowSuperscript: boolean): TextRun[] {
  const out: TextRun[] = [];
  let plainBuf = "";
  let i = 0;

  const flushPlain = () => {
    if (plainBuf) {
      out.push({ text: plainBuf, ...style });
      plainBuf = "";
    }
  };

  while (i < input.length) {
    const ch = input[i];

    // Inline code span
    if (ch === "`") {
      const end = input.indexOf("`", i + 1);
      if (end > i + 1) {
        flushPlain();
        out.push({ text: input.slice(i + 1, end), ...style, code: true });
        i = end + 1;
        continue;
      }
    }

    // Only recognized inline marks affect text. Never render raw HTML.
    if (ch === "<") {
      const mark = input.slice(i).match(/^<(u|sup)(?:\s+[^>]*)?>/i);
      if (mark && (allowSuperscript || mark[1].toLowerCase() === "u")) {
        const tag = mark[1].toLowerCase();
        const start = i + mark[0].length;
        const match = findMatchingTagClose(input, start, tag);
        if (match) {
          flushPlain();
          const inner = input.slice(start, match.innerEnd);
          out.push(...parseInlineSegment(inner, {
            ...style, [tag === "u" ? "underline" : "superscript"]: true,
          }, allowSuperscript));
          i = match.afterClose;
          continue;
        }
      }

      // HTML <span style="color:...">...</span> (plus safe fallback preserving text)
      const spanOpen = input.slice(i).match(/^<span(\b[^>]*)>/i);
      if (spanOpen) {
        const match = findMatchingTagClose(input, i + spanOpen[0].length, "span");
        if (match) {
          flushPlain();
          const color = extractColorFromSpanAttrs(spanOpen[1] ?? "");
          const inner = input.slice(i + spanOpen[0].length, match.innerEnd);
          out.push(
            ...parseInlineSegment(inner, color ? { ...style, color } : style, allowSuperscript)
          );
          i = match.afterClose;
          continue;
        }
      }
    }

    // ***bold+italic***
    if (input.startsWith("***", i)) {
      const close = findClosingDelimiter(input, i + 3, "***");
      if (close > i + 3) {
        const inner = input.slice(i + 3, close);
        if (inner.trim().length > 0 && !(inner.startsWith(" ") && inner.endsWith(" "))) {
          flushPlain();
          out.push(
            ...parseInlineSegment(inner, { ...style, bold: true, italic: true }, allowSuperscript)
          );
          i = close + 3;
          continue;
        }
      }
    }

    // **bold**
    if (input.startsWith("**", i)) {
      const close = findClosingDelimiter(input, i + 2, "**");
      if (close > i + 2) {
        const inner = input.slice(i + 2, close);
        if (inner.trim().length > 0 && !(inner.startsWith(" ") && inner.endsWith(" "))) {
          flushPlain();
          out.push(...parseInlineSegment(inner, { ...style, bold: true }, allowSuperscript));
          i = close + 2;
          continue;
        }
      }
    }

    // *italic*
    if (ch === "*") {
      const close = findClosingDelimiter(input, i + 1, "*");
      if (close > i + 1) {
        const inner = input.slice(i + 1, close);
        if (!/^\s/.test(inner) && !/\s$/.test(inner)) {
          flushPlain();
          out.push(...parseInlineSegment(inner, { ...style, italic: true }, allowSuperscript));
          i = close + 1;
          continue;
        }
      }
    }

    plainBuf += ch;
    i++;
  }

  flushPlain();
  return out;
}

// The legacy Word table compiler handles Markdown marks but treats sup tags
// as literal text. Structured cell runs already encode superscript explicitly.
export function parseLegacyCellRuns(input: string): TextRun[] {
  return mergeRuns(parseInlineSegment(input, {}, false));
}

export function parseInlineRuns(input: string): TextRun[] {
  const runs = mergeRuns(parseInlineSegment(input, {}, true));
  return runs.length > 0 ? runs : [{ text: input }];
}

function emphasis(run: TextRun): string {
  return (run.bold ? "**" : "") + (run.italic ? "*" : "");
}

function markdownRun(r: TextRun, marker: string): string {
  assertRunFormatting(r);
  const plain = r.code ? "`" + r.text + "`" : r.text;
  let text = marker + plain + marker;
  if (r.superscript) text = "<sup>" + text + "</sup>";
  if (r.underline) text = "<u>" + text + "</u>";
  if (r.color) text = '<span style="color:' + r.color + '">' + text + "</span>";
  return text;
}

export function runsToMarkdown(runs: TextRun[]): string {
  assertMarkdownTypography(runs);
  const output: string[] = [];
  for (let start = 0; start < runs.length;) {
    const marker = emphasis(runs[start]);
    let end = start + 1;
    while (marker && end < runs.length && emphasis(runs[end]) === marker) end++;
    const group = runs.slice(start, end);
    // Adjacent fragments can end or start with a space. Closing emphasis
    // before a raised digit would leave stray asterisks on the next parse.
    if (group.length > 1 && group.some(run => run.superscript)) {
      output.push(marker, group.map(run => markdownRun(run, "")).join(""), marker);
    } else {
      for (const run of group) output.push(markdownRun(run, marker));
    }
    start = end;
  }
  return output.join("");
}

export function assertMarkdownTypography(runs: TextRun[]): void {
  if (hasRunTypography(runs)) {
    throw new Error("Markdown 无法保留局部字体与间距，请使用 .od 文档");
  }
}
