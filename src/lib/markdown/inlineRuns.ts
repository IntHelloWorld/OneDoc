import type { TextRun } from "../../types/document";

type RunStyle = Omit<TextRun, "text">;

function buildRun(text: string, style: RunStyle): TextRun {
  const run: TextRun = { text };
  if (style.bold) run.bold = true;
  if (style.italic) run.italic = true;
  if (style.underline) run.underline = true;
  if (style.code) run.code = true;
  if (style.color) run.color = style.color;
  return run;
}

function sameRunStyle(a: TextRun, b: TextRun): boolean {
  return (
    Boolean(a.bold) === Boolean(b.bold) &&
    Boolean(a.italic) === Boolean(b.italic) &&
    Boolean(a.underline) === Boolean(b.underline) &&
    Boolean(a.code) === Boolean(b.code) &&
    (a.color || "") === (b.color || "")
  );
}

function coalesceRuns(runs: TextRun[]): TextRun[] {
  const merged: TextRun[] = [];
  for (const r of runs) {
    if (!r.text) continue;
    const prev = merged[merged.length - 1];
    if (prev && sameRunStyle(prev, r)) {
      prev.text += r.text;
    } else {
      merged.push(buildRun(r.text, r));
    }
  }
  return merged;
}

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
  const openRe = new RegExp(`<${tagName}(?:\\s[^>]*)?>`, "gi");
  const closeRe = new RegExp(`</${tagName}>`, "gi");
  let depth = 1;
  let pos = startAfterOpen;

  while (pos < input.length) {
    openRe.lastIndex = pos;
    closeRe.lastIndex = pos;
    const nextOpen = openRe.exec(input);
    const nextClose = closeRe.exec(input);
    if (!nextClose) return null;

    if (nextOpen && nextOpen.index < nextClose.index) {
      depth++;
      pos = openRe.lastIndex;
    } else {
      depth--;
      if (depth === 0) {
        return { innerEnd: nextClose.index, afterClose: closeRe.lastIndex };
      }
      pos = closeRe.lastIndex;
    }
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

function parseInlineSegment(input: string, style: RunStyle): TextRun[] {
  const out: TextRun[] = [];
  let plainBuf = "";
  let i = 0;

  const flushPlain = () => {
    if (plainBuf) {
      out.push(buildRun(plainBuf, style));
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
        out.push(buildRun(input.slice(i + 1, end), { ...style, code: true }));
        i = end + 1;
        continue;
      }
    }

    // HTML underline tag <u>...</u>
    if (ch === "<") {
      const uOpen = input.slice(i).match(/^<u(?:\s+[^>]*)?>/i);
      if (uOpen) {
        const match = findMatchingTagClose(input, i + uOpen[0].length, "u");
        if (match) {
          flushPlain();
          const inner = input.slice(i + uOpen[0].length, match.innerEnd);
          out.push(...parseInlineSegment(inner, { ...style, underline: true }));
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
            ...parseInlineSegment(inner, color ? { ...style, color } : style)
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
            ...parseInlineSegment(inner, { ...style, bold: true, italic: true })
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
          out.push(...parseInlineSegment(inner, { ...style, bold: true }));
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
          out.push(...parseInlineSegment(inner, { ...style, italic: true }));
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

export function parseInlineRuns(input: string): TextRun[] {
  const runs = coalesceRuns(parseInlineSegment(input, {}));
  return runs.length > 0 ? runs : [{ text: input }];
}

export function runsToMarkdown(runs: TextRun[]): string {
  return runs
    .map((r) => {
      let t = r.text;
      if (r.code) {
        t = `\`${t}\``;
      } else if (r.bold && r.italic) {
        t = `***${t}***`;
      } else if (r.bold) {
        t = `**${t}**`;
      } else if (r.italic) {
        t = `*${t}*`;
      }

      if (r.underline) {
        t = `<u>${t}</u>`;
      }
      if (r.color) {
        t = `<span style="color:${r.color}">${t}</span>`;
      }
      return t;
    })
    .join("");
}
