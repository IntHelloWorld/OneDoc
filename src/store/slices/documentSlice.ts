import { artworkIssue } from "../../lib/artwork/document";
import { replaceAllInDocumentBlocks } from "../../lib/docSearch";
import {
  collectBaselineBlockIds,
  isEditableDocumentKind,
  isPlainTextJsonFile,
} from "../../lib/docUtils";
import {
  findReferencesToChangedNumbers,
  renumberDocumentHeadings,
} from "../../lib/numbering";
import { markdownToAst } from "../../lib/markdown";
import { pathsEqual } from "../../lib/pathUtils";
import {
  fieldIssue, FIXED_SOURCE_ERROR, isMultiBodyWriting, isProtectedWriting, protectedSource,
  STALE_WRITING_ERROR, writingChangeIssue, writingContextIssue, writingHistoryIssue, writingRevision,
} from "../../lib/writingPolicy";
import { readOdFile } from "../../lib/tauri";
import { closeMultiBody, recoverMultiBody } from "../services/multiBodySession";
import { editOrRestore } from "../services/multiBodyTransaction";
import { commitRepeatRow } from "../services/repeatRowEdits";
import { runMultiBodyCommand } from "../services/multiBodyCommands";
import { documentLayoutIssue, textFileLayoutIssue } from "../../lib/style/paragraphLayouts";
import { PictureLayoutError } from "../../lib/odxml/pictureLayout";
import {
  normalizeBlocksAgainstProfile,
  odXmlToBlocks,
  reconcileBlockIds,
  serializeBlocksWithLineMap,
} from "../../lib/odxml";
import {
  areDocumentFieldsEqual,
  normalizeDocumentFields,
} from "../../lib/templateFields";
import type { DocBlock, DocDocument } from "../../types/document";
import type {
  AppState,
  StoreGet,
  StoreSet,
  WorkspaceRuntimeContext,
} from "../types";
import {
  EMPTY_OD_ASSETS,
  collectLiveDocumentBlockLists,
  pruneUnreferencedOdAssets,
} from "../services/assetManager";
import {
  cancelAutoSaveTimer,
  scheduleAutoSaveIfNeeded,
} from "../services/autoSaveController";
import {
  deriveDocumentRepresentations,
  type InitialDocumentBundle,
} from "../services/documentHelpers";
import {
  cancelOdRecoveryTimer,
  clearOdRecoveryDraft,
  saveOdRecoveryDraftNow,
  scheduleOdRecoveryDraft,
} from "../services/odRecoveryStorage";

export type DocumentSlice = Pick<
  AppState,
  | "editRevision"
  | "document"
  | "rawText"
  | "isDirty"
  | "docContentVersion"
  | "odManifest"
  | "odDiskRevision"
  | "odDocXml"
  | "odAssets"
  | "odCorruptError"
  | "pendingOdRecoveryDraft"
  | "lastRenumberRefHits"
  | "undoStack"
  | "redoStack"
  | "selectedBlockIds"
  | "replaceAllInDocument"
  | "renumberCurrentDocument"
  | "toggleBlockSelection"
  | "setMultiBodySelection"
  | "clearSelection"
  | "insertBlockAfterSelected"
  | "editMultiBody"
  | "runMultiBodyCommand"
  | "updateDocument"
  | "editRepeatRow"
  | "updateDocumentField"
  | "updateDocumentFields"
  | "updateRawText"
  | "updateOdDocXml"
  | "flushOdRecoveryDraft"
  | "restoreOdRecoveryDraft"
  | "discardOdRecoveryDraft"
  | "undo"
  | "redo"
>;

export function createDocumentSlice(
  set: StoreSet,
  get: StoreGet,
  ctx: WorkspaceRuntimeContext,
  initial: InitialDocumentBundle
): DocumentSlice {
  function reject(issue: string | null | undefined): boolean {
    if (!issue) return false;
    get().showToast("error", issue);
    return true;
  }

  function restoreHistory(direction: "undo" | "redo") {
    const state = get();
    if (isMultiBodyWriting(state)) {
      const key = state.activeNativeTemplate?.multiBody?.key;
      if (!key) return state.showToast("error", STALE_WRITING_ERROR);
      return editOrRestore(set, get, { action: direction, key }).then(() => {});
    }
    const { undoStack, redoStack } = ctx.historyManager.snapshot();
    const stack = direction === "undo" ? undoStack : redoStack;
    const target = stack[stack.length - 1];
    if (!target) return;
    const reviewed = ctx.historyManager.isReviewedTransition(direction,state.document,target);
    if (reject(writingHistoryIssue(state, target, reviewed))) return;
    // History snapshots contain blocks, while layout definitions live in the current style.
    // Validate before changing either stack or releasing any retained assets.
    const activeStyle = state.getActiveStyle();
    const artworkError = artworkIssue(state.activeFileKind, target.blocks);
    if (artworkError) {
      state.showToast("error", artworkError);
      return;
    }
    const norm = normalizeBlocksAgainstProfile(target.blocks, activeStyle, {
      writingPolicy: protectedSource(state)?.policy,
      migrateLegacyNum: true,
    });
    const issue = documentLayoutIssue(
      norm.blocks, activeStyle, "请先恢复兼容的模板或版式"
    );
    if (issue) {
      const action = direction === "undo" ? "撤销" : "重做";
      state.showToast("error", `无法${action}：历史版本中的${issue}`);
      return;
    }
    const restored = norm.blocks === target.blocks ? target : { ...target, blocks: norm.blocks };
    if (reject(writingHistoryIssue(state, restored, reviewed))) return;
    const repr = deriveDocumentRepresentations({
      includeIds: isProtectedWriting(state),
      doc: restored,
      kind: state.activeFileKind,
      fileName: state.activeFileName,
      activeStyle,
      prevRawText: state.rawText,
    });
    const res = ctx.historyManager[direction](state.document);
    const nextAssets =
      state.activeFileKind === "od"
        ? pruneUnreferencedOdAssets(
            state.odAssets,
            collectLiveDocumentBlockLists({
              document: restored,
              pendingDiff: null,
              undoStack: res.undoStack,
              redoStack: res.redoStack,
            })
          )
        : state.odAssets;
    set({
      document: restored,
      rawText: repr.rawText,
      odDocXml: repr.odDocXml,
      odAssets: nextAssets,
      odCorruptError: null,
      undoStack: res.undoStack,
      redoStack: res.redoStack,
      pendingDiff: null,
      docContentVersion: state.docContentVersion + 1,
      editRevision: state.editRevision + 1,
      isDirty: isEditableDocumentKind(state.activeFileKind)
        ? true
        : state.isDirty,
    });
    scheduleAutoSaveIfNeeded(get);
  }

  return {
    editRevision: 0,
    document: initial.initialDoc,
    rawText: initial.initialRaw,
    isDirty: false,
    docContentVersion: 1,
    odManifest: null,
    odDiskRevision: undefined,
    odDocXml: initial.initialOdXml,
    odAssets: EMPTY_OD_ASSETS,
    odCorruptError: null,
    pendingOdRecoveryDraft: null,
    lastRenumberRefHits: [],
    undoStack: [],
    redoStack: [],
    selectedBlockIds: [],

  replaceAllInDocument: (find, replace, caseSensitive = false) => {
    if (isMultiBodyWriting(get())) {
      get().showToast("error", "请指定一个可写区域后再替换，不能跨越固定内容。");
      return 0;
    }
    if (!find) return 0;
    let result;
    try {
      result = replaceAllInDocumentBlocks(get().document, find, replace, caseSensitive);
    } catch (error) {
      if (!(error instanceof PictureLayoutError)) throw error;
      get().showToast("error", error.message);
      return 0;
    }
    const { doc, totalCount } = result;
    if (totalCount > 0) {
      if (!get().updateDocument(doc, true)) return 0;
      get().showToast("success", `已替换 ${totalCount} 处匹配内容`);
    } else {
      get().showToast("info", `未找到“${find}”`);
    }

    return totalCount;
  },

  renumberCurrentDocument: () => {
    const curDoc = get().document;
    const activeStyle = get().getActiveStyle();
    if (activeStyle.numbering.enabled) {
      set({ lastRenumberRefHits: [] });
      get().showToast(
        "info",
        "当前样式已启用自动编号，系统实时维护全部标题编号"
      );
      return 0;
    }
    const hasAnyPattern = Boolean(
      activeStyle.numbering.h1Pattern.trim() ||
        activeStyle.numbering.h2Pattern.trim() ||
        activeStyle.numbering.h3Pattern.trim() ||
        activeStyle.numbering.h4Pattern.trim()
    );
    if (!hasAnyPattern) {
      get().showToast(
        "info",
        "当前样式未配置编号模板，可在【样式工作室】开启自动编号或设置级别模式"
      );
      return 0;
    }
    const { blocks: renumbered, changes } = renumberDocumentHeadings(
      curDoc.blocks,
      activeStyle.numbering,
      { force: true }
    );
    if (changes.length === 0) {
      set({ lastRenumberRefHits: [] });
      get().showToast("info", "所有标题编号均已符合当前模板规范，无需重排");
      return 0;
    }

    const refHits = findReferencesToChangedNumbers(renumbered, changes);
    if (!get().updateDocument({ ...curDoc, blocks: renumbered }, true)) return 0;
    set({ lastRenumberRefHits: refHits });

    if (refHits.length > 0) {
      get().showToast(
        "info",
        `已重排 ${changes.length} 处标题编号，注意检测到 ${refHits.length} 处正文交叉引用可能已过期（如“${refHits[0].referenceText}”对应新编号 ${refHits[0].newPrefix.trim()}），请核对更新`
      );
    } else {
      get().showToast("success", `已按模板规范确定性重排 ${changes.length} 处标题编号`);
    }
    return changes.length;
  },

  toggleBlockSelection: (blockId, multi = false) => {
    const prev = get().selectedBlockIds;
    if (multi) {
      const exists = prev.includes(blockId);
      set({
        selectedBlockIds: exists
          ? prev.filter((id) => id !== blockId)
          : [...prev, blockId],
      });
    } else {
      set({
        selectedBlockIds:
          prev.length === 1 && prev[0] === blockId ? [] : [blockId],
      });
    }
  },

  // A DOM selection is a single ordered interval. Publish it atomically so
  // Agent reads cannot observe a partially selected range or skip a lock.
  setMultiBodySelection: (key, ids) => {
    const { activeNativeTemplate, document, selectedBlockIds } = get();
    const live = activeNativeTemplate?.multiBody?.key;
    if (!live || live.sessionId !== key.sessionId || live.generation !== key.generation) return;
    if (ids.length === selectedBlockIds.length && ids.every((id, i) => id === selectedBlockIds[i])) return;
    if (ids.length) {
      const start = document.blocks.findIndex(b => b.id === ids[0]);
      if (start < 0 || ids.some((id, i) => document.blocks[start + i]?.id !== id)) return;
    }
    set({ selectedBlockIds: [...ids] });
  },

  clearSelection: () => set({ selectedBlockIds: [] }),

  insertBlockAfterSelected: (block) => {
    if (isMultiBodyWriting(get())) {
      get().showToast("error", "请在可写区域中选择明确的插入位置。");
      return;
    }
    const cur = get().document;
    const selected = get().selectedBlockIds;
    let insertIdx = cur.blocks.length - (protectedSource(get())?.policy.suffixIds.length ?? 0);
    if (selected.length > 0) {
      const lastId = selected[selected.length - 1];
      const found = cur.blocks.findIndex((b) => b.id === lastId);
      if (found !== -1) {
        insertIdx = found + 1;
      }
    }
    const nextBlocks = [
      ...cur.blocks.slice(0, insertIdx),
      block,
      ...cur.blocks.slice(insertIdx),
    ];
    if (!get().updateDocument({ ...cur, blocks: nextBlocks }, true)) return;
    const insertedId = get().document.blocks[insertIdx]?.id ?? block.id;
    set({ selectedBlockIds: [insertedId] });
    get().requestScrollToBlock(insertedId);
  },

  editMultiBody: (key, operations, typing = false, onError) => editOrRestore(set, get, {
    action: "edit", key, operations, typing, selection: get().selectedBlockIds,
  }, onError),

  runMultiBodyCommand: (key, command) => runMultiBodyCommand(get, key, command),

  updateDocument: (nextDoc, pushUndo = true) => {
    const state = get();
    const issue = writingChangeIssue(state, nextDoc)
      ?? artworkIssue(state.activeFileKind, nextDoc.blocks)
      ?? textFileLayoutIssue(state.activeFileKind, nextDoc.blocks);
    if (reject(issue)) return false;
    const prev = state.document;
    const activeStyle = state.getActiveStyle();
    const norm = normalizeBlocksAgainstProfile(nextDoc.blocks, activeStyle, {
      writingPolicy: protectedSource(state)?.policy,
      migrateLegacyNum: true,
    });
    const reconciledBlocks =
      nextDoc.id === prev.id && !isProtectedWriting(state)
        ? reconcileBlockIds(prev.blocks, norm.blocks)
        : norm.blocks;
    const finalDoc: DocDocument = {
      ...nextDoc,
      blocks: reconciledBlocks,
      updatedAt: new Date().toISOString(),
    };

    if (reject(writingChangeIssue(state, finalDoc))) return false;
    const historyPatch = pushUndo
      ? ctx.historyManager.record(prev, { kind: "discrete" })
      : ctx.historyManager.snapshot();
    const { rawText: nextRaw, odDocXml: nextOdXml } =
      deriveDocumentRepresentations({
        doc: finalDoc,
        includeIds: isProtectedWriting(state),
        kind: state.activeFileKind,
        fileName: state.activeFileName,
        activeStyle,
        prevRawText: state.rawText,
      });
    const nextAssets =
      state.activeFileKind === "od"
        ? pruneUnreferencedOdAssets(
            state.odAssets,
            collectLiveDocumentBlockLists(
              {
                document: finalDoc,
                pendingDiff: state.pendingDiff,
                undoStack: historyPatch.undoStack,
                redoStack: historyPatch.redoStack,
              },
              finalDoc.blocks
            )
          )
        : state.odAssets;

    set({
      document: finalDoc,
      rawText: nextRaw,
      odDocXml: nextOdXml,
      odAssets: nextAssets,
      odCorruptError: null,
      undoStack: historyPatch.undoStack,
      redoStack: historyPatch.redoStack,
      docContentVersion: state.docContentVersion + 1,
      editRevision: state.editRevision + 1,
      isDirty: isEditableDocumentKind(state.activeFileKind)
        ? true
        : state.isDirty,
    });
    scheduleAutoSaveIfNeeded(get);
    return true;
  },

  editRepeatRow: (revision, change) => commitRepeatRow(set,get,ctx,revision,change),

  updateDocumentField: (key, value) => {
    const policy = protectedSource(get())?.policy;
    if (policy && reject(fieldIssue(policy, { [key]: typeof value === "string" ? value : "" }))) return;
    const trimmedKey = key.trim();
    if (!trimmedKey) return;
    const curDoc = get().document;
    const nextMap: Record<string, string> = {
      ...(normalizeDocumentFields(curDoc.fields) ?? {}),
    };
    const blank = typeof value !== "string";
    const restoring = value === "" && nextMap[trimmedKey] === "";
    if (value === "") {
      delete nextMap[trimmedKey];
    } else {
      nextMap[trimmedKey] = blank ? "" : value;
    }
    get().updateDocumentFields(nextMap, blank || restoring);
  },

  updateDocumentFields: (fields, pushUndo = false) => {
    const state = get();
    const curDoc = state.document;
    if (reject(writingChangeIssue(state, { ...curDoc, fields }))) return;
    const nextFields = normalizeDocumentFields(fields);
    if (areDocumentFieldsEqual(curDoc.fields, nextFields)) return;
    const activeStyle = state.getActiveStyle();
    const { fields: _omitFields, ...restDoc } = curDoc;
    const nextDoc: DocDocument = {
      ...restDoc,
      ...(nextFields ? { fields: nextFields } : {}),
      updatedAt: new Date().toISOString(),
    };
    const historyPatch = ctx.historyManager.record(curDoc, {
      kind: pushUndo ? "discrete" : "typing-fields",
    });
    const repr = deriveDocumentRepresentations({
      doc: nextDoc,
      includeIds: isProtectedWriting(state),
      kind: state.activeFileKind,
      fileName: state.activeFileName,
      activeStyle,
      prevRawText: state.rawText,
      overrideOdDocXml: state.odCorruptError ? state.odDocXml : undefined,
    });
    set({
      document: nextDoc,
      odDocXml: repr.odDocXml,
      undoStack: historyPatch.undoStack,
      redoStack: historyPatch.redoStack,
      docContentVersion: state.docContentVersion + 1,
      editRevision: state.editRevision + 1,
      isDirty: isEditableDocumentKind(state.activeFileKind)
        ? true
        : state.isDirty,
    });
    scheduleAutoSaveIfNeeded(get);
  },

  updateRawText: (text) => {
    const state = get();
    if (isProtectedWriting(state)) {
      reject(FIXED_SOURCE_ERROR);
      return;
    }
    const kind = state.activeFileKind;
    const curDoc = state.document;

    if (isPlainTextJsonFile(kind, state.activeFileName)) {
      set({
        rawText: text,
        editRevision: state.editRevision + 1,
        isDirty: isEditableDocumentKind(kind) ? true : state.isDirty,
      });
      scheduleAutoSaveIfNeeded(get);
      return;
    }

    const activeStyle = state.getActiveStyle();
    const historyPatch = ctx.historyManager.record(curDoc, {
      kind: "typing-raw",
    });

    if (kind === "txt") {
      const lines = text.replace(/\r\n/g, "\n").split("\n");
      const rawBlocks: DocBlock[] = lines
        .filter((l) => l.trim().length > 0)
        .map((l, idx) => ({
          type: "paragraph",
          id: `txt-${idx}`,
          runs: [{ text: l }],
          indent: false,
        }));
      const norm = normalizeBlocksAgainstProfile(rawBlocks, activeStyle, {
        migrateLegacyNum: true,
      });
      const blocks = reconcileBlockIds(curDoc.blocks, norm.blocks);
      const nextDoc: DocDocument = {
        ...curDoc,
        blocks,
        updatedAt: new Date().toISOString(),
      };
      const repr = deriveDocumentRepresentations({
        doc: nextDoc,
        kind,
        fileName: state.activeFileName,
        activeStyle,
        overrideRawText: text,
      });
      set({
        rawText: repr.rawText,
        document: nextDoc,
        odDocXml: repr.odDocXml,
        undoStack: historyPatch.undoStack,
        redoStack: historyPatch.redoStack,
        docContentVersion: state.docContentVersion + 1,
        editRevision: state.editRevision + 1,
        isDirty: isEditableDocumentKind(kind) ? true : state.isDirty,
      });
      scheduleAutoSaveIfNeeded(get);
      return;
    }

    const parsed = markdownToAst(
      text,
      curDoc.title,
      state.activeStyleId,
      curDoc.id
    );
    const norm = normalizeBlocksAgainstProfile(parsed.blocks, activeStyle, {
      migrateLegacyNum: true,
    });
    const blocks = reconcileBlockIds(curDoc.blocks, norm.blocks);
    const curFields = normalizeDocumentFields(curDoc.fields);
    const finalDoc: DocDocument = {
      ...parsed,
      blocks,
      ...(curFields ? { fields: curFields } : {}),
    };
    const repr = deriveDocumentRepresentations({
      doc: finalDoc,
      kind,
      fileName: state.activeFileName,
      activeStyle,
      overrideRawText: text,
    });
    set({
      rawText: repr.rawText,
      document: finalDoc,
      odDocXml: repr.odDocXml,
      undoStack: historyPatch.undoStack,
      redoStack: historyPatch.redoStack,
      docContentVersion: state.docContentVersion + 1,
      editRevision: state.editRevision + 1,
      isDirty: isEditableDocumentKind(kind) ? true : state.isDirty,
    });
    scheduleAutoSaveIfNeeded(get);
  },

  updateOdDocXml: (nextXml, opts) => {
    const state = get();
    if (reject(writingContextIssue(state))) return false;
    const curDoc = state.document;
    const activeStyle = state.getActiveStyle();
    const existingIds = collectBaselineBlockIds(curDoc, state.pendingDiff);

    const parsed = odXmlToBlocks(nextXml, {
      protectedSource: protectedSource(state),
      numbering: activeStyle.numbering,
      profile: activeStyle,
      existingIds,
    });

    if (parsed.error) {
      const errMsg =
        parsed.errorLine !== undefined && !parsed.error.includes(`第 ${parsed.errorLine} 行`)
          ? `第 ${parsed.errorLine} 行: ${parsed.error}`
          : parsed.error;
      if (isProtectedWriting(state)) {
        reject(errMsg.includes("[OD_PROTECTED]") ? errMsg : FIXED_SOURCE_ERROR + " " + errMsg);
        return false;
      }
      // Legacy unprotected documents retain invalid raw XML in recovery.
      set({
        odDocXml: nextXml,
        odCorruptError: errMsg,
        editRevision: state.editRevision + 1,
        isDirty: isEditableDocumentKind(state.activeFileKind)
          ? true
          : state.isDirty,
      });
      cancelAutoSaveTimer();
      scheduleOdRecoveryDraft(get);
      return false;
    }

    const issue = artworkIssue(state.activeFileKind, parsed.blocks)
      ?? textFileLayoutIssue(state.activeFileKind, parsed.blocks);
    if (issue) {
      state.showToast("error", issue);
      return false;
    }
    const norm = normalizeBlocksAgainstProfile(parsed.blocks, activeStyle, {
      writingPolicy: protectedSource(state)?.policy,
      migrateLegacyNum: true,
    });
    const reconciledBlocks = isProtectedWriting(state) ? norm.blocks : reconcileBlockIds(curDoc.blocks, norm.blocks);
    const nextFields = normalizeDocumentFields(parsed.fields);
    const canonicalXml = opts?.normalize
      ? serializeBlocksWithLineMap(reconciledBlocks, {
          includeIds: isProtectedWriting(state),
          profile: activeStyle,
          ...(nextFields ? { fields: nextFields } : {}),
        }).xml
      : nextXml;

    const titleBlock = reconciledBlocks.find((b) => b.type === "title");
    const nextTitle =
      titleBlock && titleBlock.type === "title" && titleBlock.text.trim()
        ? titleBlock.text
        : curDoc.title;
    const { fields: _omitFields, ...restCurDoc } = curDoc;
    const nextDoc: DocDocument = {
      ...restCurDoc,
      title: nextTitle,
      blocks: reconciledBlocks,
      ...(nextFields ? { fields: nextFields } : {}),
      updatedAt: new Date().toISOString(),
    };
    if (reject(writingChangeIssue(state, nextDoc))) return false;
    cancelOdRecoveryTimer();
    const historyPatch = ctx.historyManager.record(curDoc, {
      kind: opts?.normalize ? "discrete" : "typing-xml",
    });
    const repr = deriveDocumentRepresentations({
      doc: nextDoc,
      kind: state.activeFileKind,
      fileName: state.activeFileName,
      activeStyle,
      overrideOdDocXml: canonicalXml,
    });
    const nextAssets =
      state.activeFileKind === "od"
        ? pruneUnreferencedOdAssets(
            state.odAssets,
            collectLiveDocumentBlockLists({
              document: nextDoc,
              pendingDiff: null,
              undoStack: historyPatch.undoStack,
              redoStack: historyPatch.redoStack,
            })
          )
        : state.odAssets;

    set({
      document: nextDoc,
      rawText: repr.rawText,
      odDocXml: repr.odDocXml,
      odAssets: nextAssets,
      odCorruptError: null,
      undoStack: historyPatch.undoStack,
      redoStack: historyPatch.redoStack,
      pendingDiff: null,
      docContentVersion: state.docContentVersion + 1,
      editRevision: state.editRevision + 1,
      isDirty: isEditableDocumentKind(state.activeFileKind)
        ? true
        : state.isDirty,
    });
    scheduleAutoSaveIfNeeded(get);
    return true;
  },

  flushOdRecoveryDraft: () => {
    cancelOdRecoveryTimer();
    const state = get();
    if (isMultiBodyWriting(state)) {
      void recoverMultiBody(set, get, ctx, "checkpoint");
      return;
    }
    if (state.odCorruptError && state.odDocXml) {
      void saveOdRecoveryDraftNow(
        state.activeFilePath,
        state.document.id,
        state.odDocXml,
        state.odManifest?.updatedAt ?? state.document.updatedAt,
        state.editRevision,
        state.odDiskRevision
      );
    }
  },

  restoreOdRecoveryDraft: async () => {
    const state = get();
    if (isMultiBodyWriting(state)) return recoverMultiBody(set, get, ctx, "restore");
    const draft = state.pendingOdRecoveryDraft;
    if (!draft) return;
    if (draft.docId !== state.document.id || draft.diskRevision !== state.odDiskRevision ||
        (draft.path ? !pathsEqual(draft.path, state.activeFilePath) : state.activeFilePath !== null)) {
      state.showToast("error", "恢复草稿与当前文件版本不一致。已保留草稿和当前文档。");
      return;
    }
    if (isProtectedWriting(state)) {
      if (state.isDirty || state.pendingDiff || !state.activeFilePath || !draft.diskRevision) {
        reject(STALE_WRITING_ERROR);
        return;
      }
      try {
        const disk = await readOdFile(state.activeFilePath);
        if (disk.multiBody) {
          closeMultiBody(disk.multiBody.key);
          reject(STALE_WRITING_ERROR);
          return;
        }
        const latest = get();
        if (disk.document.id !== draft.docId || disk.diskRevision !== draft.diskRevision ||
            disk.nativeTemplate?.templateRevision !== state.activeNativeTemplate?.templateRevision ||
            latest.pendingOdRecoveryDraft !== draft || latest.pendingDiff ||
            writingRevision(latest) !== writingRevision(state)) {
          reject(STALE_WRITING_ERROR);
          return;
        }
      } catch (error) {
        reject(`[OD_PROTECTED] 无法核对恢复草稿的源文件，已保留当前内容。 ${String(error)}`);
        return;
      }
    }
    const ok = get().updateOdDocXml(draft.xml);
    if (!ok && isProtectedWriting(state)) return;
    set({ pendingOdRecoveryDraft: null, viewMode: "source" });
    get().showToast(
      ok ? "success" : "info",
      ok
        ? "已恢复上次的 doc.xml 源码草稿，可按 Ctrl+S 正式保存"
        : "已恢复上次的 doc.xml 源码草稿（仍有语法错误，请继续修复后保存）"
    );
  },

  discardOdRecoveryDraft: () => {
    cancelOdRecoveryTimer();
    const state = get();
    if (isMultiBodyWriting(state)) {
      void recoverMultiBody(set, get, ctx, "discard");
      return;
    }
    const draft = state.pendingOdRecoveryDraft;
    void clearOdRecoveryDraft(state.activeFilePath, state.document.id);
    if (draft) {
      void clearOdRecoveryDraft(draft.path ?? null, draft.docId);
    }
    set({ pendingOdRecoveryDraft: null });
    get().showToast("info", "已丢弃本地 doc.xml 恢复草稿");
  },

  undo: () => restoreHistory("undo"),
  redo: () => restoreHistory("redo"),
  };
}
