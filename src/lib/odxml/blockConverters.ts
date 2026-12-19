import type {
  DocBlock,
  TextRun,
  XmlNormalizeWarning,
} from "../../types/document";
import type { HeadingNumbering } from "../../types/style";
import { isSafeImageSrc } from "../imagePolicy";
import { stripAutoNumberingPrefix } from "../numbering/index";
import { isSafeColorValue } from "../style/color";
import {
  checkElementAttributes,
  hasAnyRunFormatting,
  mergeRuns,
} from "./normalizer";
import type { XmlElementNode, XmlNode } from "./xmlParser";

interface ActiveInlineStyle {
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  code?: boolean;
  color?: string;
}

/** Extracts formatted inline `TextRun[]` from ODXML inline child nodes with warning recovery. */
export function extractInlineRuns(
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
    if (tag === "math") {
      // Context, structure and linear syntax were checked at the XML boundary.
      runs.push({ math: "omml", text: collectPlainText(node.children) });
      continue;
    }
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

/** Recursively concatenates plain text from XML nodes, optionally preserving `<p>` line breaks. */
export function collectPlainText(nodes: XmlNode[], preserveNewlines = false): string {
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

/** Converts an `<h1>`–`<h4>` ODXML element into a `heading` `DocBlock`. */
export function convertHeadingElement(
  el: XmlElementNode,
  id: string,
  warnings: XmlNormalizeWarning[],
  numbering?: HeadingNumbering,
  allowGenericSafe?: boolean
): Extract<DocBlock, { type: "heading" }> {
  const tag = el.tag;
  const level = Number(tag[1]) as 1 | 2 | 3 | 4;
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
  if (!foundNumTag && numbered !== false && numbering?.enabled) {
    const stripped = stripAutoNumberingPrefix(text, level, numbering, {
      allowGenericSafe,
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
  if (numPrefix !== undefined && numPrefix.trim().length > 0) {
    headingBlock.numPrefix = numPrefix;
  }
  if (numbered !== undefined) {
    headingBlock.numbered = numbered;
  }
  const layoutRef = el.attrs.get("layoutref");
  if (layoutRef !== undefined) headingBlock.layoutRef = layoutRef;
  return headingBlock;
}

/** Converts a `<table>` ODXML element into a `table` `DocBlock`. */
export function convertTableElement(
  el: XmlElementNode,
  id: string,
  warnings: XmlNormalizeWarning[]
): Extract<DocBlock, { type: "table" }> {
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
  return tBlock;
}

/** Converts a `<figure>` or `<img>` ODXML element into an `image` `DocBlock`. */
export function convertImageElement(
  el: XmlElementNode,
  id: string,
  warnings: XmlNormalizeWarning[]
): Extract<DocBlock, { type: "image" }> {
  const tag = el.tag;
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
  if (alt !== undefined && alt.trim().length > 0) imgBlock.alt = alt;
  if (caption !== undefined && caption !== "") imgBlock.caption = caption;
  if (widthMm !== undefined) imgBlock.widthMm = widthMm;
  if (align !== undefined) imgBlock.align = align;
  return imgBlock;
}

/** Converts an `<od-section-break>` ODXML element into a `section_break` `DocBlock`. */
export function convertSectionBreakElement(
  el: XmlElementNode,
  id: string
): Extract<DocBlock, { type: "section_break" }> {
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
  if (label !== undefined && label.trim().length > 0) sbBlock.label = label;
  return sbBlock;
}
