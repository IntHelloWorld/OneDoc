import { useEffect, useRef, useState } from "react";
import { AlertCircle, CheckCircle2, Info, X } from "lucide-react";
import { AgentPanel } from "./components/AgentPanel";
import { DocumentCanvas } from "./components/canvas/DocumentCanvas";
import { FileTreeSidebar } from "./components/sidebar/FileTreeSidebar";
import { SettingsModal } from "./components/SettingsModal";
import { StyleRoleMappingModal } from "./components/docx/StyleRoleMappingModal";
import { StyleStudioModal } from "./components/StyleStudioModal";
import { TitleBar } from "./components/titlebar/TitleBar";
import { UnsavedChangesModal } from "./components/UnsavedChangesModal";
import { bindAgentStoreLifecycle, initPiSidecar } from "./lib/agentEngine";
import {
  getWorkspaceWatchStatus,
  isTauriRuntime,
  subscribeWorkspaceChanged,
  subscribeWorkspaceWatchError,
  unwatchWorkspace,
  watchWorkspace,
} from "./lib/tauriBridge";
import {
  startWorkspaceWatchSession,
  type WorkspaceWatchSessionHandle,
} from "./lib/workspaceSync";
import { useAppStore } from "./store/useAppStore";

export default function App() {
  const [promptSignal, setPromptSignal] = useState<{
    nonce: number;
    blockId: string;
  } | null>(null);
  const watchSessionRef = useRef<WorkspaceWatchSessionHandle | null>(null);

  const toast = useAppStore((s) => s.toast);
  const clearToast = useAppStore((s) => s.clearToast);
  const workspacePath = useAppStore((s) => s.workspacePath);
  const workspaceWatchNonce = useAppStore((s) => s.workspaceWatchNonce);
  const activeFileKind = useAppStore((s) => s.activeFileKind);
  const isDirty = useAppStore((s) => s.isDirty);
  const odCorruptError = useAppStore((s) => s.odCorruptError);
  const printRequestedNonce = useAppStore((s) => s.printRequestedNonce);
  const initInstalledStyles = useAppStore((s) => s.initInstalledStyles);
  const loadWorkspace = useAppStore((s) => s.loadWorkspace);
  const saveActiveFile = useAppStore((s) => s.saveActiveFile);
  const undo = useAppStore((s) => s.undo);
  const redo = useAppStore((s) => s.redo);
  const setFindReplaceOpen = useAppStore((s) => s.setFindReplaceOpen);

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
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const key = e.key.toLowerCase();

      if (key === "s") {
        e.preventDefault();
        void saveActiveFile();
        return;
      }

      if (key === "f" && !e.shiftKey) {
        if (activeFileKind !== "docx" && activeFileKind !== "pdf") {
          e.preventDefault();
          setFindReplaceOpen(true, "find");
        }
        return;
      }

      if (key === "h" && !e.shiftKey) {
        if (activeFileKind !== "docx" && activeFileKind !== "pdf") {
          e.preventDefault();
          setFindReplaceOpen(true, "replace");
        }
        return;
      }

      const targetEl = e.target as HTMLElement | null;
      const tag = targetEl?.tagName;
      const isEditable =
        tag === "INPUT" ||
        tag === "TEXTAREA" ||
        Boolean(targetEl?.isContentEditable) ||
        Boolean(targetEl?.closest?.(".cm-editor"));

      if (isEditable) return;

      if (key === "z" && !e.shiftKey) {
        e.preventDefault();
        undo();
      } else if (key === "y" || (key === "z" && e.shiftKey)) {
        e.preventDefault();
        redo();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeFileKind, saveActiveFile, undo, redo, setFindReplaceOpen]);

  useEffect(() => {
    if (!isDirty && !odCorruptError) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (odCorruptError) {
        useAppStore.getState().flushOdRecoveryDraft();
      }
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [isDirty, odCorruptError]);

  useEffect(() => {
    if (printRequestedNonce > 0 && !isTauriRuntime()) {
      const timer = window.setTimeout(() => window.print(), 60);
      return () => window.clearTimeout(timer);
    }
  }, [printRequestedNonce]);

  return (
    <div className="h-screen w-screen flex flex-col overflow-hidden bg-[#FAFAFB] text-zinc-900 antialiased">
      <TitleBar />

      <div className="flex-1 min-h-0 flex overflow-hidden">
        <FileTreeSidebar />
        <DocumentCanvas
          onFocusPromptForBlock={(blockId) =>
            setPromptSignal({ nonce: Date.now(), blockId })
          }
        />
        <AgentPanel externalPromptSignal={promptSignal} />
      </div>

      <StyleStudioModal />
      <StyleRoleMappingModal />
      <SettingsModal />
      <UnsavedChangesModal />

      {toast && (
        <div
          key={toast.id}
          role="status"
          aria-live="polite"
          className="no-print fixed bottom-10 left-1/2 -translate-x-1/2 z-[60] pointer-events-none px-4 max-w-[92vw]"
        >
          <div
            className={`pointer-events-auto animate-toast-in flex items-center gap-2.5 pl-2.5 pr-2 py-2 rounded-xl bg-zinc-900/95 backdrop-blur-md text-zinc-50 border shadow-[0_12px_32px_-8px_rgba(15,23,42,0.35),0_1px_3px_rgba(15,23,42,0.2)] text-xs font-medium ${
              toast.type === "error"
                ? "border-rose-500/35"
                : toast.type === "success"
                ? "border-emerald-500/25"
                : "border-zinc-700/80"
            }`}
          >
            <span
              className={`w-5 h-5 rounded-full flex items-center justify-center shrink-0 ${
                toast.type === "success"
                  ? "bg-emerald-500/15 text-emerald-400"
                  : toast.type === "error"
                  ? "bg-rose-500/15 text-rose-400"
                  : "bg-indigo-500/20 text-indigo-300"
              }`}
            >
              {toast.type === "success" ? (
                <CheckCircle2 className="w-3.5 h-3.5" />
              ) : toast.type === "error" ? (
                <AlertCircle className="w-3.5 h-3.5" />
              ) : (
                <Info className="w-3.5 h-3.5" />
              )}
            </span>
            <span className="max-w-md truncate leading-snug text-zinc-100">
              {toast.text}
            </span>
            <button
              type="button"
              onClick={clearToast}
              aria-label="关闭通知"
              className="ml-0.5 p-1 rounded-lg text-zinc-400 hover:text-white hover:bg-white/10 transition-colors cursor-pointer shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
