import type { DocDocument, XmlNormalizeWarning } from "../../types/document";
import type { MultiBodyPolicy } from "../../types/style";
import { multiBodyIssue, multiBodyOwnerId, multiBodyPolicyIssue } from "../multiBodyPolicy";
import { deepEqual } from "../style/pointer";
import { convertTopLevelElementsToBlocks, extractFieldsFromSection } from "./converter";
import { serializeBlock, serializeFieldsBlock } from "./serializer";
import { parseXmlTree, type XmlElementNode } from "./xmlParser";

const START = '<?xml version="1.0" encoding="UTF-8"?>\n<od-multibody version="1">';
const END = "</od-multibody>\n";
const LIMIT = 20 * 1024 * 1024;
const BLOCK_TAGS = new Set([
  "od-title", "od-subtitle", "h1", "h2", "h3", "h4", "p", "ul", "ol", "blockquote", "pre", "table",
  "figure", "od-toc", "od-section-break", "hr", "od-page-break",
]);

// Check nesting before block conversion can strip an unknown wrapper or recover its descendants.
const INLINE = ["b", "i", "u", "sup", "code", "span", "br", "od-ref"];
const RICH = [...INLINE, "math"];
const HEADING = [...INLINE, "num"];
const CELL = [...INLINE, "p"];
const CHILDREN: Record<string, string[]> = {
  p: RICH, li: RICH, h1: HEADING, h2: HEADING, h3: HEADING, h4: HEADING,
  b: INLINE, i: INLINE, u: INLINE, sup: INLINE, code: INLINE, span: INLINE,
  ul: ["li"], ol: ["li"], blockquote: ["br"], pre: ["code"], figure: ["img", "figcaption"],
  table: ["caption", "thead", "tbody"], thead: ["tr"], tbody: ["tr"], tr: ["th", "td"], th: CELL, td: CELL,
};

function reject(line: number, reason: string): never {
  throw new Error(`[OD_PROTECTED] 第 ${line} 行${reason}`);
}

function elements(parent: XmlElementNode): XmlElementNode[] {
  const result: XmlElementNode[] = [];
  for (const item of parent.children) {
    if (item.kind === "element") result.push(item);
    else if (item.isCdata || /[^ \n]/.test(item.text)) reject(item.line, `<${parent.tag}> 内有游离文本`);
  }
  return result;
}

function checkChildren(parent: XmlElementNode): void {
  for (const item of parent.children) {
    if (item.kind === "text") {
      if (item.isCdata && parent.tag !== "code") reject(item.line, "仅代码块允许 CDATA");
      continue;
    }
    if (!CHILDREN[parent.tag]?.includes(item.tag) || (item.attrs.has("id") && item.tag !== "od-ref")) {
      reject(item.startLine, `<${parent.tag}> 内有无效元素或额外标识`);
    }
    checkChildren(item);
  }
}

function checkFields(node: XmlElementNode, policy: MultiBodyPolicy): void {
  const entries = elements(node);
  if (node.attrs.size || !entries.length) reject(node.startLine, "填写值表无效或为空");
  const seen = new Set<string>();
  for (const child of entries) {
    const key = child.attrs.get("key");
    if (child.tag !== "od-field" || child.attrs.size !== 1 || !key || seen.has(key) ||
        !policy.editableFieldKeys.includes(key) || child.children.some(c => c.kind !== "text" || c.isCdata)) {
      reject(child.startLine, "填写项格式、键或值无效");
    }
    seen.add(key);
  }
}

function checkOwners(owners: XmlElementNode[], policy: MultiBodyPolicy): XmlElementNode[] {
  if (owners.length !== policy.owners.length) reject(2, "区域数量与模板不符");
  const blocks: XmlElementNode[] = [];
  const seen = new Set<string>();
  for (const [index, node] of owners.entries()) {
    const owner = policy.owners[index];
    if (node.tag !== "od-owner" || node.attrs.size !== 1 || node.attrs.get("id") !== owner.id) {
      reject(node.startLine, `应为区域 ${owner.id}`);
    }
    const content = elements(node);
    if (!content.length || (owner.kind === "fixed" && content.length !== owner.blockIds.length)) {
      reject(node.startLine, `区域 ${owner.id} 的块数量无效`);
    }
    for (const [offset, child] of content.entries()) {
      const id = child.attrs.get("id");
      if (!BLOCK_TAGS.has(child.tag) || child.attrs.keys().next().value !== "id" || !id ||
          multiBodyOwnerId(id) !== owner.id || seen.has(id) ||
          (owner.kind === "fixed" && id !== owner.blockIds[offset])) {
        reject(child.startLine, `区域 ${owner.id} 的块类型、标识或顺序无效`);
      }
      seen.add(id);
      checkChildren(child);
      blocks.push(child);
    }
  }
  return blocks;
}

function rejectWarnings(warnings: XmlNormalizeWarning[]): void {
  if (warnings.length) reject(warnings[0].line ?? 1, "多正文源码不允许自动修复或丢弃信息");
}

function serialize(policy: MultiBodyPolicy, doc: DocDocument, lineMap?: Map<string, [number, number]>): string {
  const issue = multiBodyIssue(policy, doc);
  if (issue) throw new Error(issue);
  const parts = [START];
  const fields = serializeFieldsBlock(doc.fields);
  if (fields) parts.push(fields);
  let line = 3 + (fields ? fields.split("\n").length : 0);
  let index = 0;
  for (const owner of policy.owners) {
    parts.push(`  <od-owner id="${owner.id}">`);
    line++;
    while (index < doc.blocks.length && multiBodyOwnerId(doc.blocks[index].id) === owner.id) {
      const block = doc.blocks[index++];
      const text = serializeBlock(block, { includeIds: true }, "    ");
      parts.push(text);
      if (lineMap) {
        const start = line;
        line += text.split("\n").length;
        lineMap.set(block.id, [start, line - 1]);
      }
    }
    parts.push("  </od-owner>");
    line++;
  }
  parts.push(END);
  return parts.join("\n");
}

/** Strict disk/source grammar. The caller must separately compare the result with the trusted replay. */
export function multiBodyFromXml(policy: MultiBodyPolicy, base: DocDocument, xml: string): DocDocument {
  const invalid = multiBodyPolicyIssue(policy);
  if (invalid) throw new Error(invalid);
  if (xml.length > LIMIT || new TextEncoder().encode(xml).length > LIMIT) reject(1, "正文超过 20 MiB");
  if (!xml.startsWith(START + "\n") || !xml.endsWith(END) ||
      /[\u0000-\u0008\u000b-\u001f\ud800-\udfff\ufffe\uffff]/u.test(xml)) {
    reject(1, "多正文声明、根元素、字符或换行无效");
  }
  const warnings: XmlNormalizeWarning[] = [];
  const parsed = parseXmlTree(xml, warnings, policy.form?.occurrences, "multiBody");
  if (!parsed.root) reject(parsed.errorLine ?? 1, parsed.error ?? "XML 解析失败");
  rejectWarnings(warnings);
  const owners = elements(parsed.root);
  const values = owners[0]?.tag === "od-fields" ? owners.shift() : undefined;
  if (values) checkFields(values, policy);
  const entries = checkOwners(owners, policy);

  // The legacy converter now sees only unique, explicit and correctly placed identities.
  const fields = new Map<string, string>();
  if (values) extractFieldsFromSection(values, fields, warnings);
  const items = convertTopLevelElementsToBlocks(entries, undefined, warnings, "multiBody");
  rejectWarnings(warnings);
  const { id, title, styleProfileId, updatedAt } = base;
  const doc = { id, title, styleProfileId, updatedAt, blocks: items.map(item => item.block),
    ...(values && { fields: Object.fromEntries(fields) }) };
  const canonical = serialize(policy, doc);
  if (canonical !== xml) {
    let line = 1;
    for (let i = 0; i < xml.length && xml[i] === canonical[i]; i++) if (xml[i] === "\n") line++;
    reject(line, "源码与规范编码不一致");
  }
  return doc;
}

/** A byte-stable XML string alone cannot prove that the writer retained every typed property. */
export function multiBodyToXml(policy: MultiBodyPolicy, doc: DocDocument, lineMap?: Map<string, [number, number]>): string {
  const xml = serialize(policy, doc, lineMap);
  const parsed = multiBodyFromXml(policy, doc, xml);
  if (!deepEqual(doc, parsed)) {
    const changed = doc.blocks.findIndex((block, i) => !deepEqual(block, parsed.blocks[i]));
    throw new Error(changed < 0 ? "[OD_PROTECTED] 文档属性不能无损保存。" :
      `[OD_PROTECTED] 块 ${doc.blocks[changed].id} 不能无损保存。`);
  }
  return xml;
}
