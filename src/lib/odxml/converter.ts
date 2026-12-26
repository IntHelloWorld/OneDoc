import type {
  DocBlock,
  TextRun,
  XmlNormalizeWarning,
} from "../../types/document";
import type { HeadingNumbering, StyleProfile, WritingPolicy } from "../../types/style";
import { repeatRowsJson } from "../repeatRows";
import { writingMarkerIssue } from "../writingFields";
import { fieldIssue, fixedBlocks, FIXED_SOURCE_ERROR } from "../writingPolicy";
import {
  collectPlainText,
  convertHeadingElement,
  convertImageElement,
  convertSectionBreakElement,
  extractInlineRuns,
} from "./blockConverters";
import { convertTableElement, TableXmlError } from "./tableConverter";
import { tableLayoutIssue } from "../style/tableLayouts";
import { paragraphLayoutIssue } from "../style/paragraphLayouts";
import { artworkIssue } from "../artwork/document";
import { BlockIdAllocator, checkElementAttributes } from "./normalizer";
import { blocksToOdXml, serializeBlocksWithLineMap } from "./serializer";
import { normalizeDocumentFields } from "../templateFields";
import {
  parseXmlTree,
  type XmlElementNode,
  type XmlNode,
} from "./xmlParser";

export function extractFieldsFromSection(
  fieldsEl: XmlElementNode,
  fieldsMap: Map<string, string>,
  warnings: XmlNormalizeWarning[]
): void {
  checkElementAttributes(fieldsEl, warnings);
  for (const child of fieldsEl.children) {
    if (child.kind === "text") {
      if (child.text.trim().length > 0) {
        warnings.push({
          kind: "syntax-recovered",
          line: child.line,
          message: `第 ${child.line} 行 <od-fields> 内包含非空白自由文本，已自动忽略`,
        });
      }
      continue;
    }

    if (child.tag !== "od-field") {
      warnings.push({
        kind: "stripped-tag",
        line: child.startLine,
        detail: child.tag,
        message: `第 ${child.startLine} 行 <od-fields> 内仅允许 <od-field>，已忽略 <${child.tag}>`,
      });
      continue;
    }

    checkElementAttributes(child, warnings);
    const key = (child.attrs.get("key") ?? "").trim();
    if (!key) {
      warnings.push({
        kind: "stripped-attribute",
        line: child.startLine,
        detail: "key",
        message: `第 ${child.startLine} 行 <od-field> 缺少或为空 key 属性，已忽略`,
      });
      continue;
    }

    let value = "";
    for (const sub of child.children) {
      if (sub.kind === "text") {
        value += sub.text;
      } else {
        warnings.push({
          kind: "stripped-tag",
          line: sub.startLine,
          detail: sub.tag,
          message: `第 ${sub.startLine} 行 <od-field> 不允许嵌套元素 <${sub.tag}>，已忽略`,
        });
      }
    }

    if (fieldsMap.has(key)) {
      warnings.push({
        kind: "stripped-attribute",
        line: child.startLine,
        detail: key,
        message: `第 ${child.startLine} 行文档字段 key="${key}" 重复，已使用后者覆盖`,
      });
    }
    fieldsMap.set(key, value);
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
  /** Protected source and Agent views preserve block IDs even though disk XML omits them. */
  protectedSource?: { policy: WritingPolicy; blocks: DocBlock[] };
}

export interface OdXmlParseResult {
  blocks: DocBlock[];
  fields?: Record<string, string>;
  hasFieldsElement?: boolean;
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

export function convertTopLevelElementsToBlocks(
  elements: XmlElementNode[],
  opts: OdXmlParseOptions | undefined,
  warnings: XmlNormalizeWarning[],
  mode: "legacy" | "multiBody" = "legacy"
): ParsedBlockWithLines[] {
  // Strict documents retain native whitespace and empty run vectors, including inside tables.
  const exact = mode === "multiBody";
  const literal = (value: string) => exact ? value : value.trim();
  const withPlaceholder = (runs: TextRun[]) => exact || runs.length ? runs : [{ text: "" }];
  const declaredIds = elements
    .map((el) => el.attrs.get("id")?.trim() ?? "")
    .filter(Boolean);
  const idAlloc = new BlockIdAllocator(declaredIds, opts?.existingIds);
  const results: ParsedBlockWithLines[] = [];

  function readParagraphLayout(el: XmlElementNode, block: Extract<DocBlock, { type: "paragraph" | "page_break" }>) {
    const ref = el.attrs.get("layoutref");
    if (ref === undefined) return;
    block.layoutRef = ref;
    if (!opts?.profile) return;
    const issue = paragraphLayoutIssue([block], opts.profile.paragraphLayouts);
    if (issue) warnings.push({
      kind: "unresolved-paragraph-layout", line: el.startLine, blockId: block.id, detail: ref, message: issue,
    });
  }

  for (const el of elements) {
    const tag = el.tag;

    if (tag === "od-title" || tag === "title") {
      const id = idAlloc.resolve(el.attrs.get("id"), "title", el.startLine, warnings);
      checkElementAttributes(el, warnings, id);
      const text = literal(collectPlainText(el.children));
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
      const text = literal(collectPlainText(el.children));
      results.push({
        block: { type: "subtitle", id, text },
        startLine: el.startLine,
        endLine: el.endLine,
      });
      continue;
    }

    if (tag === "h1" || tag === "h2" || tag === "h3" || tag === "h4") {
      const id = idAlloc.resolve(
        el.attrs.get("id"),
        "heading",
        el.startLine,
        warnings
      );
      checkElementAttributes(el, warnings, id);
      const headingBlock = convertHeadingElement(
        el,
        id,
        warnings,
        opts?.numbering,
        opts?.allowGenericSafe
      );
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
        runs: withPlaceholder(runs),
      };
      if (el.artwork !== undefined) pBlock.artwork = el.artwork;
      if (indent !== undefined) pBlock.indent = indent;
      if (align !== undefined) pBlock.align = align;
      readParagraphLayout(el, pBlock);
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
          items.push(withPlaceholder(itemRuns));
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
      const tBlock = convertTableElement(el, id, warnings, exact);
      if (opts?.profile && tBlock.grid?.layoutRef) {
        const issue = tableLayoutIssue([tBlock], opts.profile.tableLayouts);
        if (issue) warnings.push({
          kind: "unresolved-table-layout", line: el.startLine, blockId: id,
          detail: tBlock.grid.layoutRef, message: issue,
        });
      }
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
      const imgBlock = convertImageElement(el, id, warnings, exact);
      const host = imgBlock.layout?.paragraphLayoutRef;
      if (opts?.profile && host !== undefined) {
        const issue = paragraphLayoutIssue([imgBlock], opts.profile.paragraphLayouts);
        if (issue) warnings.push({
          kind: "unresolved-paragraph-layout", line: el.startLine, blockId: id,
          detail: host, message: issue,
        });
      }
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
      const sbBlock = convertSectionBreakElement(el, id);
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
      const block: DocBlock = { type: "page_break", id };
      readParagraphLayout(el, block);
      results.push({ block, startLine: el.startLine, endLine: el.endLine });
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

/** Parses ODXML source into positioned blocks and normalization warnings without re-serializing. */
export function parseOdXmlInternal(
  xml: string,
  opts?: OdXmlParseOptions
): {
  items: ParsedBlockWithLines[];
  fields?: Record<string, string>;
  hasFieldsElement?: boolean;
  warnings: XmlNormalizeWarning[];
  error?: string;
  errorLine?: number;
} {
  const warnings: XmlNormalizeWarning[] = [];
  const protection = opts?.protectedSource?.policy;
  const fixedIds = protection && new Set([...protection.prefixIds, ...protection.suffixIds]);
  const rows = protection?.form?.repeatRows && new Map<string,string>();
  if (rows && opts?.protectedSource) {
    for (const block of opts.protectedSource.blocks) {
      if (block.type === "table" && block.grid?.repeatRows && fixedIds?.has(block.id)) {
        rows.set(block.id,repeatRowsJson(block.grid.repeatRows));
      }
    }
  }
  const parsed = parseXmlTree(xml, warnings, protection?.form?.occurrences, "legacy", fixedIds, rows);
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
  const rawFields = new Map<string, string>();
  let hasFieldsElement = false;
  const nonFieldsChildren: XmlNode[] = [];
  for (const child of parsed.root.children) {
    if (child.kind === "element" && child.tag === "od-fields") {
      if (opts?.protectedSource && (hasFieldsElement || child.children.some(c =>
        c.kind === "element" && c.attrs.get("key") !== c.attrs.get("key")?.trim()))) {
        return { items: [], warnings, error: FIXED_SOURCE_ERROR };
      }
      hasFieldsElement = true;
      extractFieldsFromSection(child, rawFields, warnings);
    } else {
      nonFieldsChildren.push(child);
    }
  }
  if (opts?.protectedSource) {
    const issue = fieldIssue(opts.protectedSource.policy, Object.fromEntries(rawFields));
    if (issue) return { items: [], warnings, error: issue };
  }
  const fields =
    rawFields.size > 0
      ? normalizeDocumentFields(Object.fromEntries(rawFields))
      : undefined;

  const topElements = flattenTopLevelElements(nonFieldsChildren, warnings);
  let items: ParsedBlockWithLines[];
  try {
    items = convertTopLevelElementsToBlocks(topElements, opts, warnings);
  } catch (error) {
    if (!(error instanceof TableXmlError)) throw error;
    return { items: [], warnings, error: error.message, errorLine: error.line };
  }
  if (opts?.protectedSource) {
    const { policy, blocks } = opts.protectedSource;
    const markerError = writingMarkerIssue(items.map(item => item.block), policy.form, blocks, policy);
    if (markerError) return { items: [], warnings, error: markerError };
    const fixed = fixedBlocks(blocks, policy);
    if (items.length <= fixed.length || warnings.some(w => w.kind === "duplicate-id" ||
        w.kind === "stripped-attribute" || w.kind === "stripped-tag" || w.kind === "syntax-recovered")) {
      return { items: [], warnings, error: FIXED_SOURCE_ERROR };
    }
    // Check source before lossy normalization can strip formatting or a duplicate can inherit a fixed ID.
    const expected = serializeBlocksWithLineMap(fixed, { profile: opts.profile, includeIds: true });
    const original = expected.xml.split("\n");
    const candidate = xml.replace(/\r\n?/g, "\n").split("\n");
    for (const [i, before] of fixed.entries()) {
      const item = items[i < policy.prefixIds.length ? i : items.length - fixed.length + i];
      const [start, end] = expected.lineMap.get(before.id)!;
      if (before.id !== item.block.id ||
          original.slice(start - 1, end).join("\n").trim() !== candidate.slice(item.startLine - 1, item.endLine).join("\n").trim()) {
        return { items: [], warnings, error: FIXED_SOURCE_ERROR, errorLine: item.startLine };
      }
      item.block = before;
    }
  }
  const drawings = items.filter(({ block }) => block.type === "paragraph" && block.artwork !== undefined);
  if (drawings.length > 0) {
    const issue = artworkIssue("od", drawings.map(item => item.block));
    if (issue) return { items: [], warnings, error: issue };
  }
  return {
    items,
    ...(fields ? { fields } : {}),
    ...(hasFieldsElement ? { hasFieldsElement: true } : {}),
    warnings,
  };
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
  const normalizedXml = blocksToOdXml(blocks, {
    includeIds: Boolean(opts?.protectedSource),
    profile: opts?.profile,
    fields: res.fields,
  });
  return {
    blocks,
    ...(res.fields ? { fields: res.fields } : {}),
    ...(res.hasFieldsElement ? { hasFieldsElement: true } : {}),
    normalizedXml,
    warnings: res.warnings,
  };
}
