import type { FileKind, FileTreeNode } from "../../types/workspace.ts";
import {
  isWorkspaceTrackedPath,
  normalizeFsPath,
  pathsEqual,
} from "../pathUtils.ts";
import { areFileTreesEqual, collectFilePathsFromTree } from "./tree.ts";
import type {
  AutoSaveExecutionGuardState,
  AutoSaveGuardState,
  SaveCommitCurrentState,
  SaveCommitDecision,
  SaveCommitSnapshot,
  WorkspaceErrorKind,
  WorkspaceScanError,
  WorkspaceScanErrorKind,
  WorkspaceScanFailureOutcome,
  WorkspaceScanSuccessOutcome,
  WorkspaceSyncSnapshotState,
} from "./types.ts";

const STRUCTURED_ERROR_PREFIX_RE = /^\[([A-Z0-9_]+)\](?:\s|$)/;

/**
 * Strictly classify Rust workspace scan errors by their structured `[CODE]` prefix.
 * Never guesses error kinds from OS error number substrings (e.g. `os error 3` vs `os error 32`).
 */
export function classifyWorkspaceScanError(
  err: unknown
): { kind: WorkspaceScanErrorKind; message: string } {
  const raw =
    err instanceof Error ? err.message : typeof err === "string" ? err : String(err);
  const message = raw.trim() || "未知文件系统错误";
  const match = STRUCTURED_ERROR_PREFIX_RE.exec(message);
  if (match) {
    switch (match[1]) {
      case "WORKSPACE_NOT_FOUND":
        return { kind: "not_found", message };
      case "NOT_A_DIRECTORY":
        return { kind: "not_a_directory", message };
      case "PERMISSION_DENIED":
        return { kind: "permission", message };
      case "IO_ERROR":
        return { kind: "io_error", message };
      default:
        return { kind: "io_error", message };
    }
  }
  return { kind: "io_error", message };
}

export function classifyWorkspaceWatchError(
  err: unknown,
  explicitKind?: string
): { kind: WorkspaceErrorKind; message: string } {
  const raw =
    err instanceof Error ? err.message : typeof err === "string" ? err : String(err);
  const message = raw.trim() || "文件监听异常";

  if (
    explicitKind === "not_found" ||
    explicitKind === "not_a_directory" ||
    explicitKind === "permission" ||
    explicitKind === "io_error" ||
    explicitKind === "watcher"
  ) {
    return { kind: explicitKind, message };
  }

  const match = STRUCTURED_ERROR_PREFIX_RE.exec(message);
  if (match) {
    switch (match[1]) {
      case "WATCHER_ERROR":
      case "WATCHER_CANCELLED":
        return { kind: "watcher", message };
      case "WORKSPACE_NOT_FOUND":
        return { kind: "not_found", message };
      case "NOT_A_DIRECTORY":
        return { kind: "not_a_directory", message };
      case "PERMISSION_DENIED":
        return { kind: "permission", message };
      case "IO_ERROR":
        return { kind: "io_error", message };
      default:
        return { kind: "watcher", message };
    }
  }

  return { kind: "watcher", message };
}

export function computeWorkspaceScanSuccess<
  TAttached extends { path: string }
>(
  state: WorkspaceSyncSnapshotState<TAttached>,
  ws: string,
  tree: FileTreeNode[],
  opts: { forceSetTree?: boolean } = {}
): WorkspaceScanSuccessOutcome<TAttached> {
  const existingPaths = collectFilePathsFromTree(tree);
  const nextAttached = state.attachedFiles.filter(
    (f) =>
      !isWorkspaceTrackedPath(f.path, ws) ||
      existingPaths.has(normalizeFsPath(f.path))
  );
  const attachedChanged = nextAttached.length !== state.attachedFiles.length;

  // Preserve activeFileDeletedOnDisk & activeFileSyncUncertain by default:
  // scanning an unrelated workspace MUST NEVER clear protection belonging to the active file.
  let nextDeletedOnDisk = state.activeFileDeletedOnDisk;
  let nextSyncUncertain = state.activeFileSyncUncertain;
  let markDirty = false;
  let shouldCancelAutoSave = false;

  if (state.activeFilePath && isWorkspaceTrackedPath(state.activeFilePath, ws)) {
    const exists = existingPaths.has(normalizeFsPath(state.activeFilePath));
    if (!exists) {
      nextDeletedOnDisk = true;
      nextSyncUncertain = false;
      if (!state.activeFileDeletedOnDisk) {
        shouldCancelAutoSave = true;
        if (
          state.activeFileKind === "od" ||
          state.activeFileKind === "md" ||
          state.activeFileKind === "txt"
        ) {
          markDirty = true;
        }
      }
    } else {
      nextDeletedOnDisk = false;
      const watchStillDegradedForActive =
        Boolean(state.workspaceWatchDegraded) &&
        isWorkspaceTrackedPath(
          state.activeFilePath,
          state.workspaceWatchDegraded!.workspacePath
        );
      if (!watchStillDegradedForActive) {
        nextSyncUncertain = false;
      }
    }
  }

  const treeChanged = !areFileTreesEqual(state.fileTree, tree);
  const deletedStateChanged =
    nextDeletedOnDisk !== state.activeFileDeletedOnDisk;
  const uncertainStateChanged =
    nextSyncUncertain !== state.activeFileSyncUncertain;
  const clearScanError = state.workspaceScanError !== null;

  if (
    opts.forceSetTree ||
    treeChanged ||
    attachedChanged ||
    deletedStateChanged ||
    uncertainStateChanged ||
    markDirty ||
    clearScanError
  ) {
    return {
      shouldCancelAutoSave,
      patch: {
        ...(opts.forceSetTree ? { workspacePath: ws } : {}),
        ...(opts.forceSetTree || treeChanged ? { fileTree: tree } : {}),
        ...(attachedChanged ? { attachedFiles: nextAttached } : {}),
        ...(deletedStateChanged
          ? { activeFileDeletedOnDisk: nextDeletedOnDisk }
          : {}),
        ...(uncertainStateChanged
          ? { activeFileSyncUncertain: nextSyncUncertain }
          : {}),
        ...(markDirty ? { isDirty: true } : {}),
        ...(clearScanError ? { workspaceScanError: null } : {}),
      },
    };
  }

  return { shouldCancelAutoSave, patch: null };
}

export function computeWorkspaceScanFailure<
  TAttached extends { path: string }
>(
  state: WorkspaceSyncSnapshotState<TAttached>,
  ws: string,
  err: unknown
): WorkspaceScanFailureOutcome {
  const { kind, message } = classifyWorkspaceScanError(err);
  const nextError: WorkspaceScanError = {
    kind,
    message,
    workspacePath: ws,
  };

  const prev = state.workspaceScanError;
  const shouldNotifyToast =
    !prev ||
    prev.kind !== nextError.kind ||
    !pathsEqual(prev.workspacePath, nextError.workspacePath);

  const rootMissing = kind === "not_found" || kind === "not_a_directory";
  let nextDeletedOnDisk = state.activeFileDeletedOnDisk;
  let nextSyncUncertain = state.activeFileSyncUncertain;
  let markDirty = false;

  if (state.activeFilePath && isWorkspaceTrackedPath(state.activeFilePath, ws)) {
    if (rootMissing) {
      nextDeletedOnDisk = true;
      nextSyncUncertain = false;
      if (
        state.activeFileKind === "od" ||
        state.activeFileKind === "md" ||
        state.activeFileKind === "txt"
      ) {
        markDirty = true;
      }
    } else {
      // Permission / IO error: do NOT falsely mark file deleted or wipe fileTree,
      // but mark active file's disk state uncertain so switching workspaces cannot
      // accidentally re-enable auto-save for it.
      nextSyncUncertain = true;
    }
  }

  const deletedStateChanged =
    nextDeletedOnDisk !== state.activeFileDeletedOnDisk;
  const uncertainStateChanged =
    nextSyncUncertain !== state.activeFileSyncUncertain;

  return {
    error: nextError,
    shouldCancelAutoSave: true,
    shouldNotifyToast,
    patch: {
      workspaceScanError: nextError,
      ...(rootMissing && state.fileTree.length > 0 ? { fileTree: [] } : {}),
      ...(deletedStateChanged
        ? { activeFileDeletedOnDisk: nextDeletedOnDisk }
        : {}),
      ...(uncertainStateChanged
        ? { activeFileSyncUncertain: nextSyncUncertain }
        : {}),
      ...(markDirty ? { isDirty: true } : {}),
    },
  };
}

export function canScheduleAutoSave(state: AutoSaveGuardState): boolean {
  if (
    !state.autoSaveEnabled ||
    !state.isDirty ||
    !state.activeFilePath ||
    state.activeFileDeletedOnDisk ||
    state.activeFileSyncUncertain ||
    !state.isTauri
  ) {
    return false;
  }
  if (
    state.activeFileKind !== "od" &&
    state.activeFileKind !== "md" &&
    state.activeFileKind !== "txt"
  ) {
    return false;
  }
  if (state.activeFileKind === "od" && state.odCorruptError) {
    return false;
  }
  if (
    state.workspaceScanError &&
    isWorkspaceTrackedPath(
      state.activeFilePath,
      state.workspaceScanError.workspacePath
    )
  ) {
    return false;
  }
  if (
    state.workspaceWatchDegraded &&
    isWorkspaceTrackedPath(
      state.activeFilePath,
      state.workspaceWatchDegraded.workspacePath
    )
  ) {
    return false;
  }
  return true;
}

/**
 * Last-moment guard invoked right before an already-queued `"auto"` save job executes
 * its underlying disk writer (P1-04). Any mismatch in active path, document identity,
 * kind, dirty state, or deletion/uncertainty/watch/scan protection MUST cancel the job.
 */
export function canExecuteQueuedAutoSave(
  state: AutoSaveExecutionGuardState,
  expected: {
    targetPath: string;
    docId: string;
    kind: FileKind | "welcome";
  }
): boolean {
  if (
    !state.activeFilePath ||
    !pathsEqual(state.activeFilePath, expected.targetPath) ||
    state.activeFileKind !== expected.kind ||
    state.docId !== expected.docId
  ) {
    return false;
  }
  return canScheduleAutoSave(state);
}

export function evaluateSaveCommit(
  snapshot: SaveCommitSnapshot,
  current: SaveCommitCurrentState
): SaveCommitDecision {
  const sameDocument = current.docId === snapshot.docId;

  if (snapshot.isSaveAs) {
    const sameActiveFile =
      current.activeFilePath === null && current.activeFileKind === "od";
    const canBindSaveAsPath = sameDocument && sameActiveFile;
    const sameEditRevision =
      canBindSaveAsPath && current.editRevision === snapshot.editRevision;
    const canClearDirtyAndDeleted = sameEditRevision;
    const canClearRecoveryDraft =
      canClearDirtyAndDeleted && current.odCorruptError === null;
    return {
      sameDocument,
      sameActiveFile,
      sameEditRevision,
      canBindSaveAsPath,
      canClearDirtyAndDeleted,
      canClearRecoveryDraft,
    };
  }

  const sameActiveFile =
    snapshot.targetPath !== null &&
    current.activeFilePath !== null &&
    pathsEqual(current.activeFilePath, snapshot.targetPath);
  const sameEditRevision =
    sameDocument && sameActiveFile && current.editRevision === snapshot.editRevision;
  const canClearDirtyAndDeleted = sameEditRevision;
  const canClearRecoveryDraft =
    canClearDirtyAndDeleted && current.odCorruptError === null;
  return {
    sameDocument,
    sameActiveFile,
    sameEditRevision,
    canBindSaveAsPath: false,
    canClearDirtyAndDeleted,
    canClearRecoveryDraft,
  };
}
