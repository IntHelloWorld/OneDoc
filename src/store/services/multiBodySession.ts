import { isSafeRasterDataUri } from "../../lib/imagePolicy";
import { multiBodyChangeIssue } from "../../lib/multiBodyPolicy";
import { multiBodyFromXml } from "../../lib/odxml/multiBody";
import { getBaseName, pathsEqual } from "../../lib/pathUtils";
import { deepEqual, isPlainObject } from "../../lib/style/pointer";
import { isTauriRuntime, multiBodySession, pickSaveOdPath, type MultiBodyRequest } from "../../lib/tauri";
import { canExecuteQueuedAutoSave } from "../../lib/workspace";
import { isMultiBodyWriting, MULTI_BODY_FORMAT, STALE_WRITING_ERROR } from "../../lib/writingPolicy";
import type { DocDocument, OdPackagePayload } from "../../types/document";
import type { DotxTemplateEntry, MultiBodyKey, MultiBodyPolicy, MultiBodySession } from "../../types/style";
import type { AppState, StoreGet, StoreSet, WorkspaceRuntimeContext } from "../types";
import { collectReferencedAssetPaths, transitionOdAssets } from "./assetManager";
import { scheduleAutoSaveIfNeeded } from "./autoSaveController";
import { enqueueRecoveryOp } from "./odRecoveryStorage";
import { storeEvents } from "./storeEvents";

type Checked = OdPackagePayload & {
  multiBody: MultiBodySession;
  nativeTemplate: DotxTemplateEntry;
  diskRevision: string;
};
const INVALID = "[OD_PROTECTED] 多正文文档、版本或写作快照无效，已停止操作。";

// Run after the shared ODXML check proves all markers, origin coordinates
// and keys. Native regions only allow one independent field per fixed host.
function nativeFieldScope(policy: MultiBodyPolicy, doc: DocDocument): boolean {
  const { form } = policy;
  if (!form) return true;
  if (form.occurrences.length !== form.definitions.length) return false;
  const fixed = new Set(policy.owners.flatMap(o => o.kind === "fixed" ? o.blockIds : []));
  const blocks = new Map(doc.blocks.map(b => [b.id,b]));
  const paragraphs = new Set<string>();
  for (const { blockId, cell } of form.occurrences) {
    if (!fixed.has(blockId)) return false;
    const block = blocks.get(blockId);
    if (cell) {
      if (block?.type !== "table" || block.headers.length || block.rows[cell.row]?.[cell.col] !== "\ufffc") return false;
    } else {
      if (block?.type !== "paragraph" || paragraphs.has(blockId)) return false;
      paragraphs.add(blockId);
    }
  }
  return true;
}

// The IPC result is a mirror of a native instance. Never derive a policy,
// restore missing IDs or borrow a library template from the same family.
export function check(payload: OdPackagePayload | null, path: string): asserts payload is Checked {
  if (!payload?.multiBody || !payload.nativeTemplate || !payload.diskRevision) throw new Error(INVALID);
  const { nativeTemplate: native, document: doc, manifest, templateSnapshot, assets } = payload;
  const { policy, key, dirty, recovery, recoveryIssue, canUndo, canRedo, selection, pending } = payload.multiBody;
  const regions = native.slotMeta?.kind === "bodyTag";
  const capabilities = ["multi-body-v1"];
  if (regions) capabilities.push("native-regions-v1");
  if (policy?.form) capabilities.push("inline-fields-v1");
  if (manifest.format !== MULTI_BODY_FORMAT || manifest.schemaVersion !== (regions ? 2 : 1) ||
      (regions && (policy?.version !== 2 || !Array.isArray(policy.owners) ||
        native.slotMeta?.hasSuffix !== true ||
        native.slotMeta.hasPrefix !== (policy.owners[0]?.kind === "fixed") ||
        policy.owners.filter(o => o.kind === "writable").length < 2)) ||
      !deepEqual(manifest.requiredCapabilities, capabilities) ||
      !key?.sessionId || !Number.isSafeInteger(key.generation) || key.generation < 0 ||
      !pathsEqual(path, payload.path) || key.path !== payload.path ||
      key.docId !== doc.id || manifest.docId !== doc.id || !policy ||
      key.diskRevision !== payload.diskRevision || !key.writingRevision ||
      key.writingRevision !== native.templateRevision || !native.shellHash ||
      native.sourceKind !== "multibody_writing" || native.writingPolicy !== undefined ||
      native.multiBody !== undefined || native.skeleton !== undefined || native.snippets !== undefined ||
      native.id !== doc.styleProfileId || native.id !== manifest.templateId ||
      native.id !== templateSnapshot.id || !deepEqual(native.profile, templateSnapshot) ||
      typeof dirty !== "boolean" || payload.error !== undefined || payload.warnings.length ||
      typeof canUndo !== "boolean" || typeof canRedo !== "boolean" || !Array.isArray(selection) ||
      new Set(selection).size !== selection.length || selection.some(id => !doc.blocks.some(b => b.id === id)) ||
      !isPlainObject(payload.docOverrides) || Object.keys(payload.docOverrides).length ||
      (recovery !== undefined && (!recovery?.revision || !recovery.savedAt || dirty)) ||
      (recoveryIssue !== undefined && (!recoveryIssue || recovery)) ||
      !deepEqual(multiBodyFromXml(policy, doc, payload.docXml), doc) ||
      (regions && !nativeFieldScope(policy,doc))) {
    throw new Error(INVALID);
  }
  checkAssets(doc, assets);
  if (pending !== undefined) {
    if (!pending?.token || typeof pending.summary !== "string" || !pending.document ||
        !Array.isArray(pending.units) || !pending.units.length ||
        pending.units.some(u => !u?.id || !u.kind || !Array.isArray(u.blockIds)) ||
        new Set(pending.units.map(u => u.id)).size !== pending.units.length) throw new Error(INVALID);
    const ids = new Set(doc.blocks.map(b => b.id));
    const problem = multiBodyChangeIssue(policy, doc, pending.document, {
      ownerIds: policy.owners.filter(o => o.kind === "writable").map(o => o.id),
      freshIds: pending.document.blocks.filter(b => !ids.has(b.id)).map(b => b.id),
      fieldKeys: policy.editableFieldKeys, allowTitle: true,
    });
    if (problem) throw new Error(problem);
    checkAssets(pending.document, pending.assets);
  }
}

function checkAssets(doc: DocDocument, assets: Record<string, string>): void {
  const live = collectReferencedAssetPaths([doc.blocks]);
  if (!isPlainObject(assets) || live.size !== Object.keys(assets).length ||
      Object.entries(assets).some(([k, data]) => !live.has(k) || !isSafeRasterDataUri(data))) {
    throw new Error(INVALID);
  }
}

export function closeMultiBody(key: MultiBodyKey) {
  void enqueueRecoveryOp(() => multiBodySession({ action: "close", key }))
    .catch(error => console.error("关闭多正文会话失败", error));
}

// Also covers New, conversion and replacement of the active file by another
// store action. An advancing generation within one instance stays attached.
export function retireMultiBody(state: AppState, previous: AppState): void {
  const key = previous.activeNativeTemplate?.multiBody?.key;
  if (key && state.activeNativeTemplate?.multiBody?.key.sessionId !== key.sessionId) closeMultiBody(key);
}

// A pending save or restore can advance a retired session's generation. Close
// its acknowledged key before the FIFO processes the earlier retirement.
export async function closeLateReply(get: StoreGet, payload: OdPackagePayload | null) {
  const key = payload?.multiBody?.key;
  if (key && get().activeNativeTemplate?.multiBody?.key.sessionId !== key.sessionId) {
    await multiBodySession({ action: "close", key });
  }
}

function activate(set: StoreSet, ctx: WorkspaceRuntimeContext, payload: Checked) {
  const { path, document, nativeTemplate, templateSnapshot, multiBody } = payload;
  const history = ctx.historyManager.clear();
  ctx.lastCommittedSave = null;
  set(state => ({
    activeFilePath: path,
    activeFileName: getBaseName(path),
    activeFileKind: "od",
    activeFileDeletedOnDisk: false,
    activeFileSyncUncertain: false,
    document, rawText: "",
    activeStyleId: templateSnapshot.id,
    templateSnapshot,
    effectiveStyle: templateSnapshot,
    activeNativeTemplate: { ...nativeTemplate, multiBody },
    pendingClearDotxOnSave: false,
    docOverrides: {},
    odManifest: payload.manifest,
    odDiskRevision: payload.diskRevision,
    odDocXml: payload.docXml,
    odAssets: transitionOdAssets(state.odAssets, payload.assets),
    odCorruptError: null,
    pendingOdRecoveryDraft: null,
    templateUpgradeBanner: null,
    lastRenumberRefHits: [],
    pendingDiff: null,
    pendingSwitchNode: null,
    pendingCreateFromTemplate: null,
    selectedBlockIds: multiBody.selection,
    undoStack: history.undoStack, redoStack: history.redoStack,
    lintReport: null,
    docContentVersion: state.docContentVersion + 1,
    styleVersion: state.styleVersion + 1,
    editRevision: state.editRevision + 1,
    lastSavedAt: null,
    isDirty: multiBody.dirty,
  }));
  storeEvents.emit("document:switched", { docKey: path });
}

export function openMultiBody(
  set: StoreSet, get: StoreGet, ctx: WorkspaceRuntimeContext,
  payload: OdPackagePayload, path: string, ready: () => boolean
): boolean {
  try {
    check(payload, path);
    if (payload.multiBody.dirty || payload.multiBody.pending || payload.multiBody.canUndo ||
        payload.multiBody.canRedo || payload.multiBody.key.generation !== 0) throw new Error(INVALID);
    if (!ready()) return false;
    activate(set, ctx, payload);
    return true;
  } finally {
    const key = payload.multiBody?.key;
    if (key && key.sessionId !== get().activeNativeTemplate?.multiBody?.key.sessionId) closeMultiBody(key);
  }
}

export function sessionFor(state: AppState): MultiBodySession {
  const native = state.activeNativeTemplate;
  const session = native?.multiBody;
  if (!session || !state.activeFilePath || !state.odManifest || state.pendingDiff ||
      state.odCorruptError || state.activeFileDeletedOnDisk || state.activeFileSyncUncertain ||
      state.pendingClearDotxOnSave || state.isDirty !== session.dirty ||
      !deepEqual(state.effectiveStyle, state.templateSnapshot)) {
    throw new Error(STALE_WRITING_ERROR);
  }
  const { multiBody, ...snapshot } = native;
  check({
    path: state.activeFilePath, manifest: state.odManifest, diskRevision: state.odDiskRevision,
    document: state.document, docXml: state.odDocXml, templateSnapshot: state.templateSnapshot,
    assets: state.odAssets, docOverrides: state.docOverrides, warnings: [],
    nativeTemplate: snapshot, multiBody,
  }, state.activeFilePath);
  return session;
}

export function stillActive(current: AppState, start: AppState): boolean {
  return isMultiBodyWriting(current) && current.editRevision === start.editRevision &&
    current.activeFilePath === start.activeFilePath && current.document === start.document &&
    current.activeNativeTemplate?.multiBody === start.activeNativeTemplate?.multiBody &&
    current.odDiskRevision === start.odDiskRevision && !current.pendingDiff;
}

function acceptReply(
  request: MultiBodyRequest, session: MultiBodySession, reply: OdPackagePayload | null
): asserts reply is Checked {
  const { action, key } = request;
  check(reply, action === "saveAs" ? request.target : key.path);
  const next = reply.multiBody;
  if (action === "saveAs") {
    if (next.key.sessionId === key.sessionId || next.key.docId === key.docId ||
        next.key.writingRevision === key.writingRevision || next.key.generation !== 0 ||
        pathsEqual(reply.path, key.path) || next.dirty) throw new Error(INVALID);
    return;
  }
  const advance = action === "save" || action === "restore";
  if (next.key.sessionId !== key.sessionId || next.key.docId !== key.docId ||
      next.key.path !== key.path || next.key.writingRevision !== key.writingRevision ||
      next.key.generation !== key.generation + Number(advance) ||
      !deepEqual(next.policy, session.policy) ||
      (action !== "save" && next.key.diskRevision !== key.diskRevision) ||
      next.dirty !== (action === "restore" || action === "checkpoint") ||
      (action === "checkpoint" ? !deepEqual(next.pending, session.pending) : next.pending !== undefined) ||
      next.recovery !== undefined) throw new Error(STALE_WRITING_ERROR);
}

export async function recoverMultiBody(
  set: StoreSet, get: StoreGet, ctx: WorkspaceRuntimeContext,
  action: "restore" | "discard" | "checkpoint"
): Promise<void> {
  const start = get();
  try {
    await enqueueRecoveryOp(async () => {
      if (!stillActive(get(), start)) return;
      const session = sessionFor(get());
      const { key, recovery } = session;
      if (action === "checkpoint" ? !session.dirty : !recovery) return;
      const request: MultiBodyRequest = action === "checkpoint"
        ? { action, key, changes: [] } : { action, key, revision: recovery!.revision };
      const reply = await multiBodySession(request);
      if (!stillActive(get(), start)) return closeLateReply(get, reply);
      acceptReply(request, session, reply);
      if (action === "restore") {
        activate(set, ctx, reply);
        scheduleAutoSaveIfNeeded(get);
        get().showToast("success", "已恢复多正文草稿。");
      } else if (action === "discard") {
        set({ activeNativeTemplate: { ...reply.nativeTemplate, multiBody: reply.multiBody } });
        get().showToast("info", "已丢弃恢复草稿。");
      }
    });
  } catch (error) {
    if (stillActive(get(), start)) get().showToast("error", `草稿操作失败，已保留当前文档。 ${String(error)}`);
  }
}

export async function saveMultiBody(
  set: StoreSet, get: StoreGet, ctx: WorkspaceRuntimeContext,
  intent: "manual" | "auto", saveAs: boolean
): Promise<boolean> {
  const start = get();
  try {
    if (!isTauriRuntime() || (saveAs && intent === "auto")) return false;
    const session = sessionFor(start);
    if (session.pending) throw new Error("请先完成待审阅的修改。");
    if (session.recovery) throw new Error("请先恢复或丢弃现有草稿。");
    if (session.recoveryIssue) throw new Error("恢复草稿校验失败，暂时无法保存或另存为。");
    const { key } = session;
    const target = saveAs ? await pickSaveOdPath(key.path.replace(/\.od$/i, " 副本.od")) : key.path;
    if (!target || !stillActive(get(), start)) return false;
    if (saveAs && pathsEqual(target, key.path)) throw new Error("请选择与原文件不同的新文件名。");
    const request: MultiBodyRequest = saveAs ? { action: "saveAs", key, target } : { action: "save", key };
    const result = await ctx.fileSaveCoordinator.enqueue({
      targetPath: key.path, docId: key.docId, revision: start.editRevision, intent,
      coalescable: false,
      execute: () => enqueueRecoveryOp(async () => {
        const current = get();
        if (!stillActive(current, start)) return false;
        if (intent === "auto" && !canExecuteQueuedAutoSave(
          { ...current, docId: current.document.id, isTauri: isTauriRuntime() },
          { targetPath: key.path, docId: key.docId, kind: "od" }
        )) return false;
        sessionFor(current);
        const reply = await multiBodySession(request);
        try {
          if (!stillActive(get(), start)) return false;
          acceptReply(request, session, reply);
          if (saveAs) {
            activate(set, ctx, reply);
          } else {
            set(state => ({
              activeNativeTemplate: { ...reply.nativeTemplate, multiBody: reply.multiBody },
              odManifest: reply.manifest, odDiskRevision: reply.diskRevision,
              document: reply.document, odDocXml: reply.docXml,
              odAssets: transitionOdAssets(state.odAssets, reply.assets),
              isDirty: false, lastSavedAt: new Date().toISOString(),
            }));
          }
          ctx.lastCommittedSave = {
            docId: reply.document.id, path: reply.path, revision: get().editRevision,
          };
          return true;
        } finally {
          await closeLateReply(get, reply);
        }
      }),
    });
    if (result && saveAs) void get().refreshFileTree();
    return result;
  } catch (error) {
    if (stillActive(get(), start)) get().showToast("error", `保存失败，已保留当前文档。 ${String(error)}`);
    return false;
  }
}
