import { isTauriRuntime } from "../../lib/tauriBridge";
import { canScheduleAutoSave } from "../../lib/workspaceSync";
import type { AppState } from "../types";

export const STORAGE_AUTOSAVE_KEY = "onedoc.autoSaveEnabled.v1";

let autoSaveTimer: ReturnType<typeof setTimeout> | null = null;

export function cancelAutoSaveTimer(): void {
  if (autoSaveTimer !== null) {
    clearTimeout(autoSaveTimer);
    autoSaveTimer = null;
  }
}

export function loadAutoSaveEnabled(): boolean {
  try {
    const raw = localStorage.getItem(STORAGE_AUTOSAVE_KEY);
    if (raw === "false") return false;
  } catch {
    // ignore storage errors
  }
  return true;
}

export function persistAutoSaveEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(STORAGE_AUTOSAVE_KEY, String(enabled));
  } catch {
    // ignore
  }
}

export function scheduleAutoSaveIfNeeded(get: () => AppState): void {
  cancelAutoSaveTimer();
  const state = get();
  if (!canScheduleAutoSave({ ...state, isTauri: isTauriRuntime() })) {
    return;
  }
  autoSaveTimer = setTimeout(() => {
    autoSaveTimer = null;
    const latest = get();
    if (canScheduleAutoSave({ ...latest, isTauri: isTauriRuntime() })) {
      void latest.saveActiveFile({ silent: true, intent: "auto" });
    }
  }, 1500);
}
