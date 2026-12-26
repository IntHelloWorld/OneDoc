import type { DocBlock, DocDocument } from "../types/document";
import type { MultiBodyPolicy } from "../types/style";
import { artworkIssue } from "./artwork/document";
import { assertNever } from "./assertNever";
import { assertHeadingRuns } from "./headingRuns";
import { isSafeImageSrc } from "./imagePolicy";
import { assertPictureLayout } from "./odxml/pictureLayout";
import { deepEqual, isPlainObject } from "./style/pointer";
import { resolveTableGrid } from "./tableGrid";
import { validWritingForm, writingMarkerIssue } from "./writingFields";
import { fieldIssue, validWritingId } from "./writingPolicy";

/** Produced by trusted operation replay only. Neither the XML nor a proposed postimage can grant scope. */
export interface MultiBodyScope {
  ownerIds: string[];
  freshIds: string[];
  fieldKeys: string[];
  allowTitle: boolean;
}

function problem(reason: string): string {
  return `[OD_PROTECTED] ${reason}`;
}

function closed(value: unknown, keys: string[]): boolean {
  return isPlainObject(value) && Object.keys(value).length === keys.length &&
    keys.every(key => Object.hasOwn(value, key));
}

function distinct(values: string[]): boolean {
  return Array.isArray(values) && values.every(value => typeof value === "string") &&
    new Set(values).size === values.length;
}

/** Prefix agreement is structural evidence. It does not authorize a new block or a move. */
export function multiBodyOwnerId(id: string): string | undefined {
  if (typeof id !== "string" || !/^b_[0-9a-f]{32}_[0-9a-f]{32}$/.test(id)) return;
  return "r_" + id.slice(2, 34);
}

export function multiBodyPolicyIssue(policy: MultiBodyPolicy): string | null {
  const keys = ["version", "docId", "owners", "editableFieldKeys"];
  if (policy?.form !== undefined) keys.push("form");
  if (!closed(policy, keys) || policy.version !== 2 || !validWritingId(policy.docId) ||
      !Array.isArray(policy.owners) || !distinct(policy.editableFieldKeys)) {
    return problem("多正文保护规则或版本无效。");
  }
  const ids = new Set<string>();
  const lineage = new Set<string>();
  let writable = 0;
  for (const [index, owner] of policy.owners.entries()) {
    const names = ["id", "kind", "lineageKey"];
    if (owner?.kind === "fixed") names.push("blockIds");
    if (!closed(owner, names) || typeof owner.id !== "string" || !/^r_[0-9a-f]{32}$/.test(owner.id) ||
        ids.has(owner.id) || typeof owner.lineageKey !== "string" ||
        !/^l_[0-9a-f]{32}$/.test(owner.lineageKey) || lineage.has(owner.lineageKey) ||
        (owner.kind !== "writable" && owner.kind !== "fixed") || policy.owners[index - 1]?.kind === owner.kind) {
      return problem(`第 ${index + 1} 个区域的标识、类型或顺序无效。`);
    }
    ids.add(owner.id);
    lineage.add(owner.lineageKey);
    if (owner.kind === "writable") {
      writable++;
    } else if (!distinct(owner.blockIds) || !owner.blockIds.length ||
               owner.blockIds.some(id => multiBodyOwnerId(id) !== owner.id)) {
      return problem(`固定区 ${owner.id} 的块标识缺失、重复或归属错误。`);
    }
  }
  if (writable < 2) return problem("多正文文档至少需要两个由固定内容隔开的可写区域。");
  const { form, editableFieldKeys } = policy;
  if ((form !== undefined && !validWritingForm(form, editableFieldKeys)) ||
      editableFieldKeys.length !== (form?.definitions.length ?? 0)) {
    return problem("填写项与可编辑字段的定义不一致。");
  }
  return null;
}

// The native ODXML writer emits at most three fractional digits.
function representableWidth(value: number): boolean {
  return Number.isFinite(value) && value > 0 && value <= Number.MAX_SAFE_INTEGER &&
    String(value) === value.toFixed(3).replace(/\.?0+$/, "");
}

function aligned(value: string): boolean {
  return value === "left" || value === "center" || value === "right";
}

function validImageSource(src: string): boolean {
  if (typeof src !== "string" || src !== src.trim() || !isSafeImageSrc(src)) return false;
  // JavaScript \s includes whitespace rejected by the native Base64 reader and omits U+0085.
  return /^data:/i.test(src) ? !/[^\x00-\x7f]|[\v\f]/.test(src) : !src.includes("\u0085");
}

function validTableShape(block: Extract<DocBlock, { type: "table" }>): boolean {
  if (block.grid !== undefined) {
    resolveTableGrid(block);
    return true;
  }
  // Reject padding before the legacy writer can expand a short row to match a large header.
  const { headers, rows, headerRuns, rowRuns } = block;
  return Array.isArray(headers) && Array.isArray(rows) &&
    (headerRuns === undefined || (Array.isArray(headerRuns) && headerRuns.length === headers.length)) &&
    (rowRuns === undefined || (Array.isArray(rowRuns) && rowRuns.length === rows.length)) &&
    rows.every((row, i) => Array.isArray(row) && row.length > 0 && row.length >= headers.length &&
      (rowRuns === undefined || (Array.isArray(rowRuns[i]) && rowRuns[i].length === row.length)));
}

/** Enforce typed values which would otherwise be dropped, rounded or defaulted by the other reader. */
function validProperties(block: DocBlock): boolean {
  switch (block.type) {
    case "heading":
      assertHeadingRuns(block);
      return [1, 2, 3, 4].includes(block.level);
    case "paragraph":
      return block.align === undefined || aligned(block.align) || block.align === "justify";
    case "table":
      return validTableShape(block) &&
        (block.colWidths === undefined || (Array.isArray(block.colWidths) &&
          block.colWidths.length > 0 && block.colWidths.every(representableWidth))) &&
        (block.colAligns === undefined || (Array.isArray(block.colAligns) &&
          block.colAligns.length > 0 && block.colAligns.every(aligned)));
    case "image":
      assertPictureLayout(block);
      return validImageSource(block.src) &&
        (block.align === undefined || aligned(block.align)) &&
        (block.widthMm === undefined || representableWidth(block.widthMm));
    case "quote":
      return block.variant === undefined || ["note", "warning", "tip"].includes(block.variant);
    case "divider":
      return block.style === undefined || ["solid", "double_red"].includes(block.style);
    case "toc":
      return block.maxLevel === undefined || [1, 2, 3, 4].includes(block.maxLevel);
    case "section_break": {
      const { pageNumberStart, breakType, orientation, pageNumberStyle } = block;
      return (pageNumberStart === undefined || (Number.isInteger(pageNumberStart) &&
          pageNumberStart >= 0 && pageNumberStart <= 0xffffffff)) &&
        (breakType === undefined || ["nextPage", "continuous", "evenPage", "oddPage"].includes(breakType)) &&
        (orientation === undefined || ["portrait", "landscape"].includes(orientation)) &&
        (pageNumberStyle === undefined || ["decimal", "lowerRoman", "upperRoman", "none"].includes(pageNumberStyle));
    }
    case "title":
    case "subtitle":
    case "code_block":
    case "page_break":
    case "list":
      return true;
    default:
      return assertNever(block, "multi-body properties");
  }
}

/** Require each run in the flat list to match exactly one policy entry, including both outer runs. */
export function multiBodyIssue(policy: MultiBodyPolicy, doc: DocDocument): string | null {
  const invalid = multiBodyPolicyIssue(policy);
  if (invalid) return invalid;
  if (doc?.id !== policy.docId || !validWritingId(doc.styleProfileId) || !Array.isArray(doc.blocks) ||
      typeof doc.title !== "string" || typeof doc.updatedAt !== "string") {
    return problem("文档标识、模板标识或正文无效。");
  }
  if (doc.fields !== undefined && (!isPlainObject(doc.fields) || !Object.keys(doc.fields).length)) {
    return problem("没有填写值时应省略字段表。");
  }
  const seen = new Set<string>();
  let cursor = 0;
  for (const owner of policy.owners) {
    const start = cursor;
    let material = false;
    while (cursor < doc.blocks.length) {
      const block = doc.blocks[cursor];
      const id = multiBodyOwnerId(block?.id);
      if (!id || seen.has(block.id)) return problem(`第 ${cursor + 1} 个块的标识无效或重复。`);
      if (id !== owner.id) break;
      if (owner.kind === "fixed" && owner.blockIds[cursor - start] !== block.id) {
        return problem(`固定区 ${id} 的第 ${cursor - start + 1} 个块标识或顺序已改变。`);
      }
      seen.add(block.id);
      if (block.type !== "section_break" && block.type !== "page_break") material = true;
      try {
        if (!validProperties(block)) return problem(`块 ${block.id} 的属性值无效。`);
      } catch (error) {
        if (!(error instanceof Error)) throw error;
        return problem(`块 ${block.id} 的版式无效，${error.message}`);
      }
      cursor++;
    }
    if (!material) return problem(`区域 ${owner.id} 缺失、顺序错误或只包含分页和分节符。`);
    if (owner.kind === "fixed" && cursor - start !== owner.blockIds.length) {
      return problem(`固定区 ${owner.id} 缺少指定的块。`);
    }
  }
  if (cursor !== doc.blocks.length) return problem(`第 ${cursor + 1} 个块不属于当前区域序列。`);
  return artworkIssue("od", doc.blocks) ?? fieldIssue(policy, doc.fields) ??
    writingMarkerIssue(doc.blocks, policy.form);
}

function binding(block: DocBlock | undefined) {
  if (block?.type === "paragraph" && block.artwork) return { artwork: block.artwork };
  if (block?.type === "image" && block.layout?.anchor) return { src: block.src, layout: block.layout };
}

function checkBoundaries(base: DocBlock[], next: DocBlock[]): string | null {
  const previous = new Map<string, number>();
  const sections: DocBlock[] = [];
  for (const block of base) {
    previous.set(block.id, sections.length);
    if (block.type === "section_break") sections.push(block);
  }
  let index = 0;
  for (const block of next) {
    const before = previous.get(block.id);
    if (before !== undefined && before !== index) {
      return problem(`块 ${block.id} 不能跨越分节符。`);
    }
    if (block.type === "section_break" && !deepEqual(block, sections[index++])) {
      return problem(`不能新增、移动或更改分节符 ${block.id}。`);
    }
  }
  return index === sections.length ? null : problem(`不能删除分节符 ${sections[index].id}。`);
}

/** Compare the complete result of a replay, including material outside the explicitly edited owners. */
export function multiBodyChangeIssue(
  policy: MultiBodyPolicy, base: DocDocument, next: DocDocument, scope: MultiBodyScope
): string | null {
  return compareFrames(policy, base, next, scope, "edit");
}

/** Only for generation-checked native undo/redo replies. Native history also
 * checks the anchors required by the writing snapshot against each frame. */
export function multiBodyHistoryIssue(
  policy: MultiBodyPolicy, base: DocDocument, next: DocDocument
): string | null {
  const previous = new Set(base.blocks.map(block => block.id));
  return compareFrames(policy, base, next, {
    ownerIds: policy.owners.filter(owner => owner.kind === "writable").map(owner => owner.id),
    freshIds: next.blocks.filter(block => !previous.has(block.id)).map(block => block.id),
    fieldKeys: policy.editableFieldKeys, allowTitle: true,
  }, "history");
}

function compareFrames(
  policy: MultiBodyPolicy, base: DocDocument, next: DocDocument,
  scope: MultiBodyScope, transition: "edit" | "history"
): string | null {
  const issue = multiBodyIssue(policy, base) ?? multiBodyIssue(policy, next);
  if (issue) return issue;
  const writable = new Set(policy.owners.filter(owner => owner.kind === "writable").map(owner => owner.id));
  if (!closed(scope, ["ownerIds", "freshIds", "fieldKeys", "allowTitle"]) ||
      !distinct(scope.ownerIds) || !distinct(scope.freshIds) || !distinct(scope.fieldKeys) ||
      typeof scope.allowTitle !== "boolean" || scope.ownerIds.some(id => !writable.has(id)) ||
      scope.fieldKeys.some(key => !policy.editableFieldKeys.includes(key))) {
    return problem("操作指向无效或重复的区域、块或字段。");
  }
  if (base.styleProfileId !== next.styleProfileId || base.updatedAt !== next.updatedAt ||
      (!scope.allowTitle && base.title !== next.title)) {
    return problem("不能更改文档模板、时间或未授权的标题。");
  }
  for (const key of policy.editableFieldKeys) {
    if (!scope.fieldKeys.includes(key) && base.fields?.[key] !== next.fields?.[key]) {
      return problem(`填写项 ${key} 未授权修改。`);
    }
  }
  const permitted = new Set(scope.ownerIds);
  const outside = (block: DocBlock) => !permitted.has(multiBodyOwnerId(block.id)!);
  const before = base.blocks.filter(outside);
  const after = next.blocks.filter(outside);
  for (let i = 0; i < Math.max(before.length, after.length); i++) {
    if (!deepEqual(before[i], after[i])) {
      return problem(`不能修改固定区或未授权区域的块 ${before[i]?.id ?? after[i].id}。`);
    }
  }
  const fresh = new Set(scope.freshIds);
  const old = new Set(base.blocks.map(block => block.id));
  const current = new Map(next.blocks.map(block => [block.id, block]));
  for (const block of next.blocks) {
    if (!old.has(block.id) && !fresh.delete(block.id)) return problem(`未签发新块标识 ${block.id}。`);
  }
  if (fresh.size) return problem(`新块标识 ${fresh.values().next().value} 未使用或已经存在。`);
  for (const block of base.blocks) {
    // Travelling across an insertion can drop its whole anchored block.
    // A surviving block must still retain the exact anchor and artwork.
    if (transition === "history" && !current.has(block.id)) continue;
    if (!deepEqual(binding(block), binding(current.get(block.id)))) {
      return problem(`块 ${block.id} 的锚点和绘图不能拆分或重新绑定。`);
    }
  }
  return checkBoundaries(base.blocks, next.blocks) ??
    writingMarkerIssue(next.blocks, policy.form, base.blocks);
}

/** Source can edit one existing writable owner or one linked value. Structural operations use replay. */
export function multiBodySourceIssue(
  policy: MultiBodyPolicy, base: DocDocument, next: DocDocument, target: { ownerId: string } | { fieldKey: string }
): string | null {
  if (!closed(target, ["ownerId"]) && !closed(target, ["fieldKey"])) return problem("源码编辑必须指定唯一目标。");
  const issue = multiBodyChangeIssue(policy, base, next, {
    ownerIds: "ownerId" in target ? [target.ownerId] : [],
    fieldKeys: "fieldKey" in target ? [target.fieldKey] : [],
    freshIds: [],
    allowTitle: false,
  });
  if (issue) return issue;
  for (const [index, block] of base.blocks.entries()) {
    const after = next.blocks[index];
    if (block.id !== after?.id || block.type !== after.type) {
      return problem(`源码编辑不能更改第 ${index + 1} 个块的标识、类型或次序。`);
    }
  }
  return null;
}
