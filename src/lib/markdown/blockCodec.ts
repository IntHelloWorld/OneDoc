import type { DocBlock, DocDocument, TextRun } from "../../types/document";

function uid(prefix = "b"): string {
  return `${prefix}-${Math.random().toString(36).slice(2, 10)}`;
}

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

function isTableSeparator(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes("|")) return false;
  return /^\|?(\s*:?-+:?\s*\|)+\s*:?-+:?\s*\|?$/.test(trimmed);
}

function splitTableRow(line: string): string[] {
  let s = line.trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|") && !s.endsWith("\\|")) s = s.slice(0, -1);

  const cells: string[] = [];
  let cur = "";
  let inCode = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === "\\" && s[i + 1] === "|") {
      cur += "|";
      i++;
      continue;
    }
    if (ch === "`") {
      inCode = !inCode;
      cur += ch;
      continue;
    }
    if (ch === "|" && !inCode) {
      cells.push(cur.trim());
      cur = "";
      continue;
    }
    cur += ch;
  }
  cells.push(cur.trim());
  return cells;
}

function parseTableAligns(sepLine: string): ("left" | "center" | "right")[] | undefined {
  const cols = splitTableRow(sepLine);
  let hasExplicitAlign = false;
  const aligns = cols.map((col): "left" | "center" | "right" => {
    const t = col.trim();
    const left = t.startsWith(":");
    const right = t.endsWith(":");
    if (left || right) hasExplicitAlign = true;
    if (left && right) return "center";
    if (right) return "right";
    return "left";
  });
  return hasExplicitAlign ? aligns : undefined;
}

function escapeTableCell(md: string): string {
  return md.replace(/\|/g, "\\|");
}

function hasAnyFormatting(runs: TextRun[]): boolean {
  return runs.some(
    (r) => Boolean(r.bold || r.italic || r.underline || r.code || r.color)
  );
}

function parseImageLine(
  line: string
): { alt: string; src: string; caption?: string } | null {
  const m = line.match(/^!\[([^\]]*)\]\((.+)\)\s*$/);
  if (!m) return null;
  const alt = m[1];
  let rawDest = m[2].trim();
  let caption: string | undefined;

  const titleMatch = rawDest.match(/^(.+?)\s+"([^"]*)"\s*$/);
  if (titleMatch) {
    rawDest = titleMatch[1].trim();
    caption = titleMatch[2];
  }
  if (rawDest.startsWith("<") && rawDest.endsWith(">")) {
    rawDest = rawDest.slice(1, -1);
  }
  return { alt, src: rawDest, caption };
}

function parseTocDirective(
  trimmed: string
): { title?: string; maxLevel?: 1 | 2 | 3 | 4 } | null {
  if (/^\[\[?TOC\]?\]$/i.test(trimmed)) {
    return { maxLevel: 3 };
  }
  const commentMatch = trimmed.match(/^<!--\s*toc(?:\s+([\s\S]*?))?\s*-->$/i);
  if (!commentMatch) return null;
  const body = (commentMatch[1] ?? "").trim();
  if (!body) return { maxLevel: 3 };

  if (body.startsWith("{")) {
    try {
      const parsed = JSON.parse(body) as Record<string, unknown>;
      const maxLevelRaw = parsed.maxLevel !== undefined ? Number(parsed.maxLevel) : 3;
      const maxLevel = Math.min(4, Math.max(1, maxLevelRaw)) as 1 | 2 | 3 | 4;
      return {
        title: parsed.title ? String(parsed.title) : undefined,
        maxLevel,
      };
    } catch {
      return { maxLevel: 3 };
    }
  }

  let maxLevel: 1 | 2 | 3 | 4 = 3;
  const lvlMatch = body.match(/maxLevel\s*=\s*([1-4])/i);
  if (lvlMatch) {
    maxLevel = Number(lvlMatch[1]) as 1 | 2 | 3 | 4;
  }
  let title: string | undefined;
  const titleMatch = body.match(/title\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
  if (titleMatch) {
    title = titleMatch[1] ?? titleMatch[2];
  }
  return { title, maxLevel };
}

function parseSectionBreakDirective(
  trimmed: string
): Extract<DocBlock, { type: "section_break" }> | null {
  const m = trimmed.match(/^<!--\s*section-break(?:\s+(\{[\s\S]*\}))?\s*-->$/i);
  if (!m) return null;
  let meta: Record<string, unknown> = {};
  if (m[1]) {
    try {
      meta = JSON.parse(m[1]) as Record<string, unknown>;
    } catch {
      meta = {};
    }
  }
  const breakType =
    meta.breakType === "nextPage" ||
    meta.breakType === "continuous" ||
    meta.breakType === "evenPage" ||
    meta.breakType === "oddPage"
      ? meta.breakType
      : undefined;
  const orientation =
    meta.orientation === "portrait" || meta.orientation === "landscape"
      ? meta.orientation
      : undefined;
  const pageNumberStyle =
    meta.pageNumberStyle === "decimal" ||
    meta.pageNumberStyle === "lowerRoman" ||
    meta.pageNumberStyle === "upperRoman" ||
    meta.pageNumberStyle === "none"
      ? meta.pageNumberStyle
      : undefined;

  return {
    type: "section_break",
    id: uid("sec"),
    ...(breakType ? { breakType } : {}),
    ...(orientation ? { orientation } : {}),
    ...(pageNumberStyle ? { pageNumberStyle } : {}),
    ...(meta.pageNumberStart !== undefined
      ? { pageNumberStart: Number(meta.pageNumberStart) }
      : {}),
    ...(typeof meta.differentFirstPage === "boolean"
      ? { differentFirstPage: meta.differentFirstPage }
      : {}),
    ...(meta.headerText !== undefined ? { headerText: String(meta.headerText) } : {}),
    ...(meta.footerText !== undefined ? { footerText: String(meta.footerText) } : {}),
    ...(meta.label !== undefined ? { label: String(meta.label) } : {}),
  };
}

function parseJsonComment(
  trimmed: string,
  tag: string
): Record<string, unknown> | null {
  const re = new RegExp(`^<!--\\s*${tag}\\s+(\\{[\\s\\S]*\\})\\s*-->$`, "i");
  const m = trimmed.match(re);
  if (!m) return null;
  try {
    return JSON.parse(m[1]) as Record<string, unknown>;
  } catch {
    return null;
  }
}

export function markdownToAst(
  markdown: string,
  fallbackTitle = "未命名文档",
  styleProfileId = "modern-report",
  existingId?: string
): DocDocument {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const blocks: DocBlock[] = [];
  let i = 0;
  let foundTitle = false;
  let pendingImageMeta: Record<string, unknown> | null = null;
  let pendingTableMeta: Record<string, unknown> | null = null;

  while (i < lines.length) {
    const raw = lines[i];
    const trimmed = raw.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    if (trimmed === "<!-- pagebreak -->" || trimmed === "\\pagebreak") {
      pendingImageMeta = null;
      pendingTableMeta = null;
      blocks.push({ type: "page_break", id: uid("pb") });
      i++;
      continue;
    }

    // Section break directive
    const secBreak = parseSectionBreakDirective(trimmed);
    if (secBreak) {
      pendingImageMeta = null;
      pendingTableMeta = null;
      blocks.push(secBreak);
      i++;
      continue;
    }

    // TOC directive
    const tocDir = parseTocDirective(trimmed);
    if (tocDir) {
      pendingImageMeta = null;
      pendingTableMeta = null;
      // Avoid double-emitting if comment directive is immediately followed by [TOC]
      if (
        trimmed.startsWith("<!--") &&
        i + 1 < lines.length &&
        /^\[\[?TOC\]?\]$/i.test(lines[i + 1].trim())
      ) {
        i++;
      }
      blocks.push({
        type: "toc",
        id: uid("toc"),
        ...(tocDir.title ? { title: tocDir.title } : {}),
        ...(tocDir.maxLevel ? { maxLevel: tocDir.maxLevel } : {}),
      });
      i++;
      continue;
    }

    // Image metadata comment
    const imgMeta = parseJsonComment(trimmed, "image");
    if (imgMeta) {
      pendingImageMeta = imgMeta;
      i++;
      continue;
    }

    // Table metadata comment
    const tblMeta = parseJsonComment(trimmed, "table");
    if (tblMeta) {
      pendingTableMeta = tblMeta;
      i++;
      continue;
    }

    // Standalone image block ![alt](src) + optional caption
    const imgParsed = parseImageLine(trimmed);
    if (imgParsed) {
      i++;
      let caption =
        imgParsed.caption ??
        (pendingImageMeta?.caption ? String(pendingImageMeta.caption) : undefined);

      // Consume immediately following italic caption line (*图1 ...*) or <figcaption>...</figcaption>
      if (i < lines.length) {
        const nextLine = lines[i].trim();
        const italicCap = nextLine.match(/^\*([^*]+)\*$/);
        const figCap = nextLine.match(/^<figcaption>([\s\S]*?)<\/figcaption>$/i);
        if (figCap) {
          caption = caption ?? figCap[1].trim();
          i++;
        } else if (italicCap && !nextLine.startsWith("**")) {
          caption = caption ?? italicCap[1].trim();
          i++;
        }
      }

      const align =
        pendingImageMeta?.align === "left" ||
        pendingImageMeta?.align === "center" ||
        pendingImageMeta?.align === "right"
          ? pendingImageMeta.align
          : undefined;
      const widthMm =
        pendingImageMeta?.widthMm !== undefined
          ? Number(pendingImageMeta.widthMm)
          : undefined;
      pendingImageMeta = null;
      pendingTableMeta = null;

      blocks.push({
        type: "image",
        id: uid("img"),
        src: imgParsed.src,
        ...(imgParsed.alt ? { alt: imgParsed.alt } : {}),
        ...(caption ? { caption } : {}),
        ...(widthMm !== undefined && Number.isFinite(widthMm) ? { widthMm } : {}),
        ...(align ? { align } : {}),
      });
      continue;
    }

    pendingImageMeta = null;

    if (trimmed === "===") {
      pendingTableMeta = null;
      blocks.push({ type: "divider", id: uid("div"), style: "double_red" });
      i++;
      continue;
    }

    if (/^[-*_]{3,}$/.test(trimmed)) {
      pendingTableMeta = null;
      blocks.push({ type: "divider", id: uid("div"), style: "solid" });
      i++;
      continue;
    }

    // Fenced code block
    if (trimmed.startsWith("```")) {
      pendingTableMeta = null;
      const lang = trimmed.slice(3).trim() || undefined;
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith("```")) {
        codeLines.push(lines[i]);
        i++;
      }
      i++; // consume closing ```
      blocks.push({
        type: "code_block",
        id: uid("code"),
        language: lang,
        code: codeLines.join("\n"),
      });
      continue;
    }

    // Headings (# .. #####)
    const headingMatch = trimmed.match(/^(#{1,5})\s+(.*)$/);
    if (headingMatch) {
      pendingTableMeta = null;
      const hashes = headingMatch[1].length;
      const text = headingMatch[2].trim();
      if (hashes === 1 && !foundTitle) {
        foundTitle = true;
        blocks.push({ type: "title", id: uid("title"), text });
      } else {
        const level = Math.min(4, Math.max(1, foundTitle ? hashes - 1 : hashes)) as
          | 1
          | 2
          | 3
          | 4;
        blocks.push({ type: "heading", id: uid("h"), level, text });
      }
      i++;
      continue;
    }

    // Blockquote / Callout / Subtitle
    if (trimmed.startsWith(">")) {
      pendingTableMeta = null;
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith(">")) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ""));
        i++;
      }
      let title: string | undefined;
      let bodyText = quoteLines.join("\n");
      let variant: "note" | "warning" | "tip" = "note";
      const calloutMatch = quoteLines[0]?.match(
        /^\[!(NOTE|TIP|WARNING|IMPORTANT)\]\s*(.*)$/i
      );
      if (calloutMatch) {
        const tag = calloutMatch[1].toUpperCase();
        variant = tag === "WARNING" ? "warning" : tag === "TIP" ? "tip" : "note";
        title = calloutMatch[2]?.trim() || tag;
        bodyText = quoteLines.slice(1).join("\n").trim();
      }
      if (title === "副标题" && quoteLines.length === 2) {
        blocks.push({ type: "subtitle", id: uid("sub"), text: bodyText });
      } else {
        blocks.push({
          type: "quote",
          id: uid("q"),
          title,
          text: bodyText,
          variant,
        });
      }
      continue;
    }

    // Table (with inline cell formatting & alignment parsing)
    if (
      trimmed.includes("|") &&
      i + 1 < lines.length &&
      isTableSeparator(lines[i + 1])
    ) {
      const rawHeaders = splitTableRow(raw);
      const colAligns =
        parseTableAligns(lines[i + 1]) ??
        (Array.isArray(pendingTableMeta?.colAligns)
          ? (pendingTableMeta.colAligns as ("left" | "center" | "right")[])
          : undefined);
      i += 2;
      const rawRows: string[][] = [];
      while (
        i < lines.length &&
        lines[i].trim().includes("|") &&
        lines[i].trim().length > 0
      ) {
        rawRows.push(splitTableRow(lines[i]));
        i++;
      }

      const headerRuns = rawHeaders.map((cell) => parseInlineRuns(cell));
      const headers = headerRuns.map((runs) => runs.map((r) => r.text).join(""));
      const rowRuns = rawRows.map((row) => row.map((cell) => parseInlineRuns(cell)));
      const rows = rowRuns.map((row) =>
        row.map((runs) => runs.map((r) => r.text).join(""))
      );

      const hasRichHeader = headerRuns.some((runs) => hasAnyFormatting(runs));
      const hasRichRow = rowRuns.some((row) => row.some((runs) => hasAnyFormatting(runs)));

      let caption = pendingTableMeta?.caption
        ? String(pendingTableMeta.caption)
        : undefined;
      if (blocks.length > 0) {
        const prev = blocks[blocks.length - 1];
        if (
          prev.type === "paragraph" &&
          prev.runs.length === 1 &&
          prev.runs[0].bold &&
          !prev.runs[0].italic &&
          !prev.runs[0].code &&
          !prev.runs[0].underline
        ) {
          if (caption && prev.runs[0].text === caption) {
            blocks.pop();
          } else if (
            !caption &&
            prev.runs[0].text.length <= 80 &&
            !prev.runs[0].text.endsWith(":") &&
            !prev.runs[0].text.endsWith("：")
          ) {
            caption = prev.runs[0].text;
            blocks.pop();
          }
        }
      }

      const colWidths = Array.isArray(pendingTableMeta?.colWidths)
        ? pendingTableMeta.colWidths.map(Number).filter((n) => Number.isFinite(n))
        : undefined;
      pendingTableMeta = null;

      blocks.push({
        type: "table",
        id: uid("tbl"),
        ...(caption ? { caption } : {}),
        headers,
        rows,
        ...(colWidths && colWidths.length > 0 ? { colWidths } : {}),
        ...(colAligns ? { colAligns } : {}),
        ...(hasRichHeader ? { headerRuns } : {}),
        ...(hasRichRow ? { rowRuns } : {}),
      });
      continue;
    }

    pendingTableMeta = null;

    // Ordered or unordered list
    const ulMatch = trimmed.match(/^[-*+]\s+(.*)$/);
    const olMatch = trimmed.match(/^\d+\.\s+(.*)$/);
    if (ulMatch || olMatch) {
      const ordered = Boolean(olMatch);
      const items: TextRun[][] = [];
      while (i < lines.length) {
        const l = lines[i].trim();
        const m = ordered ? l.match(/^\d+\.\s+(.*)$/) : l.match(/^[-*+]\s+(.*)$/);
        if (!m) break;
        items.push(parseInlineRuns(m[1]));
        i++;
      }
      blocks.push({ type: "list", id: uid("list"), ordered, items });
      continue;
    }

    // Regular paragraph (accumulate consecutive non-blank non-block lines)
    const paraLines: string[] = [];
    while (i < lines.length) {
      const l = lines[i];
      const t = l.trim();
      if (
        !t ||
        t.startsWith("#") ||
        t.startsWith(">") ||
        t.startsWith("```") ||
        /^[-*_]{3,}$/.test(t) ||
        t === "===" ||
        t === "<!-- pagebreak -->" ||
        t === "\\pagebreak" ||
        /^<!--\s*(section-break|toc|image|table)\b/i.test(t) ||
        /^\[\[?TOC\]?\]$/i.test(t) ||
        parseImageLine(t) !== null ||
        /^[-*+]\s+/.test(t) ||
        /^\d+\.\s+/.test(t) ||
        (t.includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1]))
      ) {
        break;
      }
      paraLines.push(t);
      i++;
    }
    if (paraLines.length > 0) {
      blocks.push({
        type: "paragraph",
        id: uid("p"),
        runs: parseInlineRuns(paraLines.join(" ")),
      });
    }
  }

  const docTitle =
    blocks.find((b) => b.type === "title")?.text ?? fallbackTitle;

  return {
    id: existingId ?? uid("doc"),
    title: docTitle,
    styleProfileId,
    blocks,
    updatedAt: new Date().toISOString(),
  };
}

export function astToMarkdown(doc: DocDocument): string {
  const chunks: string[] = [];
  for (const b of doc.blocks) {
    switch (b.type) {
      case "title":
        chunks.push(`# ${b.text}`);
        break;
      case "subtitle":
        chunks.push(`> [!NOTE] 副标题\n> ${b.text}`);
        break;
      case "heading":
        chunks.push(`${"#".repeat(Math.min(5, b.level + 1))} ${b.text}`);
        break;
      case "paragraph":
        chunks.push(runsToMarkdown(b.runs));
        break;
      case "list":
        chunks.push(
          b.items
            .map((runs, idx) =>
              b.ordered
                ? `${idx + 1}. ${runsToMarkdown(runs)}`
                : `- ${runsToMarkdown(runs)}`
            )
            .join("\n")
        );
        break;
      case "quote": {
        const tag =
          b.variant === "warning"
            ? "WARNING"
            : b.variant === "tip"
            ? "TIP"
            : "NOTE";
        const lines: string[] = [];
        if (b.title || (b.variant && b.variant !== "note")) {
          lines.push(`> [!${tag}] ${b.title ?? tag}`);
        }
        for (const l of b.text.split("\n")) {
          lines.push(`> ${l}`);
        }
        chunks.push(lines.join("\n"));
        break;
      }
      case "code_block":
        chunks.push(`\`\`\`${b.language ?? ""}\n${b.code}\n\`\`\``);
        break;
      case "table": {
        const meta: Record<string, unknown> = {};
        if (b.colWidths && b.colWidths.length > 0) meta.colWidths = b.colWidths;
        if (
          b.caption &&
          (b.caption.endsWith(":") ||
            b.caption.endsWith("：") ||
            b.caption.length > 80)
        ) {
          meta.caption = b.caption;
        }
        const metaPrefix =
          Object.keys(meta).length > 0
            ? `<!-- table ${JSON.stringify(meta)} -->\n`
            : "";

        const headerCells = b.headers.map((h, ci) =>
          escapeTableCell(
            b.headerRuns?.[ci] ? runsToMarkdown(b.headerRuns[ci]) : h
          )
        );
        const sepCells = b.headers.map((_, ci) => {
          const al = b.colAligns?.[ci];
          if (al === "center") return ":---:";
          if (al === "right") return "---:";
          if (al === "left" && b.colAligns?.some((x) => x !== "left")) return ":---";
          return "---";
        });
        const header = `| ${headerCells.join(" | ")} |`;
        const sep = `| ${sepCells.join(" | ")} |`;
        const rows = b.rows
          .map((r, ri) => {
            const cells = r.map((c, ci) =>
              escapeTableCell(
                b.rowRuns?.[ri]?.[ci] ? runsToMarkdown(b.rowRuns[ri][ci]) : c
              )
            );
            return `| ${cells.join(" | ")} |`;
          })
          .join("\n");
        const capPrefix = b.caption ? `**${b.caption}**\n\n` : "";
        chunks.push(
          `${capPrefix}${metaPrefix}${header}\n${sep}${rows ? `\n${rows}` : ""}`
        );
        break;
      }
      case "image": {
        const meta: Record<string, unknown> = {};
        if (b.widthMm !== undefined) meta.widthMm = b.widthMm;
        if (b.align) meta.align = b.align;
        const needsCommentCaption =
          Boolean(b.caption && (b.caption.includes("*") || b.caption.includes("\n")));
        if (needsCommentCaption && b.caption) {
          meta.caption = b.caption;
        }
        const metaLine =
          Object.keys(meta).length > 0
            ? `<!-- image ${JSON.stringify(meta)} -->\n`
            : "";
        const imgLine = `![${b.alt ?? ""}](${b.src})`;
        const capLine =
          b.caption && !needsCommentCaption ? `\n*${b.caption}*` : "";
        chunks.push(`${metaLine}${imgLine}${capLine}`);
        break;
      }
      case "toc": {
        if (!b.title && (!b.maxLevel || b.maxLevel === 3)) {
          chunks.push("[TOC]");
        } else {
          const parts: string[] = [];
          if (b.maxLevel !== undefined) parts.push(`maxLevel=${b.maxLevel}`);
          if (b.title) parts.push(`title=${JSON.stringify(b.title)}`);
          chunks.push(`<!-- toc ${parts.join(" ")} -->`);
        }
        break;
      }
      case "section_break": {
        const meta: Record<string, unknown> = {};
        if (b.breakType) meta.breakType = b.breakType;
        if (b.orientation) meta.orientation = b.orientation;
        if (b.pageNumberStyle) meta.pageNumberStyle = b.pageNumberStyle;
        if (b.pageNumberStart !== undefined) meta.pageNumberStart = b.pageNumberStart;
        if (b.differentFirstPage !== undefined) {
          meta.differentFirstPage = b.differentFirstPage;
        }
        if (b.headerText !== undefined) meta.headerText = b.headerText;
        if (b.footerText !== undefined) meta.footerText = b.footerText;
        if (b.label !== undefined) meta.label = b.label;
        chunks.push(`<!-- section-break ${JSON.stringify(meta)} -->`);
        break;
      }
      case "divider":
        chunks.push(b.style === "double_red" ? "===" : "---");
        break;
      case "page_break":
        chunks.push("<!-- pagebreak -->");
        break;
    }
  }
  return chunks.join("\n\n");
}
