import type { DocBlock, TextRun } from "../../types/document";
import type { StyleProfile } from "../../types/style";
import { assertNever } from "../assertNever";
import { assertHeadingRuns } from "../headingRuns";
import { InlineMathError, parseInlineMath } from "../inlineMath";
import { isSafeImageSrc } from "../imagePolicy";
import { artworkJson, assertParagraphArtwork } from "../artwork/document";
import { isSafeColorValue } from "../style/color";
import { isLayoutId } from "../style/headingLayouts";
import { repeatRowsJson } from "../repeatRows";
import { resolveTableGrid, splitCellParagraphs } from "../tableGrid";
import { compareCodePoint, normalizeDocumentFields } from "../templateFields";
import { isFieldHost } from "../writingFields";
import { assertRunFormatting } from "./inlineRuns";
import { serializeTypographyAttributes } from "./runTypography";
import { serializePictureAttributes } from "./pictureLayout";
import {
  isDefaultImageAlign,
  isDefaultParagraphAlign,
  isRedundantRunColor,
  stripRedundantColorsFromRuns,
  tableRoleColors,
} from "./normalizer";
import { escapeCdata, escapeXmlAttr, escapeXmlText } from "./xmlParser";

// ============================================================================
// Serializer: DocBlock[] -> Canonical Pretty-Printed Restricted XHTML (doc.xml)
// ============================================================================

/** Mirror common::zip_guard::MAX_ENTRY_UNCOMPRESSED_BYTES after XML escaping.
 * Each UTF-16 code unit produces at most three UTF-8 bytes. */
export function exceedsDocXmlLimit(xml: string): boolean {
  const limit = 20 * 1024 * 1024;
  return xml.length > limit || (xml.length * 3 > limit && new TextEncoder().encode(xml).length > limit);
}

export interface SerializeOdXmlOptions {
  profile?: StyleProfile;
  includeIds?: boolean;
  fields?: Record<string, string>;
}

export function serializeFieldsBlock(fields?: Record<string, string>): string | null {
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
      assertRunFormatting(run);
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
      let inner = run.fieldRef === undefined ? serializeInlineTextWithBreaks(run.text)
        : '<od-ref id="' + run.fieldRef + '"/>';
      const color = run.color && isSafeColorValue(run.color) &&
        (!stripDefaults || !isRedundantRunColor(run.color, roleDefaultColor)) ? run.color : undefined;
      if (color || run.typography || run.bold === false || run.italic === false) {
        const attrs = attrsToString([
          ["color", color],
          ["bold", run.bold === false ? "false" : undefined],
          ["italic", run.italic === false ? "false" : undefined],
          ...(run.typography ? serializeTypographyAttributes(run.typography) : []),
        ]);
        inner = `<span${attrs}>${inner}</span>`;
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

export function serializeBlock(
  block: DocBlock,
  options?: SerializeOdXmlOptions,
  indent = "  "
): string {
  const includeIds = options?.includeIds ?? false;
  const profile = options?.profile;
  const stripDefaults = profile !== undefined && !isFieldHost(block);
  if ((block.type === "heading" || block.type === "paragraph" || block.type === "page_break") &&
      block.layoutRef !== undefined && !isLayoutId(block.layoutRef)) {
    throw new Error("版式标识 layoutRef 无效");
  }
  const idPair = (id: string): [string, string | undefined] => [
    "id",
    includeIds ? id : undefined,
  ];

  switch (block.type) {
    case "title": {
      const attrs = attrsToString([idPair(block.id)]);
      return `${indent}<od-title${attrs}>${escapeXmlText(block.text)}</od-title>`;
    }

    case "subtitle": {
      const attrs = attrsToString([idPair(block.id)]);
      return `${indent}<od-subtitle${attrs}>${escapeXmlText(block.text)}</od-subtitle>`;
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
      return `${indent}<${tag}${attrs}>${prefixXml}${title}</${tag}>`;
    }

    case "paragraph": {
      const effectiveAlign =
        stripDefaults && block.layoutRef === undefined && isDefaultParagraphAlign(block.align, profile)
          ? undefined
          : nonEmptyAttr(block.align);
      const attrs = attrsToString([
        idPair(block.id),
        ["align", effectiveAlign],
        [
          "indent",
          block.indent !== undefined ? String(block.indent) : undefined,
        ],
        ["layoutRef", block.layoutRef],
        ["artwork", block.artwork === undefined ? undefined : artworkJson(block.artwork)],
      ]);
      return `${indent}<p${attrs}>${serializeRuns(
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
        return `${indent}<${tag}${attrs}>\n${indent}</${tag}>`;
      }
      const itemsXml = block.items
        .map(
          (runs) =>
            `${indent}  <li>${serializeRuns(
              runs,
              profile?.typography.body.color,
              stripDefaults,
              true
            )}</li>`
        )
        .join("\n");
      return `${indent}<${tag}${attrs}>\n${itemsXml}\n${indent}</${tag}>`;
    }

    case "quote": {
      const attrs = attrsToString([
        idPair(block.id),
        ["data-variant", nonEmptyAttr(block.variant)],
        ["data-title", nonEmptyAttr(block.title)],
      ]);
      return `${indent}<blockquote${attrs}>${serializeInlineTextWithBreaks(
        block.text
      )}</blockquote>`;
    }

    case "code_block": {
      const attrs = attrsToString([
        idPair(block.id),
        ["data-lang", nonEmptyAttr(block.language)],
      ]);
      return `${indent}<pre${attrs}><code><![CDATA[${escapeCdata(
        block.code
      )}]]></code></pre>`;
    }

    case "table": {
      const layout = resolveTableGrid(block);
      const attrs = attrsToString([
        idPair(block.id),
        ["data-layout-ref", block.grid?.layoutRef],
        ["data-grid", block.grid && !block.grid.layoutRef && !block.grid.rows && !block.grid.cells ? "true" : undefined],
        ["data-repeat-rows", block.grid?.repeatRows && repeatRowsJson(block.grid.repeatRows)],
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
      const lines: string[] = [`${indent}<table${attrs}>`];
      if (block.caption !== undefined && block.caption.trim() !== "") {
        lines.push(`${indent}  <caption>${escapeXmlText(block.caption)}</caption>`);
      }
      const headerCols = Math.max(
        block.headers.length,
        block.headerRuns?.length ?? 0
      );
      const colors = tableRoleColors(block, profile);
      const serializeRow = (
        index: number,
        tag: "th" | "td",
        values: string[],
        rich: TextRun[][] | undefined
      ): string => {
        const row = layout?.rows[index];
        const rowAttrs = row ? attrsToString([
          ["data-grid-before", row.before?.toString()],
          ["data-grid-after", row.after?.toString()],
        ]) : "";
        const defaultColor = tag === "th"
          ? colors?.tableHeader.color
          : colors?.tableCell.color;
        const cols = Math.max(values.length, rich?.length ?? 0, headerCols);
        const parts: string[] = [];
        for (let col = 0; col < cols; col++) {
          const origin = layout?.cells[index][col];
          if (layout && !origin) continue;
          const cellAttrs = origin ? attrsToString([
            ["colspan", origin.colSpan?.toString()],
            ["rowspan", origin.rowSpan?.toString()],
          ]) : "";
          const runs = rich?.[col];
          let inner: string;
          if (origin?.paragraphs) {
            inner = splitCellParagraphs(runs ?? [{ text: values[col] }])
              .map((p) => `<p>${serializeRuns(p, defaultColor, stripDefaults)}</p>`)
              .join("");
          } else {
            inner = runs?.length
              ? serializeRuns(runs, defaultColor, stripDefaults)
              : serializeInlineTextWithBreaks(values[col] ?? "");
          }
          parts.push(`<${tag}${cellAttrs}>${inner}</${tag}>`);
        }
        return `${indent}    <tr${rowAttrs}>${parts.join("")}</tr>`;
      };

      if (headerCols > 0) {
        lines.push(`${indent}  <thead>`);
        lines.push(serializeRow(0, "th", block.headers, block.headerRuns));
        lines.push(`${indent}  </thead>`);
      }
      const rowCount = Math.max(block.rows.length, block.rowRuns?.length ?? 0);
      lines.push(`${indent}  <tbody>`);
      for (let r = 0; r < rowCount; r++) {
        const index = headerCols ? r + 1 : r;
        lines.push(serializeRow(index, "td", block.rows[r] ?? [], block.rowRuns?.[r]));
      }
      lines.push(`${indent}  </tbody>`);
      lines.push(`${indent}</table>`);
      return lines.join("\n");
    }

    case "image": {
      const effectiveAlign =
        profile && isDefaultImageAlign(block, profile)
          ? undefined
          : nonEmptyAttr(block.align);
      const figAttrs = attrsToString([
        idPair(block.id),
        ["data-align", effectiveAlign],
        ...serializePictureAttributes(block),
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
      return `${indent}<figure${figAttrs}><img${imgAttrs} />${capXml}</figure>`;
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
      return `${indent}<od-toc${attrs} />`;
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
      return `${indent}<od-section-break${attrs} />`;
    }

    case "divider": {
      const attrs = attrsToString([
        idPair(block.id),
        ["data-style", nonEmptyAttr(block.style)],
      ]);
      return `${indent}<hr${attrs} />`;
    }

    case "page_break": {
      const attrs = attrsToString([idPair(block.id), ["layoutRef", block.layoutRef]]);
      return `${indent}<od-page-break${attrs} />`;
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
 *   and role-matching `TextRun.color`. Bound paragraphs and grids retain their direct settings.
 */
export function serializeBlocksWithLineMap(
  blocks: DocBlock[],
  options?: SerializeOdXmlOptions
): SerializeOdXmlResult {
  assertParagraphArtwork(blocks);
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
