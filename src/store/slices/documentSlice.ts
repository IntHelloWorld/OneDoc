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
  replaceTextCount,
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
  | "clearSelection"
  | "insertBlockAfterSelected"
  | "updateDocument"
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
  return {
    editRevision: 0,
    document: initial.initialDoc,
    rawText: initial.initialRaw,
    isDirty: false,
    docContentVersion: 1,
    odManifest: null,
    odDocXml: initial.initialOdXml,
    odAssets: EMPTY_OD_ASSETS,
    odCorruptError: null,
    pendingOdRecoveryDraft: null,
    lastRenumberRefHits: [],
    undoStack: [],
    redoStack: [],
    selectedBlockIds: [],

  replaceAllInDocument: (find, replace, caseSensitive = false) => {
    if (!find) return 0;
    const doc = get().document;
    let totalCount = 0;

    const rep = (text: string): string => {
      const res = replaceTextCount(text, find, replace, caseSensitive);
      totalCount += res.count;
      return res.next;
    };

    const nextBlocks: DocBlock[] = doc.blocks.map((b) => {
      switch (b.type) {
        case "title":
        case "subtitle":
        case "heading":
          return { ...b, text: rep(b.text) };
        case "paragraph":
          return {
            ...b,
            runs: b.runs.map((r) => ({ ...r, text: rep(r.text) })),
          };
        case "list":
          return {
            ...b,
            items: b.items.map((item) =>
              item.map((r) => ({ ...r, text: rep(r.text) }))
            ),
          };
        case "quote":
          return {
            ...b,
            ...(b.title !== undefined ? { title: rep(b.title) } : {}),
            text: rep(b.text),
          };
        case "code_block":
          return { ...b, code: rep(b.code) };
        case "table":
          return {
            ...b,
            ...(b.caption !== undefined ? { caption: rep(b.caption) } : {}),
            headers: b.headers.map(rep),
            rows: b.rows.map((row) => row.map(rep)),
            ...(b.headerRuns
              ? {
                  headerRuns: b.headerRuns.map((cell) =>
                    cell.map((r) => ({ ...r, text: rep(r.text) }))
                  ),
                }
              : {}),
            ...(b.rowRuns
              ? {
                  rowRuns: b.rowRuns.map((row) =>
                    row.map((cell) =>
                      cell.map((r) => ({ ...r, text: rep(r.text) }))
                    )
                  ),
                }
              : {}),
          };
        case "image":
          return {
            ...b,
            ...(b.alt !== undefined ? { alt: rep(b.alt) } : {}),
            ...(b.caption !== undefined ? { caption: rep(b.caption) } : {}),
          };
        case "toc":
          return {
            ...b,
            ...(b.title !== undefined ? { title: rep(b.title) } : {}),
          };
        case "section_break":
          return {
            ...b,
            ...(b.headerText !== undefined ? { headerText: rep(b.headerText) } : {}),
            ...(b.footerText !== undefined ? { footerText: rep(b.footerText) } : {}),
            ...(b.label !== undefined ? { label: rep(b.label) } : {}),
          };
        default:
          return b;
      }
    });

    if (totalCount > 0) {
      const nextTitleBlock = nextBlocks.find((b) => b.type === "title");
      const nextTitle =
        nextTitleBlock && nextTitleBlock.type === "title"
          ? nextTitleBlock.text
          : doc.title;
      get().updateDocument({ ...doc, title: nextTitle, blocks: nextBlocks }, true);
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
    get().updateDocument({ ...curDoc, blocks: renumbered }, true);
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

  clearSelection: () => set({ selectedBlockIds: [] }),

  insertBlockAfterSelected: (block) => {
    const cur = get().document;
    const selected = get().selectedBlockIds;
    let insertIdx = cur.blocks.length;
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
    get().updateDocument({ ...cur, blocks: nextBlocks }, true);
    const insertedId = get().document.blocks[insertIdx]?.id ?? block.id;
    set({ selectedBlockIds: [insertedId] });
    get().requestScrollToBlock(insertedId);
  },

  updateDocument: (nextDoc, pushUndo = true) => {
    const state = get();
    const prev = state.document;
    const activeStyle = state.getActiveStyle();
    const norm = normalizeBlocksAgainstProfile(nextDoc.blocks, activeStyle, {
      migrateLegacyNum: true,
    });
    const reconciledBlocks =
      nextDoc.id === prev.id
        ? reconcileBlockIds(prev.blocks, norm.blocks)
        : norm.blocks;
    const finalDoc: DocDocument = {
      ...nextDoc,
      blocks: reconciledBlocks,
      updatedAt: new Date().toISOString(),
    };

    const historyPatch = pushUndo
      ? ctx.historyManager.record(prev, { kind: "discrete" })
      : ctx.historyManager.snapshot();
    const { rawText: nextRaw, odDocXml: nextOdXml } =
      deriveDocumentRepresentations({
        doc: finalDoc,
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
  },

  updateDocumentField: (key, value) => {
    const trimmedKey = key.trim();
    if (!trimmedKey) return;
    const curDoc = get().document;
    const nextMap: Record<string, string> = {
      ...(normalizeDocumentFields(curDoc.fields) ?? {}),
    };
    if (value === "") {
      delete nextMap[trimmedKey];
    } else {
      nextMap[trimmedKey] = value;
    }
    get().updateDocumentFields(nextMap, false);
  },

  updateDocumentFields: (fields, pushUndo = false) => {
    const state = get();
    const curDoc = state.document;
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
    const curDoc = state.document;
    const activeStyle = state.getActiveStyle();
    const existingIds = collectBaselineBlockIds(curDoc, state.pendingDiff);

    const parsed = odXmlToBlocks(nextXml, {
      numbering: activeStyle.numbering,
      profile: activeStyle,
      existingIds,
    });

    if (parsed.error) {
      const errMsg =
        parsed.errorLine !== undefined && !parsed.error.includes(`第 ${parsed.errorLine} 行`)
          ? `第 ${parsed.errorLine} 行: ${parsed.error}`
          : parsed.error;
      // Preserve user's raw XML text, mark dirty, and debounce-persist recovery draft so edits are NEVER lost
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

    cancelOdRecoveryTimer();
    const norm = normalizeBlocksAgainstProfile(parsed.blocks, activeStyle, {
      migrateLegacyNum: true,
    });
    const reconciledBlocks = reconcileBlockIds(curDoc.blocks, norm.blocks);
    const nextFields = normalizeDocumentFields(parsed.fields);
    const canonicalXml = opts?.normalize
      ? serializeBlocksWithLineMap(reconciledBlocks, {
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
    if (state.odCorruptError && state.odDocXml) {
      void saveOdRecoveryDraftNow(
        state.activeFilePath,
        state.document.id,
        state.odDocXml,
        state.odManifest?.updatedAt ?? state.document.updatedAt,
        state.editRevision
      );
    }
  },

  restoreOdRecoveryDraft: () => {
    const draft = get().pendingOdRecoveryDraft;
    if (!draft) return;
    set({ pendingOdRecoveryDraft: null, viewMode: "source" });
    const ok = get().updateOdDocXml(draft.xml);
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
    const draft = state.pendingOdRecoveryDraft;
    void clearOdRecoveryDraft(state.activeFilePath, state.document.id);
    if (draft) {
      void clearOdRecoveryDraft(draft.path ?? null, draft.docId);
    }
    set({ pendingOdRecoveryDraft: null });
    get().showToast("info", "已丢弃本地 doc.xml 恢复草稿");
  },

  undo: () => {
    const state = get();
    const cur = state.document;
    const res = ctx.historyManager.undo(cur);
    if (!res.target) return;
    const prev = res.target;
    const activeStyle = state.getActiveStyle();
    const norm = normalizeBlocksAgainstProfile(prev.blocks, activeStyle, {
      migrateLegacyNum: true,
    });
    const finalPrev: DocDocument =
      norm.blocks === prev.blocks ? prev : { ...prev, blocks: norm.blocks };
    const repr = deriveDocumentRepresentations({
      doc: finalPrev,
      kind: state.activeFileKind,
      fileName: state.activeFileName,
      activeStyle,
      prevRawText: state.rawText,
    });
    const nextAssets =
      state.activeFileKind === "od"
        ? pruneUnreferencedOdAssets(
            state.odAssets,
            collectLiveDocumentBlockLists({
              document: finalPrev,
              pendingDiff: null,
              undoStack: res.undoStack,
              redoStack: res.redoStack,
            })
          )
        : state.odAssets;
    set({
      document: finalPrev,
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
  },

  redo: () => {
    const state = get();
    const cur = state.document;
    const res = ctx.historyManager.redo(cur);
    if (!res.target) return;
    const next = res.target;
    const activeStyle = state.getActiveStyle();
    const norm = normalizeBlocksAgainstProfile(next.blocks, activeStyle, {
      migrateLegacyNum: true,
    });
    const finalNext: DocDocument =
      norm.blocks === next.blocks ? next : { ...next, blocks: norm.blocks };
    const repr = deriveDocumentRepresentations({
      doc: finalNext,
      kind: state.activeFileKind,
      fileName: state.activeFileName,
      activeStyle,
      prevRawText: state.rawText,
    });
    const nextAssets =
      state.activeFileKind === "od"
        ? pruneUnreferencedOdAssets(
            state.odAssets,
            collectLiveDocumentBlockLists({
              document: finalNext,
              pendingDiff: null,
              undoStack: res.undoStack,
              redoStack: res.redoStack,
            })
          )
        : state.odAssets;
    set({
      document: finalNext,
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
  },
  };
}
