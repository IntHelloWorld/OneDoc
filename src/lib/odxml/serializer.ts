import type { DocBlock, TextRun } from "../../types/document";
import type { StyleProfile } from "../../types/style";
import { assertNever } from "../assertNever";
import { assertHeadingRuns } from "../headingRuns";
import { InlineMathError, parseInlineMath } from "../inlineMath";
import { isSafeImageSrc } from "../imagePolicy";
import { isSafeColorValue } from "../style/color";
import { compareCodePoint, normalizeDocumentFields } from "../templateFields";
import { assertSuperscript } from "./inlineRuns";
import {
  isDefaultImageAlign,
  isDefaultParagraphAlign,
  isRedundantRunColor,
  stripRedundantColorsFromRuns,
} from "./normalizer";
import { escapeCdata, escapeXmlAttr, escapeXmlText } from "./xmlParser";

// ============================================================================
// Serializer: DocBlock[] -> Canonical Pretty-Printed Restricted XHTML (doc.xml)
// ============================================================================

export interface SerializeOdXmlOptions {
  profile?: StyleProfile;
  includeIds?: boolean;
  fields?: Record<string, string>;
}

function serializeFieldsBlock(fields?: Record<string, string>): string | null {
  const normalized = normalizeDocumentFields(fields);
  if (!normalized) {
    return null;
  }
  const lines = ["  <od-fields>"];
  for (const [key, value] of Object.entries(normalized).sort(([a], [b]) =>
    compareCodePoint(a, b)
  )) {
    lines.push(
      `    <od-field key="${escapeXmlAttr(key)}">${escapeXmlText(value)}</od-field>`
    );
  }
  lines.push("  </od-fields>");
  return lines.join("\n");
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
  stripDefaults = false,
  allowMath = false
): string {
  const effectiveRuns = stripDefaults
    ? stripRedundantColorsFromRuns(runs, roleDefaultColor, false)
    : runs;

  return effectiveRuns
    .map((run) => {
      assertSuperscript(run);
      if (run.math !== undefined) {
        if (
          !allowMath || run.math !== "omml" ||
          run.bold !== undefined || run.italic !== undefined || run.underline !== undefined ||
          run.code !== undefined || run.color !== undefined
        ) {
          throw new InlineMathError("行内公式只能直接用于段落或列表项，不能嵌套文字格式");
        }
        parseInlineMath(run.text);
        return `<math>${escapeXmlText(run.text)}</math>`;
      }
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
      if (run.superscript) inner = `<sup>${inner}</sup>`;
      if (run.underline) inner = `<u>${inner}</u>`;
      if (run.italic) inner = `<i>${inner}</i>`;
      if (run.bold) inner = `<b>${inner}</b>`;
      return inner;
    })
    .join("");
}

function nonEmptyAttr(val: string | undefined): string | undefined {
  return val !== undefined && val.trim().length > 0 ? val : undefined;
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
      const tag = `h${block.level}` as const;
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
        ["layoutRef", block.layoutRef],
      ]);
      const suppressNum = Boolean(profile?.numbering.enabled);
      const prefixXml =
        !suppressNum && block.numPrefix && block.numPrefix.trim().length > 0
          ? `<num>${escapeXmlText(block.numPrefix)}</num>`
          : "";
      assertHeadingRuns(block);
      const title = block.runs
        ? serializeRuns(block.runs, profile?.typography[tag].color, stripDefaults)
        : escapeXmlText(block.text);
      return `  <${tag}${attrs}>${prefixXml}${title}</${tag}>`;
    }

    case "paragraph": {
      const effectiveAlign =
        profile && isDefaultParagraphAlign(block.align, profile)
          ? undefined
          : nonEmptyAttr(block.align);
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
        stripDefaults,
        true
      )}</p>`;
    }

    case "list": {
      const tag = block.ordered ? "ol" : "ul";
      const attrs = attrsToString([idPair(block.id)]);
      if (block.items.length === 0) {
        return `  <${tag}${attrs}>\n  </${tag}>`;
      }
      const itemsXml = block.items
        .map(
          (runs) =>
            `    <li>${serializeRuns(
              runs,
              profile?.typography.body.color,
              stripDefaults,
              true
            )}</li>`
        )
        .join("\n");
      return `  <${tag}${attrs}>\n${itemsXml}\n  </${tag}>`;
    }

    case "quote": {
      const attrs = attrsToString([
        idPair(block.id),
        ["data-variant", nonEmptyAttr(block.variant)],
        ["data-title", nonEmptyAttr(block.title)],
      ]);
      return `  <blockquote${attrs}>${serializeInlineTextWithBreaks(
        block.text
      )}</blockquote>`;
    }

    case "code_block": {
      const attrs = attrsToString([
        idPair(block.id),
        ["data-lang", nonEmptyAttr(block.language)],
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
      if (block.caption !== undefined && block.caption.trim() !== "") {
        lines.push(`    <caption>${escapeXmlText(block.caption)}</caption>`);
      }
      const headerCols = Math.max(
        block.headers.length,
        block.headerRuns?.length ?? 0
      );
      if (headerCols > 0) {
        const thParts: string[] = [];
        for (let c = 0; c < headerCols; c++) {
          const runs = block.headerRuns?.[c];
          const inner =
            runs && runs.length > 0
              ? serializeRuns(
                  runs,
                  profile?.typography.tableHeader.color,
                  stripDefaults
                )
              : serializeInlineTextWithBreaks(block.headers[c] ?? "");
          thParts.push(`<th>${inner}</th>`);
        }
        lines.push(`    <thead>`);
        lines.push(`      <tr>${thParts.join("")}</tr>`);
        lines.push(`    </thead>`);
      }
      const rowCount = Math.max(
        block.rows.length,
        block.rowRuns?.length ?? 0
      );
      lines.push(`    <tbody>`);
      for (let r = 0; r < rowCount; r++) {
        const row = block.rows[r] ?? [];
        const rowRuns = block.rowRuns?.[r];
        const cols = Math.max(row.length, rowRuns?.length ?? 0, headerCols);
        const tdParts: string[] = [];
        for (let c = 0; c < cols; c++) {
          const runs = rowRuns?.[c];
          const inner =
            runs && runs.length > 0
              ? serializeRuns(
                  runs,
                  profile?.typography.tableCell.color,
                  stripDefaults
                )
              : serializeInlineTextWithBreaks(row[c] ?? "");
          tdParts.push(`<td>${inner}</td>`);
        }
        lines.push(`      <tr>${tdParts.join("")}</tr>`);
      }
      lines.push(`    </tbody>`);
      lines.push(`  </table>`);
      return lines.join("\n");
    }

    case "image": {
      const effectiveAlign =
        profile && isDefaultImageAlign(block.align)
          ? undefined
          : nonEmptyAttr(block.align);
      const figAttrs = attrsToString([
        idPair(block.id),
        ["data-align", effectiveAlign],
        [
          "data-width-mm",
          block.widthMm !== undefined ? String(block.widthMm) : undefined,
        ],
      ]);
      const safeSrc =
        block.src && isSafeImageSrc(block.src) ? block.src.trim() : "";
      const imgAttrs = attrsToString([
        ["src", safeSrc],
        ["alt", nonEmptyAttr(block.alt)],
      ]);
      const capXml =
        block.caption !== undefined && block.caption.trim() !== ""
          ? `<figcaption>${escapeXmlText(block.caption)}</figcaption>`
          : "";
      return `  <figure${figAttrs}><img${imgAttrs} />${capXml}</figure>`;
    }

    case "toc": {
      const attrs = attrsToString([
        idPair(block.id),
        ["title", nonEmptyAttr(block.title)],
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
        ["break-type", nonEmptyAttr(block.breakType)],
        ["orientation", nonEmptyAttr(block.orientation)],
        ["page-number-style", nonEmptyAttr(block.pageNumberStyle)],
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
        ["label", nonEmptyAttr(block.label)],
      ]);
      return `  <od-section-break${attrs} />`;
    }

    case "divider": {
      const attrs = attrsToString([
        idPair(block.id),
        ["data-style", nonEmptyAttr(block.style)],
      ]);
      return `  <hr${attrs} />`;
    }

    case "page_break": {
      const attrs = attrsToString([idPair(block.id)]);
      return `  <od-page-break${attrs} />`;
    }

    default:
      return assertNever(block, "serializeBlock");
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
  const fieldsChunk = serializeFieldsBlock(options?.fields);
  if (blocks.length === 0) {
    const body = fieldsChunk ? `${fieldsChunk}\n` : "";
    return {
      xml: `<?xml version="1.0" encoding="UTF-8"?>\n<od-doc version="1">\n${body}</od-doc>\n`,
      lineMap,
    };
  }

  let curLine = 3; // Line 1: XML declaration, Line 2: <od-doc version="1">
  const chunks: string[] = [];
  if (fieldsChunk) {
    chunks.push(fieldsChunk);
    curLine += fieldsChunk.split("\n").length;
  }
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
