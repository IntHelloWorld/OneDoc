import type { ParagraphArtwork } from "../../types/artwork";
import type { PictureLayout, RunTypography, XmlNormalizeWarning } from "../../types/document";
import { parseParagraphArtwork } from "../artwork/validation";
import { FIELD_SOURCE_ERROR, validOccurrenceId } from "../writingFields";
import { inlineMathError } from "../inlineMath";
import { isLayoutId } from "../style/headingLayouts";
import { parsePictureLayout, pictureAttributes, PictureLayoutError } from "./pictureLayout";
import { parseTypographyAttribute, typographyAttributes } from "./runTypography";

// ============================================================================
// XML Escaping & Unescaping
// ============================================================================

export function escapeXmlText(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

export function escapeXmlAttr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export function escapeCdata(code: string): string {
  return code.replace(/]]>/g, "]]]]><![CDATA[>");
}

const VALID_ENTITY_RE = /^&(?:amp|lt|gt|quot|apos|nbsp|#\d+|#x[0-9a-fA-F]+);/;

export function decodeXmlEntities(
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
// Zero-Dependency Line-Aware XML Parser (Browser + Node.js identical)
// ============================================================================

export interface XmlElementNode {
  kind: "element";
  tag: string;
  attrs: Map<string, string>;
  typography?: RunTypography;
  pictureLayout?: PictureLayout;
  artwork?: ParagraphArtwork;
  children: XmlNode[];
  startLine: number;
  endLine: number;
}

export interface XmlTextNode {
  kind: "text";
  text: string;
  isCdata: boolean;
  line: number;
}

export type XmlNode = XmlElementNode | XmlTextNode;

export interface XmlParseResult {
  root?: XmlElementNode;
  error?: string;
  errorLine?: number;
}

const VOID_HTML_TAGS = new Set(["br", "hr", "img"]);

function figureStructureIssue(figure: XmlElementNode): string | undefined {
  let image = false;
  let caption = false;
  for (const node of figure.children) {
    if (node.kind === "text") {
      if (node.text.trim()) return "图片同段文字请使用 data-anchor-text";
    } else if (node.tag === "img" && !image && node.attrs.has("src")) {
      image = true;
    } else if (node.tag === "figcaption" && !caption && node.children.every(c => c.kind === "text")) {
      caption = true;
    } else {
      return "指定精确版式的 <figure> 仅允许一个带 src 的 <img> 和一个可选的纯文本 <figcaption>";
    }
  }
  if (!image) return "指定精确版式的 <figure> 必须包含一张图片";
}

function validGridAttributeLocation(
  stack: XmlElementNode[],
  tag: string,
  onCell: boolean
): boolean {
  let parent = stack.length - 1;
  if (onCell) {
    if ((tag !== "td" && tag !== "th") || stack[parent]?.tag !== "tr") return false;
    parent--;
  } else if (tag !== "tr") {
    return false;
  }
  if (stack[parent]?.tag === "thead" || stack[parent]?.tag === "tbody") parent--;
  if (stack[parent]?.tag !== "table") return false;
  for (let i = 1; i < parent; i++) {
    if (!["div", "section", "body"].includes(stack[i].tag)) return false;
  }
  return true;
}

// Generic ODXML recovers malformed entities as literal text. Typed attributes
// and formulas reject invalid scalar references before UTF-16 decoding.
function invalidScalarReference(text: string): boolean {
  for (const match of text.matchAll(/&#(?:(x[0-9a-fA-F]+|[0-9]+);)?/g)) {
    const digits = match[1];
    if (!digits || digits.length > 11) return true;
    const scalar = digits[0] === "x" ? parseInt(digits.slice(1), 16) : Number(digits);
    if (scalar > 0x10ffff || (scalar >= 0xd800 && scalar <= 0xdfff)) return true;
  }
  return false;
}

function inRunContext(stack: XmlElementNode[], field = false, fixed = false): boolean {
  let i = stack.length - 1;
  while (i > 0 && /^(span|b|strong|i|em|u|sup|code)$/.test(stack[i].tag)) i--;
  const path = stack.slice(1, i + 1).map(node => node.tag).join("/");
  if (field) return /^(?:p|table\/(?:thead\/|tbody\/)?tr\/t[dh])$/.test(path) ||
    (fixed && /^table\/(?:thead\/|tbody\/)?tr\/t[dh]\/p$/.test(path));
  return /^(?:p|h[1-4]|[ou]l\/li|table\/(?:thead\/|tbody\/)?tr\/t[dh](?:\/p)?)$/.test(path);
}

export function parseXmlTree(
  rawXml: string,
  warnings: XmlNormalizeWarning[],
  occurrences?: readonly { occurrenceId: string; blockId: string }[],
  mode: "legacy" | "multiBody" = "legacy",
  fixed?: ReadonlySet<string>,
  rows?: ReadonlyMap<string,string>,
): XmlParseResult {
  const multiBody = mode === "multiBody";
  let markerIndex = 0;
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
        if (stack.at(-1)?.tag === "math" && invalidScalarReference(rawText)) {
          return { error: `第 ${startLine} 行公式含无效的数字字符引用`, errorLine: startLine };
        }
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

    // A math element carries linear text only. Reject markup before the generic
    // XML recovery path can discard it or flatten a formula into another block.
    if (stack.at(-1)?.tag === "math" && !xml.startsWith("</", pos)) {
      return { error: `第 ${line} 行 <math> 内只允许公式文本`, errorLine: line };
    }
    // Declarations disappear during generic recovery. Reject them before checking the break's children.
    const parent = stack.at(-1);
    if (parent?.tag === "od-page-break" && parent.attrs.has("layoutref") &&
        /^<(?:!doctype|\?xml(?:\s|\?))/i.test(xml.slice(pos, pos + 9))) {
      return { error: `第 ${line} 行带 layoutRef 的分页符内不能包含声明`, errorLine: line };
    }

    // In the canonical grammar only the initial declaration and CDATA inside code may survive.
    // Check at token boundaries so tag-like code remains literal.
    if (multiBody && ((xml.startsWith("<?", pos) && pos !== 0) ||
        (xml.startsWith("<!", pos) && !xml.startsWith("<![CDATA[", pos)))) {
      return { error: `第 ${line} 行不能包含注释、DTD 或其他声明`, errorLine: line };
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
      if (top.tag === "od-page-break" && top.attrs.has("layoutref") &&
          top.children.some(child => child.kind === "element" || /[^\t\n\r ]/.test(child.text))) {
        return { error: `第 ${top.startLine} 行带 layoutRef 的分页符内不能包含文字或子元素`, errorLine: top.startLine };
      }
      if (top.pictureLayout) {
        const issue = figureStructureIssue(top);
        if (issue) return { error: `第 ${top.startLine} 行${issue}`, errorLine: top.startLine };
      }
      if (top.tag === "math") {
        const child = top.children[0];
        const reason = inlineMathError(child?.kind === "text" ? child.text : "");
        if (reason) {
          return { error: `第 ${top.startLine} 行${reason}`, errorLine: top.startLine };
        }
      }
      stack.pop();
      continue;
    }

    // Opening or self-closing tag: <tag attr="val" ...>
    if (multiBody && stack.length >= 16) {
      return { error: `第 ${line} 行超出多正文允许的嵌套深度`, errorLine: line };
    }
    // A validated owner replaces od-doc as the root of each block's formatting and marker context.
    const context = multiBody ? stack.slice(1) : stack;
    const topLevelBlock = context.length === 1 && context[0].tag === (multiBody ? "od-owner" : "od-doc");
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
    let typography: RunTypography | undefined;
    let pictureLayout: PictureLayout | undefined;
    let invalidPictureAttr: string | undefined;
    let artwork: ParagraphArtwork | undefined;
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
      const field = typographyAttributes.get(attrName);
      const reset = attrName === "bold" || attrName === "italic";
      const pictureAttr = pictureAttributes.has(attrName);
      if (!attrName) {
        return {
          error: `第 ${attrLine} 行标签 <${tagName}> 存在无效属性字符 "${xml[pos]}"`,
          errorLine: attrLine,
        };
      }

      skipWhitespace();
      let attrVal = "";
      const hasValue = pos < len && xml[pos] === "=";
      if (hasValue) {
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
          if ((pictureAttr || attrName === "artwork") && rawVal.includes("<")) {
            return { error: `第 ${attrLine} 行 ${attrName} 含有未转义的字符`, errorLine: attrLine };
          }
          if ((field || reset || pictureAttr || attrName === "artwork") && invalidScalarReference(rawVal)) {
            return { error: `第 ${attrLine} 行 ${attrName} 含无效的数字字符引用`, errorLine: attrLine };
          }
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
      if (multiBody && (!hasValue || attrs.has(attrName))) {
        return { error: `第 ${attrLine} 行属性 ${attrName} 缺值或重复`, errorLine: attrLine };
      }
      if (occurrences && (!hasValue || attrs.has(attrName))) {
        return { error: FIELD_SOURCE_ERROR, errorLine: attrLine };
      }
      if (pictureAttr && (tagName !== "figure" || !topLevelBlock ||
          !hasValue || attrs.has(attrName))) {
        return {
          error: `第 ${attrLine} 行 ${attrName} 仅可用于顶层 <figure>，须提供值且不能重复`,
          errorLine: attrLine,
        };
      }
      if (!hasValue || attrs.has(attrName)) invalidPictureAttr = attrName;
      if (attrName === "artwork") {
        if (tagName !== "p" || !topLevelBlock ||
            !hasValue || attrs.has(attrName)) {
          return { error: `第 ${attrLine} 行 artwork 仅可在顶层段落中使用一次`, errorLine: attrLine };
        }
        try {
          artwork = parseParagraphArtwork(attrVal);
        } catch (error) {
          if (!(error instanceof Error)) throw error;
          return { error: `第 ${attrLine} 行 artwork 无效，${error.message}`, errorLine: attrLine };
        }
      }
      if (attrName === "layoutref" || attrName === "data-layout-ref") {
        const tableRef = attrName === "data-layout-ref";
        const validTag = tableRef ? tagName === "table" : /^(?:h[1-4]|p|od-page-break)$/.test(tagName);
        if (!validTag || !topLevelBlock ||
            !hasValue || !isLayoutId(attrVal) || attrs.has(attrName)) {
          const target = tableRef ? "data-layout-ref 仅可在顶层表格" : "layoutRef 仅可在顶层标题、段落或分页符";
          return {
            error: `第 ${attrLine} 行 ${target}使用一次，值须为 1–64 位英文字母、数字、短横线或下划线`,
            errorLine: attrLine,
          };
        }
      }
      if (attrName === "data-repeat-rows" && (!rows || !topLevelBlock || tagName !== "table" ||
          attrs.has(attrName) || !hasValue)) return { error: FIELD_SOURCE_ERROR, errorLine: attrLine };
      if (attrName === "data-grid" && (
        tagName !== "table" || !topLevelBlock ||
        !hasValue || attrVal !== "true" || attrs.has(attrName)
      )) {
        return { error: `第 ${attrLine} 行 data-grid 仅可在顶层表格使用一次，且值须为 true`, errorLine: attrLine };
      }
      const span = attrName === "colspan" || attrName === "rowspan";
      if (span || attrName === "data-grid-before" || attrName === "data-grid-after") {
        if (
          attrs.has(attrName) || !validGridAttributeLocation(context, tagName, span) ||
          !/^[1-9][0-9]{0,3}$/.test(attrVal) || (span && attrVal === "1")
        ) {
          return {
            error: `第 ${attrLine} 行表格网格属性 ${attrName} 的位置或数值无效，或属性重复`,
            errorLine: attrLine,
          };
        }
      }
      if (field || reset) {
        if (tagName !== "span" || !hasValue || attrs.has(attrName) || !inRunContext(context)) {
          return {
            error: `第 ${attrLine} 行 ${attrName} 仅可用于文字中的 <span>，须提供值且不能重复`,
            errorLine: attrLine,
          };
        }
        if (reset && attrVal !== "false") {
          return { error: `第 ${attrLine} 行 ${attrName} 仅可用 false 取消格式`, errorLine: attrLine };
        }
      }
      if (field) {
        const parsed = parseTypographyAttribute(field, attrVal);
        if ("error" in parsed) {
          return { error: `第 ${attrLine} 行 ${attrName}：${parsed.error}`, errorLine: attrLine };
        }
        typography = { ...typography, ...parsed.value };
      }
      attrs.set(attrName, attrVal);
    }

    if (tagName === "figure") {
      try {
        pictureLayout = parsePictureLayout(attrs);
      } catch (error) {
        if (!(error instanceof PictureLayoutError)) throw error;
        return { error: `第 ${tagStartLine} 行${error.message}`, errorLine: tagStartLine };
      }
      if (pictureLayout && selfClosing) {
        return { error: `第 ${tagStartLine} 行指定精确版式的 <figure> 必须包含图片`, errorLine: tagStartLine };
      }
    }
    const preciseChild = stack.at(-1)?.pictureLayout !== undefined;
    if (preciseChild && attrs.has("data-width-mm")) invalidPictureAttr = "data-width-mm";
    if (invalidPictureAttr && (pictureLayout || preciseChild)) {
      return { error: `第 ${tagStartLine} 行图片属性 ${invalidPictureAttr} 重复或无效`, errorLine: tagStartLine };
    }
    // A source edit must retain exactly the checked instances. The fixed
    // block comparison restores their typed values after parsing.
    if (attrs.has("data-repeat-rows") && rows?.get(attrs.get("id")!) !== attrs.get("data-repeat-rows")) {
      return { error: FIELD_SOURCE_ERROR, errorLine: tagStartLine };
    }
    if (tagName === "od-ref") {
      const id = attrs.get("id");
      const expected = occurrences?.[markerIndex];
      if (!expected || !selfClosing || !validOccurrenceId(id) || id !== expected.occurrenceId ||
          context[1]?.attrs.get("id") !== expected.blockId ||
          !inRunContext(context, true, fixed?.has(expected.blockId)) || !/^od-ref\s+id\s*=\s*(["'])o_[a-f0-9]{32}\1\s*\/>$/.test(xml.slice(nameStart, pos))) {
        return { error: FIELD_SOURCE_ERROR, errorLine: tagStartLine };
      }
      markerIndex++;
    }
    if (tagName === "math") {
      const inParagraph = context.length === 2 && context[1].tag === "p";
      const inList = context.length === 3 && context[2].tag === "li" &&
        (context[1].tag === "ol" || context[1].tag === "ul");
      if ((!inParagraph && !inList) || attrs.size || selfClosing) {
        return {
          error: `第 ${tagStartLine} 行 <math> 必须是 <p> 或 <li> 的直接子元素，不能有属性或为空`,
          errorLine: tagStartLine,
        };
      }
    }
    const elem: XmlElementNode = {
      kind: "element",
      tag: tagName,
      attrs,
      ...(typography && { typography }),
      ...(pictureLayout && { pictureLayout }),
      ...(artwork && { artwork }),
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
