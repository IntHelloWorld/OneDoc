import { useEffect } from "react";
import { useAppStore } from "../store/useAppStore";
import { isMultiBodyWriting } from "../lib/writingPolicy";

/**
 * Registers global keyboard shortcuts: Ctrl/Cmd+S (save), Ctrl/Cmd+F/H (find/replace),
 * and Ctrl/Cmd+Z / Ctrl/Cmd+Y / Ctrl/Cmd+Shift+Z (undo/redo outside editable inputs).
 */
export function useGlobalShortcuts(): void {
  const activeFileKind = useAppStore((s) => s.activeFileKind);
  const saveActiveFile = useAppStore((s) => s.saveActiveFile);
  const undo = useAppStore((s) => s.undo);
  const redo = useAppStore((s) => s.redo);
  const setFindReplaceOpen = useAppStore((s) => s.setFindReplaceOpen);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (useAppStore.getState().styleStudioOpen) return;
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const key = e.key.toLowerCase();
      if (isMultiBodyWriting(useAppStore.getState())) {
        if (e.defaultPrevented || e.isComposing) return;
        const session = useAppStore.getState().activeNativeTemplate?.multiBody;
        if (document.querySelector('[role="dialog"][aria-modal="true"],[data-writer-inline]')) {
          if (key === "s" || key === "p") e.preventDefault();
          return;
        }
        if ((key === "z" || key === "y") && (e.target as HTMLElement)?.matches?.("input,textarea")) return;
        if (["s", "p", "f", "h", "z", "y"].includes(key)) e.preventDefault();
        if (key === "f" || key === "h") setFindReplaceOpen(true, key === "f" ? "find" : "replace");
        if (!session || session.recovery || session.recoveryIssue || session.pending) return;
        if (key === "p") useAppStore.getState().requestMultiBodyOutput("print");
        if (key === "z" && !e.shiftKey && session.canUndo) void undo();
        if ((key === "y" || (key === "z" && e.shiftKey)) && session.canRedo) void redo();
        if (key === "s") void saveActiveFile({ saveAs: e.shiftKey });
        return;
      }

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
}
