import { isTauriRuntime, pickWorkspaceFolder } from "../../lib/tauri";
import { pathsEqual } from "../../lib/pathUtils";
import type { DotxTemplateEntry } from "../../types/style";
import type {
  AppState,
  StoreGet,
  StoreSet,
  WorkspaceRuntimeContext,
} from "../types";
import { cancelAutoSaveTimer } from "./autoSaveController";

export type StudioDocCreateActions = Pick<
  AppState,
  "createOdFromSavedTemplate" | "confirmCreateFromTemplate"
>;

export function createStudioDocCreateActions(
  set: StoreSet,
  get: StoreGet,
  ctx: WorkspaceRuntimeContext
): StudioDocCreateActions {
  const createAndActivateFromTemplate = async (params: {
    docBaseName: string;
    entry: DotxTemplateEntry;
    openAgentPanel: boolean;
    requireCleanSource: boolean;
  }): Promise<boolean> => {
    const { docBaseName, entry, openAgentPanel, requireCleanSource } = params;

    if (isTauriRuntime() && !get().workspacePath) {
      const picked = await pickWorkspaceFolder(null);
      if (!picked) {
        get().showToast("info", "已取消选择工作区，模板已保留在模板库中");
        return false;
      }
      await get().loadWorkspace(picked);
      if (!get().workspacePath) {
        return false;
      }
    }

    const created = await get().createNewDocumentFile(docBaseName, "od", {
      templateId: entry.id,
      nativeEntry: entry,
      autoIncrementOnExists: true,
      requireCleanSource,
    });
    if (!created) {
      return false;
    }

    get().closeTemplateStudio();
    if (openAgentPanel) {
      get().setAgentPanelOpen(true);
    }
    return true;
  };

  return {
    createOdFromSavedTemplate: async (entry, opts) => {
      const openAgentPanel = opts?.openAgentPanel ?? true;
      const docBaseName = entry.name.trim() || "新建文档";
      const st = get();
      const hasDirtyOrCorrupt =
        st.isDirty ||
        Boolean(st.odCorruptError) ||
        ctx.fileSaveCoordinator.hasPendingOrRunning(st.activeFilePath);

      if (hasDirtyOrCorrupt) {
        cancelAutoSaveTimer();
        ctx.openSwitchSeq += 1;
        set({
          pendingSwitchNode: null,
          pendingCreateFromTemplate: {
            docBaseName,
            entry,
            openAgentPanel,
          },
        });
        return false;
      }

      return createAndActivateFromTemplate({
        docBaseName,
        entry,
        openAgentPanel,
        requireCleanSource: true,
      });
    },

    confirmCreateFromTemplate: async (action) => {
      const pending = get().pendingCreateFromTemplate;
      if (action === "cancel" || !pending) {
        ctx.openSwitchSeq += 1;
        set({ pendingCreateFromTemplate: null });
        return false;
      }

      if (action === "save") {
        const switchSeq = ++ctx.openSwitchSeq;
        const before = get();
        const expectedDocId = before.document.id;
        const expectedRevision = before.editRevision;
        const needsInteractive =
          !before.activeFilePath ||
          (before.activeFileKind === "od" && Boolean(before.odCorruptError));

        const saved = await get().saveActiveFile({
          silent: !needsInteractive,
          intent: "manual",
        });
        const after = get();
        const hasPendingSave = ctx.fileSaveCoordinator.hasPendingOrRunning(
          after.activeFilePath
        );
        const committedLatest =
          after.activeFilePath !== null &&
          ctx.lastCommittedSave !== null &&
          ctx.lastCommittedSave.docId === expectedDocId &&
          pathsEqual(ctx.lastCommittedSave.path, after.activeFilePath) &&
          ctx.lastCommittedSave.revision === after.editRevision &&
          ctx.lastCommittedSave.revision >= expectedRevision;

        if (
          switchSeq !== ctx.openSwitchSeq ||
          !saved ||
          after.isDirty ||
          Boolean(after.odCorruptError) ||
          after.document.id !== expectedDocId ||
          hasPendingSave ||
          !committedLatest
        ) {
          if (
            after.pendingCreateFromTemplate?.entry.id === pending.entry.id &&
            after.pendingCreateFromTemplate?.docBaseName === pending.docBaseName
          ) {
            set({ pendingCreateFromTemplate: null });
          }
          return false;
        }

        set({ pendingCreateFromTemplate: null });
        return createAndActivateFromTemplate({
          docBaseName: pending.docBaseName,
          entry: pending.entry,
          openAgentPanel: pending.openAgentPanel,
          requireCleanSource: true,
        });
      }

      set({ pendingCreateFromTemplate: null });
      return createAndActivateFromTemplate({
        docBaseName: pending.docBaseName,
        entry: pending.entry,
        openAgentPanel: pending.openAgentPanel,
        requireCleanSource: false,
      });
    },
  };
}
