import type { FileKind, FileTreeNode } from "../types/workspace.ts";
import {
  dirNamesEqualForPath,
  getRelativeSegmentsWithinRoot,
  isWorkspaceTrackedPath,
  normalizeFsPath,
  pathsEqual,
} from "./pathUtils.ts";

export type WorkspaceScanErrorKind = "not_found" | "permission" | "io";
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
  watchId?: number;
}

export interface WorkspaceWatchErrorEventPayload {
  rootPath: string;
  watchId?: number;
  kind?: string;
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

export function classifyWorkspaceScanError(
  err: unknown
): { kind: WorkspaceScanErrorKind; message: string } {
  const raw =
    err instanceof Error ? err.message : typeof err === "string" ? err : String(err);
  const message = raw.trim() || "未知文件系统错误";
  const upper = message.toUpperCase();

  if (
    upper.includes("[WORKSPACE_NOT_FOUND]") ||
    upper.includes("[NOT_FOUND]") ||
    upper.includes("ENOENT") ||
    message.includes("工作区目录不存在") ||
    message.includes("工作区路径不是有效目录") ||
    message.includes("os error 2") ||
    message.includes("os error 3")
  ) {
    return { kind: "not_found", message };
  }

  if (
    upper.includes("[PERMISSION_DENIED]") ||
    upper.includes("PERMISSIONDENIED") ||
    upper.includes("EACCES") ||
    upper.includes("EPERM") ||
    message.includes("拒绝访问") ||
    message.includes("os error 5")
  ) {
    return { kind: "permission", message };
  }

  return { kind: "io", message };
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
    explicitKind === "permission" ||
    explicitKind === "io" ||
    explicitKind === "watcher"
  ) {
    return { kind: explicitKind, message };
  }

  const upper = message.toUpperCase();
  if (upper.includes("[WATCHER_ERROR]")) {
    return { kind: "watcher", message };
  }

  const scanClass = classifyWorkspaceScanError(message);
  if (scanClass.kind === "not_found" || scanClass.kind === "permission") {
    return scanClass;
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
  isDirty: boolean;
  workspaceScanError: WorkspaceScanError | null;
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

  // Preserve activeFileDeletedOnDisk by default: scanning an unrelated workspace
  // MUST NEVER clear deletion protection that belongs to the active file.
  let nextDeletedOnDisk = state.activeFileDeletedOnDisk;
  let markDirty = false;
  let shouldCancelAutoSave = false;

  if (state.activeFilePath && isWorkspaceTrackedPath(state.activeFilePath, ws)) {
    const exists = existingPaths.has(normalizeFsPath(state.activeFilePath));
    if (!exists) {
      nextDeletedOnDisk = true;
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
    }
  }

  const treeChanged = !areFileTreesEqual(state.fileTree, tree);
  const deletedStateChanged =
    nextDeletedOnDisk !== state.activeFileDeletedOnDisk;
  const clearScanError = state.workspaceScanError !== null;

  if (
    opts.forceSetTree ||
    treeChanged ||
    attachedChanged ||
    deletedStateChanged ||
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

  let nextDeletedOnDisk = state.activeFileDeletedOnDisk;
  let markDirty = false;

  if (
    kind === "not_found" &&
    state.activeFilePath &&
    isWorkspaceTrackedPath(state.activeFilePath, ws)
  ) {
    nextDeletedOnDisk = true;
    if (
      state.activeFileKind === "od" ||
      state.activeFileKind === "md" ||
      state.activeFileKind === "txt"
    ) {
      markDirty = true;
    }
  }

  const deletedStateChanged =
    nextDeletedOnDisk !== state.activeFileDeletedOnDisk;

  return {
    error: nextError,
    shouldCancelAutoSave: true,
    shouldNotifyToast,
    patch: {
      workspaceScanError: nextError,
      ...(kind === "not_found" && state.fileTree.length > 0
        ? { fileTree: [] }
        : {}),
      ...(deletedStateChanged
        ? { activeFileDeletedOnDisk: nextDeletedOnDisk }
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

export interface SaveCommitSnapshot {
  targetPath: string;
  editRevision: number;
}

export interface SaveCommitCurrentState {
  activeFilePath: string | null;
  editRevision: number;
}

export interface SaveCommitDecision {
  sameActiveFile: boolean;
  sameEditRevision: boolean;
  canClearDirtyAndDeleted: boolean;
}

export function evaluateSaveCommit(
  snapshot: SaveCommitSnapshot,
  current: SaveCommitCurrentState
): SaveCommitDecision {
  const sameActiveFile =
    current.activeFilePath !== null &&
    pathsEqual(current.activeFilePath, snapshot.targetPath);
  const sameEditRevision =
    sameActiveFile && current.editRevision === snapshot.editRevision;
  return {
    sameActiveFile,
    sameEditRevision,
    canClearDirtyAndDeleted: sameActiveFile && sameEditRevision,
  };
}

/**
 * Single-flight workspace scan coordinator:
 * - At most 1 in-flight scan for the active workspace root
 * - At most 1 coalesced trailing rescan flag if refreshes arrive during a scan
 * - Switching roots invalidates older generations so stale root results/errors never commit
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
  forceSetTree: boolean;
  isLoad: boolean;
  promise: Promise<boolean>;
}

export class WorkspaceScanCoordinator {
  private generation = 0;
  private activeRootKey: string | null = null;
  private inFlight: ScanSlot | null = null;
  private readonly hooks: WorkspaceScanCoordinatorHooks;

  constructor(hooks: WorkspaceScanCoordinatorHooks) {
    this.hooks = hooks;
  }

  async load(rootPath: string): Promise<boolean> {
    const rootKey = normalizeFsPath(rootPath);
    const gen = ++this.generation;
    this.activeRootKey = rootKey;
    return this.startSlot(gen, rootPath, rootKey, true, true);
  }

  async refresh(rootPath: string): Promise<boolean> {
    const rootKey = normalizeFsPath(rootPath);
    if (
      this.inFlight &&
      this.inFlight.rootKey === rootKey &&
      this.inFlight.gen === this.generation
    ) {
      this.inFlight.pendingRescan = true;
      return this.inFlight.promise;
    }

    if (this.activeRootKey !== rootKey) {
      this.generation += 1;
      this.activeRootKey = rootKey;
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
          try {
            const tree = await this.hooks.scan(slot.rootPath);
            if (slot.gen !== this.generation) {
              return false;
            }
            if (!currentIsLoad) {
              const curWs = this.hooks.getCurrentWorkspace();
              if (!curWs || !pathsEqual(curWs, slot.rootPath)) {
                return false;
              }
            }
            this.hooks.onSuccess(slot.rootPath, tree, {
              forceSetTree: currentForce,
              isLoad: currentIsLoad,
            });
            lastOk = true;
          } catch (err) {
            if (slot.gen !== this.generation) {
              return false;
            }
            if (!currentIsLoad) {
              const curWs = this.hooks.getCurrentWorkspace();
              if (!curWs || !pathsEqual(curWs, slot.rootPath)) {
                return false;
              }
            }
            this.hooks.onError(slot.rootPath, err, { isLoad: currentIsLoad });
            lastOk = false;
            if (currentIsLoad) {
              const fallbackWs = this.hooks.getCurrentWorkspace();
              this.activeRootKey = fallbackWs ? normalizeFsPath(fallbackWs) : null;
              return false;
            }
          }
          currentForce = false;
          currentIsLoad = false;
        } while (slot.pendingRescan && slot.gen === this.generation);

        return lastOk;
      } finally {
        if (this.inFlight === slot) {
          this.inFlight = null;
        }
      }
    })();

    this.inFlight = slot;
    return slot.promise;
  }
}

/**
 * Coordinated lifecycle session for workspace watcher + event subscription + calibration scan.
 * Enforces P1-01 (paired watch/unwatch token even when disposed before watch resolves) and
 * P1-02 (subscribe -> watch -> calibration snapshot scan, unified degraded fallback).
 */
export interface WorkspaceWatchSessionOptions {
  rootPath: string;
  pollIntervalMs?: number;
  subscribeChanged: (
    handler: (payload: WorkspaceChangedEventPayload) => void
  ) => Promise<() => void>;
  subscribeError: (
    handler: (payload: WorkspaceWatchErrorEventPayload) => void
  ) => Promise<() => void>;
  watchWorkspace: (rootPath: string) => Promise<number>;
  unwatchWorkspace: (watchId: number) => Promise<boolean | void>;
  isDocumentVisible: () => boolean;
  getCurrentWorkspace: () => string | null;
  onRefreshNeeded: (rootPath: string) => void | Promise<unknown>;
  onDegraded: (degraded: WorkspaceWatchDegraded) => void;
  onHealthy: (rootPath: string) => void;
  onUnwatchError?: (err: unknown) => void;
  setIntervalFn?: (fn: () => void, ms: number) => ReturnType<typeof setInterval>;
  clearIntervalFn?: (id: ReturnType<typeof setInterval>) => void;
}

export interface WorkspaceWatchSessionHandle {
  ready: Promise<void>;
  dispose: () => void;
}

export function startWorkspaceWatchSession(
  opts: WorkspaceWatchSessionOptions
): WorkspaceWatchSessionHandle {
  const pollMs = opts.pollIntervalMs ?? 2500;
  const setIntervalFn = opts.setIntervalFn ?? setInterval;
  const clearIntervalFn = opts.clearIntervalFn ?? clearInterval;

  let disposed = false;
  let watchToken: number | null = null;
  let unlistenChanged: (() => void) | null = null;
  let unlistenError: (() => void) | null = null;
  let pollTimer: ReturnType<typeof setInterval> | null = null;

  const stopPolling = () => {
    if (pollTimer !== null) {
      clearIntervalFn(pollTimer);
      pollTimer = null;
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
        }
      }, pollMs);
    }
  };

  const ready = (async () => {
    // Step 1: Subscribe to watcher events BEFORE starting native watcher (closes P1-02 gap)
    try {
      const fnChanged = await opts.subscribeChanged((payload) => {
        if (disposed) return;
        if (
          watchToken !== null &&
          payload.watchId !== undefined &&
          payload.watchId !== watchToken
        ) {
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
        if (
          watchToken !== null &&
          payload.watchId !== undefined &&
          payload.watchId !== watchToken
        ) {
          return;
        }
        const curWs = opts.getCurrentWorkspace();
        if (!curWs || !pathsEqual(payload.rootPath, curWs)) {
          return;
        }
        const classified = classifyWorkspaceWatchError(
          payload.message,
          payload.kind
        );
        enterDegraded(
          classified.kind,
          `工作区监听异常（已降级为定时轮询）：${classified.message}`
        );
        if (classified.kind === "not_found") {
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
    stopPolling();
    opts.onHealthy(opts.rootPath);

    // Step 3: Run calibration snapshot scan AFTER watch is active so zero events are missed (P1-02)
    await opts.onRefreshNeeded(opts.rootPath);
  })();

  return {
    ready,
    dispose: () => {
      if (disposed) return;
      disposed = true;
      stopPolling();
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
  sep: string,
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
  const isPosixRoot = parentPath === "/";
  const cleanParent = isPosixRoot ? "" : parentPath.replace(/[\\/]+$/, "");
  const dirPath = isPosixRoot
    ? `/${dirName}`
    : cleanParent
    ? `${cleanParent}${sep}${dirName}`
    : dirName;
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
      sep,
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
      sep,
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

  const sep =
    workspacePath.includes("/") && !workspacePath.includes("\\") ? "/" : "\\";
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
    sep,
    ghostFile
  );
}
