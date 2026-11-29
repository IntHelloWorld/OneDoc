import type {
  DocBlock,
  TextRun,
  VirtualSectionInfo,
  XmlNormalizeWarning,
} from "../types/document";
import type { HeadingNumbering, StyleProfile } from "../types/style";
import {
  NON_NUMBERED_HEADING_RE,
  computeHeadingDisplay,
  computeHeadingNumbers,
  isHeadingLevelManaged,
  stripAutoNumberingPrefix,
} from "./headingNumbering";
import { sha256HexUtf8 } from "./styleOverrides";

// ============================================================================
// XML Escaping & Unescaping
// ============================================================================

function escapeXmlText(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function escapeXmlAttr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function escapeCdata(code: string): string {
  return code.replace(/]]>/g, "]]]]><![CDATA[>");
}

const VALID_ENTITY_RE = /^&(?:amp|lt|gt|quot|apos|nbsp|#\d+|#x[0-9a-fA-F]+);/;

function decodeXmlEntities(
  raw: string,
  line: number,
  warnings: XmlNormalizeWarning[]
): string {
  if (!raw.includes("&")) return raw;

  let out = "";
  let i = 0;
  let warnedOnThisChunk = false;

  while (i < raw.length) {
    if (raw[i] !== "&") {
      out += raw[i++];
      continue;
    }

    const slice = raw.slice(i);
    const m = slice.match(VALID_ENTITY_RE);
    if (!m) {
      // Auto-heal lone unescaped `&` (e.g., "R&D", "A & B")
      out += "&";
      i++;
      if (!warnedOnThisChunk) {
        warnedOnThisChunk = true;
        warnings.push({
          kind: "unescaped-ampersand",
          line,
          message: `第 ${line} 行检测到未转义的 "&" 字符，已自动容错转义为 "&amp;"`,
        });
      }
      continue;
    }

    const entity = m[0];
    i += entity.length;
    if (entity === "&amp;") out += "&";
    else if (entity === "&lt;") out += "<";
    else if (entity === "&gt;") out += ">";
    else if (entity === "&quot;") out += '"';
    else if (entity === "&apos;") out += "'";
    else if (entity === "&nbsp;") out += "\u00A0";
    else if (entity.startsWith("&#x") || entity.startsWith("&#X")) {
      const cp = parseInt(entity.slice(3, -1), 16);
      out += Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff
        ? String.fromCodePoint(cp)
        : entity;
    } else if (entity.startsWith("&#")) {
      const cp = parseInt(entity.slice(2, -1), 10);
      out += Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff
        ? String.fromCodePoint(cp)
        : entity;
    } else {
      out += entity;
    }
  }

  return out;
}

// ============================================================================
// Delta-Only Style Normalization Helpers
// ============================================================================

const NAMED_HEX_COLORS: Record<string, string> = {
  black: "#000000",
  white: "#ffffff",
};

function normalizeHexColor(raw: string | undefined): string | null {
  if (!raw) return null;
  const s = raw.trim().toLowerCase();
  if (!s || s === "transparent" || s === "none") return null;
  if (s in NAMED_HEX_COLORS) return NAMED_HEX_COLORS[s];
  if (/^#[0-9a-f]{6}$/.test(s)) return s;
  if (/^#[0-9a-f]{3}$/.test(s)) {
    return `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}`;
  }
  return null;
}

function parseHexRgb(raw: string): [number, number, number] | null {
  const norm = normalizeHexColor(raw);
  if (!norm) return null;
  return [
    parseInt(norm.slice(1, 3), 16),
    parseInt(norm.slice(3, 5), 16),
    parseInt(norm.slice(5, 7), 16),
  ];
}

function isBlackOrNearBlackColor(raw: string): boolean {
  const rgb = parseHexRgb(raw);
  if (!rgb) return false;
  const [r, g, b] = rgb;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  return max <= 0x33 && max - min <= 16;
}

function isLightColor(raw: string | undefined): boolean {
  const rgb = parseHexRgb(raw ?? "");
  if (!rgb) return false;
  const [r, g, b] = rgb;
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return luminance > 0.65;
}

function isRedundantRunColor(
  runColor: string | undefined,
  roleDefaultColor: string | undefined
): boolean {
  if (!runColor || !runColor.trim()) return false;
  const normRun = normalizeHexColor(runColor);
  const normDefault = normalizeHexColor(roleDefaultColor);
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
  if (!isLightColor(roleDefaultColor) && isBlackOrNearBlackColor(runColor)) {
    return true;
  }
  return false;
}

function stripRedundantColorsFromRuns(
  runs: TextRun[],
  roleDefaultColor: string | undefined,
  preserveEmptyPlaceholder = true
): TextRun[] {
  const cleaned = mergeRuns(
    runs.map((r) => {
      if (!isRedundantRunColor(r.color, roleDefaultColor)) return r;
      const { color: _omit, ...rest } = r;
      return rest;
    })
  );
  if (cleaned.length > 0) return cleaned;
  return preserveEmptyPlaceholder ? [{ text: "" }] : [];
}

function isDefaultParagraphAlign(
  align: string | undefined,
  profile: StyleProfile
): boolean {
  if (!align) return false;
  const def = profile.typography.body.align?.trim().toLowerCase();
  return Boolean(def && align.trim().toLowerCase() === def);
}

function isDefaultImageAlign(align: string | undefined): boolean {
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

function isExcludedHeadingTitle(
  text: string,
  level: 1 | 2 | 3 | 4,
  numbering: HeadingNumbering
): boolean {
  if (level !== 1) return false;
  const trimmed = text.trim();
  if (!trimmed) return false;

  if (numbering.unnumberedTitles === undefined) {
    return NON_NUMBERED_HEADING_RE.test(trimmed);
  }
  if (numbering.unnumberedTitles.length === 0) {
    return false;
  }

  const normTitle = trimmed.replace(/\s+/g, " ").toLowerCase();
  const compactTitle = trimmed.replace(/\s+/g, "").toLowerCase();

  for (const rawEntry of numbering.unnumberedTitles) {
    const entry = rawEntry.trim();
    if (!entry) continue;
    const normEntry = entry.replace(/\s+/g, " ").toLowerCase();
    const compactEntry = entry.replace(/\s+/g, "").toLowerCase();

    if (normTitle === normEntry || compactTitle === compactEntry) {
      return true;
    }
    if (
      compactEntry === "摘要" &&
      /^(?:中英文|中文|英文|内容)?摘\s*要$/i.test(trimmed)
    ) {
      return true;
    }
    if (
      compactEntry === "附录" &&
      /^附\s*录(?:\s*[A-Za-z\d一二三四五六七八九十]+)?(?:\s*[:：].*)?$/i.test(
        trimmed
      )
    ) {
      return true;
    }
    if (
      compactEntry === "附件" &&
      /^附\s*件(?:\s*\d+)?(?:\s*[:：].*)?$/i.test(trimmed)
    ) {
      return true;
    }
    if (
      compactEntry === "appendix" &&
      /^appendix(?:\s+[A-Za-z\d]+)?(?:\s*[:：].*)?$/i.test(trimmed)
    ) {
      return true;
    }
  }

  return false;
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
            !isExcludedHeadingTitle(nextText, block.level, profile.numbering)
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

        default:
          return block;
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
// Serializer: DocBlock[] -> Canonical Pretty-Printed Restricted XHTML (doc.xml)
// ============================================================================

export interface SerializeOdXmlOptions {
  profile?: StyleProfile;
  includeIds?: boolean;
}

export interface SerializeOdXmlResult {
  xml: string;
  lineMap: Map<string, [number, number]>;
}

function serializeInlineTextWithBreaks(text: string): string {
  if (!text.includes("\n")) return escapeXmlText(text);
  return text.split("\n").map(escapeXmlText).join("<br/>");
}

function serializeRuns(
  runs: TextRun[],
  roleDefaultColor?: string,
  stripDefaults = false
): string {
  const effectiveRuns = stripDefaults
    ? stripRedundantColorsFromRuns(runs, roleDefaultColor, false)
    : runs;

  return effectiveRuns
    .map((run) => {
      let inner = serializeInlineTextWithBreaks(run.text);
      if (run.color && isSafeColorValue(run.color)) {
        if (
          !stripDefaults ||
          !isRedundantRunColor(run.color, roleDefaultColor)
        ) {
          inner = `<span color="${escapeXmlAttr(run.color)}">${inner}</span>`;
        }
      }
      if (run.code) inner = `<code>${inner}</code>`;
      if (run.underline) inner = `<u>${inner}</u>`;
      if (run.italic) inner = `<i>${inner}</i>`;
      if (run.bold) inner = `<b>${inner}</b>`;
      return inner;
    })
    .join("");
}

function attrsToString(attrs: [string, string | undefined][]): string {
  const parts: string[] = [];
  for (const [k, v] of attrs) {
    if (v !== undefined) {
      parts.push(`${k}="${escapeXmlAttr(v)}"`);
    }
  }
  return parts.length > 0 ? " " + parts.join(" ") : "";
}

function serializeBlock(
  block: DocBlock,
  options?: SerializeOdXmlOptions
): string {
  const includeIds = options?.includeIds ?? false;
  const profile = options?.profile;
  const stripDefaults = Boolean(profile);
  const idPair = (id: string): [string, string | undefined] => [
    "id",
    includeIds ? id : undefined,
  ];

  switch (block.type) {
    case "title": {
      const attrs = attrsToString([idPair(block.id)]);
      return `  <od-title${attrs}>${escapeXmlText(block.text)}</od-title>`;
    }

    case "subtitle": {
      const attrs = attrsToString([idPair(block.id)]);
      return `  <od-subtitle${attrs}>${escapeXmlText(block.text)}</od-subtitle>`;
    }

    case "heading": {
      const tag = `h${block.level}`;
      const attrs = attrsToString([
        idPair(block.id),
        [
          "numbered",
          block.numbered === false
            ? "false"
            : block.numbered === true
            ? "true"
            : undefined,
        ],
      ]);
      const suppressNum = Boolean(profile?.numbering.enabled);
      const prefixXml =
        !suppressNum && block.numPrefix
          ? `<num>${escapeXmlText(block.numPrefix)}</num>`
          : "";
      return `  <${tag}${attrs}>${prefixXml}${escapeXmlText(
        block.text
      )}</${tag}>`;
    }

    case "paragraph": {
      const effectiveAlign =
        profile && isDefaultParagraphAlign(block.align, profile)
          ? undefined
          : block.align;
      const attrs = attrsToString([
        idPair(block.id),
        ["align", effectiveAlign],
        [
          "indent",
          block.indent !== undefined ? String(block.indent) : undefined,
        ],
      ]);
      return `  <p${attrs}>${serializeRuns(
        block.runs,
        profile?.typography.body.color,
        stripDefaults
      )}</p>`;
    }

    case "list": {
      const tag = block.ordered ? "ol" : "ul";
      const attrs = attrsToString([idPair(block.id)]);
      if (block.items.length === 0) {
        return `  <${tag}${attrs}></${tag}>`;
      }
      const itemsXml = block.items
        .map(
          (runs) =>
            `    <li>${serializeRuns(
              runs,
              profile?.typography.body.color,
              stripDefaults
            )}</li>`
        )
        .join("\n");
      return `  <${tag}${attrs}>\n${itemsXml}\n  </${tag}>`;
    }

    case "quote": {
      const attrs = attrsToString([
        idPair(block.id),
        ["data-variant", block.variant],
        ["data-title", block.title],
      ]);
      return `  <blockquote${attrs}>${serializeInlineTextWithBreaks(
        block.text
      )}</blockquote>`;
    }

    case "code_block": {
      const attrs = attrsToString([
        idPair(block.id),
        ["data-lang", block.language],
      ]);
      return `  <pre${attrs}><code><![CDATA[${escapeCdata(
        block.code
      )}]]></code></pre>`;
    }

    case "table": {
      const attrs = attrsToString([
        idPair(block.id),
        [
          "data-col-widths",
          block.colWidths && block.colWidths.length > 0
            ? block.colWidths.join(",")
            : undefined,
        ],
        [
          "data-col-aligns",
          block.colAligns && block.colAligns.length > 0
            ? block.colAligns.join(",")
            : undefined,
        ],
      ]);
      const lines: string[] = [`  <table${attrs}>`];
      if (block.caption !== undefined && block.caption !== "") {
        lines.push(`    <caption>${escapeXmlText(block.caption)}</caption>`);
      }
      if (block.headers.length > 0) {
        const ths = block.headers
          .map((h, i) => {
            const runs = block.headerRuns?.[i];
            const inner =
              runs && runs.length > 0
                ? serializeRuns(
                    runs,
                    profile?.typography.tableHeader.color,
                    stripDefaults
                  )
                : serializeInlineTextWithBreaks(h);
            return `<th>${inner}</th>`;
          })
          .join("");
        lines.push(`    <thead>`);
        lines.push(`      <tr>${ths}</tr>`);
        lines.push(`    </thead>`);
      }
      lines.push(`    <tbody>`);
      for (let r = 0; r < block.rows.length; r++) {
        const row = block.rows[r];
        const tds = row
          .map((cell, c) => {
            const runs = block.rowRuns?.[r]?.[c];
            const inner =
              runs && runs.length > 0
                ? serializeRuns(
                    runs,
                    profile?.typography.tableCell.color,
                    stripDefaults
                  )
                : serializeInlineTextWithBreaks(cell);
            return `<td>${inner}</td>`;
          })
          .join("");
        lines.push(`      <tr>${tds}</tr>`);
      }
      lines.push(`    </tbody>`);
      lines.push(`  </table>`);
      return lines.join("\n");
    }

    case "image": {
      const effectiveAlign =
        profile && isDefaultImageAlign(block.align) ? undefined : block.align;
      const figAttrs = attrsToString([
        idPair(block.id),
        ["data-align", effectiveAlign],
        [
          "data-width-mm",
          block.widthMm !== undefined ? String(block.widthMm) : undefined,
        ],
      ]);
      const imgAttrs = attrsToString([
        ["src", block.src],
        ["alt", block.alt],
      ]);
      const capXml =
        block.caption !== undefined && block.caption !== ""
          ? `<figcaption>${escapeXmlText(block.caption)}</figcaption>`
          : "";
      return `  <figure${figAttrs}><img${imgAttrs} />${capXml}</figure>`;
    }

    case "toc": {
      const attrs = attrsToString([
        idPair(block.id),
        ["title", block.title],
        [
          "max-level",
          block.maxLevel !== undefined ? String(block.maxLevel) : undefined,
        ],
      ]);
      return `  <od-toc${attrs} />`;
    }

    case "section_break": {
      const attrs = attrsToString([
        idPair(block.id),
        ["break-type", block.breakType],
        ["orientation", block.orientation],
        ["page-number-style", block.pageNumberStyle],
        [
          "page-number-start",
          block.pageNumberStart !== undefined
            ? String(block.pageNumberStart)
            : undefined,
        ],
        [
          "different-first-page",
          block.differentFirstPage !== undefined
            ? String(block.differentFirstPage)
            : undefined,
        ],
        ["header-text", block.headerText],
        ["footer-text", block.footerText],
        ["label", block.label],
      ]);
      return `  <od-section-break${attrs} />`;
    }

    case "divider": {
      const attrs = attrsToString([
        idPair(block.id),
        ["data-style", block.style],
      ]);
      return `  <hr${attrs} />`;
    }

    case "page_break": {
      const attrs = attrsToString([idPair(block.id)]);
      return `  <od-page-break${attrs} />`;
    }
  }
}

/**
 * Serialize `DocBlock[]` to canonical restricted XHTML (`doc.xml`) while recording
 * exact 1-based `[startLine, endLine]` line ranges for every `block.id`.
 * - Defaults `includeIds = false` (clean semantic XML without `id` attributes).
 * - When `options?.profile?.numbering.enabled` is `true`, omits `<num>` tags.
 * - When `options?.profile` is provided, strips default `align`, `figure@data-align="center"`,
 *   and default/near-black `TextRun.color`.
 */
export function serializeBlocksWithLineMap(
  blocks: DocBlock[],
  options?: SerializeOdXmlOptions
): SerializeOdXmlResult {
  const lineMap = new Map<string, [number, number]>();
  if (blocks.length === 0) {
    return {
      xml: `<?xml version="1.0" encoding="UTF-8"?>\n<od-doc version="1">\n</od-doc>\n`,
      lineMap,
    };
  }

  let curLine = 3; // Line 1: XML declaration, Line 2: <od-doc version="1">
  const chunks: string[] = [];
  for (const block of blocks) {
    const chunk = serializeBlock(block, options);
    const lineCount = chunk.split("\n").length;
    lineMap.set(block.id, [curLine, curLine + lineCount - 1]);
    curLine += lineCount;
    chunks.push(chunk);
  }

  return {
    xml: `<?xml version="1.0" encoding="UTF-8"?>\n<od-doc version="1">\n${chunks.join(
      "\n"
    )}\n</od-doc>\n`,
    lineMap,
  };
}

/**
 * Deterministically serialize `DocBlock[]` to canonical pretty-printed
 * restricted XHTML (`doc.xml`), byte-for-byte aligned with Rust `od_format.rs`.
 */
export function blocksToOdXml(
  blocks: DocBlock[],
  options?: SerializeOdXmlOptions
): string {
  return serializeBlocksWithLineMap(blocks, options).xml;
}

// ============================================================================
// Zero-Dependency Line-Aware XML Parser (Browser + Node.js identical)
// ============================================================================

interface XmlElementNode {
  kind: "element";
  tag: string;
  attrs: Map<string, string>;
  children: XmlNode[];
  startLine: number;
  endLine: number;
}

interface XmlTextNode {
  kind: "text";
  text: string;
  isCdata: boolean;
  line: number;
}

type XmlNode = XmlElementNode | XmlTextNode;

interface XmlParseResult {
  root?: XmlElementNode;
  error?: string;
  errorLine?: number;
}

const VOID_HTML_TAGS = new Set(["br", "hr", "img"]);

function parseXmlTree(
  rawXml: string,
  warnings: XmlNormalizeWarning[]
): XmlParseResult {
  const xml = rawXml.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const len = xml.length;
  let pos = 0;
  let line = 1;

  const advance = (count = 1): void => {
    for (let k = 0; k < count; k++) {
      if (xml[pos] === "\n") line++;
      pos++;
    }
  };

  const skipWhitespace = (): void => {
    while (pos < len && /\s/.test(xml[pos])) {
      advance();
    }
  };

  const stack: XmlElementNode[] = [];
  let root: XmlElementNode | undefined;

  while (pos < len) {
    if (xml[pos] !== "<") {
      const start = pos;
      const startLine = line;
      while (pos < len && xml[pos] !== "<") {
        advance();
      }
      const rawText = xml.slice(start, pos);
      if (stack.length > 0) {
        const decoded = decodeXmlEntities(rawText, startLine, warnings);
        stack[stack.length - 1].children.push({
          kind: "text",
          text: decoded,
          isCdata: false,
          line: startLine,
        });
      } else if (rawText.trim().length > 0) {
        return {
          error: `第 ${startLine} 行存在根节点 <od-doc> 之外的游离文本`,
          errorLine: startLine,
        };
      }
      continue;
    }

    // Comments: <!-- ... -->
    if (xml.startsWith("<!--", pos)) {
      const startLine = line;
      const endIdx = xml.indexOf("-->", pos + 4);
      if (endIdx === -1) {
        return {
          error: `第 ${startLine} 行 XML 注释未闭合 ("-->")`,
          errorLine: startLine,
        };
      }
      advance(endIdx + 3 - pos);
      continue;
    }

    // CDATA: <![CDATA[ ... ]]>
    if (xml.startsWith("<![CDATA[", pos)) {
      const startLine = line;
      advance(9);
      const endIdx = xml.indexOf("]]>", pos);
      if (endIdx === -1) {
        return {
          error: `第 ${startLine} 行 CDATA 区块未闭合 ("]]>")`,
          errorLine: startLine,
        };
      }
      const cdataText = xml.slice(pos, endIdx);
      advance(endIdx + 3 - pos);
      if (stack.length > 0) {
        stack[stack.length - 1].children.push({
          kind: "text",
          text: cdataText,
          isCdata: true,
          line: startLine,
        });
      }
      continue;
    }

    // Processing instruction: <?xml ... ?>
    if (xml.startsWith("<?", pos)) {
      const startLine = line;
      const endIdx = xml.indexOf("?>", pos + 2);
      if (endIdx === -1) {
        return {
          error: `第 ${startLine} 行处理指令未闭合 ("?>")`,
          errorLine: startLine,
        };
      }
      advance(endIdx + 2 - pos);
      continue;
    }

    // DOCTYPE declaration
    if (xml.startsWith("<!DOCTYPE", pos) || xml.startsWith("<!doctype", pos)) {
      const startLine = line;
      const endIdx = xml.indexOf(">", pos + 9);
      if (endIdx === -1) {
        return {
          error: `第 ${startLine} 行 DOCTYPE 声明未闭合`,
          errorLine: startLine,
        };
      }
      advance(endIdx + 1 - pos);
      continue;
    }

    // Closing tag: </tag>
    if (xml.startsWith("</", pos)) {
      const startLine = line;
      advance(2);
      skipWhitespace();
      const nameStart = pos;
      while (pos < len && /[A-Za-z0-9_:-]/.test(xml[pos])) {
        advance();
      }
      const tagName = xml.slice(nameStart, pos).toLowerCase();
      skipWhitespace();
      if (pos >= len || xml[pos] !== ">") {
        return {
          error: `第 ${startLine} 行结束标签 </${tagName}> 缺少 ">"`,
          errorLine: startLine,
        };
      }
      advance(); // consume '>'

      if (stack.length === 0) {
        return {
          error: `第 ${startLine} 行出现多余的结束标签 </${tagName}>`,
          errorLine: startLine,
        };
      }
      const top = stack[stack.length - 1];
      if (top.tag !== tagName) {
        return {
          error: `第 ${startLine} 行标签不匹配：期望 </${top.tag}>（起始于第 ${top.startLine} 行），但遇到 </${tagName}>`,
          errorLine: startLine,
        };
      }
      top.endLine = line;
      stack.pop();
      continue;
    }

    // Opening or self-closing tag: <tag attr="val" ...>
    const tagStartLine = line;
    advance(); // consume '<'
    const nameStart = pos;
    while (pos < len && /[A-Za-z0-9_:-]/.test(xml[pos])) {
      advance();
    }
    const tagName = xml.slice(nameStart, pos).toLowerCase();
    if (!tagName) {
      return {
        error: `第 ${tagStartLine} 行检测到无效的 "<" 标签起始符（正文中请使用 "&lt;" 转义）`,
        errorLine: tagStartLine,
      };
    }

    const attrs = new Map<string, string>();
    let selfClosing = false;

    while (pos < len) {
      skipWhitespace();
      if (pos >= len) {
        return {
          error: `第 ${tagStartLine} 行标签 <${tagName}> 未闭合`,
          errorLine: tagStartLine,
        };
      }
      if (xml.startsWith("/>", pos)) {
        selfClosing = true;
        advance(2);
        break;
      }
      if (xml[pos] === ">") {
        advance();
        break;
      }

      const attrLine = line;
      const attrStart = pos;
      while (pos < len && /[A-Za-z0-9_:-]/.test(xml[pos])) {
        advance();
      }
      const attrName = xml.slice(attrStart, pos).toLowerCase();
      if (!attrName) {
        return {
          error: `第 ${attrLine} 行标签 <${tagName}> 存在无效属性字符 "${xml[pos]}"`,
          errorLine: attrLine,
        };
      }

      skipWhitespace();
      let attrVal = "";
      if (pos < len && xml[pos] === "=") {
        advance(); // '='
        skipWhitespace();
        if (pos < len && (xml[pos] === '"' || xml[pos] === "'")) {
          const quote = xml[pos];
          advance();
          const valStart = pos;
          while (pos < len && xml[pos] !== quote) {
            advance();
          }
          if (pos >= len) {
            return {
              error: `第 ${attrLine} 行属性 ${attrName} 的引号未闭合`,
              errorLine: attrLine,
            };
          }
          const rawVal = xml.slice(valStart, pos);
          advance(); // closing quote
          attrVal = decodeXmlEntities(rawVal, attrLine, warnings);
        } else {
          // Tolerate unquoted attribute values? Reject to keep XML strict, or recover
          return {
            error: `第 ${attrLine} 行属性 ${attrName} 的值必须使用引号包裹`,
            errorLine: attrLine,
          };
        }
      } else {
        // Boolean attribute shorthand
        attrVal = "true";
      }
      attrs.set(attrName, attrVal);
    }

    const elem: XmlElementNode = {
      kind: "element",
      tag: tagName,
      attrs,
      children: [],
      startLine: tagStartLine,
      endLine: line,
    };

    if (stack.length > 0) {
      stack[stack.length - 1].children.push(elem);
    } else if (!root) {
      root = elem;
    } else {
      return {
        error: `第 ${tagStartLine} 行存在多个根元素（已有 <${root.tag}>，又遇到 <${tagName}>）`,
        errorLine: tagStartLine,
      };
    }

    // Handle self-closing tags and HTML void tags written without trailing `/` (e.g. `<br>` -> normalized)
    if (!selfClosing && !VOID_HTML_TAGS.has(tagName)) {
      stack.push(elem);
    } else if (!selfClosing && VOID_HTML_TAGS.has(tagName)) {
      // Tolerate `<br>` or `<hr>` without slash; if followed immediately by `</br>`, let closing logic handle?
      // Actually if someone wrote `<br></br>`, pushing would work, whereas `<br>` alone wouldn't close.
      // Check if an immediate `</tag>` follows before next tag:
      const closeTag = `</${tagName}>`;
      if (xml.slice(pos, pos + closeTag.length).toLowerCase() === closeTag) {
        advance(closeTag.length);
        elem.endLine = line;
      }
    }
  }

  if (stack.length > 0) {
    const unclosed = stack[stack.length - 1];
    return {
      error: `第 ${unclosed.startLine} 行标签 <${unclosed.tag}> 未闭合`,
      errorLine: unclosed.startLine,
    };
  }

  if (!root) {
    return {
      error: "XML 内容为空，缺少根元素 <od-doc version=\"1\">",
      errorLine: 1,
    };
  }

  return { root };
}

// ============================================================================
// Restricted XHTML Normalizer & Converter: XML Tree -> DocBlock[]
// ============================================================================

const ALLOWED_ATTRS_BY_TAG: Record<string, Set<string>> = {
  "od-doc": new Set(["version"]),
  "od-title": new Set(["id"]),
  "od-subtitle": new Set(["id"]),
  h1: new Set(["id", "numbered"]),
  h2: new Set(["id", "numbered"]),
  h3: new Set(["id", "numbered"]),
  h4: new Set(["id", "numbered"]),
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

function isSafeColorValue(color: string): boolean {
  const c = color.trim();
  return /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(c) || /^[a-zA-Z]{3,20}$/.test(c);
}

/**
 * Unified `doc.xml` image src security policy (aligned with Rust `od_format.rs`):
 * ONLY permits:
 * - `assets/<safe-filename>` (single segment under `assets/`, no traversal or backslashes)
 * - Raster `data:image/(png|jpeg|jpg|gif|webp|bmp|tiff);base64,...`
 * - `http://` or `https://` URLs (retained as-is, never fetched locally)
 * Rejects absolute paths (`C:\...`, `/...`), UNC paths (`\\host\share`), `file:`,
 * `javascript:`, `data:image/svg+xml`, `data:text/html`, and relative `..` paths.
 */
function isSafeImageSrc(src: string): boolean {
  const trimmed = src.trim();
  if (!trimmed) return false;
  if (/^assets\/[A-Za-z0-9._-]+$/.test(trimmed)) {
    return trimmed !== "assets/." && trimmed !== "assets/..";
  }
  if (/^data:/i.test(trimmed)) {
    return /^data:image\/(?:png|jpe?g|gif|webp|bmp|tiff?);base64,[A-Za-z0-9+/=\s]+$/i.test(
      trimmed
    );
  }
  if (/^https?:\/\/[^\s<>"]+$/i.test(trimmed)) {
    return true;
  }
  return false;
}

function checkElementAttributes(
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

interface ActiveInlineStyle {
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  code?: boolean;
  color?: string;
}

function mergeRuns(runs: TextRun[]): TextRun[] {
  const merged: TextRun[] = [];
  for (const r of runs) {
    if (!r.text) continue;
    const prev = merged[merged.length - 1];
    if (
      prev &&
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

function hasAnyRunFormatting(runs: TextRun[]): boolean {
  return runs.some(
    (r) => r.bold || r.italic || r.underline || r.code || Boolean(r.color)
  );
}

function extractInlineRuns(
  nodes: XmlNode[],
  warnings: XmlNormalizeWarning[],
  blockId: string,
  inherited: ActiveInlineStyle = {}
): TextRun[] {
  const runs: TextRun[] = [];

  for (const node of nodes) {
    if (node.kind === "text") {
      if (node.text.length > 0) {
        runs.push({ ...inherited, text: node.text });
      }
      continue;
    }

    const tag = node.tag;
    if (tag === "br") {
      checkElementAttributes(node, warnings, blockId);
      runs.push({ ...inherited, text: "\n" });
      continue;
    }

    if (tag === "b" || tag === "strong") {
      checkElementAttributes(node, warnings, blockId);
      runs.push(
        ...extractInlineRuns(node.children, warnings, blockId, {
          ...inherited,
          bold: true,
        })
      );
      continue;
    }
    if (tag === "i" || tag === "em") {
      checkElementAttributes(node, warnings, blockId);
      runs.push(
        ...extractInlineRuns(node.children, warnings, blockId, {
          ...inherited,
          italic: true,
        })
      );
      continue;
    }
    if (tag === "u") {
      checkElementAttributes(node, warnings, blockId);
      runs.push(
        ...extractInlineRuns(node.children, warnings, blockId, {
          ...inherited,
          underline: true,
        })
      );
      continue;
    }
    if (tag === "code") {
      checkElementAttributes(node, warnings, blockId);
      runs.push(
        ...extractInlineRuns(node.children, warnings, blockId, {
          ...inherited,
          code: true,
        })
      );
      continue;
    }
    if (tag === "span") {
      checkElementAttributes(node, warnings, blockId);
      const rawColor = node.attrs.get("color");
      const nextColor =
        rawColor && isSafeColorValue(rawColor) ? rawColor.trim() : inherited.color;
      runs.push(
        ...extractInlineRuns(node.children, warnings, blockId, {
          ...inherited,
          color: nextColor,
        })
      );
      continue;
    }

    // Disallowed inline tags like <font>, <div>, <a>: strip tag, preserve inner text with warning
    warnings.push({
      kind: "stripped-tag",
      line: node.startLine,
      blockId,
      detail: tag,
      message: `第 ${node.startLine} 行已剥离禁用的行内标签 <${tag}>，保留内部纯文本`,
    });
    runs.push(...extractInlineRuns(node.children, warnings, blockId, inherited));
  }

  return mergeRuns(runs);
}

function collectPlainText(nodes: XmlNode[], preserveNewlines = false): string {
  let out = "";
  for (const node of nodes) {
    if (node.kind === "text") {
      out += node.text;
    } else if (node.tag === "br") {
      out += "\n";
    } else if (preserveNewlines && node.tag === "p") {
      if (out.length > 0 && !out.endsWith("\n")) out += "\n";
      out += collectPlainText(node.children, preserveNewlines);
    } else {
      out += collectPlainText(node.children, preserveNewlines);
    }
  }
  return out;
}

const ID_PREFIX_BY_BLOCK_TYPE: Record<DocBlock["type"], string> = {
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

class BlockIdAllocator {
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

function flattenTopLevelElements(
  children: XmlNode[],
  warnings: XmlNormalizeWarning[]
): XmlElementNode[] {
  const elements: XmlElementNode[] = [];
  for (const child of children) {
    if (child.kind === "text") {
      if (child.text.trim().length > 0) {
        warnings.push({
          kind: "syntax-recovered",
          line: child.line,
          message: `第 ${child.line} 行 <od-doc> 根下存在未包裹在块标签中的裸文本，已自动忽略`,
        });
      }
      continue;
    }
    // Unwrap accidental HTML container wrappers like <div> or <section>
    if (child.tag === "div" || child.tag === "section" || child.tag === "body") {
      warnings.push({
        kind: "stripped-tag",
        line: child.startLine,
        detail: child.tag,
        message: `第 ${child.startLine} 行已剥离容器标签 <${child.tag}> 并保留其内部块元素`,
      });
      elements.push(...flattenTopLevelElements(child.children, warnings));
      continue;
    }
    elements.push(child);
  }
  return elements;
}

export interface OdXmlParseOptions {
  /** Active template heading numbering rules used to strip handwritten prefixes in auto-numbering mode */
  numbering?: HeadingNumbering;
  /** Optional active profile used when re-serializing `normalizedXml` */
  profile?: StyleProfile;
  /** Enable `GENERIC_SAFE_PATTERNS` fallback when stripping handwritten prefixes (for LLM inputs) */
  allowGenericSafe?: boolean;
  /**
   * All block IDs from the baseline document **including any blocks deleted in the proposed XML**.
   * Callers MUST pass the full baseline ID set when parsing AI/user edit proposals so newly inserted
   * blocks never reuse a deleted block's ID and cause `docDiff` to misalign a delete+add as `modified`.
   */
  existingIds?: Set<string>;
}

export interface OdXmlParseResult {
  blocks: DocBlock[];
  normalizedXml: string;
  warnings: XmlNormalizeWarning[];
  error?: string;
  errorLine?: number;
}

interface ParsedBlockWithLines {
  block: DocBlock;
  startLine: number;
  endLine: number;
}

function convertTopLevelElementsToBlocks(
  elements: XmlElementNode[],
  opts: OdXmlParseOptions | undefined,
  warnings: XmlNormalizeWarning[]
): ParsedBlockWithLines[] {
  const declaredIds = elements
    .map((el) => el.attrs.get("id")?.trim() ?? "")
    .filter(Boolean);
  const idAlloc = new BlockIdAllocator(declaredIds, opts?.existingIds);
  const results: ParsedBlockWithLines[] = [];

  for (const el of elements) {
    const tag = el.tag;

    if (tag === "od-title" || tag === "title") {
      const id = idAlloc.resolve(el.attrs.get("id"), "title", el.startLine, warnings);
      checkElementAttributes(el, warnings, id);
      const text = collectPlainText(el.children).trim();
      results.push({
        block: { type: "title", id, text },
        startLine: el.startLine,
        endLine: el.endLine,
      });
      continue;
    }

    if (tag === "od-subtitle" || tag === "subtitle") {
      const id = idAlloc.resolve(
        el.attrs.get("id"),
        "subtitle",
        el.startLine,
        warnings
      );
      checkElementAttributes(el, warnings, id);
      const text = collectPlainText(el.children).trim();
      results.push({
        block: { type: "subtitle", id, text },
        startLine: el.startLine,
        endLine: el.endLine,
      });
      continue;
    }

    if (tag === "h1" || tag === "h2" || tag === "h3" || tag === "h4") {
      const level = Number(tag[1]) as 1 | 2 | 3 | 4;
      const id = idAlloc.resolve(
        el.attrs.get("id"),
        "heading",
        el.startLine,
        warnings
      );
      checkElementAttributes(el, warnings, id);

      const numberedAttr = el.attrs.get("numbered")?.trim().toLowerCase();
      const numbered =
        numberedAttr === "false"
          ? false
          : numberedAttr === "true"
          ? true
          : undefined;

      let numPrefix: string | undefined;
      const remainingNodes: XmlNode[] = [];
      let foundNumTag = false;

      for (const child of el.children) {
        if (child.kind === "element" && child.tag === "num" && !foundNumTag) {
          checkElementAttributes(child, warnings, id);
          numPrefix = collectPlainText(child.children);
          foundNumTag = true;
        } else {
          if (child.kind === "element") {
            warnings.push({
              kind: "stripped-tag",
              line: child.startLine,
              blockId: id,
              detail: child.tag,
              message: `第 ${child.startLine} 行标题 <${tag}> 内已剥离非 <num> 标签 <${child.tag}>，保留纯文本`,
            });
          }
          remainingNodes.push(child);
        }
      }

      let text = collectPlainText(remainingNodes);
      if (!foundNumTag && numbered !== false && opts?.numbering?.enabled) {
        const stripped = stripAutoNumberingPrefix(text, level, opts.numbering, {
          allowGenericSafe: opts.allowGenericSafe,
        });
        if (stripped.stripped) {
          text = stripped.text;
          warnings.push({
            kind: "auto-num-prefix",
            line: el.startLine,
            blockId: id,
            detail: stripped.prefix,
            message: `第 ${el.startLine} 行 <${tag}> 在自动编号模式下已自动剥离手写编号前缀 "${stripped.prefix}"`,
          });
        }
      }

      const headingBlock: Extract<DocBlock, { type: "heading" }> = {
        type: "heading",
        id,
        level,
        text,
      };
      if (numPrefix !== undefined && numPrefix.length > 0) {
        headingBlock.numPrefix = numPrefix;
      }
      if (numbered !== undefined) {
        headingBlock.numbered = numbered;
      }
      results.push({
        block: headingBlock,
        startLine: el.startLine,
        endLine: el.endLine,
      });
      continue;
    }

    if (tag === "p") {
      const id = idAlloc.resolve(
        el.attrs.get("id"),
        "paragraph",
        el.startLine,
        warnings
      );
      checkElementAttributes(el, warnings, id);
      const runs = extractInlineRuns(el.children, warnings, id);
      const alignRaw = el.attrs.get("align")?.trim().toLowerCase();
      const align =
        alignRaw === "left" ||
        alignRaw === "center" ||
        alignRaw === "right" ||
        alignRaw === "justify"
          ? alignRaw
          : undefined;
      const indentRaw = el.attrs.get("indent")?.trim().toLowerCase();
      const indent =
        indentRaw === "true"
          ? true
          : indentRaw === "false"
          ? false
          : undefined;

      const pBlock: Extract<DocBlock, { type: "paragraph" }> = {
        type: "paragraph",
        id,
        runs: runs.length > 0 ? runs : [{ text: "" }],
      };
      if (indent !== undefined) pBlock.indent = indent;
      if (align !== undefined) pBlock.align = align;
      results.push({ block: pBlock, startLine: el.startLine, endLine: el.endLine });
      continue;
    }

    if (tag === "ul" || tag === "ol") {
      const id = idAlloc.resolve(el.attrs.get("id"), "list", el.startLine, warnings);
      checkElementAttributes(el, warnings, id);
      const items: TextRun[][] = [];
      for (const child of el.children) {
        if (child.kind === "element" && child.tag === "li") {
          checkElementAttributes(child, warnings, id);
          const itemRuns = extractInlineRuns(child.children, warnings, id);
          items.push(itemRuns.length > 0 ? itemRuns : [{ text: "" }]);
        }
      }
      results.push({
        block: { type: "list", id, ordered: tag === "ol", items },
        startLine: el.startLine,
        endLine: el.endLine,
      });
      continue;
    }

    if (tag === "blockquote") {
      const id = idAlloc.resolve(
        el.attrs.get("id"),
        "quote",
        el.startLine,
        warnings
      );
      checkElementAttributes(el, warnings, id);
      const variantRaw = el.attrs.get("data-variant")?.trim().toLowerCase();
      const variant =
        variantRaw === "note" ||
        variantRaw === "warning" ||
        variantRaw === "tip"
          ? variantRaw
          : undefined;
      const title = el.attrs.get("data-title");
      const text = collectPlainText(el.children, true);
      const qBlock: Extract<DocBlock, { type: "quote" }> = {
        type: "quote",
        id,
        text,
      };
      if (title !== undefined) qBlock.title = title;
      if (variant !== undefined) qBlock.variant = variant;
      results.push({ block: qBlock, startLine: el.startLine, endLine: el.endLine });
      continue;
    }

    if (tag === "pre") {
      const id = idAlloc.resolve(
        el.attrs.get("id"),
        "code_block",
        el.startLine,
        warnings
      );
      checkElementAttributes(el, warnings, id);
      const language = el.attrs.get("data-lang");
      const codeElem = el.children.find(
        (c): c is XmlElementNode => c.kind === "element" && c.tag === "code"
      );
      if (codeElem) {
        checkElementAttributes(codeElem, warnings, id);
      }
      const code = codeElem
        ? collectPlainText(codeElem.children)
        : collectPlainText(el.children);
      const cBlock: Extract<DocBlock, { type: "code_block" }> = {
        type: "code_block",
        id,
        code,
      };
      if (language !== undefined) cBlock.language = language;
      results.push({ block: cBlock, startLine: el.startLine, endLine: el.endLine });
      continue;
    }

    if (tag === "table") {
      const id = idAlloc.resolve(
        el.attrs.get("id"),
        "table",
        el.startLine,
        warnings
      );
      checkElementAttributes(el, warnings, id);

      let caption: string | undefined;
      const headers: string[] = [];
      const headerRunsRaw: TextRun[][] = [];
      let anyHeaderFormatted = false;
      const rows: string[][] = [];
      const rowRunsRaw: TextRun[][][] = [];
      let anyCellFormatted = false;

      const parseRowElement = (tr: XmlElementNode, inThead: boolean) => {
        checkElementAttributes(tr, warnings, id);
        const cells = tr.children.filter(
          (c): c is XmlElementNode =>
            c.kind === "element" && (c.tag === "th" || c.tag === "td")
        );
        if (cells.length === 0) return;

        const isHeaderRow =
          inThead ||
          (headers.length === 0 &&
            rows.length === 0 &&
            cells.every((c) => c.tag === "th"));

        if (isHeaderRow && headers.length === 0) {
          for (const cell of cells) {
            checkElementAttributes(cell, warnings, id);
            const runs = extractInlineRuns(cell.children, warnings, id);
            const normalizedRuns = runs.length > 0 ? runs : [{ text: "" }];
            if (hasAnyRunFormatting(normalizedRuns) || normalizedRuns.length > 1) {
              anyHeaderFormatted = true;
            }
            headers.push(normalizedRuns.map((r) => r.text).join(""));
            headerRunsRaw.push(normalizedRuns);
          }
        } else {
          const rowTexts: string[] = [];
          const rowRuns: TextRun[][] = [];
          for (const cell of cells) {
            checkElementAttributes(cell, warnings, id);
            const runs = extractInlineRuns(cell.children, warnings, id);
            const normalizedRuns = runs.length > 0 ? runs : [{ text: "" }];
            if (hasAnyRunFormatting(normalizedRuns) || normalizedRuns.length > 1) {
              anyCellFormatted = true;
            }
            rowTexts.push(normalizedRuns.map((r) => r.text).join(""));
            rowRuns.push(normalizedRuns);
          }
          rows.push(rowTexts);
          rowRunsRaw.push(rowRuns);
        }
      };

      for (const child of el.children) {
        if (child.kind !== "element") continue;
        if (child.tag === "caption") {
          checkElementAttributes(child, warnings, id);
          caption = collectPlainText(child.children).trim();
        } else if (child.tag === "thead") {
          checkElementAttributes(child, warnings, id);
          for (const tr of child.children) {
            if (tr.kind === "element" && tr.tag === "tr") {
              parseRowElement(tr, true);
            }
          }
        } else if (child.tag === "tbody") {
          checkElementAttributes(child, warnings, id);
          for (const tr of child.children) {
            if (tr.kind === "element" && tr.tag === "tr") {
              parseRowElement(tr, false);
            }
          }
        } else if (child.tag === "tr") {
          parseRowElement(child, false);
        }
      }

      const colWidthsRaw = el.attrs.get("data-col-widths");
      const colWidths = colWidthsRaw
        ? colWidthsRaw
            .split(",")
            .map((v) => Number(v.trim()))
            .filter((n) => Number.isFinite(n) && n > 0)
        : undefined;

      const colAlignsRaw = el.attrs.get("data-col-aligns");
      const colAligns = colAlignsRaw
        ? colAlignsRaw
            .split(",")
            .map((v) => v.trim().toLowerCase())
            .filter(
              (a): a is "left" | "center" | "right" =>
                a === "left" || a === "center" || a === "right"
            )
        : undefined;

      const tBlock: Extract<DocBlock, { type: "table" }> = {
        type: "table",
        id,
        headers,
        rows,
      };
      if (caption !== undefined && caption !== "") tBlock.caption = caption;
      if (colWidths && colWidths.length > 0) tBlock.colWidths = colWidths;
      if (colAligns && colAligns.length > 0) tBlock.colAligns = colAligns;
      if (anyHeaderFormatted) tBlock.headerRuns = headerRunsRaw;
      if (anyCellFormatted) tBlock.rowRuns = rowRunsRaw;

      results.push({ block: tBlock, startLine: el.startLine, endLine: el.endLine });
      continue;
    }

    if (tag === "figure" || tag === "img") {
      const id = idAlloc.resolve(
        el.attrs.get("id"),
        "image",
        el.startLine,
        warnings
      );
      checkElementAttributes(el, warnings, id);

      const imgElem =
        tag === "img"
          ? el
          : el.children.find(
              (c): c is XmlElementNode => c.kind === "element" && c.tag === "img"
            );
      if (imgElem && imgElem !== el) {
        checkElementAttributes(imgElem, warnings, id);
      }
      const rawSrc = imgElem?.attrs.get("src") ?? "";
      const src = isSafeImageSrc(rawSrc) ? rawSrc.trim() : "";
      if (rawSrc && !src) {
        warnings.push({
          kind: "stripped-attribute",
          line: imgElem?.startLine ?? el.startLine,
          blockId: id,
          detail: "src",
          message: `第 ${el.startLine} 行图片 src 包含不安全协议，已拦截`,
        });
      }
      const alt = imgElem?.attrs.get("alt");
      const figCapElem =
        tag === "figure"
          ? el.children.find(
              (c): c is XmlElementNode =>
                c.kind === "element" && c.tag === "figcaption"
            )
          : undefined;
      if (figCapElem) checkElementAttributes(figCapElem, warnings, id);
      const caption = figCapElem
        ? collectPlainText(figCapElem.children).trim()
        : undefined;

      const alignRaw = el.attrs.get("data-align")?.trim().toLowerCase();
      const align =
        alignRaw === "left" || alignRaw === "center" || alignRaw === "right"
          ? alignRaw
          : undefined;
      const widthRaw = el.attrs.get("data-width-mm");
      const widthNum = widthRaw !== undefined ? Number(widthRaw) : NaN;
      const widthMm =
        Number.isFinite(widthNum) && widthNum > 0 ? widthNum : undefined;

      const imgBlock: Extract<DocBlock, { type: "image" }> = {
        type: "image",
        id,
        src,
      };
      if (alt !== undefined) imgBlock.alt = alt;
      if (caption !== undefined && caption !== "") imgBlock.caption = caption;
      if (widthMm !== undefined) imgBlock.widthMm = widthMm;
      if (align !== undefined) imgBlock.align = align;

      results.push({
        block: imgBlock,
        startLine: el.startLine,
        endLine: el.endLine,
      });
      continue;
    }

    if (tag === "od-toc") {
      const id = idAlloc.resolve(el.attrs.get("id"), "toc", el.startLine, warnings);
      checkElementAttributes(el, warnings, id);
      const title = el.attrs.get("title");
      const maxLevelRaw = el.attrs.get("max-level");
      const parsedLevel = maxLevelRaw ? Number(maxLevelRaw) : NaN;
      const maxLevel =
        parsedLevel === 1 ||
        parsedLevel === 2 ||
        parsedLevel === 3 ||
        parsedLevel === 4
          ? parsedLevel
          : undefined;

      const tocBlock: Extract<DocBlock, { type: "toc" }> = { type: "toc", id };
      if (title !== undefined) tocBlock.title = title;
      if (maxLevel !== undefined) tocBlock.maxLevel = maxLevel;

      results.push({
        block: tocBlock,
        startLine: el.startLine,
        endLine: el.endLine,
      });
      continue;
    }

    if (tag === "od-section-break") {
      const id = idAlloc.resolve(
        el.attrs.get("id"),
        "section_break",
        el.startLine,
        warnings
      );
      checkElementAttributes(el, warnings, id);

      const breakRaw = el.attrs.get("break-type")?.trim();
      const breakType =
        breakRaw === "nextPage" ||
        breakRaw === "continuous" ||
        breakRaw === "evenPage" ||
        breakRaw === "oddPage"
          ? breakRaw
          : undefined;
      const orientRaw = el.attrs.get("orientation")?.trim();
      const orientation =
        orientRaw === "portrait" || orientRaw === "landscape"
          ? orientRaw
          : undefined;
      const pnStyleRaw = el.attrs.get("page-number-style")?.trim();
      const pageNumberStyle =
        pnStyleRaw === "decimal" ||
        pnStyleRaw === "lowerRoman" ||
        pnStyleRaw === "upperRoman" ||
        pnStyleRaw === "none"
          ? pnStyleRaw
          : undefined;
      const pnStartRaw = el.attrs.get("page-number-start");
      const pnStartNum = pnStartRaw !== undefined ? Number(pnStartRaw) : NaN;
      const pageNumberStart =
        Number.isInteger(pnStartNum) && pnStartNum >= 0 ? pnStartNum : undefined;
      const diffFirstRaw = el.attrs.get("different-first-page")?.trim().toLowerCase();
      const differentFirstPage =
        diffFirstRaw === "true"
          ? true
          : diffFirstRaw === "false"
          ? false
          : undefined;
      const headerText = el.attrs.get("header-text");
      const footerText = el.attrs.get("footer-text");
      const label = el.attrs.get("label");

      const sbBlock: Extract<DocBlock, { type: "section_break" }> = {
        type: "section_break",
        id,
      };
      if (breakType !== undefined) sbBlock.breakType = breakType;
      if (orientation !== undefined) sbBlock.orientation = orientation;
      if (pageNumberStyle !== undefined) sbBlock.pageNumberStyle = pageNumberStyle;
      if (pageNumberStart !== undefined) sbBlock.pageNumberStart = pageNumberStart;
      if (differentFirstPage !== undefined) {
        sbBlock.differentFirstPage = differentFirstPage;
      }
      if (headerText !== undefined) sbBlock.headerText = headerText;
      if (footerText !== undefined) sbBlock.footerText = footerText;
      if (label !== undefined) sbBlock.label = label;

      results.push({
        block: sbBlock,
        startLine: el.startLine,
        endLine: el.endLine,
      });
      continue;
    }

    if (tag === "hr") {
      const id = idAlloc.resolve(
        el.attrs.get("id"),
        "divider",
        el.startLine,
        warnings
      );
      checkElementAttributes(el, warnings, id);
      const styleRaw = el.attrs.get("data-style")?.trim();
      const style =
        styleRaw === "solid" || styleRaw === "double_red"
          ? styleRaw
          : undefined;
      const divBlock: Extract<DocBlock, { type: "divider" }> = {
        type: "divider",
        id,
      };
      if (style !== undefined) divBlock.style = style;
      results.push({
        block: divBlock,
        startLine: el.startLine,
        endLine: el.endLine,
      });
      continue;
    }

    if (tag === "od-page-break") {
      const id = idAlloc.resolve(
        el.attrs.get("id"),
        "page_break",
        el.startLine,
        warnings
      );
      checkElementAttributes(el, warnings, id);
      results.push({
        block: { type: "page_break", id },
        startLine: el.startLine,
        endLine: el.endLine,
      });
      continue;
    }

    // Unknown top-level tag: warn and recover plain text into a paragraph if non-empty
    warnings.push({
      kind: "unknown-tag",
      line: el.startLine,
      detail: tag,
      message: `第 ${el.startLine} 行遇到未支持的块级标签 <${tag}>，已自动降级处理`,
    });
    const fallbackText = collectPlainText(el.children).trim();
    if (fallbackText) {
      const id = idAlloc.resolve(
        el.attrs.get("id"),
        "paragraph",
        el.startLine,
        warnings
      );
      results.push({
        block: { type: "paragraph", id, runs: [{ text: fallbackText }] },
        startLine: el.startLine,
        endLine: el.endLine,
      });
    }
  }

  return results;
}

function parseOdXmlInternal(
  xml: string,
  opts?: OdXmlParseOptions
): {
  items: ParsedBlockWithLines[];
  warnings: XmlNormalizeWarning[];
  error?: string;
  errorLine?: number;
} {
  const warnings: XmlNormalizeWarning[] = [];
  const parsed = parseXmlTree(xml, warnings);
  if (parsed.error || !parsed.root) {
    return {
      items: [],
      warnings,
      error: parsed.error ?? "XML 解析失败",
      errorLine: parsed.errorLine,
    };
  }

  if (parsed.root.tag !== "od-doc") {
    return {
      items: [],
      warnings,
      error: `第 ${parsed.root.startLine} 行根元素必须为 <od-doc version="1">，当前为 <${parsed.root.tag}>`,
      errorLine: parsed.root.startLine,
    };
  }

  checkElementAttributes(parsed.root, warnings);
  const topElements = flattenTopLevelElements(parsed.root.children, warnings);
  const items = convertTopLevelElementsToBlocks(topElements, opts, warnings);
  return { items, warnings };
}

/**
 * Tolerant-input, strict-output XML parser & normalizer (`doc.xml` -> `DocBlock[]`).
 * - Auto-heals lone `&` (e.g. `R&D`) and handles `<![CDATA[...]]>`.
 * - Strips disallowed presentational attributes (`style`, `font`, `face`, `size`, `class`, `bgcolor`, `width`, etc.) with warnings.
 * - Allocates short stable IDs for missing or duplicated block IDs.
 *   **Mandatory `existingIds` contract**: when parsing ID-less XML against a baseline document
 *   to later reconcile via `reconcileBlockIds` / `docDiff`, callers MUST pass ALL baseline block IDs
 *   (including deleted blocks) in `opts.existingIds` so newly allocated IDs never collide with
 *   baseline IDs (allowing `reconcileBlockIds` Step 0 to trust any `next.id ∈ prev`).
 * - Strips handwritten heading prefixes when `opts.numbering?.enabled === true` (and level is managed).
 */
export function odXmlToBlocks(
  xml: string,
  opts?: OdXmlParseOptions
): OdXmlParseResult {
  const res = parseOdXmlInternal(xml, opts);
  if (res.error) {
    return {
      blocks: [],
      normalizedXml: "",
      warnings: res.warnings,
      error: res.error,
      errorLine: res.errorLine,
    };
  }

  const blocks = res.items.map((x) => x.block);
  const normalizedXml = blocksToOdXml(
    blocks,
    opts?.profile ? { profile: opts.profile } : undefined
  );
  return {
    blocks,
    normalizedXml,
    warnings: res.warnings,
  };
}

// ============================================================================
// Block Similarity & Three-Step Runtime ID Reconciliation (`reconcileBlockIds`)
// ============================================================================

function canonicalSerializeValue(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return "[" + value.map(canonicalSerializeValue).join(",") + "]";
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record)
    .filter((k) => record[k] !== undefined)
    .sort();
  return (
    "{" +
    keys
      .map((k) => `${JSON.stringify(k)}:${canonicalSerializeValue(record[k])}`)
      .join(",") +
    "}"
  );
}

/**
 * Deterministic canonical body serialization excluding `id` (and normalizing empty `numPrefix`),
 * shared by `reconcileBlockIds` (exact LCS) and `docDiff`.
 */
export function serializeBlockBody(b: DocBlock): string {
  const clone: Record<string, unknown> = { ...b };
  delete clone.id;
  if (b.type === "heading" && !b.numPrefix) {
    delete clone.numPrefix;
  }
  return canonicalSerializeValue(clone);
}

const SIM_CJK_CHAR_RE = /[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]/;

export function getBlockTextForSimilarity(b: DocBlock): string {
  switch (b.type) {
    case "title":
    case "subtitle":
    case "heading":
      return b.text;
    case "paragraph":
      return b.runs.map((r) => r.text).join("");
    case "list":
      return b.items.map((it) => it.map((r) => r.text).join("")).join(" ");
    case "quote":
      return `${b.title ?? ""} ${b.text}`.trim();
    case "code_block":
      return `${b.language ?? ""} ${b.code}`.trim();
    case "table":
      return `${b.caption ?? ""} ${b.headers.join(" ")} ${b.rows
        .flat()
        .join(" ")}`.trim();
    case "image":
      return `${b.caption ?? ""} ${b.alt ?? ""} ${b.src}`.trim();
    case "toc":
      return `${b.title ?? "目录"} ${b.maxLevel ?? 3}`;
    case "section_break":
      return `${b.label ?? ""} ${b.orientation ?? ""} ${b.headerText ?? ""}`.trim();
    case "divider":
      return b.style ?? "solid";
    case "page_break":
      return "page_break";
  }
}

function buildSimilarityGrams(text: string): string[] {
  const grams: string[] = [];
  const lower = text.toLowerCase();

  const words = lower.match(/[a-z0-9_]+/g);
  if (words) {
    for (const w of words) grams.push(`w:${w}`);
  }

  const cjkChars: string[] = [];
  for (const ch of text) {
    if (SIM_CJK_CHAR_RE.test(ch)) {
      cjkChars.push(ch);
    } else if (cjkChars.length > 0) {
      if (cjkChars.length === 1) {
        grams.push(`c1:${cjkChars[0]}`);
      } else {
        for (let i = 0; i < cjkChars.length - 1; i++) {
          grams.push(`c2:${cjkChars[i]}${cjkChars[i + 1]}`);
        }
      }
      cjkChars.length = 0;
    }
  }
  if (cjkChars.length === 1) {
    grams.push(`c1:${cjkChars[0]}`);
  } else if (cjkChars.length > 1) {
    for (let i = 0; i < cjkChars.length - 1; i++) {
      grams.push(`c2:${cjkChars[i]}${cjkChars[i + 1]}`);
    }
  }

  return grams;
}

export function diceSimilarity(a: string, b: string): number {
  if (a === b) return 1;
  const ga = buildSimilarityGrams(a);
  const gb = buildSimilarityGrams(b);
  if (ga.length === 0 && gb.length === 0) {
    return a.trim() === b.trim() ? 1 : 0;
  }
  if (ga.length === 0 || gb.length === 0) return 0;

  const counts = new Map<string, number>();
  for (const g of ga) {
    counts.set(g, (counts.get(g) ?? 0) + 1);
  }
  let intersection = 0;
  for (const g of gb) {
    const c = counts.get(g) ?? 0;
    if (c > 0) {
      intersection++;
      counts.set(g, c - 1);
    }
  }
  return (2 * intersection) / (ga.length + gb.length);
}

export function pairSimilarityScore(a: DocBlock, b: DocBlock): number | null {
  if (a.type !== b.type) return null;
  const threshold =
    a.type === "heading" && b.type === "heading" && a.level === b.level
      ? 0.3
      : 0.35;
  const sim = diceSimilarity(
    getBlockTextForSimilarity(a),
    getBlockTextForSimilarity(b)
  );
  return sim >= threshold ? sim : null;
}

function findExactLcsPairs(
  prevBodies: string[],
  nextBodies: string[]
): { prevIdx: number; nextIdx: number }[] {
  const mTotal = prevBodies.length;
  const nTotal = nextBodies.length;
  if (mTotal === 0 || nTotal === 0) return [];

  let prefix = 0;
  while (
    prefix < mTotal &&
    prefix < nTotal &&
    prevBodies[prefix] === nextBodies[prefix]
  ) {
    prefix++;
  }

  let suffix = 0;
  while (
    suffix < mTotal - prefix &&
    suffix < nTotal - prefix &&
    prevBodies[mTotal - 1 - suffix] === nextBodies[nTotal - 1 - suffix]
  ) {
    suffix++;
  }

  const pairs: { prevIdx: number; nextIdx: number }[] = [];
  for (let k = 0; k < prefix; k++) {
    pairs.push({ prevIdx: k, nextIdx: k });
  }

  const mMid = mTotal - prefix - suffix;
  const nMid = nTotal - prefix - suffix;

  if (mMid > 0 && nMid > 0) {
    if (mMid * nMid <= 250_000) {
      const stride = nMid + 1;
      const dp = new Uint32Array((mMid + 1) * stride);
      for (let i = 1; i <= mMid; i++) {
        const aBody = prevBodies[prefix + i - 1];
        const row = i * stride;
        const prevRow = (i - 1) * stride;
        for (let j = 1; j <= nMid; j++) {
          if (aBody === nextBodies[prefix + j - 1]) {
            dp[row + j] = dp[prevRow + j - 1] + 1;
          } else {
            const up = dp[prevRow + j];
            const left = dp[row + j - 1];
            dp[row + j] = up >= left ? up : left;
          }
        }
      }

      const midPairs: { prevIdx: number; nextIdx: number }[] = [];
      let i = mMid;
      let j = nMid;
      while (i > 0 && j > 0) {
        if (prevBodies[prefix + i - 1] === nextBodies[prefix + j - 1]) {
          midPairs.push({ prevIdx: prefix + i - 1, nextIdx: prefix + j - 1 });
          i--;
          j--;
        } else if (dp[(i - 1) * stride + j] >= dp[i * stride + (j - 1)]) {
          i--;
        } else {
          j--;
        }
      }
      midPairs.reverse();
      pairs.push(...midPairs);
    } else {
      // Linear fallback for huge documents to prevent quadratic blowup
      const buckets = new Map<string, number[]>();
      for (let i = 0; i < mMid; i++) {
        const key = prevBodies[prefix + i];
        let arr = buckets.get(key);
        if (!arr) {
          arr = [];
          buckets.set(key, arr);
        }
        arr.push(prefix + i);
      }
      let minPrev = prefix;
      for (let j = 0; j < nMid; j++) {
        const candidates = buckets.get(nextBodies[prefix + j]);
        if (!candidates) continue;
        const hit = candidates.find((idx) => idx >= minPrev);
        if (hit !== undefined) {
          pairs.push({ prevIdx: hit, nextIdx: prefix + j });
          minPrev = hit + 1;
        }
      }
    }
  }

  for (let k = suffix - 1; k >= 0; k--) {
    pairs.push({ prevIdx: mTotal - 1 - k, nextIdx: nTotal - 1 - k });
  }

  return pairs;
}

function matchGapPairsBySimilarity(
  prevGap: DocBlock[],
  nextGap: DocBlock[]
): { prevIdx: number; nextIdx: number }[] {
  const m = prevGap.length;
  const n = nextGap.length;
  if (m === 0 || n === 0 || m * n > 250_000) return [];

  const dp: number[][] = Array.from({ length: m + 1 }, () =>
    new Array<number>(n + 1).fill(0)
  );
  const scores: (number | null)[][] = Array.from({ length: m }, (_, i) =>
    Array.from({ length: n }, (_, j) =>
      pairSimilarityScore(prevGap[i], nextGap[j])
    )
  );

  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      let best = Math.max(dp[i - 1][j], dp[i][j - 1]);
      const sc = scores[i - 1][j - 1];
      if (sc !== null) {
        const diag = dp[i - 1][j - 1] + sc + 0.01;
        if (diag > best) best = diag;
      }
      dp[i][j] = best;
    }
  }

  const matched: { prevIdx: number; nextIdx: number }[] = [];
  let i = m;
  let j = n;
  while (i > 0 && j > 0) {
    const sc = scores[i - 1][j - 1];
    if (
      sc !== null &&
      Math.abs(dp[i][j] - (dp[i - 1][j - 1] + sc + 0.01)) < 1e-9
    ) {
      matched.push({ prevIdx: i - 1, nextIdx: j - 1 });
      i--;
      j--;
    } else if (dp[i - 1][j] >= dp[i][j - 1]) {
      i--;
    } else {
      j--;
    }
  }
  matched.reverse();
  return matched;
}

/**
 * Compute monotonic longest-increasing-subsequence (LIS) ID anchors between `baseBlocks`
 * and `proposedBlocks` so anchored blocks never cross.
 */
export function findMonotonicIdAnchors(
  baseBlocks: DocBlock[],
  proposedBlocks: DocBlock[],
  opts?: { requireSameType?: boolean }
): { bIdx: number; pIdx: number }[] {
  const baseIdxById = new Map<string, number>();
  baseBlocks.forEach((b, idx) => {
    if (b.id && !baseIdxById.has(b.id)) baseIdxById.set(b.id, idx);
  });

  const requireSameType = opts?.requireSameType ?? false;
  const pairs: { bIdx: number; pIdx: number }[] = [];
  proposedBlocks.forEach((nb, pIdx) => {
    if (!nb.id) return;
    const bIdx = baseIdxById.get(nb.id);
    if (bIdx !== undefined) {
      if (!requireSameType || baseBlocks[bIdx].type === nb.type) {
        pairs.push({ bIdx, pIdx });
      }
    }
  });

  if (pairs.length <= 1) return pairs;

  const n = pairs.length;
  const lisLen = new Array<number>(n).fill(1);
  const prev = new Array<number>(n).fill(-1);
  let bestEnd = 0;
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < i; j++) {
      if (pairs[j].bIdx < pairs[i].bIdx && lisLen[j] + 1 > lisLen[i]) {
        lisLen[i] = lisLen[j] + 1;
        prev[i] = j;
      }
    }
    if (lisLen[i] > lisLen[bestEnd]) {
      bestEnd = i;
    }
  }

  const anchors: { bIdx: number; pIdx: number }[] = [];
  for (let k = bestEnd; k !== -1; k = prev[k]) {
    anchors.push(pairs[k]);
  }
  anchors.reverse();
  return anchors;
}

/**
 * Four-step runtime block ID reconciliation for `.od` documents:
 * 0. Trusted ID anchors: blocks with `next.id ∈ prev` and matching `block.type` form a monotonic LIS
 *    (preserving identity even for completely rewritten blocks edited in-place).
 *    **Prerequisite contract**: ID-less XML parsed against a baseline MUST pass `opts.existingIds`
 *    to `odXmlToBlocks` so freshly assigned parser IDs never collide with `prev` IDs.
 * 1. Inside each gap between Step 0 anchors, exact content LCS (ignoring `id`) inherits original `prev` IDs.
 * 2. Inside sub-gaps between LCS anchors, similarity DP pairs same-type edited blocks and inherits IDs.
 * 3. Remaining blocks receive fresh non-conflicting IDs (using `"s"` prefix for headings).
 */
export function reconcileBlockIds(
  prev: DocBlock[],
  next: DocBlock[]
): DocBlock[] {
  if (next.length === 0) return [];

  const inheritedIds: (string | undefined)[] = new Array(next.length).fill(
    undefined
  );

  // Step 0: monotonic LIS anchors over trusted matching-type IDs present in `prev`
  const step0Anchors = findMonotonicIdAnchors(prev, next, {
    requireSameType: true,
  });

  const prevBodies = prev.map(serializeBlockBody);
  const nextBodies = next.map(serializeBlockBody);

  const reconcileGap = (
    prevStart: number,
    prevEnd: number,
    nextStart: number,
    nextEnd: number
  ) => {
    if (prevStart >= prevEnd || nextStart >= nextEnd) return;

    const gapPrevBodies = prevBodies.slice(prevStart, prevEnd);
    const gapNextBodies = nextBodies.slice(nextStart, nextEnd);

    // Step 1: exact content LCS within this Step 0 gap
    const lcsAnchors = findExactLcsPairs(gapPrevBodies, gapNextBodies);

    let subPrev = 0;
    let subNext = 0;
    for (const anchor of lcsAnchors) {
      if (anchor.prevIdx > subPrev && anchor.nextIdx > subNext) {
        const subPrevBlocks = prev.slice(
          prevStart + subPrev,
          prevStart + anchor.prevIdx
        );
        const subNextBlocks = next.slice(
          nextStart + subNext,
          nextStart + anchor.nextIdx
        );
        // Step 2: gap similarity DP
        for (const pair of matchGapPairsBySimilarity(
          subPrevBlocks,
          subNextBlocks
        )) {
          const pid = prev[prevStart + subPrev + pair.prevIdx]?.id;
          if (pid) {
            inheritedIds[nextStart + subNext + pair.nextIdx] = pid;
          }
        }
      }

      const pid = prev[prevStart + anchor.prevIdx]?.id;
      if (pid) {
        inheritedIds[nextStart + anchor.nextIdx] = pid;
      }
      subPrev = anchor.prevIdx + 1;
      subNext = anchor.nextIdx + 1;
    }

    // Trailing sub-gap within this Step 0 gap
    const tailPrevLen = prevEnd - prevStart - subPrev;
    const tailNextLen = nextEnd - nextStart - subNext;
    if (tailPrevLen > 0 && tailNextLen > 0) {
      const subPrevBlocks = prev.slice(prevStart + subPrev, prevEnd);
      const subNextBlocks = next.slice(nextStart + subNext, nextEnd);
      for (const pair of matchGapPairsBySimilarity(
        subPrevBlocks,
        subNextBlocks
      )) {
        const pid = prev[prevStart + subPrev + pair.prevIdx]?.id;
        if (pid) {
          inheritedIds[nextStart + subNext + pair.nextIdx] = pid;
        }
      }
    }
  };

  let curPrev = 0;
  let curNext = 0;
  for (const anchor of step0Anchors) {
    reconcileGap(curPrev, anchor.bIdx, curNext, anchor.pIdx);
    const pid = prev[anchor.bIdx]?.id;
    if (pid) {
      inheritedIds[anchor.pIdx] = pid;
    }
    curPrev = anchor.bIdx + 1;
    curNext = anchor.pIdx + 1;
  }
  reconcileGap(curPrev, prev.length, curNext, next.length);

  // Step 3: allocate non-conflicting fresh IDs for remaining unmatched blocks
  const reserved = new Set<string>();
  for (const b of prev) {
    if (b.id) reserved.add(b.id);
  }
  const usedOut = new Set<string>();
  const alloc = new BlockIdAllocator([], reserved);

  return next.map((block, idx) => {
    const candidate = inheritedIds[idx]?.trim();
    let finalId: string;
    if (candidate && !usedOut.has(candidate)) {
      finalId = candidate;
      usedOut.add(finalId);
    } else {
      do {
        finalId = alloc.allocateFresh(block.type);
      } while (usedOut.has(finalId));
      usedOut.add(finalId);
    }
    return block.id === finalId ? block : { ...block, id: finalId };
  });
}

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

export function computeOdXmlRevision(xml: string): string {
  const normalized = xml.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  return `rev_${sha256HexUtf8(normalized).slice(0, 12)}`;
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
      return (block.caption?.length ?? 0) + (block.alt?.length ?? 0);
    case "toc":
      return block.title?.length ?? 0;
    case "section_break":
      return block.label?.length ?? 0;
    case "divider":
    case "page_break":
      return 0;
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
  const docRevision = computeOdXmlRevision(normXml);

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
          .join("\n")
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

export interface ApplyOdXmlEditOptions {
  oldText: string;
  newText: string;
  /**
   * Optimistic-lock revision token returned by `readOdXmlSlice`:
   * - When `sectionId` is set, checked against that section slice's revision (enabling conflict-free concurrent edits across different sections).
   * - When `sectionId` is omitted, checked against the full document's revision.
   */
  expectedRevision?: string;
  sectionId?: string;
  numbering?: HeadingNumbering;
  profile?: StyleProfile;
  allowGenericSafe?: boolean;
  ast?: AstSliceContext;
  /**
   * All block IDs from the baseline document **including blocks deleted by this edit**.
   * Callers MUST pass the complete baseline ID set so newly created blocks never reuse a deleted
   * block's ID and trick `docDiff` into aligning a delete+add as a `modified` block.
   */
  existingIds?: Set<string>;
}

export interface ApplyOdXmlEditResult {
  ok: boolean;
  xml: string;
  blocks: DocBlock[];
  lineMap?: Map<string, [number, number]>;
  /** Whole-document revision hash after edit (or current whole-document revision on failure) */
  revision: string;
  /** Updated section-slice revision when `opts.sectionId` was specified */
  sectionRevision?: string;
  warnings: XmlNormalizeWarning[];
  error?: string;
  errorLine?: number;
  conflict?: boolean;
}

function countOccurrences(haystack: string, needle: string): number {
  if (!needle) return 0;
  let count = 0;
  let idx = 0;
  while ((idx = haystack.indexOf(needle, idx)) !== -1) {
    count++;
    idx += needle.length;
  }
  return count;
}

/**
 * Apply a targeted XML edit with:
 * - Optimistic concurrency control (`expectedRevision`, section-scoped when `sectionId` is set)
 * - Optional section scoping (`sectionId`, using `opts.ast` `lineMap` when supplied)
 * - Uniqueness check for `oldText`
 * - Automatic restricted-XHTML syntax validation and normalization (errors carry exact line numbers)
 */
export function applyOdXmlEdit(
  xml: string,
  opts: ApplyOdXmlEditOptions
): ApplyOdXmlEditResult {
  const normXml = xml.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const currentDocRevision = computeOdXmlRevision(normXml);

  const oldText = opts.oldText.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const newText = opts.newText.replace(/\r\n/g, "\n").replace(/\r/g, "\n");

  let candidateXml: string;

  if (opts.sectionId) {
    const range = findLineRangeForSectionOrBlock(
      normXml,
      opts.sectionId,
      opts.ast
    );
    if (!range) {
      return {
        ok: false,
        xml: normXml,
        blocks: [],
        revision: currentDocRevision,
        warnings: [],
        error: `未找到指定的章节或区块 ID: "${opts.sectionId}"`,
      };
    }

    const lines = normXml.split("\n");
    const beforeLines = lines.slice(0, range.startLine - 1);
    const targetSlice = lines
      .slice(range.startLine - 1, range.endLine)
      .join("\n");
    const afterLines = lines.slice(range.endLine);
    const currentSectionRevision = computeOdXmlRevision(targetSlice);

    if (
      opts.expectedRevision &&
      opts.expectedRevision !== currentSectionRevision
    ) {
      return {
        ok: false,
        xml: normXml,
        blocks: [],
        revision: currentDocRevision,
        sectionRevision: currentSectionRevision,
        warnings: [],
        conflict: true,
        error: `章节 "${opts.sectionId}" 内容已变更（节级乐观锁拒绝）：期望版本 ${opts.expectedRevision}，当前节版本 ${currentSectionRevision}，请重新读取该节后再编辑`,
      };
    }

    if (!oldText) {
      return {
        ok: false,
        xml: normXml,
        blocks: [],
        revision: currentDocRevision,
        sectionRevision: currentSectionRevision,
        warnings: [],
        error: "oldText 不能为空，请提供要替换的目标 XML 片段",
      };
    }

    const hits = countOccurrences(targetSlice, oldText);
    if (hits === 0) {
      return {
        ok: false,
        xml: normXml,
        blocks: [],
        revision: currentDocRevision,
        sectionRevision: currentSectionRevision,
        warnings: [],
        error: `在章节 "${opts.sectionId}"（第 ${range.startLine}-${range.endLine} 行）中未找到匹配的 oldText`,
      };
    }
    if (hits > 1) {
      return {
        ok: false,
        xml: normXml,
        blocks: [],
        revision: currentDocRevision,
        sectionRevision: currentSectionRevision,
        warnings: [],
        error: `oldText 在章节 "${opts.sectionId}" 中命中了 ${hits} 处，请提供更多上下文以唯一定位`,
      };
    }

    const matchIdx = targetSlice.indexOf(oldText);
    const replacedSlice =
      targetSlice.slice(0, matchIdx) +
      newText +
      targetSlice.slice(matchIdx + oldText.length);

    candidateXml = [...beforeLines, replacedSlice, ...afterLines].join("\n");
  } else {
    if (
      opts.expectedRevision &&
      opts.expectedRevision !== currentDocRevision
    ) {
      return {
        ok: false,
        xml: normXml,
        blocks: [],
        revision: currentDocRevision,
        warnings: [],
        conflict: true,
        error: `文档版本已变更（乐观锁拒绝）：期望版本 ${opts.expectedRevision}，当前版本 ${currentDocRevision}，请重新读取后再编辑`,
      };
    }

    if (!oldText) {
      return {
        ok: false,
        xml: normXml,
        blocks: [],
        revision: currentDocRevision,
        warnings: [],
        error: "oldText 不能为空，请提供要替换的目标 XML 片段",
      };
    }

    const hits = countOccurrences(normXml, oldText);
    if (hits === 0) {
      return {
        ok: false,
        xml: normXml,
        blocks: [],
        revision: currentDocRevision,
        warnings: [],
        error: "未在当前文档 XML 中找到匹配的 oldText",
      };
    }
    if (hits > 1) {
      return {
        ok: false,
        xml: normXml,
        blocks: [],
        revision: currentDocRevision,
        warnings: [],
        error: `oldText 在文档中命中了 ${hits} 处，请提供更多上下文或指定 sectionId 以唯一定位`,
      };
    }

    const matchIdx = normXml.indexOf(oldText);
    candidateXml =
      normXml.slice(0, matchIdx) +
      newText +
      normXml.slice(matchIdx + oldText.length);
  }

  const effectiveNumbering =
    opts.numbering ?? opts.profile?.numbering ?? opts.ast?.numbering;
  const effectiveExistingIds = new Set<string>(opts.existingIds ?? []);
  if (opts.ast) {
    for (const b of opts.ast.blocks) {
      if (b.id) effectiveExistingIds.add(b.id);
    }
  }
  const parsed = odXmlToBlocks(candidateXml, {
    numbering: effectiveNumbering,
    profile: opts.profile,
    allowGenericSafe: opts.allowGenericSafe,
    existingIds: effectiveExistingIds,
  });

  if (parsed.error) {
    return {
      ok: false,
      xml: normXml,
      blocks: [],
      revision: currentDocRevision,
      warnings: parsed.warnings,
      error: parsed.error,
      errorLine: parsed.errorLine,
    };
  }

  const finalBlocks = opts.ast
    ? reconcileBlockIds(opts.ast.blocks, parsed.blocks)
    : parsed.blocks;
  const serialized = serializeBlocksWithLineMap(
    finalBlocks,
    opts.profile ? { profile: opts.profile } : undefined
  );

  const nextDocRevision = computeOdXmlRevision(serialized.xml);
  let nextSectionRevision: string | undefined;
  if (opts.sectionId) {
    const updatedRange = opts.ast
      ? findLineRangeInAst(
          finalBlocks,
          serialized.lineMap,
          opts.sectionId,
          effectiveNumbering
        )
      : findLineRangeForSectionOrBlock(serialized.xml, opts.sectionId);
    if (updatedRange) {
      const nextLines = serialized.xml.split("\n");
      nextSectionRevision = computeOdXmlRevision(
        nextLines
          .slice(updatedRange.startLine - 1, updatedRange.endLine)
          .join("\n")
      );
    }
  }

  return {
    ok: true,
    xml: serialized.xml,
    blocks: finalBlocks,
    lineMap: serialized.lineMap,
    revision: nextDocRevision,
    sectionRevision: nextSectionRevision,
    warnings: parsed.warnings,
  };
}
