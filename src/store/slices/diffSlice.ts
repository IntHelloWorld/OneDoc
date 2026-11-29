import { isEditableDocumentKind } from "../../lib/docUtils";
import {
  acceptAllDiffs as resolveAcceptAllDiffs,
  createPendingDiff,
  rejectAllDiffs as resolveRejectAllDiffs,
  resolveDiffEntry,
} from "../../lib/docDiff";
import {
  normalizeBlocksAgainstProfile,
  reconcileBlockIds,
} from "../../lib/odxml";
import type { DocDocument } from "../../types/document";
import type {
  AppState,
  StoreGet,
  StoreSet,
  WorkspaceRuntimeContext,
} from "../types";
import {
  collectLiveDocumentBlockLists,
  pruneUnreferencedOdAssets,
} from "../services/assetManager";
import { scheduleAutoSaveIfNeeded } from "../services/autoSaveController";
import { deriveDocumentRepresentations } from "../services/documentHelpers";

export type DiffSlice = Pick<
  AppState,
  | "pendingDiff"
  | "applyAgentProposal"
  | "acceptDiffEntry"
  | "rejectDiffEntry"
  | "acceptAllDiffs"
  | "rejectAllDiffs"
>;

export function createDiffSlice(
  set: StoreSet,
  get: StoreGet,
  ctx: WorkspaceRuntimeContext
): DiffSlice {
  return {
    pendingDiff: null,

  applyAgentProposal: (summary, proposedBlocks, newTitle) => {
    const state = get();
    const cur = state.document;
    const activeStyle = state.getActiveStyle();
    const nextTitle = newTitle?.trim() || cur.title;

    const norm = normalizeBlocksAgainstProfile(proposedBlocks, activeStyle, {
      migrateLegacyNum: true,
    });

    // If current document is virtually empty, apply directly and record undo
    if (cur.blocks.length === 0) {
      state.updateDocument(
        {
          ...cur,
          title: nextTitle,
          blocks: norm.blocks,
        },
        true
      );
      return;
    }

    const reconciled = reconcileBlockIds(cur.blocks, norm.blocks);
    const diff = createPendingDiff(summary, cur.blocks, reconciled);
    set({
      pendingDiff: diff,
      document: newTitle ? { ...cur, title: nextTitle } : cur,
      ...(newTitle
        ? {
            editRevision: state.editRevision + 1,
            isDirty: isEditableDocumentKind(state.activeFileKind)
              ? true
              : state.isDirty,
          }
        : {}),
      viewMode: state.viewMode === "source" ? "preview" : state.viewMode,
    });
  },

  acceptDiffEntry: (key) => {
    const state = get();
    const diff = state.pendingDiff;
    if (!diff) return;
    const { nextBase, remaining } = resolveDiffEntry(diff, key, true);
    const cur = state.document;
    const activeStyle = state.getActiveStyle();
    const norm = normalizeBlocksAgainstProfile(nextBase, activeStyle, {
      migrateLegacyNum: true,
    });
    const reconciled = reconcileBlockIds(cur.blocks, norm.blocks);
    const nextDoc: DocDocument = {
      ...cur,
      blocks: reconciled,
      updatedAt: new Date().toISOString(),
    };
    const historyPatch = ctx.historyManager.record(cur, { kind: "discrete" });
    const repr = deriveDocumentRepresentations({
      doc: nextDoc,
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
              document: nextDoc,
              pendingDiff: remaining,
              undoStack: historyPatch.undoStack,
              redoStack: historyPatch.redoStack,
            })
          )
        : state.odAssets;
    set({
      undoStack: historyPatch.undoStack,
      redoStack: historyPatch.redoStack,
      document: nextDoc,
      rawText: repr.rawText,
      odDocXml: repr.odDocXml,
      odAssets: nextAssets,
      odCorruptError: null,
      pendingDiff: remaining,
      docContentVersion: state.docContentVersion + 1,
      editRevision: state.editRevision + 1,
      isDirty: isEditableDocumentKind(state.activeFileKind)
        ? true
        : state.isDirty,
    });
    scheduleAutoSaveIfNeeded(get);
  },

  rejectDiffEntry: (key) => {
    const state = get();
    const diff = state.pendingDiff;
    if (!diff) return;
    const { nextBase, remaining } = resolveDiffEntry(diff, key, false);
    const cur = state.document;
    const activeStyle = state.getActiveStyle();
    const norm = normalizeBlocksAgainstProfile(nextBase, activeStyle, {
      migrateLegacyNum: true,
    });
    const nextDoc: DocDocument = {
      ...cur,
      blocks: norm.blocks,
      updatedAt: new Date().toISOString(),
    };
    const repr = deriveDocumentRepresentations({
      doc: nextDoc,
      kind: state.activeFileKind,
      fileName: state.activeFileName,
      activeStyle,
      prevRawText: state.rawText,
    });
    const changed =
      state.activeFileKind === "od" || state.activeFileKind === "welcome"
        ? repr.odDocXml !== state.odDocXml
        : repr.rawText !== state.rawText;
    const nextAssets =
      state.activeFileKind === "od"
        ? pruneUnreferencedOdAssets(
            state.odAssets,
            collectLiveDocumentBlockLists({
              document: nextDoc,
              pendingDiff: remaining,
              undoStack: state.undoStack,
              redoStack: state.redoStack,
            })
          )
        : state.odAssets;
    set({
      document: nextDoc,
      rawText: repr.rawText,
      odDocXml: repr.odDocXml,
      odAssets: nextAssets,
      pendingDiff: remaining,
      ...(changed
        ? {
            docContentVersion: state.docContentVersion + 1,
            editRevision: state.editRevision + 1,
          }
        : {}),
    });
  },

  acceptAllDiffs: () => {
    const state = get();
    const diff = state.pendingDiff;
    if (!diff) return;
    const cur = state.document;
    const activeStyle = state.getActiveStyle();
    const resolvedBlocks = resolveAcceptAllDiffs(diff);
    const norm = normalizeBlocksAgainstProfile(resolvedBlocks, activeStyle, {
      migrateLegacyNum: true,
    });
    const reconciled = reconcileBlockIds(cur.blocks, norm.blocks);
    const nextDoc: DocDocument = {
      ...cur,
      blocks: reconciled,
      updatedAt: new Date().toISOString(),
    };
    const historyPatch = ctx.historyManager.record(cur, { kind: "discrete" });
    const repr = deriveDocumentRepresentations({
      doc: nextDoc,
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
              document: nextDoc,
              pendingDiff: null,
              undoStack: historyPatch.undoStack,
              redoStack: historyPatch.redoStack,
            })
          )
        : state.odAssets;
    set({
      undoStack: historyPatch.undoStack,
      redoStack: historyPatch.redoStack,
      document: nextDoc,
      rawText: repr.rawText,
      odDocXml: repr.odDocXml,
      odAssets: nextAssets,
      odCorruptError: null,
      pendingDiff: null,
      docContentVersion: state.docContentVersion + 1,
      editRevision: state.editRevision + 1,
      isDirty: isEditableDocumentKind(state.activeFileKind)
        ? true
        : state.isDirty,
    });
    scheduleAutoSaveIfNeeded(get);
    state.showToast("success", "已应用全部 AI 修改建议");
  },

  rejectAllDiffs: () => {
    const state = get();
    const diff = state.pendingDiff;
    if (diff) {
      const keptBlocks = resolveRejectAllDiffs(diff);
      const cur = state.document;
      const activeStyle = state.getActiveStyle();
      const norm = normalizeBlocksAgainstProfile(keptBlocks, activeStyle, {
        migrateLegacyNum: true,
      });
      const nextDoc: DocDocument = {
        ...cur,
        blocks: norm.blocks,
        updatedAt: new Date().toISOString(),
      };
      const repr = deriveDocumentRepresentations({
        doc: nextDoc,
        kind: state.activeFileKind,
        fileName: state.activeFileName,
        activeStyle,
        prevRawText: state.rawText,
      });
      const changed =
        state.activeFileKind === "od" || state.activeFileKind === "welcome"
          ? repr.odDocXml !== state.odDocXml
          : repr.rawText !== state.rawText;
      const nextAssets =
        state.activeFileKind === "od"
          ? pruneUnreferencedOdAssets(
              state.odAssets,
              collectLiveDocumentBlockLists({
                document: nextDoc,
                pendingDiff: null,
                undoStack: state.undoStack,
                redoStack: state.redoStack,
              })
            )
          : state.odAssets;
      set({
        document: nextDoc,
        rawText: repr.rawText,
        odDocXml: repr.odDocXml,
        odAssets: nextAssets,
        pendingDiff: null,
        ...(changed
          ? {
              docContentVersion: state.docContentVersion + 1,
              editRevision: state.editRevision + 1,
            }
          : {}),
      });
    } else {
      set({ pendingDiff: null });
    }
    state.showToast("info", "已拒绝本次 AI 修改");
  },
  };
}
