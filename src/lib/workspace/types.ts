import type {
  FileKind,
  FileTreeNode,
  WorkspaceWatchStatus,
} from "../../types/workspace.ts";

export type { WorkspaceWatchStatus };

export type WorkspaceScanErrorKind =
  | "not_found"
  | "not_a_directory"
  | "permission"
  | "io_error";

export type WorkspaceErrorKind = WorkspaceScanErrorKind | "watcher";

export interface WorkspaceScanError {
  kind: WorkspaceScanErrorKind;
  message: string;
  workspacePath: string;
}

export interface WorkspaceWatchDegraded {
  kind: WorkspaceErrorKind;
  message: string;
  workspacePath: string;
}

export interface WorkspaceChangedEventPayload {
  rootPath: string;
  watchId: number;
}

export interface WorkspaceWatchErrorEventPayload {
  rootPath: string;
  watchId: number;
  kind: string;
  message: string;
}

export interface DisplayFileTreeNode extends Omit<FileTreeNode, "children"> {
  deletedOnDisk?: boolean;
  children?: DisplayFileTreeNode[];
}

export interface WorkspaceSyncSnapshotState<
  TAttached extends { path: string } = { path: string }
> {
  workspacePath: string | null;
  fileTree: FileTreeNode[];
  attachedFiles: TAttached[];
  activeFilePath: string | null;
  activeFileKind: FileKind | "welcome";
  activeFileDeletedOnDisk: boolean;
  activeFileSyncUncertain: boolean;
  isDirty: boolean;
  workspaceScanError: WorkspaceScanError | null;
  workspaceWatchDegraded?: WorkspaceWatchDegraded | null;
}

export interface WorkspaceScanSuccessOutcome<
  TAttached extends { path: string } = { path: string }
> {
  shouldCancelAutoSave: boolean;
  patch: Partial<{
    workspacePath: string;
    fileTree: FileTreeNode[];
    attachedFiles: TAttached[];
    activeFileDeletedOnDisk: boolean;
    activeFileSyncUncertain: boolean;
    isDirty: boolean;
    workspaceScanError: WorkspaceScanError | null;
  }> | null;
}

export interface WorkspaceScanFailureOutcome {
  error: WorkspaceScanError;
  shouldCancelAutoSave: boolean;
  shouldNotifyToast: boolean;
  patch: Partial<{
    fileTree: FileTreeNode[];
    activeFileDeletedOnDisk: boolean;
    activeFileSyncUncertain: boolean;
    isDirty: boolean;
    workspaceScanError: WorkspaceScanError | null;
  }>;
}

export interface AutoSaveGuardState {
  autoSaveEnabled: boolean;
  isDirty: boolean;
  activeFilePath: string | null;
  activeFileKind: FileKind | "welcome";
  activeFileDeletedOnDisk: boolean;
  activeFileSyncUncertain: boolean;
  odCorruptError: string | null;
  workspacePath: string | null;
  workspaceScanError: WorkspaceScanError | null;
  workspaceWatchDegraded: WorkspaceWatchDegraded | null;
  isTauri: boolean;
}

export interface AutoSaveExecutionGuardState extends AutoSaveGuardState {
  docId: string;
}

export interface SaveCommitSnapshot {
  targetPath: string | null;
  docId: string;
  editRevision: number;
  isSaveAs?: boolean;
}

export interface SaveCommitCurrentState {
  activeFilePath: string | null;
  activeFileKind: FileKind | "welcome";
  docId: string;
  editRevision: number;
  odCorruptError: string | null;
}

export interface SaveCommitDecision {
  sameDocument: boolean;
  sameActiveFile: boolean;
  sameEditRevision: boolean;
  canBindSaveAsPath: boolean;
  canClearDirtyAndDeleted: boolean;
  canClearRecoveryDraft: boolean;
}
