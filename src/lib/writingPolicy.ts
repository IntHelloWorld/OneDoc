import type { DocBlock, DocDocument, OdManifest } from "../types/document";
import type { DotxTemplateEntry, StyleProfile, WritingPolicy } from "../types/style";
import { repeatIssue, sameFixedSkeleton } from "./repeatRows";
import { validWritingForm, validSingleLine, writingMarkerIssue } from "./writingFields";
import { deepEqual, UNSAFE_KEYS } from "./style/pointer";

export const FIXED_FORMAT = "onedoc-protected-document";
export const FIXED_STYLE_ERROR = "[OD_PROTECTED] 此文档的模板、编号和共享样式受保护。";
export const FIXED_SOURCE_ERROR = "[OD_PROTECTED] 请保留固定区和填写项的完整源码、标识和位置，仅修改正文或允许填写的值。";
export const STALE_WRITING_ERROR = "[OD_PROTECTED] 文档或版本已变更，请保留当前内容并重新发起修改。";

/** Creation projects these library packages to separate writing snapshots. */
export function isProjectionMaster(entry?: DotxTemplateEntry | null): entry is DotxTemplateEntry & {
  sourceKind: "direct_master" | "multibody_master"
} {
  return entry?.sourceKind === "direct_master" || entry?.sourceKind === "multibody_master";
}

export function isWritingSnapshot(entry?: DotxTemplateEntry | null): entry is DotxTemplateEntry & {
  sourceKind: "direct_writing" | "protected_writing" | "multibody_writing"
} {
  return entry?.sourceKind === "direct_writing" || entry?.sourceKind === "protected_writing" ||
    entry?.sourceKind === "multibody_writing";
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

/** Native edges are outside ODXML. Their embedded snapshot owns the entire shared layout. */
export function isNativeSlot(entry?: DotxTemplateEntry | null): entry is DotxTemplateEntry & {
  sourceKind: "direct_writing"; slotMeta: { kind: "bodyTag" }
} {
  return entry?.sourceKind === "direct_writing" && entry.slotMeta?.kind === "bodyTag";
}

export function isProtectedWriting(state: Pick<WritingContext, "activeFileKind" | "activeNativeTemplate" | "odManifest">): boolean {
  return state.activeFileKind === "od" && (
    isMultiBodyWriting(state) || isNativeSlot(state.activeNativeTemplate) ||
    state.odManifest?.format === FIXED_FORMAT || state.odManifest?.requiredCapabilities !== undefined ||
    state.activeNativeTemplate?.sourceKind === "protected_writing" || state.activeNativeTemplate?.writingPolicy !== undefined
  );
}

export const MULTI_BODY_FORMAT = "onedoc-multibody-document";

export function isMultiBodyWriting(state: Pick<WritingContext, "activeFileKind" | "activeNativeTemplate" | "odManifest">): boolean {
  return state.activeFileKind === "od" && (
    state.odManifest?.format === MULTI_BODY_FORMAT ||
    state.odManifest?.requiredCapabilities?.includes("multi-body-v1") === true ||
    state.activeNativeTemplate?.sourceKind === "multibody_writing" ||
    state.activeNativeTemplate?.multiBody !== undefined
  );
}

export function protectedSource(state: WritingContext): { policy: WritingPolicy; blocks: DocBlock[] } | undefined {
  const policy = state.activeNativeTemplate?.writingPolicy;
  return state.activeFileKind === "od" && policy ? { policy, blocks: state.document.blocks } : undefined;
}

const encoder = new TextEncoder();
export function validWritingId(id: string): boolean {
  return typeof id === "string" && !!id && id.trim() === id && encoder.encode(id).length <= 128;
}

function validKey(key: string): boolean {
  return typeof key === "string" && /^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(key) &&
    key !== "body" && key !== "title" && !UNSAFE_KEYS.has(key);
}

export function fieldIssue(
  policy: Pick<WritingPolicy, "editableFieldKeys" | "form">, fields?: DocDocument["fields"]
): string | null {
  if (fields !== undefined && (!fields || typeof fields !== "object" || Array.isArray(fields))) {
    return "[OD_PROTECTED] 填写值格式无效。";
  }
  const allowed = new Set(policy.editableFieldKeys);
  for (const [key, value] of Object.entries(fields ?? {})) {
    if (!allowed.has(key)) return "[OD_PROTECTED] 只能填写模板明确允许的字段，不能更改绑定。";
    if (!validSingleLine(value, 4096, policy.form !== undefined)) {
      return "[OD_PROTECTED] 字段值仅允许单行文本，长度不能超过 4096 个 UTF-16 单元。";
    }
  }
  return null;
}

function shapeIssue(policy: WritingPolicy, doc: DocDocument, baseline?: DocBlock[]): string | null {
  const { prefixIds, suffixIds } = policy;
  const end = doc.blocks.length - suffixIds.length;
  if (prefixIds.length >= end) return "[OD_PROTECTED] 至少需要保留一个可编辑的正文块。";
  const seen = new Set<string>();
  for (const [index, block] of doc.blocks.entries()) {
    if (!validWritingId(block.id) || seen.has(block.id)) return "[OD_PROTECTED] 文档块标识无效或重复。";
    seen.add(block.id);
    const expected = index < prefixIds.length ? prefixIds[index] : index >= end ? suffixIds[index - end] : undefined;
    if (expected !== undefined && block.id !== expected) return FIXED_SOURCE_ERROR;
    if (expected === undefined && block.type === "section_break") {
      return "[OD_PROTECTED] 正文不能新增分节符，以免改变模板的页面设置。";
    }
  }
  return fieldIssue(policy, doc.fields) ?? writingMarkerIssue(doc.blocks, policy.form, baseline, policy)
    ?? repeatIssue(doc.blocks,policy,policy.form);
}

function nativeBodyIssue(doc: DocDocument): string | null {
  if (!doc.blocks.length || doc.blocks.some(block => block.type === "section_break") ||
      (doc.fields && Object.keys(doc.fields).length)) {
    return "[OD_PROTECTED] 原稿划区文档需要保留正文，不能新增分节或填写项。";
  }
  return writingMarkerIssue(doc.blocks);
}

/** The package, document, embedded snapshot and capabilities must agree before any editable state is published. */
export function writingContextIssue(state: WritingContext): string | null {
  if (isMultiBodyWriting(state)) return "[OD_PROTECTED] 请在对应正文区域内编辑段落或源码，填写项请单独修改。";
  if (!isProtectedWriting(state)) return writingMarkerIssue(state.document.blocks);
  const { activeNativeTemplate: native, odManifest: manifest, document: doc } = state;
  const policy = native?.writingPolicy;
  if (isNativeSlot(native)) {
    if (manifest?.format !== FIXED_FORMAT || manifest.schemaVersion !== 1 ||
        !deepEqual(manifest.requiredCapabilities, ["native-slot-v1"]) || policy !== undefined ||
        !(native.slotMeta.hasPrefix || native.slotMeta.hasSuffix) ||
        !state.odDiskRevision || !native.templateRevision || !native.shellHash ||
        native.id !== native.profile.id || native.id !== state.templateSnapshot.id ||
        native.id !== manifest.templateId || native.id !== doc.styleProfileId ||
        !validWritingId(doc.id) || manifest.docId !== doc.id) return STALE_WRITING_ERROR;
    if (!state.docOverrides || Object.keys(state.docOverrides).length || !deepEqual(
      { ...native.profile, schemaVersion: native.profile.schemaVersion ?? 1 },
      { ...state.templateSnapshot, schemaVersion: state.templateSnapshot.schemaVersion ?? 1 },
    )) return FIXED_STYLE_ERROR;
    return nativeBodyIssue(doc);
  }
  if (manifest?.format !== FIXED_FORMAT || manifest.schemaVersion !== 1 ||
      !state.odDiskRevision ||
      native?.sourceKind !== "protected_writing" || !native.templateRevision || !native.shellHash ||
      native.id !== native.profile.id || native.id !== state.templateSnapshot.id ||
      native.id !== manifest.templateId || native.id !== doc.styleProfileId ||
      !state.docOverrides || Object.keys(state.docOverrides).length !== 0 || !validWritingId(doc.id) ||
      manifest.docId !== doc.id || policy?.version !== 1 || policy.docId !== doc.id ||
      Object.keys(policy).length !== (policy.form === undefined ? 5 : 6) ||
      !Array.isArray(policy.prefixIds) || !Array.isArray(policy.suffixIds) ||
      !Array.isArray(policy.editableFieldKeys) || !policy.editableFieldKeys.every(validKey) ||
      new Set(policy.editableFieldKeys).size !== policy.editableFieldKeys.length ||
      !policy.prefixIds.every(validWritingId) || !policy.suffixIds.every(validWritingId) ||
      (policy.form !== undefined && !validWritingForm(policy.form, policy.editableFieldKeys, true))) {
    return "[OD_PROTECTED] 文档保护规则、版本或模板快照无效，已停止操作。";
  }
  const capabilities = [];
  if (policy.prefixIds.length || policy.suffixIds.length) capabilities.push("fixed-edges-v1");
  if (policy.form) capabilities.push("inline-fields-v1");
  if (policy.form?.repeatRows) capabilities.push("repeat-rows-v1");
  if (!capabilities.length || !deepEqual(manifest.requiredCapabilities, capabilities)) {
    return "[OD_PROTECTED] 文档保护能力与模板规则不一致，已停止操作。";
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
  return proposalIssue(state,next,false);
}

/** Only the Store's history restoration and checked row commands use this path. */
export function writingHistoryIssue(state: WritingContext, next: DocDocument, reviewedBatch = false): string | null {
  return proposalIssue(state,next,true,reviewedBatch);
}

function proposalIssue(state: WritingContext, next: DocDocument, local: boolean, reviewedBatch = false): string | null {
  if (!isProtectedWriting(state)) return writingMarkerIssue(next.blocks);
  const issue = writingContextIssue(state);
  if (issue) return issue;
  const current = state.document;
  if (next.id !== current.id || next.styleProfileId !== current.styleProfileId) return STALE_WRITING_ERROR;
  if (isNativeSlot(state.activeNativeTemplate)) return nativeBodyIssue(next);
  const policy = state.activeNativeTemplate!.writingPolicy!;
  // Value-only updates retain the very same blocks validated above.
  if (current.blocks === next.blocks) return fieldIssue(policy, next.fields);
  const invalid = shapeIssue(policy, next, current.blocks);
  if (invalid) return invalid;
  const before = fixedBlocks(current.blocks, policy), after = fixedBlocks(next.blocks, policy);
  return (local && policy.form?.repeatRows ? sameFixedSkeleton(before, after, reviewedBatch) : deepEqual(before, after))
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
