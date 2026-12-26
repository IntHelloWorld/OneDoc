import { indexMultiBodyReview } from "../../lib/docDiff";
import { isDeclaredOdAssetPath } from "../../lib/imagePolicy";
import {
  multiBodyChangeIssue, multiBodyHistoryIssue, multiBodyOwnerId, multiBodySourceIssue,
} from "../../lib/multiBodyPolicy";
import { multiBodyFromXml } from "../../lib/odxml/multiBody";
import { deepEqual } from "../../lib/style/pointer";
import { multiBodySession, type MultiBodyTransaction } from "../../lib/tauri";
import { STALE_WRITING_ERROR } from "../../lib/writingPolicy";
import type { DocBlock, DocDocument, MultiBodyOperation } from "../../types/document";
import type { MultiBodyPolicy, MultiBodySession } from "../../types/style";
import type { StoreGet, StoreSet } from "../types";
import { transitionOdAssets } from "./assetManager";
import { cancelAutoSaveTimer, scheduleAutoSaveIfNeeded } from "./autoSaveController";
import { check, closeLateReply, sessionFor, stillActive } from "./multiBodySession";
import { enqueueRecoveryOp } from "./odRecoveryStorage";

const BOUNDARY = "请在同一可写区域内操作，不能改动固定内容、分节符或其他区域的块。";
const REVIEW = "请先完成待审阅的修改。";

function refuse(message: string): never {
  throw new Error(message);
}

function locate(blocks: DocBlock[], ownerId: string, id: string): number {
  const index = blocks.findIndex(b => b.id === id);
  if (index < 0 || multiBodyOwnerId(id) !== ownerId) refuse(BOUNDARY);
  return index;
}

// Native embedding accepts canonical raster MIME names and standard Base64.
// Compare against the same whitespace-free representation the IPC returns.
function projectedImage(block: DocBlock): DocBlock {
  if (block.type !== "image" || isDeclaredOdAssetPath(block.src)) return block;
  const header = /^data:image\/(?:png|jpeg|gif|webp|bmp);base64,/.exec(block.src)?.[0];
  if (!header) refuse("请使用内嵌的 PNG、JPEG、GIF、WebP 或 BMP 图片。");
  const body = block.src.slice(header.length).replace(/[ \t\r\n]/g, "");
  if (body.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(body) ||
      btoa(atob(body.slice(-4))) !== body.slice(-4)) refuse("图片的 Base64 编码无效。");
  return { ...block, src: header + body };
}

/** Private preview of the intent. Placeholder IDs never leave this function.
 * Authoritative IDs, asset paths and history snapshots belong to native replay. */
export function previewMultiBody(policy: MultiBodyPolicy, base: DocDocument, operations: MultiBodyOperation[]) {
  if (!operations.length) refuse("操作列表为空。");
  const owners = new Set<string>();
  const fields = new Set<string>();
  const known = new Set(base.blocks.map(b => b.id));
  const freshIds: string[] = [];
  let serial = 0;
  function placeholder(ownerId: string) {
    let id: string;
    do { id = "b_" + ownerId.slice(2) + "_" + (++serial).toString(16).padStart(32, "0"); }
    while (known.has(id));
    freshIds.push(id);
    return id;
  }
  let doc = { ...base, blocks: [...base.blocks] };
  let allowTitle = false;
  for (const op of operations) {
    if (op.kind === "title") {
      if (doc.title !== op.before) refuse(STALE_WRITING_ERROR);
      doc.title = op.after;
      allowTitle = true;
      continue;
    }
    if (op.kind === "field") {
      if (doc.fields?.[op.fieldKey] !== op.before || !policy.editableFieldKeys.includes(op.fieldKey)) {
        refuse("填写项已更改或未声明。");
      }
      const values = { ...doc.fields };
      if (op.after === undefined) delete values[op.fieldKey];
      else values[op.fieldKey] = op.after;
      if (Object.keys(values).length) doc.fields = values;
      else delete doc.fields;
      fields.add(op.fieldKey);
      continue;
    }
    const { ownerId } = op;
    if (!policy.owners.some(o => o.kind === "writable" && o.id === ownerId)) refuse(BOUNDARY);
    owners.add(ownerId);
    if (op.kind === "source") {
      const proposed = multiBodyFromXml(policy, doc, op.xml);
      const issue = multiBodySourceIssue(policy, doc, proposed, { ownerId });
      if (issue) refuse(issue);
      doc = proposed;
      continue;
    }
    const blocks = doc.blocks;
    if (op.kind !== "insert") {
      const index = locate(blocks, ownerId, op.before.id);
      if (!deepEqual(blocks[index], op.before)) refuse(STALE_WRITING_ERROR);
      if (op.before.type === "section_break") refuse(BOUNDARY);
      if (op.kind === "replace") {
        if (op.after.id !== op.before.id) refuse(BOUNDARY);
        blocks[index] = op.after;
        continue;
      }
      blocks.splice(index, 1);
      if (op.kind === "remove") {
        if (!blocks.some(b => multiBodyOwnerId(b.id) === ownerId &&
            b.type !== "section_break" && b.type !== "page_break")) {
          const layout = op.before.type === "paragraph" ? {
            layoutRef: op.before.layoutRef, indent: op.before.indent, align: op.before.align,
          } : {};
          blocks.splice(index, 0, { id: placeholder(ownerId), type: "paragraph", runs: [], ...layout });
        }
        continue;
      }
    } else if (op.block.id !== "" || op.block.type === "section_break") refuse(BOUNDARY);
    const anchor = locate(blocks, ownerId, op.anchorId);
    if (op.side !== "before" && op.side !== "after") refuse("请明确选择插入位置。");
    const block = op.kind === "insert" ? { ...op.block, id: placeholder(ownerId) } : op.before;
    blocks.splice(anchor + Number(op.side === "after"), 0, block);
  }
  const scope = { ownerIds: [...owners], fieldKeys: [...fields], freshIds, allowTitle };
  const issue = multiBodyChangeIssue(policy, base, doc, scope);
  if (issue) refuse(issue);
  return { scope, doc: { ...doc, blocks: doc.blocks.map(projectedImage) } };
}

// Native allocates new block identities and embeds image bytes. Reconcile only
// those explicit allocations, by operation position, never by matching prose.
function verifyReplay(
  preview: ReturnType<typeof previewMultiBody>, after: DocDocument, assets: Record<string, string>
) {
  const placeholders = new Set(preview.scope.freshIds);
  const blocks = preview.doc.blocks.map((planned, index) => {
    const accepted = after.blocks[index];
    if (!accepted) refuse(STALE_WRITING_ERROR);
    let block = planned;
    if (placeholders.has(planned.id)) {
      if (multiBodyOwnerId(planned.id) !== multiBodyOwnerId(accepted.id)) refuse(BOUNDARY);
      block = { ...planned, id: accepted.id };
    }
    if (block.type === "image" && block.src.startsWith("data:")) {
      if (accepted.type !== "image" || assets[accepted.src] !== block.src) {
        refuse(STALE_WRITING_ERROR);
      }
      block = { ...block, src: accepted.src };
    }
    return block;
  });
  if (!deepEqual({ ...preview.doc, blocks }, after)) refuse(STALE_WRITING_ERROR);
}

function validateIntent(request: MultiBodyTransaction, session: MultiBodySession, base: DocDocument) {
  const { pending, policy } = session;
  if (!deepEqual(request.key, session.key)) refuse(STALE_WRITING_ERROR);
  if (session.recovery || session.recoveryIssue) refuse("请先处理恢复草稿。");
  if (request.action === "propose") {
    if (request.parentToken !== pending?.token) refuse(STALE_WRITING_ERROR);
    return previewMultiBody(policy, pending?.document ?? base, request.operations);
  }
  if (request.action === "decide") {
    if (!pending || request.token !== pending.token || !request.unitIds.length ||
        new Set(request.unitIds).size !== request.unitIds.length ||
        request.unitIds.some(id => !pending.units.some(unit => unit.id === id))) refuse(STALE_WRITING_ERROR);
    return;
  }
  if (pending) refuse(REVIEW);
  if (request.action === "edit") {
    if (new Set(request.selection).size !== request.selection.length ||
        request.selection.some(id => !base.blocks.some(b => b.id === id))) {
      refuse(STALE_WRITING_ERROR);
    }
    const [op] = request.operations;
    if (request.typing && (request.operations.length !== 1 || op.kind !== "replace" ||
        (op.before.type !== "paragraph" && op.before.type !== "heading") || op.before.type !== op.after.type)) {
      refuse("连续输入只能修改一个段落或标题。");
    }
    return previewMultiBody(policy, base, request.operations);
  }
  if (!(request.action === "undo" ? session.canUndo : session.canRedo)) refuse("没有可撤销或重做的修改。");
}

export async function transactMultiBody(set: StoreSet, get: StoreGet, intent: MultiBodyTransaction): Promise<void> {
  const start = get();
  const request = structuredClone(intent);
  await enqueueRecoveryOp(async () => {
    if (!stillActive(get(), start)) refuse(STALE_WRITING_ERROR);
    const session = sessionFor(start);
    const { key, policy } = session;
    const preview = validateIntent(request, session, start.document);
    const reply = await multiBodySession(request);
    if (!stillActive(get(), start)) {
      await closeLateReply(get, reply);
      refuse(STALE_WRITING_ERROR);
    }
    check(reply, key.path);
    const next = reply.multiBody;
    if (!deepEqual(next.key, { ...key, generation: key.generation + 1 }) ||
        !deepEqual(policy, next.policy) || !deepEqual(reply.templateSnapshot, start.templateSnapshot) ||
        next.recovery || next.recoveryIssue) refuse(STALE_WRITING_ERROR);
    if (next.pending) indexMultiBodyReview(reply.document, next.pending, policy);
    if ((request.action === "propose" && !next.pending) ||
        (request.action !== "propose" && request.action !== "decide" && next.pending)) refuse(STALE_WRITING_ERROR);
    if (request.action === "propose" || (request.action === "decide" && !request.accept)) {
      if (!deepEqual(start.document, reply.document) || !deepEqual(start.odAssets, reply.assets) ||
          session.dirty !== next.dirty) refuse(STALE_WRITING_ERROR);
    }
    const base = request.action === "propose" && session.pending ? session.pending.document : start.document;
    const result = request.action === "propose" ? next.pending! : reply;
    const existing = new Set(base.blocks.map(b => b.id));
    const freshIds = result.document.blocks.filter(b => !existing.has(b.id)).map(b => b.id);
    if (preview) {
      if (freshIds.length !== preview.scope.freshIds.length) refuse(STALE_WRITING_ERROR);
      verifyReplay(preview, result.document, result.assets);
    }
    const issue = request.action === "undo" || request.action === "redo"
      ? multiBodyHistoryIssue(policy, base, result.document)
      : multiBodyChangeIssue(policy, base, result.document, {
        ownerIds: policy.owners.filter(o => o.kind === "writable").map(o => o.id),
        fieldKeys: policy.editableFieldKeys, allowTitle: true, ...preview?.scope, freshIds,
      });
    if (issue) refuse(issue);
    const unchanged = deepEqual(reply.document, start.document);
    set({
      activeNativeTemplate: { ...reply.nativeTemplate, multiBody: next },
      document: unchanged ? start.document : reply.document,
      odDocXml: reply.docXml, odManifest: reply.manifest,
      odAssets: transitionOdAssets(start.odAssets, reply.assets),
      selectedBlockIds: next.selection, isDirty: next.dirty,
      editRevision: start.editRevision + 1,
      docContentVersion: start.docContentVersion + Number(!unchanged),
      lintReport: unchanged ? start.lintReport : null,
    });
    if (next.dirty) get().flushOdRecoveryDraft();
    if (next.pending) cancelAutoSaveTimer();
    else scheduleAutoSaveIfNeeded(get);
  });
}

/** The ordinary writer uses synchronous history. This path intentionally awaits native replay. */
export async function editOrRestore(
  set: StoreSet, get: StoreGet, request: MultiBodyTransaction, onError?: (message: string) => void
): Promise<boolean> {
  try {
    await transactMultiBody(set, get, request);
    return true;
  } catch (error) {
    if (get().activeNativeTemplate?.multiBody?.key.sessionId === request.key.sessionId) {
      const message = error instanceof Error ? error.message : String(error);
      if (onError) onError(message);
      else get().showToast("error", message);
    }
    return false;
  }
}
