import type { FileKind, FileTreeNode } from "../types/workspace.ts";
import {
  dirNamesEqualForPath,
  getRelativeSegmentsWithinRoot,
  isWorkspaceTrackedPath,
  joinFsPath,
  normalizeFsPath,
  pathsEqual,
} from "./pathUtils.ts";
import type { WorkspaceWatchStatus } from "./tauriBridge.ts";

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

export function collectFilePathsFromTree(
  nodes: FileTreeNode[],
  out: Set<string> = new Set()
): Set<string> {
  for (const node of nodes) {
    if (node.isDir) {
      if (node.children) {
        collectFilePathsFromTree(node.children, out);
      }
    } else {
      out.add(normalizeFsPath(node.path));
    }
  }
  return out;
}

export function areFileTreesEqual(
  a: FileTreeNode[],
  b: FileTreeNode[]
): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const na = a[i];
    const nb = b[i];
    if (
      na.name !== nb.name ||
      na.path !== nb.path ||
      na.relativePath !== nb.relativePath ||
      na.isDir !== nb.isDir ||
      na.kind !== nb.kind ||
      (na.size ?? null) !== (nb.size ?? null)
    ) {
      return false;
    }
    if (!areFileTreesEqual(na.children ?? [], nb.children ?? [])) {
      return false;
    }
  }
  return true;
}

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

export interface AutoSaveExecutionGuardState extends AutoSaveGuardState {
  docId: string;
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

// ============================================================================
// Per-Target-File Serialized Save Coordinator (B01 / P1-03 / P1-04)
// ============================================================================

export type SaveWriteIntent = "auto" | "manual";

export interface FileSaveJob<TResult> {
  targetPath: string;
  docId: string;
  revision: number;
  intent: SaveWriteIntent;
  forceWrite?: boolean;
  coalescable?: boolean;
  /**
   * Optional pre-flight check invoked right before `execute()` runs (after waiting in the per-path queue).
   * Return `{ allow: true }` to proceed with writing, or `{ allow: false, result }` to cancel cleanly
   * without invoking `execute()` (resolving all waiters with `result`).
   */
  beforeExecute?: () => { allow: true } | { allow: false; result: TResult };
  execute: () => Promise<TResult>;
}

interface SaveWaiter<TResult> {
  resolve: (value: TResult) => void;
  reject: (err: unknown) => void;
}

interface ActiveSaveEntry<TResult> {
  docId: string;
  revision: number;
  intent: SaveWriteIntent;
  forceWrite: boolean;
  coalescable: boolean;
  job: FileSaveJob<TResult>;
  waiters: SaveWaiter<TResult>[];
}

interface FileSaveSlot {
  running: ActiveSaveEntry<unknown> | null;
  queue: ActiveSaveEntry<unknown>[];
}

/**
 * Serializes all disk writes targeting the same normalized file path.
 * - At most 1 disk write is in-flight per target path at any instant, so an older
 *   slow write can NEVER complete after and overwrite a newer write on disk.
 * - While a write is in-flight, newer coalescable save requests for the same document & path
 *   coalesce into a single pending latest write, and all waiting callers resolve
 *   only when that superseding write finishes.
 * - Explicit manual writes never piggyback on or get downgraded to `"auto"` writes, and
 *   non-coalescable writes (create/convert) strictly serialize without merging.
 */
export class FileSaveCoordinator {
  private readonly slots = new Map<string, FileSaveSlot>();

  enqueue<TResult>(job: FileSaveJob<TResult>): Promise<TResult> {
    const key = normalizeFsPath(job.targetPath);
    let slot = this.slots.get(key);
    if (!slot) {
      slot = { running: null, queue: [] };
      this.slots.set(key, slot);
    }

    const coalescable = job.coalescable ?? true;

    return new Promise<TResult>((resolve, reject) => {
      const waiter: SaveWaiter<TResult> = { resolve, reject };

      if (!slot!.running) {
        const entry: ActiveSaveEntry<TResult> = {
          docId: job.docId,
          revision: job.revision,
          intent: job.intent,
          forceWrite: Boolean(job.forceWrite),
          coalescable,
          job,
          waiters: [waiter],
        };
        slot!.running = entry as ActiveSaveEntry<unknown>;
        void this.drain(key, slot!);
        return;
      }

      // Join identical in-flight write only when both are coalescable, no newer write is queued,
      // forceWrite is not requested, and an explicit manual write never piggybacks on an auto write
      if (
        slot!.queue.length === 0 &&
        slot!.running.coalescable &&
        coalescable &&
        slot!.running.docId === job.docId &&
        slot!.running.revision === job.revision &&
        (slot!.running.intent === "manual" || job.intent === "auto") &&
        !job.forceWrite
      ) {
        slot!.running.waiters.push(waiter as SaveWaiter<unknown>);
        return;
      }

      // Coalesce pending coalescable writes for the same document targeting this path into the latest revision,
      // upgrading auto -> manual if needed, and never downgrading a pending manual write to auto.
      const tail = slot!.queue[slot!.queue.length - 1];
      if (
        tail &&
        tail.coalescable &&
        coalescable &&
        tail.docId === job.docId &&
        !(tail.intent === "manual" && job.intent === "auto")
      ) {
        const upgradesToManual = tail.intent === "auto" && job.intent === "manual";
        if (upgradesToManual || job.revision >= tail.revision || job.forceWrite) {
          tail.job = job as FileSaveJob<unknown>;
          tail.revision = Math.max(tail.revision, job.revision);
        }
        if (upgradesToManual) {
          tail.intent = "manual";
        }
        tail.forceWrite = tail.forceWrite || Boolean(job.forceWrite);
        tail.waiters.push(waiter as SaveWaiter<unknown>);
        return;
      }

      const queued: ActiveSaveEntry<TResult> = {
        docId: job.docId,
        revision: job.revision,
        intent: job.intent,
        forceWrite: Boolean(job.forceWrite),
        coalescable,
        job,
        waiters: [waiter],
      };
      slot!.queue.push(queued as ActiveSaveEntry<unknown>);
    });
  }

  hasPendingOrRunning(targetPath: string | null | undefined): boolean {
    if (!targetPath) return false;
    const slot = this.slots.get(normalizeFsPath(targetPath));
    return Boolean(slot && (slot.running !== null || slot.queue.length > 0));
  }

  private async drain(key: string, slot: FileSaveSlot): Promise<void> {
    try {
      while (slot.running) {
        const current = slot.running;
        try {
          const preflight = current.job.beforeExecute?.();
          const result =
            preflight && !preflight.allow
              ? preflight.result
              : await current.job.execute();
          for (const w of current.waiters) {
            w.resolve(result);
          }
        } catch (err) {
          for (const w of current.waiters) {
            w.reject(err);
          }
        }

        const next = slot.queue.shift() ?? null;
        slot.running = next;
      }
    } finally {
      if (!slot.running && slot.queue.length === 0 && this.slots.get(key) === slot) {
        this.slots.delete(key);
      }
    }
  }
}

/**
 * Single-flight workspace scan coordinator (M05):
 * - Separates user-requested `targetRootKey` from currently displayed root (`getCurrentWorkspace`)
 * - Stale-root `refresh(A)` is ignored when `targetRootKey` has already moved to `B`,
 *   so an old-root refresh can NEVER cancel or supersede an in-flight `load(B)`
 * - Same-root `load(A)` and `refresh(A)` share one in-flight slot + one coalesced rescan flag
 */
export interface WorkspaceScanCoordinatorHooks {
  scan: (rootPath: string) => Promise<FileTreeNode[]>;
  getCurrentWorkspace: () => string | null;
  onSuccess: (
    rootPath: string,
    tree: FileTreeNode[],
    opts: { forceSetTree: boolean; isLoad: boolean }
  ) => void;
  onError: (
    rootPath: string,
    error: unknown,
    opts: { isLoad: boolean }
  ) => void;
}

interface ScanSlot {
  gen: number;
  rootPath: string;
  rootKey: string;
  pendingRescan: boolean;
  pendingForceSetTree: boolean;
  pendingIsLoad: boolean;
  forceSetTree: boolean;
  isLoad: boolean;
  promise: Promise<boolean>;
}

export class WorkspaceScanCoordinator {
  private generation = 0;
  private targetRootKey: string | null = null;
  private inFlight: ScanSlot | null = null;
  private readonly hooks: WorkspaceScanCoordinatorHooks;

  constructor(hooks: WorkspaceScanCoordinatorHooks) {
    this.hooks = hooks;
  }

  async load(rootPath: string): Promise<boolean> {
    const rootKey = normalizeFsPath(rootPath);

    // Coalesce same-root load onto active in-flight slot (load or refresh) instead of spawning parallel scans
    if (
      this.inFlight &&
      this.inFlight.rootKey === rootKey &&
      this.inFlight.gen === this.generation
    ) {
      this.targetRootKey = rootKey;
      this.inFlight.pendingRescan = true;
      this.inFlight.pendingForceSetTree = true;
      this.inFlight.pendingIsLoad = true;
      return this.inFlight.promise;
    }

    const gen = ++this.generation;
    this.targetRootKey = rootKey;
    return this.startSlot(gen, rootPath, rootKey, true, true);
  }

  async refresh(rootPath: string): Promise<boolean> {
    const rootKey = normalizeFsPath(rootPath);

    // If the user has already requested a different target root (e.g. load(B) is in-flight
    // while displayed root is still A), ignore refresh(A) instead of cancelling load(B).
    if (this.targetRootKey !== null && this.targetRootKey !== rootKey) {
      return false;
    }

    if (this.targetRootKey === null) {
      const displayed = this.hooks.getCurrentWorkspace();
      if (!displayed || normalizeFsPath(displayed) !== rootKey) {
        return false;
      }
      this.targetRootKey = rootKey;
    }

    if (
      this.inFlight &&
      this.inFlight.rootKey === rootKey &&
      this.inFlight.gen === this.generation
    ) {
      this.inFlight.pendingRescan = true;
      return this.inFlight.promise;
    }

    return this.startSlot(this.generation, rootPath, rootKey, false, false);
  }

  private startSlot(
    gen: number,
    rootPath: string,
    rootKey: string,
    forceSetTree: boolean,
    isLoad: boolean
  ): Promise<boolean> {
    const slot: ScanSlot = {
      gen,
      rootPath,
      rootKey,
      pendingRescan: false,
      pendingForceSetTree: false,
      pendingIsLoad: false,
      forceSetTree,
      isLoad,
      promise: Promise.resolve(false),
    };

    slot.promise = (async () => {
      let lastOk = false;
      let currentForce = slot.forceSetTree;
      let currentIsLoad = slot.isLoad;

      try {
        do {
          slot.pendingRescan = false;
          const runForce = currentForce;
          const runIsLoad = currentIsLoad;
          currentForce = false;
          currentIsLoad = false;

          try {
            const tree = await this.hooks.scan(slot.rootPath);
            if (slot.gen !== this.generation) {
              return false;
            }
            if (!runIsLoad) {
              const curWs = this.hooks.getCurrentWorkspace();
              if (!curWs || !pathsEqual(curWs, slot.rootPath)) {
                return false;
              }
            }
            this.hooks.onSuccess(slot.rootPath, tree, {
              forceSetTree: runForce,
              isLoad: runIsLoad,
            });
            lastOk = true;
          } catch (err) {
            if (slot.gen !== this.generation) {
              return false;
            }
            if (!runIsLoad) {
              const curWs = this.hooks.getCurrentWorkspace();
              if (!curWs || !pathsEqual(curWs, slot.rootPath)) {
                return false;
              }
            }
            this.hooks.onError(slot.rootPath, err, { isLoad: runIsLoad });
            lastOk = false;
            // If an initial load(B) failed and only a plain refresh(B) (not another load(B))
            // was coalesced behind it, stop immediately instead of running a doomed refresh
            // against an unloaded root; `finally` reconciles `targetRootKey` to the displayed root.
            if (runIsLoad && !slot.pendingIsLoad) {
              return false;
            }
          }

          if (slot.pendingRescan) {
            currentForce = slot.pendingForceSetTree;
            currentIsLoad = slot.pendingIsLoad;
            slot.pendingForceSetTree = false;
            slot.pendingIsLoad = false;
          }
        } while (slot.pendingRescan && slot.gen === this.generation);

        return lastOk;
      } finally {
        if (this.inFlight === slot) {
          this.inFlight = null;
        }
        // Always reconcile `targetRootKey` back to the actually displayed workspace when
        // the slot owning the latest generation exits (covers failed loads, coalesced
        // load+refresh failures, and early exits on stale displayed root).
        if (slot.gen === this.generation) {
          const displayedWs = this.hooks.getCurrentWorkspace();
          this.targetRootKey = displayedWs ? normalizeFsPath(displayedWs) : null;
        }
      }
    })();

    this.inFlight = slot;
    return slot.promise;
  }
}

/**
 * Coordinated lifecycle session for workspace watcher + event subscription + calibration scan + health check.
 * Enforces P1-01 (paired watch/unwatch token), P1-02 (subscribe -> watch -> calibration), and M03
 * (preserve startup-phase runtime errors per token, verify active status before clearing degraded state,
 * and detect detached backend handles via `getWatchStatus` to degrade and rebuild).
 */
export interface WorkspaceWatchSessionOptions {
  rootPath: string;
  pollIntervalMs?: number;
  healthCheckIntervalMs?: number;
  subscribeChanged: (
    handler: (payload: WorkspaceChangedEventPayload) => void
  ) => Promise<() => void>;
  subscribeError: (
    handler: (payload: WorkspaceWatchErrorEventPayload) => void
  ) => Promise<() => void>;
  watchWorkspace: (rootPath: string) => Promise<number>;
  unwatchWorkspace: (watchId: number) => Promise<boolean | void>;
  getWatchStatus: (watchId: number) => Promise<WorkspaceWatchStatus>;
  isDocumentVisible: () => boolean;
  getCurrentWorkspace: () => string | null;
  onRefreshNeeded: (rootPath: string) => void | Promise<unknown>;
  onDegraded: (degraded: WorkspaceWatchDegraded) => void;
  onHealthy: (rootPath: string) => void;
  onRebuildNeeded?: (rootPath: string, status: WorkspaceWatchStatus) => void;
  onUnwatchError?: (err: unknown) => void;
  setIntervalFn?: (fn: () => void, ms: number) => ReturnType<typeof setInterval>;
  clearIntervalFn?: (id: ReturnType<typeof setInterval>) => void;
}

export interface WorkspaceWatchSessionHandle {
  ready: Promise<void>;
  checkHealth: () => Promise<boolean>;
  dispose: () => void;
}

export function startWorkspaceWatchSession(
  opts: WorkspaceWatchSessionOptions
): WorkspaceWatchSessionHandle {
  const pollMs = opts.pollIntervalMs ?? 2500;
  const healthMs = opts.healthCheckIntervalMs ?? 15000;
  const setIntervalFn = opts.setIntervalFn ?? setInterval;
  const clearIntervalFn = opts.clearIntervalFn ?? clearInterval;

  let disposed = false;
  let watchToken: number | null = null;
  let tokenDegraded = false;
  let rebuildTriggered = false;
  let unlistenChanged: (() => void) | null = null;
  let unlistenError: (() => void) | null = null;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let healthTimer: ReturnType<typeof setInterval> | null = null;
  let healthCheckInFlight: Promise<boolean> | null = null;

  const startupErrorsByToken = new Map<
    number,
    { kind: WorkspaceErrorKind; message: string }
  >();

  const stopPolling = () => {
    if (pollTimer !== null) {
      clearIntervalFn(pollTimer);
      pollTimer = null;
    }
  };

  const stopHealthCheck = () => {
    if (healthTimer !== null) {
      clearIntervalFn(healthTimer);
      healthTimer = null;
    }
  };

  const cleanupListeners = () => {
    const u1 = unlistenChanged;
    const u2 = unlistenError;
    unlistenChanged = null;
    unlistenError = null;
    u1?.();
    u2?.();
  };

  const enterDegraded = (kind: WorkspaceErrorKind, message: string) => {
    if (disposed) return;
    const curWs = opts.getCurrentWorkspace();
    if (!curWs || !pathsEqual(curWs, opts.rootPath)) return;

    stopHealthCheck();
    opts.onDegraded({
      kind,
      message,
      workspacePath: opts.rootPath,
    });

    if (pollTimer === null) {
      pollTimer = setIntervalFn(() => {
        if (disposed) return;
        const activeWs = opts.getCurrentWorkspace();
        if (
          activeWs &&
          pathsEqual(activeWs, opts.rootPath) &&
          opts.isDocumentVisible()
        ) {
          void opts.onRefreshNeeded(opts.rootPath);
          if (watchToken !== null) {
            void checkHealth();
          }
        }
      }, pollMs);
    }
  };

  const startHealthCheck = () => {
    if (disposed || healthMs <= 0 || healthTimer !== null) return;
    healthTimer = setIntervalFn(() => {
      if (disposed) return;
      const activeWs = opts.getCurrentWorkspace();
      if (
        activeWs &&
        pathsEqual(activeWs, opts.rootPath) &&
        opts.isDocumentVisible() &&
        watchToken !== null
      ) {
        void checkHealth();
      }
    }, healthMs);
  };

  const handleDetachedStatus = (
    status: WorkspaceWatchStatus,
    triggerRefresh: boolean
  ) => {
    tokenDegraded = true;
    watchToken = null;
    const detail = status.reason || `状态 ${status.state}`;
    enterDegraded(
      "watcher",
      `文件监听句柄已失联（已降级为定时轮询并触发重建）：${detail}`
    );
    if (triggerRefresh) {
      void opts.onRefreshNeeded(opts.rootPath);
    }
    if (!rebuildTriggered) {
      const curWs = opts.getCurrentWorkspace();
      if (curWs && pathsEqual(curWs, opts.rootPath)) {
        rebuildTriggered = true;
        opts.onRebuildNeeded?.(opts.rootPath, status);
      }
    }
  };

  const checkHealthInternal = (triggerRefreshOnDetach: boolean): Promise<boolean> => {
    if (disposed || watchToken === null) {
      return Promise.resolve(false);
    }
    if (healthCheckInFlight) {
      return healthCheckInFlight;
    }

    const tokenToCheck = watchToken;
    let task: Promise<boolean> | null = null;
    task = (async () => {
      try {
        const status = await opts.getWatchStatus(tokenToCheck);
        if (disposed || watchToken !== tokenToCheck) {
          return false;
        }
        if (status.active) {
          return true;
        }
        handleDetachedStatus(status, triggerRefreshOnDetach);
        return false;
      } catch (err) {
        if (disposed || watchToken !== tokenToCheck) {
          return false;
        }
        tokenDegraded = true;
        const classified = classifyWorkspaceWatchError(err, "watcher");
        enterDegraded(
          classified.kind,
          `文件监听状态核对失败（已降级为定时轮询）：${classified.message}`
        );
        return false;
      } finally {
        if (healthCheckInFlight === task) {
          healthCheckInFlight = null;
        }
      }
    })();

    healthCheckInFlight = task;
    return task;
  };

  const checkHealth = (): Promise<boolean> => checkHealthInternal(true);

  const ready = (async () => {
    // Step 1: Subscribe to watcher events BEFORE starting native watcher (closes P1-02 gap)
    try {
      const fnChanged = await opts.subscribeChanged((payload) => {
        if (disposed) return;
        if (watchToken !== null && payload.watchId !== watchToken) {
          return;
        }
        const curWs = opts.getCurrentWorkspace();
        if (curWs && pathsEqual(payload.rootPath, curWs)) {
          void opts.onRefreshNeeded(opts.rootPath);
        }
      });
      if (disposed) {
        fnChanged();
        return;
      }
      unlistenChanged = fnChanged;

      const fnError = await opts.subscribeError((payload) => {
        if (disposed) return;
        if (watchToken !== null && payload.watchId !== watchToken) {
          return;
        }
        const curWs = opts.getCurrentWorkspace();
        if (
          !curWs ||
          !pathsEqual(payload.rootPath, opts.rootPath) ||
          !pathsEqual(payload.rootPath, curWs)
        ) {
          return;
        }
        const classified = classifyWorkspaceWatchError(
          payload.message,
          payload.kind
        );
        const degradedMessage = `工作区监听异常（已降级为定时轮询）：${classified.message}`;
        if (watchToken === null) {
          // Startup-phase runtime error: record keyed by watchId so resolving watchWorkspace
          // with this same token can NEVER erase degraded state / polling.
          startupErrorsByToken.set(payload.watchId, {
            kind: classified.kind,
            message: degradedMessage,
          });
        } else {
          tokenDegraded = true;
        }
        enterDegraded(classified.kind, degradedMessage);
        if (
          classified.kind === "not_found" ||
          classified.kind === "not_a_directory"
        ) {
          void opts.onRefreshNeeded(opts.rootPath);
        }
      });
      if (disposed) {
        cleanupListeners();
        fnError();
        return;
      }
      unlistenError = fnError;
    } catch (err) {
      cleanupListeners();
      if (disposed) return;
      const classified = classifyWorkspaceWatchError(err, "watcher");
      enterDegraded(
        classified.kind,
        `监听事件订阅失败（已降级为定时轮询）：${classified.message}`
      );
      await opts.onRefreshNeeded(opts.rootPath);
      return;
    }

    // Step 2: Start native watcher and receive paired watch token (P1-01)
    let token: number;
    try {
      token = await opts.watchWorkspace(opts.rootPath);
    } catch (err) {
      cleanupListeners();
      if (disposed) return;
      const classified = classifyWorkspaceWatchError(err);
      enterDegraded(
        classified.kind,
        `目录监听启动失败（已降级为定时轮询）：${classified.message}`
      );
      await opts.onRefreshNeeded(opts.rootPath);
      return;
    }

    if (disposed) {
      cleanupListeners();
      void opts.unwatchWorkspace(token).catch((err) => {
        opts.onUnwatchError?.(err);
      });
      return;
    }

    watchToken = token;

    // Step 2b (M03): If this exact watch token already emitted a runtime error during startup,
    // keep degraded mode & polling active — NEVER clear back to healthy!
    const startupErrForToken = startupErrorsByToken.get(token);
    if (startupErrForToken) {
      tokenDegraded = true;
      enterDegraded(startupErrForToken.kind, startupErrForToken.message);
      await opts.onRefreshNeeded(opts.rootPath);
      return;
    }

    // Step 2c (M03): Verify the newly registered token is actually alive on backend before marking healthy.
    const alive = await checkHealthInternal(false);
    if (disposed || !alive || tokenDegraded) {
      if (!disposed) {
        await opts.onRefreshNeeded(opts.rootPath);
      }
      return;
    }

    stopPolling();
    opts.onHealthy(opts.rootPath);
    startHealthCheck();

    // Step 3: Run calibration snapshot scan AFTER watch is verified active so zero events are missed (P1-02)
    await opts.onRefreshNeeded(opts.rootPath);
  })();

  return {
    ready,
    checkHealth,
    dispose: () => {
      if (disposed) return;
      disposed = true;
      stopPolling();
      stopHealthCheck();
      cleanupListeners();
      const tokenToStop = watchToken;
      watchToken = null;
      if (tokenToStop !== null) {
        void opts.unwatchWorkspace(tokenToStop).catch((err) => {
          opts.onUnwatchError?.(err);
        });
      }
    },
  };
}

// ============================================================================
// Sidebar Display Tree Ghost Node Builder (Platform-Aware Path Contract)
// ============================================================================

function treeContainsNormalizedPath(
  nodes: DisplayFileTreeNode[],
  targetNorm: string
): boolean {
  for (const node of nodes) {
    if (!node.isDir && normalizeFsPath(node.path) === targetNorm) {
      return true;
    }
    if (
      node.children &&
      treeContainsNormalizedPath(node.children, targetNorm)
    ) {
      return true;
    }
  }
  return false;
}

function insertSortedNodes(
  nodes: DisplayFileTreeNode[],
  inserted: DisplayFileTreeNode
): DisplayFileTreeNode[] {
  const next = [...nodes, inserted];
  next.sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
    const an = a.name.toLowerCase();
    const bn = b.name.toLowerCase();
    return an < bn ? -1 : an > bn ? 1 : 0;
  });
  return next;
}

function insertGhostDeletedNode(
  nodes: DisplayFileTreeNode[],
  relSegs: string[],
  parentPath: string,
  relPrefix: string,
  ghostFile: DisplayFileTreeNode
): DisplayFileTreeNode[] {
  if (relSegs.length === 0) return nodes;
  if (relSegs.length === 1) {
    const targetNorm = normalizeFsPath(ghostFile.path);
    if (
      nodes.some((n) => !n.isDir && normalizeFsPath(n.path) === targetNorm)
    ) {
      return nodes;
    }
    return insertSortedNodes(nodes, ghostFile);
  }

  const [dirName, ...rest] = relSegs;
  const dirPath = joinFsPath(parentPath, dirName);
  const nextRel = relPrefix ? `${relPrefix}/${dirName}` : dirName;

  // Platform-aware directory matching: case-insensitive on Windows, case-sensitive on POSIX
  const existingIdx = nodes.findIndex(
    (n) =>
      n.isDir &&
      (pathsEqual(n.path, dirPath) ||
        dirNamesEqualForPath(parentPath, n.name, dirName))
  );

  if (existingIdx !== -1) {
    const existingDir = nodes[existingIdx];
    const updatedChild = insertGhostDeletedNode(
      existingDir.children ?? [],
      rest,
      existingDir.path,
      existingDir.relativePath || nextRel,
      ghostFile
    );
    return nodes.map((n, idx) =>
      idx === existingIdx ? { ...n, children: updatedChild } : n
    );
  }

  const ghostDir: DisplayFileTreeNode = {
    name: dirName,
    path: dirPath,
    relativePath: nextRel,
    isDir: true,
    kind: "dir",
    deletedOnDisk: true,
    children: insertGhostDeletedNode(
      [],
      rest,
      dirPath,
      nextRel,
      ghostFile
    ),
  };
  return insertSortedNodes(nodes, ghostDir);
}

export function buildDisplayFileTree(
  fileTree: FileTreeNode[],
  workspacePath: string | null,
  activeFilePath: string | null,
  activeFileName: string,
  activeFileKind: FileKind | "welcome",
  activeFileDeletedOnDisk: boolean
): DisplayFileTreeNode[] {
  if (
    !activeFileDeletedOnDisk ||
    !workspacePath ||
    !activeFilePath ||
    activeFileKind === "welcome"
  ) {
    return fileTree;
  }

  const relSegs = getRelativeSegmentsWithinRoot(activeFilePath, workspacePath);
  if (!relSegs || relSegs.length === 0) {
    return fileTree;
  }

  const normFile = normalizeFsPath(activeFilePath);
  if (treeContainsNormalizedPath(fileTree, normFile)) {
    return fileTree;
  }

  const relPath = relSegs.join("/");
  const displayName = relSegs[relSegs.length - 1] || activeFileName;
  const ghostFile: DisplayFileTreeNode = {
    name: displayName,
    path: activeFilePath,
    relativePath: relPath,
    isDir: false,
    kind: activeFileKind,
    deletedOnDisk: true,
  };

  return insertGhostDeletedNode(
    fileTree,
    relSegs,
    workspacePath,
    "",
    ghostFile
  );
}
