import type {
  DocBlock,
  TextRun,
  XmlNormalizeWarning,
} from "../../types/document";
import type { HeadingNumbering, StyleProfile } from "../../types/style";
import { isSafeImageSrc } from "../imagePolicy";
import { stripAutoNumberingPrefix } from "../numbering/index";
import { isSafeColorValue } from "../style/color";
import {
  BlockIdAllocator,
  checkElementAttributes,
  hasAnyRunFormatting,
  mergeRuns,
} from "./normalizer";
import { blocksToOdXml } from "./serializer";
import {
  parseXmlTree,
  type XmlElementNode,
  type XmlNode,
} from "./xmlParser";

interface ActiveInlineStyle {
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  code?: boolean;
  color?: string;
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

export interface ParsedBlockWithLines {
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
      if (numPrefix !== undefined && numPrefix.trim().length > 0) {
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
      if (title !== undefined && title.trim().length > 0) qBlock.title = title;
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
      if (language !== undefined && language.trim().length > 0) cBlock.language = language;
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
      if (alt !== undefined && alt.trim().length > 0) imgBlock.alt = alt;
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
      if (title !== undefined && title.trim().length > 0) tocBlock.title = title;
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
      if (label !== undefined && label.trim().length > 0) sbBlock.label = label;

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

export function parseOdXmlInternal(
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
