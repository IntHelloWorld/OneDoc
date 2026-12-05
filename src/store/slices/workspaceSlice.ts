import {
  getBaseName,
  isWorkspaceTrackedPath,
  joinFsPath,
  pathsEqual,
} from "../../lib/pathUtils";
import {
  createSampleWorkspace,
  isTauriRuntime,
  listInstalledStyles,
  migrateLegacyStyles,
  pickWorkspaceFolder,
} from "../../lib/tauri";
import type {
  AppState,
  StoreGet,
  StoreSet,
  WorkspaceRuntimeContext,
} from "../types";
import { cancelAutoSaveTimer } from "../services/autoSaveController";
import { createFileCreationActions } from "../services/fileCreationService";
import { createFileOpenActions } from "../services/fileOpenService";
import { createFileSaveActions } from "../services/fileSaveService";
import { storeEvents } from "../services/storeEvents";
import {
  loadMigratedWorkspaces,
  markWorkspaceStylesMigrated,
} from "../services/styleHelpers";
import { loadInitialWorkspacePath } from "../services/workspaceHelpers";

export type WorkspaceSlice = Pick<
  AppState,
  | "workspacePath"
  | "fileTree"
  | "workspaceScanError"
  | "workspaceWatchDegraded"
  | "workspaceWatchNonce"
  | "activeFilePath"
  | "activeFileName"
  | "activeFileKind"
  | "activeFileDeletedOnDisk"
  | "activeFileSyncUncertain"
  | "openWorkspaceDialog"
  | "loadWorkspace"
  | "refreshFileTree"
  | "setWorkspaceWatchDegraded"
  | "retryWorkspaceWatch"
  | "createDemoWorkspace"
  | "requestOpenFileNode"
  | "confirmSwitchFile"
  | "openFileNode"
  | "createNewDocumentFile"
  | "writeManagedOdFile"
  | "importDocxAsActiveDocument"
  | "importPdfAsEditableOd"
  | "saveActiveFile"
>;

export function createWorkspaceSlice(
  set: StoreSet,
  get: StoreGet,
  ctx: WorkspaceRuntimeContext
): WorkspaceSlice {
  return {
    workspacePath: loadInitialWorkspacePath(),
    fileTree: [],
    workspaceScanError: null,
    workspaceWatchDegraded: null,
    workspaceWatchNonce: 0,
    activeFilePath: null,
    activeFileName: "示例文档 · 智能平台方案.od",
    activeFileKind: "welcome",
    activeFileDeletedOnDisk: false,
    activeFileSyncUncertain: false,

  openWorkspaceDialog: async () => {
    if (!isTauriRuntime()) {
      get().showToast("info", "请在 Tauri 桌面端打开本地文件夹");
      return;
    }
    const dir = await pickWorkspaceFolder(get().workspacePath);
    if (dir) {
      await get().loadWorkspace(dir);
    }
  },

  loadWorkspace: async (path) => {
    if (!isTauriRuntime()) return;
    const ok = await ctx.workspaceScanCoordinator.load(path);
    if (!ok || !pathsEqual(get().workspacePath, path)) return;

    // Silently migrate any legacy `.onedoc/styles/*.json` in this workspace to local `.ods` store once
    const migratedSet = loadMigratedWorkspaces();
    if (!migratedSet.has(path)) {
      try {
        const migrated = await migrateLegacyStyles([], path);
        markWorkspaceStylesMigrated(path);
        if (migrated.length > 0 && pathsEqual(get().workspacePath, path)) {
          const installed = await listInstalledStyles();
          set({ customStyles: installed, stylesLoaded: true });
          get().showToast(
            "info",
            `已将工作区中 ${migrated.length} 个旧版样式迁移至本机模板库 (.ods)`
          );
        }
      } catch (err) {
        console.error(
          "[useAppStore] Workspace legacy style migration failed:",
          err
        );
        if (pathsEqual(get().workspacePath, path)) {
          get().showToast(
            "error",
            `工作区旧版样式迁移失败（将在下次打开时重试）：${String(err)}`
          );
        }
      }
    }

    if (pathsEqual(get().workspacePath, path)) {
      storeEvents.emit("workspace:loaded", {
        workspacePath: path,
        onError: (err) => {
          console.error(
            "[useAppStore] Failed to refresh agent sessions after loading workspace:",
            err
          );
          if (pathsEqual(get().workspacePath, path)) {
            get().showToast(
              "info",
              `同步 AI 会话列表失败，请稍后重试：${String(err)}`
            );
          }
        },
      });
    }
  },

  refreshFileTree: async () => {
    const ws = get().workspacePath;
    if (!ws || !isTauriRuntime()) return;
    await ctx.workspaceScanCoordinator.refresh(ws);
  },

  setWorkspaceWatchDegraded: (degraded) => {
    if (degraded) {
      cancelAutoSaveTimer();
    }
    set((state) => {
      const affectsActiveFile =
        Boolean(degraded) &&
        state.activeFilePath !== null &&
        isWorkspaceTrackedPath(state.activeFilePath, degraded!.workspacePath);
      return {
        workspaceWatchDegraded: degraded,
        ...(affectsActiveFile ? { activeFileSyncUncertain: true } : {}),
      };
    });
  },

  retryWorkspaceWatch: () => {
    set((state) => ({
      workspaceWatchNonce: state.workspaceWatchNonce + 1,
    }));
  },

  createDemoWorkspace: async () => {
    if (!isTauriRuntime()) {
      get().showToast("info", "请在 Tauri 桌面端中生成本地示例工作区");
      return;
    }
    const dir = await pickWorkspaceFolder(get().workspacePath);
    if (!dir) return;
    try {
      const target =
        getBaseName(dir) === "OneDoc_Demo"
          ? dir
          : joinFsPath(dir, "OneDoc_Demo");
      await createSampleWorkspace(target);
      await get().loadWorkspace(target);
      const firstNode = get().fileTree.find((n) => n.kind === "od");
      if (firstNode) {
        await get().openFileNode(firstNode);
      }
      get().showToast("success", "已创建示例工作区并生成示例 .od 与 .docx 文档");
    } catch (e) {
      get().showToast("error", `创建示例工作区失败: ${String(e)}`);
    }
  },

  requestOpenFileNode: async (node) => {
    if (node.isDir || !isTauriRuntime()) return;
    if (pathsEqual(node.path, get().activeFilePath)) return;
    if (get().isDirty || Boolean(get().odCorruptError)) {
      cancelAutoSaveTimer();
      ctx.openSwitchSeq += 1;
      set({ pendingSwitchNode: node });
      return;
    }
    const src = get();
    await get().openFileNode(node, {
      requireCleanSource: true,
      expectedSource: {
        docId: src.document.id,
        path: src.activeFilePath,
        editRevision: src.editRevision,
      },
    });
  },

  confirmSwitchFile: async (action) => {
    const target = get().pendingSwitchNode;
    if (action === "cancel" || !target) {
      ctx.openSwitchSeq += 1;
      set({ pendingSwitchNode: null });
      return;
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
        if (pathsEqual(after.pendingSwitchNode?.path, target.path)) {
          set({ pendingSwitchNode: null });
        }
        return;
      }
      set({ pendingSwitchNode: null });
      await get().openFileNode(target, {
        requireCleanSource: true,
        expectedSource: {
          docId: after.document.id,
          path: after.activeFilePath,
          editRevision: after.editRevision,
        },
      });
      return;
    }

    const src = get();
    set({ pendingSwitchNode: null });
    await get().openFileNode(target, {
      requireCleanSource: false,
      expectedSource: {
        docId: src.document.id,
        path: src.activeFilePath,
        editRevision: src.editRevision,
      },
    });
  },


    ...createFileOpenActions(set, get, ctx),
    ...createFileCreationActions(set, get, ctx),

  importDocxAsActiveDocument: async (docxPath) => {
    await get().convertDocxToOd(docxPath, get().getActiveStyle());
  },

    ...createFileSaveActions(set, get, ctx),
  };
}
