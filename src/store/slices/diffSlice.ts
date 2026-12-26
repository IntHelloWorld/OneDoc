import { artworkIssue } from "../../lib/artwork/document";
import { tableGridIssue, TableGridError } from "../../lib/tableGrid";
import { isEditableDocumentKind } from "../../lib/docUtils";
import { isMultiBodyWriting, isProtectedWriting, protectedSource, STALE_WRITING_ERROR, writingChangeIssue, writingRevision } from "../../lib/writingPolicy";
import { deepEqual } from "../../lib/style/pointer";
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
import { documentLayoutIssue, textFileLayoutIssue } from "../../lib/style/paragraphLayouts";
import { runTypographyIssue } from "../../lib/odxml/runTypography";
import { PictureLayoutError } from "../../lib/odxml/pictureLayout";
import {
  areDocumentFieldsEqual,
  normalizeDocumentFields,
} from "../../lib/templateFields";
import type { DocDocument, PendingDiff } from "../../types/document";
import type {
  AppState,
  MultiBodyProposal,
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
import { transactMultiBody } from "../services/multiBodyTransaction";
import { finishWritingBatch, genericLayoutIssue, prepareWritingBatch, reviewWritingBatch } from "../services/writingActions";

export type DiffSlice = Pick<
  AppState,
  | "pendingDiff"
  | "proposeWritingBatch"
  | "applyAgentProposal"
  | "decideMultiBodyReview"
  | "acceptDiffEntry"
  | "rejectDiffEntry"
  | "acceptAllDiffs"
  | "rejectAllDiffs"
>;

// The effective template may have changed since the Agent submitted the proposal.
function canAcceptChanges(state: AppState, blocks: DocDocument["blocks"]): boolean {
  const issue = textFileLayoutIssue(state.activeFileKind, blocks) ?? documentLayoutIssue(
    blocks, state.effectiveStyle, "请先恢复兼容的版式，或拒绝相关修改"
  );
  if (!issue) return true;
  state.showToast("error", `无法接受修改：${issue}`);
  return false;
}

function validArtworkChange(
  state: AppState,
  next: DocDocument["blocks"],
  remaining?: DocDocument["blocks"],
): boolean {
  const issue = artworkIssue(state.activeFileKind, next) ??
    (remaining && artworkIssue(state.activeFileKind, remaining));
  if (!issue) return true;
  state.showToast("error", issue);
  return false;
}

function reviewIssue(state: AppState, diff: PendingDiff): string | null {
  if (isMultiBodyWriting(state)) return STALE_WRITING_ERROR;
  if (diff.writingBatch) return reviewWritingBatch(state,diff);
  if (diff.writingRevision !== writingRevision(state)) return STALE_WRITING_ERROR;
  const layoutIssue = genericLayoutIssue(state,diff.proposedBlocks) ?? genericLayoutIssue(state,resolveAcceptAllDiffs(diff));
  if (layoutIssue) return layoutIssue;
  if (!diff.writingRevision) return null;
  const doc = state.document;
  if (!deepEqual(doc.blocks, diff.baseBlocks)) return STALE_WRITING_ERROR;
  const fields = diff.proposedFields ?? doc.fields;
  return writingChangeIssue(state, { ...doc, blocks: diff.proposedBlocks, fields }) ??
    writingChangeIssue(state, { ...doc, blocks: resolveAcceptAllDiffs(diff), fields });
}

function rejectReview(state: AppState, issue: string | null): boolean {
  if (!issue) return false;
  state.showToast("error", issue);
  return true;
}

function resolvesTitle(diff: PendingDiff, key: string): boolean {
  const title = diff.proposedBlocks.find(b => b.type === "title");
  return Boolean(diff.proposedTitle && title && diff.entries.some(e => e.key === key && e.newBlock?.id === title.id));
}

export function createDiffSlice(
  set: StoreSet,
  get: StoreGet,
  ctx: WorkspaceRuntimeContext
): DiffSlice {
  function applyAgentProposal(summary: string, proposal: MultiBodyProposal): Promise<string | null>;
  function applyAgentProposal(
    summary: string, blocks: DocDocument["blocks"], title?: string, fields?: Record<string, string>
  ): string | null;
  function applyAgentProposal(
    summary: string, proposedBlocks: DocDocument["blocks"] | MultiBodyProposal,
    newTitle?: string, proposedFields?: Record<string, string>
  ) {
    const state = get();
    if (state.pendingDiff?.writingBatch) return STALE_WRITING_ERROR;
    if (!Array.isArray(proposedBlocks)) {
      // A session proposal carries its original pins, even for an append. Never
      // substitute the most recent key or turn legacy positional arguments into scope.
      if (!isMultiBodyWriting(state) || newTitle !== undefined || proposedFields !== undefined) {
        return Promise.resolve(STALE_WRITING_ERROR);
      }
      const { key, parentToken, operations } = proposedBlocks;
      return transactMultiBody(set, get, {
        action: "propose", key, operations, summary,
        ...(parentToken === undefined ? {} : { parentToken }),
      }).then(() => null, (error: unknown) => error instanceof Error ? error.message : String(error));
    }
    if (isMultiBodyWriting(state)) return "[OD_PROTECTED] 多正文修改需要原始版本、目标区域和操作清单。";
    const cur = state.document;
    const activeStyle = state.getActiveStyle();
    const nextTitle = newTitle?.trim() || cur.title;
    const revision = writingRevision(state);
    const invalid = (state.pendingDiff && reviewIssue(state, state.pendingDiff)) ?? genericLayoutIssue(state,proposedBlocks) ??
      writingChangeIssue(state, {
        ...cur, blocks: proposedBlocks,
        fields: proposedFields ?? state.pendingDiff?.proposedFields ?? cur.fields,
      });
    if (invalid) return invalid;

    const artworkError = artworkIssue(state.activeFileKind, proposedBlocks);
    if (artworkError) return artworkError;
    let norm;
    try {
      norm = normalizeBlocksAgainstProfile(proposedBlocks, activeStyle, {
        migrateLegacyNum: true, writingPolicy: protectedSource(state)?.policy,
      });
    } catch (error) {
      if (!(error instanceof TableGridError || error instanceof PictureLayoutError)) throw error;
      return error.message;
    }
    const issue = textFileLayoutIssue(state.activeFileKind, norm.blocks) ?? documentLayoutIssue(
      norm.blocks, activeStyle, "请使用当前样式中匹配的版式 ID，或移除版式引用以继承格式"
    ) ?? tableGridIssue(state.activeFileKind, norm.blocks) ?? runTypographyIssue(state.activeFileKind, norm.blocks);
    if (issue) return issue;
    const curFields = normalizeDocumentFields(cur.fields);
    const normalizedProposedFields =
      proposedFields !== undefined
        ? normalizeDocumentFields(proposedFields)
        : undefined;
    const hasExplicitFieldChange =
      proposedFields !== undefined &&
      !areDocumentFieldsEqual(curFields, normalizedProposedFields);
    const { fields: _omitCurFields, ...curWithoutFields } = cur;
    const preservedPendingFields = state.pendingDiff?.proposedFields;
    const directTargetFields =
      proposedFields !== undefined
        ? normalizedProposedFields
        : preservedPendingFields !== undefined
        ? normalizeDocumentFields(preservedPendingFields)
        : curFields;

    // If current document is virtually empty, apply directly and record undo
    if (cur.blocks.length === 0) {
      state.updateDocument(
        {
          ...curWithoutFields,
          title: nextTitle,
          blocks: norm.blocks,
          ...(directTargetFields ? { fields: directTargetFields } : {}),
        },
        true
      );
      return null;
    }

    const reconciled = revision ? norm.blocks : reconcileBlockIds(cur.blocks, norm.blocks);
    const baseDiff = createPendingDiff(summary, cur.blocks, reconciled, revision);
    if (revision && (newTitle || state.pendingDiff?.proposedTitle)) {
      baseDiff.proposedTitle = newTitle ? nextTitle : state.pendingDiff?.proposedTitle;
    }
    const effectiveProposedFields = hasExplicitFieldChange
      ? normalizedProposedFields ?? {}
      : proposedFields === undefined
      ? preservedPendingFields
      : undefined;
    const diff =
      effectiveProposedFields !== undefined
        ? { ...baseDiff, proposedFields: effectiveProposedFields }
        : baseDiff;
    const issueBeforePublish = reviewIssue(state, diff);
    if (issueBeforePublish) return issueBeforePublish;
    set({
      pendingDiff: diff,
      document: newTitle && !revision ? { ...cur, title: nextTitle } : cur,
      ...(newTitle && !revision
        ? {
            editRevision: state.editRevision + 1,
            isDirty: isEditableDocumentKind(state.activeFileKind)
              ? true
              : state.isDirty,
          }
        : {}),
      viewMode: state.viewMode === "source" ? "preview" : state.viewMode,
    });
    return null;
  }

  return {
    pendingDiff: null,
    proposeWritingBatch: request => {
      const prepared = prepareWritingBatch(get(), request);
      if (typeof prepared === "string") return prepared;
      set({ pendingDiff:prepared, viewMode:"preview" });
      return null;
    },
    applyAgentProposal,
    decideMultiBodyReview: (key, token, unitIds, accept) =>
      transactMultiBody(set, get, { action: "decide", key, token, unitIds, accept }),

  acceptDiffEntry: (key) => {
    const state = get();
    const diff = state.pendingDiff;
    if (diff?.writingBatch) return state.showToast("info","请在顶部整批接受或拒绝此建议。");
    if (!diff || rejectReview(state, reviewIssue(state, diff))) return;
    if (diff.writingRevision && !diff.entries.some(e => e.key === key && e.kind !== "unchanged")) {
      rejectReview(state, STALE_WRITING_ERROR);
      return;
    }
    const { nextBase, remaining } = resolveDiffEntry(diff, key, true);
    if (!validArtworkChange(state, nextBase, remaining?.proposedBlocks)) return;
    const nextRemaining =
      remaining && diff.proposedFields !== undefined
        ? { ...remaining, proposedFields: diff.proposedFields }
        : remaining;
    const cur = state.document;
    const activeStyle = state.getActiveStyle();
    const norm = normalizeBlocksAgainstProfile(nextBase, activeStyle, {
      writingPolicy: protectedSource(state)?.policy,
      migrateLegacyNum: true,
    });
    if (!canAcceptChanges(state, norm.blocks)) return;
    const reconciled = diff.writingRevision ? norm.blocks : reconcileBlockIds(cur.blocks, norm.blocks);
    const applyProposedFields =
      !nextRemaining && diff.proposedFields !== undefined;
    const resolvedFields = applyProposedFields
      ? normalizeDocumentFields(diff.proposedFields)
      : normalizeDocumentFields(cur.fields);
    const { fields: _omitCurFields, ...curWithoutFields } = cur;
    const applyTitle = !nextRemaining || resolvesTitle(diff, key) ? diff.proposedTitle : undefined;
    const nextDoc: DocDocument = {
      ...curWithoutFields,
      ...(applyTitle ? { title: applyTitle } : {}),
      blocks: reconciled,
      ...(resolvedFields ? { fields: resolvedFields } : {}),
      updatedAt: new Date().toISOString(),
    };
    if (rejectReview(state, writingChangeIssue(state, nextDoc))) return;
    if (nextRemaining && diff.writingRevision) {
      if (applyTitle) delete nextRemaining.proposedTitle;
      const nextState = { ...state, document: nextDoc, editRevision: state.editRevision + 1 };
      nextRemaining.writingRevision = writingRevision(nextState);
      nextRemaining.baseBlocks = nextDoc.blocks;
      if (rejectReview(state, reviewIssue(nextState, nextRemaining))) return;
    }
    const historyPatch = ctx.historyManager.record(cur, { kind: "discrete" });
    const repr = deriveDocumentRepresentations({
      includeIds: isProtectedWriting(state),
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
              pendingDiff: nextRemaining,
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
      pendingDiff: nextRemaining,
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
    if (diff?.writingBatch) return state.showToast("info","请在顶部整批接受或拒绝此建议。");
    if (!diff || rejectReview(state, reviewIssue(state, diff))) return;
    const { nextBase, remaining } = resolveDiffEntry(diff, key, false);
    if (diff.writingRevision) {
      if (remaining && resolvesTitle(diff, key)) delete remaining.proposedTitle;
      if (remaining && rejectReview(state, reviewIssue(state, remaining))) return;
      set({ pendingDiff: remaining });
      return;
    }
    if (!validArtworkChange(state, nextBase, remaining?.proposedBlocks)) return;
    const nextRemaining =
      remaining && diff.proposedFields !== undefined
        ? { ...remaining, proposedFields: diff.proposedFields }
        : remaining;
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
              pendingDiff: nextRemaining,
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
      pendingDiff: nextRemaining,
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
    if (!diff || rejectReview(state, reviewIssue(state, diff))) return;
    const cur = state.document;
    const activeStyle = state.getActiveStyle();
    const resolvedBlocks = resolveAcceptAllDiffs(diff);
    if (!validArtworkChange(state, resolvedBlocks)) return;
    const norm = diff.writingBatch ? { blocks:resolvedBlocks } : normalizeBlocksAgainstProfile(resolvedBlocks, activeStyle, {
      writingPolicy: protectedSource(state)?.policy,
      migrateLegacyNum: true,
    });
    if (!canAcceptChanges(state, norm.blocks)) return;
    const reconciled = diff.writingRevision || diff.writingBatch ? norm.blocks : reconcileBlockIds(cur.blocks, norm.blocks);
    const resolvedFields =
      diff.proposedFields !== undefined
        ? normalizeDocumentFields(diff.proposedFields)
        : normalizeDocumentFields(cur.fields);
    const { fields: _omitCurFields, ...curWithoutFields } = cur;
    const nextDoc: DocDocument = {
      ...curWithoutFields,
      ...(diff.proposedTitle ? { title: diff.proposedTitle } : {}),
      blocks: reconciled,
      ...(resolvedFields ? { fields: resolvedFields } : {}),
      updatedAt: new Date().toISOString(),
    };
    // The checked replay above already validated the exact structured
    // result. A general-purpose proposal never gets that authority.
    if (!diff.writingBatch && rejectReview(state, writingChangeIssue(state, nextDoc))) return;
    const repr = deriveDocumentRepresentations({
      includeIds: isProtectedWriting(state),
      doc: nextDoc,
      kind: state.activeFileKind,
      fileName: state.activeFileName,
      activeStyle,
      prevRawText: state.rawText,
    });
    const historyPatch = ctx.historyManager.record(cur, {
      kind:"discrete", ...(diff.writingBatch && {reviewedBatch:nextDoc}),
    });
    if (diff.writingBatch) finishWritingBatch(state,diff);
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
    if (isMultiBodyWriting(state)) return;
    const diff = state.pendingDiff;
    if (diff?.writingBatch) finishWritingBatch(state,diff);
    if (diff && !diff.writingBatch && !diff.writingRevision && !isProtectedWriting(state)) {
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
