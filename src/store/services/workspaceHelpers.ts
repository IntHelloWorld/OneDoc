import {
  DEFAULT_PROVIDER_CONFIG as BASE_DEFAULT_PROVIDER_CONFIG,
  parseStoredProviderConfig,
} from "../../lib/providerCatalog";
import {
  STORAGE_PROVIDER_KEY,
  scrubLegacyCustomDraftApiKey,
} from "../../lib/providerUtils";
import { pathsEqual } from "../../lib/pathUtils";
import { scanWorkspace } from "../../lib/tauri";
import {
  FileSaveCoordinator,
  WorkspaceScanCoordinator,
  classifyWorkspaceScanError,
  computeWorkspaceScanFailure,
  computeWorkspaceScanSuccess,
  type WorkspaceScanError,
} from "../../lib/workspace";
import type { ProviderConfig } from "../../types/agent";
import type {
  AppState,
  CommittedSaveMarker,
  StoreGet,
  StoreSet,
  WorkspaceRuntimeContext,
} from "../types";
import { cancelAutoSaveTimer } from "./autoSaveController";
import { HistoryManager } from "./historyManager";

export const STORAGE_WORKSPACE_KEY = "onedoc.lastWorkspace.v1";

export const DEFAULT_PROVIDER_CONFIG: ProviderConfig =
  BASE_DEFAULT_PROVIDER_CONFIG;

export function loadProviderConfig(): ProviderConfig {
  scrubLegacyCustomDraftApiKey();
  try {
    const raw = localStorage.getItem(STORAGE_PROVIDER_KEY);
    return parseStoredProviderConfig(raw, DEFAULT_PROVIDER_CONFIG).config;
  } catch {
    return DEFAULT_PROVIDER_CONFIG;
  }
}

export function formatWorkspaceScanErrorToast(error: WorkspaceScanError): string {
  switch (error.kind) {
    case "not_found":
      return "工作区目录不存在或已被外部移除，已暂停自动保存并保留当前编辑内容";
    case "not_a_directory":
      return "工作区路径不是有效目录，已暂停自动保存并保留当前编辑内容";
    case "permission":
      return "无权限访问当前工作区目录，已暂停自动保存并保留当前编辑内容";
    case "io_error":
      return `扫描工作区目录失败（已暂停自动保存）：${error.message}`;
  }
}

export function loadInitialWorkspacePath(): string | null {
  try {
    return localStorage.getItem(STORAGE_WORKSPACE_KEY);
  } catch {
    return null;
  }
}

export function createWorkspaceRuntimeContext(
  set: StoreSet,
  get: StoreGet
): WorkspaceRuntimeContext {
  const fileSaveCoordinator = new FileSaveCoordinator();
  const workspaceScanCoordinator = new WorkspaceScanCoordinator({
    scan: (rootPath) => scanWorkspace(rootPath),
    getCurrentWorkspace: () => get().workspacePath,
    onSuccess: (ws, tree, { forceSetTree, isLoad }) => {
      const prevState = get();
      if (isLoad) {
        try {
          localStorage.setItem(STORAGE_WORKSPACE_KEY, ws);
        } catch {
          // ignore
        }
      }
      const outcome = computeWorkspaceScanSuccess(prevState, ws, tree, {
        forceSetTree,
      });
      if (outcome.shouldCancelAutoSave) {
        cancelAutoSaveTimer();
      }
      const switchedWorkspace =
        isLoad &&
        prevState.workspacePath !== null &&
        !pathsEqual(prevState.workspacePath, ws);
      const shouldRetrySameWorkspaceWatch =
        isLoad &&
        prevState.workspaceWatchDegraded !== null &&
        pathsEqual(prevState.workspaceWatchDegraded.workspacePath, ws);

      const extraPatch: Partial<AppState> = {
        ...(switchedWorkspace && prevState.workspaceWatchDegraded !== null
          ? { workspaceWatchDegraded: null }
          : {}),
        ...(shouldRetrySameWorkspaceWatch
          ? { workspaceWatchNonce: prevState.workspaceWatchNonce + 1 }
          : {}),
      };

      if (outcome.patch || Object.keys(extraPatch).length > 0) {
        set({
          ...(outcome.patch ?? {}),
          ...extraPatch,
        });
      }
    },
    onError: (ws, err, { isLoad }) => {
      if (isLoad) {
        const classified = classifyWorkspaceScanError(err);
        if (pathsEqual(get().workspacePath, ws)) {
          const failure = computeWorkspaceScanFailure(get(), ws, err);
          if (failure.shouldCancelAutoSave) {
            cancelAutoSaveTimer();
          }
          set(failure.patch);
        }
        get().showToast("error", `打开工作区失败: ${classified.message}`);
        return;
      }

      const failure = computeWorkspaceScanFailure(get(), ws, err);
      if (failure.shouldCancelAutoSave) {
        cancelAutoSaveTimer();
      }
      set(failure.patch);
      if (failure.shouldNotifyToast) {
        get().showToast("error", formatWorkspaceScanErrorToast(failure.error));
      }
    },
  });

  return {
    fileSaveCoordinator,
    workspaceScanCoordinator,
    historyManager: new HistoryManager(),
    openSwitchSeq: 0,
    lastCommittedSave: null as CommittedSaveMarker | null,
  };
}
