import type { WorkspaceWatchStatus } from "../../types/workspace.ts";
import { pathsEqual } from "../pathUtils.ts";
import { classifyWorkspaceWatchError } from "./rules.ts";
import type {
  WorkspaceChangedEventPayload,
  WorkspaceErrorKind,
  WorkspaceWatchDegraded,
  WorkspaceWatchErrorEventPayload,
} from "./types.ts";

/**
 * Coordinated lifecycle session for workspace watcher + event subscription + calibration scan + health check.
 * Enforces P1-01 (paired watch/unwatch token), P1-02 (subscribe -> watch -> calibration), and M03
 * (preserve startup-phase runtime errors per token, verify active status before clearing degraded state,
 * and detect detached backend handles via `getWatchStatus` to degrade and rebuild).
 */
export type TimerHandle = ReturnType<typeof setInterval> | number;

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
  setIntervalFn?: (fn: () => void, ms: number) => TimerHandle;
  clearIntervalFn?: (id: TimerHandle) => void;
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
  let pollTimer: TimerHandle | null = null;
  let healthTimer: TimerHandle | null = null;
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

  const checkHealthInternal = (
    triggerRefreshOnDetach: boolean
  ): Promise<boolean> => {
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
