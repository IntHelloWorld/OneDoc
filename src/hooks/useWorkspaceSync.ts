import { useEffect, useRef } from "react";
import { isMultiBodyWriting } from "../lib/writingPolicy";
import { bindAgentStoreLifecycle, initPiSidecar } from "../lib/agent";
import { isTauriRuntime } from "../lib/tauri/runtime";
import {
  getWorkspaceWatchStatus,
  subscribeWorkspaceChanged,
  subscribeWorkspaceWatchError,
  unwatchWorkspace,
  watchWorkspace,
} from "../lib/tauri/workspaceApi";
import {
  startWorkspaceWatchSession,
  type WorkspaceWatchSessionHandle,
} from "../lib/workspace";
import { useAppStore } from "../store/useAppStore";

/**
 * Sole owner of workspace startup hydration, native file-system watch lifecycle,
 * window focus/visibility refresh, dirty beforeunload protection, and non-Tauri print fallback.
 */
export function useWorkspaceSync(): void {
  const watchSessionRef = useRef<WorkspaceWatchSessionHandle | null>(null);

  const workspacePath = useAppStore((s) => s.workspacePath);
  const workspaceWatchNonce = useAppStore((s) => s.workspaceWatchNonce);
  const isDirty = useAppStore((s) => s.isDirty);
  const odCorruptError = useAppStore((s) => s.odCorruptError);
  const printRequestedNonce = useAppStore((s) => s.printRequestedNonce);
  const initInstalledStyles = useAppStore((s) => s.initInstalledStyles);
  const loadWorkspace = useAppStore((s) => s.loadWorkspace);

  useEffect(() => {
    const unbindAgentLifecycle = bindAgentStoreLifecycle();
    if (isTauriRuntime()) {
      void initPiSidecar();
      void initInstalledStyles().finally(() => {
        if (workspacePath) {
          void loadWorkspace(workspacePath);
        }
      });
    } else {
      void initInstalledStyles();
    }
    return () => {
      unbindAgentLifecycle();
    };
  }, []);

  useEffect(() => {
    if (!isTauriRuntime()) return;

    let disposed = false;
    let focusRefreshTimer: number | null = null;

    const scheduleFocusRefresh = () => {
      if (disposed) return;
      if (!useAppStore.getState().workspacePath) return;
      if (focusRefreshTimer !== null) {
        window.clearTimeout(focusRefreshTimer);
      }
      focusRefreshTimer = window.setTimeout(() => {
        focusRefreshTimer = null;
        if (!disposed && useAppStore.getState().workspacePath) {
          void watchSessionRef.current?.checkHealth();
          void useAppStore.getState().refreshFileTree();
        }
      }, 120);
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        scheduleFocusRefresh();
      }
    };

    window.addEventListener("focus", scheduleFocusRefresh);
    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      disposed = true;
      if (focusRefreshTimer !== null) {
        window.clearTimeout(focusRefreshTimer);
      }
      window.removeEventListener("focus", scheduleFocusRefresh);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, []);

  useEffect(() => {
    if (!isTauriRuntime()) return;

    if (!workspacePath) {
      if (useAppStore.getState().workspaceWatchDegraded !== null) {
        useAppStore.getState().setWorkspaceWatchDegraded(null);
      }
      return;
    }

    const session = startWorkspaceWatchSession({
      rootPath: workspacePath,
      subscribeChanged: subscribeWorkspaceChanged,
      subscribeError: subscribeWorkspaceWatchError,
      watchWorkspace,
      unwatchWorkspace,
      getWatchStatus: getWorkspaceWatchStatus,
      isDocumentVisible: () => document.visibilityState === "visible",
      getCurrentWorkspace: () => useAppStore.getState().workspacePath,
      onRefreshNeeded: () => useAppStore.getState().refreshFileTree(),
      onDegraded: (degraded) => {
        console.error("[OneDoc] workspace watcher degraded:", degraded);
        useAppStore.getState().setWorkspaceWatchDegraded(degraded);
      },
      onHealthy: () => {
        if (useAppStore.getState().workspaceWatchDegraded !== null) {
          useAppStore.getState().setWorkspaceWatchDegraded(null);
        }
      },
      onRebuildNeeded: () => {
        useAppStore.getState().retryWorkspaceWatch();
      },
      onUnwatchError: (err) => {
        console.error("[OneDoc] unwatchWorkspace failed:", err);
      },
    });
    watchSessionRef.current = session;

    return () => {
      if (watchSessionRef.current === session) {
        watchSessionRef.current = null;
      }
      session.dispose();
    };
  }, [workspacePath, workspaceWatchNonce]);

  useEffect(() => {
    if (!isDirty && !odCorruptError) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      const state = useAppStore.getState();
      if (odCorruptError || state.activeNativeTemplate?.multiBody?.dirty) {
        state.flushOdRecoveryDraft();
      }
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [isDirty, odCorruptError]);

  useEffect(() => {
    if (printRequestedNonce > 0 && !isTauriRuntime()) {
      const timer = window.setTimeout(() => {
        if (!isMultiBodyWriting(useAppStore.getState())) window.print();
      }, 60);
      return () => window.clearTimeout(timer);
    }
  }, [printRequestedNonce]);
}
