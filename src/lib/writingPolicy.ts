import type { DocBlock, DocDocument, OdManifest } from "../types/document";
import type { DotxTemplateEntry, StyleProfile, WritingPolicy } from "../types/style";
import { deepEqual, UNSAFE_KEYS } from "./style/pointer";

export const FIXED_FORMAT = "onedoc-protected-document";
export const FIXED_STYLE_ERROR = "[OD_PROTECTED] 文档包含固定内容，不能更改模板、编号或共享样式。";
export const FIXED_SOURCE_ERROR = "[OD_PROTECTED] 请保留固定区的完整源码、标识和位置，仅修改正文或允许填写的值。";
export const STALE_WRITING_ERROR = "[OD_PROTECTED] 文档或版本已变更，请保留当前内容并重新发起修改。";

export function isWritingSnapshot(entry?: DotxTemplateEntry | null): entry is DotxTemplateEntry & {
  sourceKind: "direct_writing" | "protected_writing"
} {
  return entry?.sourceKind === "direct_writing" || entry?.sourceKind === "protected_writing";
}

interface WritingContext {
  activeFileKind: string;
  activeNativeTemplate: DotxTemplateEntry | null;
  odManifest: OdManifest | null;
  odDiskRevision?: string;
  document: DocDocument;
  templateSnapshot: StyleProfile;
  docOverrides: object;
}

export function isProtectedWriting(state: Pick<WritingContext, "activeFileKind" | "activeNativeTemplate" | "odManifest">): boolean {
  return state.activeFileKind === "od" && (
    state.odManifest?.format === FIXED_FORMAT || state.odManifest?.requiredCapabilities !== undefined ||
    state.activeNativeTemplate?.sourceKind === "protected_writing" || state.activeNativeTemplate?.writingPolicy !== undefined
  );
}

export function protectedSource(state: WritingContext): { policy: WritingPolicy; blocks: DocBlock[] } | undefined {
  const policy = state.activeNativeTemplate?.writingPolicy;
  return state.activeFileKind === "od" && policy ? { policy, blocks: state.document.blocks } : undefined;
}

const encoder = new TextEncoder();
function validId(id: string): boolean {
  return typeof id === "string" && !!id && id.trim() === id && encoder.encode(id).length <= 128;
}

function validKey(key: string): boolean {
  return typeof key === "string" && /^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(key) &&
    key !== "body" && key !== "title" && !UNSAFE_KEYS.has(key);
}

export function fieldIssue(policy: WritingPolicy, fields?: DocDocument["fields"]): string | null {
  const allowed = new Set(policy.editableFieldKeys);
  for (const [key, value] of Object.entries(fields ?? {})) {
    if (!allowed.has(key)) return "[OD_PROTECTED] 只能填写模板明确允许的字段，不能更改绑定。";
    if (typeof value !== "string" || value.length > 4096 || /[\u0000-\u001f\u007f\ufffe\uffff\ud800-\udfff]/u.test(value)) {
      return "[OD_PROTECTED] 字段值仅允许单行文本，长度不能超过 4096 个 UTF-16 单元。";
    }
  }
  return null;
}

function shapeIssue(policy: WritingPolicy, doc: DocDocument): string | null {
  const { prefixIds, suffixIds } = policy;
  const end = doc.blocks.length - suffixIds.length;
  if (prefixIds.length >= end) return "[OD_PROTECTED] 固定区之间至少需要保留一个可编辑的正文块。";
  const seen = new Set<string>();
  for (const [index, block] of doc.blocks.entries()) {
    if (!validId(block.id) || seen.has(block.id)) return "[OD_PROTECTED] 文档块标识无效或重复。";
    seen.add(block.id);
    const expected = index < prefixIds.length ? prefixIds[index] : index >= end ? suffixIds[index - end] : undefined;
    if (expected !== undefined && block.id !== expected) return FIXED_SOURCE_ERROR;
    if (expected === undefined && block.type === "section_break") {
      return "[OD_PROTECTED] 正文不能新增分节符，以免改变固定区的页面设置。";
    }
  }
  return fieldIssue(policy, doc.fields);
}

/** The package, document, embedded snapshot and capabilities must agree before any editable state is published. */
export function writingContextIssue(state: WritingContext): string | null {
  if (!isProtectedWriting(state)) return null;
  const { activeNativeTemplate: native, odManifest: manifest, document: doc } = state;
  const policy = native?.writingPolicy;
  if (manifest?.format !== FIXED_FORMAT || manifest.schemaVersion !== 1 ||
      !deepEqual(manifest.requiredCapabilities, ["fixed-edges-v1"]) || !state.odDiskRevision ||
      native?.sourceKind !== "protected_writing" || !native.templateRevision || !native.shellHash ||
      native.id !== native.profile.id || native.id !== state.templateSnapshot.id ||
      native.id !== manifest.templateId || native.id !== doc.styleProfileId ||
      !state.docOverrides || Object.keys(state.docOverrides).length !== 0 || !validId(doc.id) ||
      manifest.docId !== doc.id || policy?.version !== 1 || policy.docId !== doc.id ||
      Object.keys(policy).length !== 5 ||
      !Array.isArray(policy.prefixIds) || !Array.isArray(policy.suffixIds) ||
      !Array.isArray(policy.editableFieldKeys) || !policy.editableFieldKeys.every(validKey) ||
      new Set(policy.editableFieldKeys).size !== policy.editableFieldKeys.length ||
      !policy.prefixIds.every(validId) || !policy.suffixIds.every(validId) ||
      (!policy.prefixIds.length && !policy.suffixIds.length)) {
    return "[OD_PROTECTED] 固定区规则、文档版本或模板快照无效，已停止操作。";
  }
  if (native.profile !== state.templateSnapshot && !deepEqual(
    { ...native.profile, schemaVersion: native.profile.schemaVersion ?? 1 }, state.templateSnapshot,
  )) return FIXED_STYLE_ERROR;
  return shapeIssue(policy, doc);
}

export function fixedBlocks(blocks: DocBlock[], policy: WritingPolicy): DocBlock[] {
  return [...blocks.slice(0, policy.prefixIds.length), ...blocks.slice(blocks.length - policy.suffixIds.length)];
}

/** Compare the complete proposed result before ID reconciliation, history, selection or asset changes. */
export function writingChangeIssue(state: WritingContext, next: DocDocument): string | null {
  if (!isProtectedWriting(state)) return null;
  const issue = writingContextIssue(state);
  if (issue) return issue;
  const current = state.document;
  if (next.id !== current.id || next.styleProfileId !== current.styleProfileId) return STALE_WRITING_ERROR;
  const policy = state.activeNativeTemplate!.writingPolicy!;
  const invalid = shapeIssue(policy, next);
  if (invalid) return invalid;
  return deepEqual(fixedBlocks(current.blocks, policy), fixedBlocks(next.blocks, policy))
    ? null : "[OD_PROTECTED] 不能更改固定区的内容、格式、表格或图片。整次修改已取消。";
}

/** Include the volatile editor revision even when undo restores the same text or path. */
export function writingRevision(state: WritingContext & {
  editRevision: number;
  activeFilePath: string | null;
}): string | undefined {
  if (!isProtectedWriting(state)) return undefined;
  const native = state.activeNativeTemplate;
  return JSON.stringify([state.document.id, state.activeFilePath, state.editRevision, state.odDiskRevision,
    native?.id, native?.templateRevision, native?.shellHash, native?.writingPolicy]);
}
