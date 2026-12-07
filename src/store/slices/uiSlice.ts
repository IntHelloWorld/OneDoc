import type { AppState, StoreGet, StoreSet } from "../types";
import {
  cancelAutoSaveTimer,
  loadAutoSaveEnabled,
  persistAutoSaveEnabled,
  scheduleAutoSaveIfNeeded,
} from "../services/autoSaveController";
import {
  loadRenderEnginePreference,
  persistRenderEnginePreference,
} from "../services/renderPreference";

export type UiSlice = Pick<
  AppState,
  | "viewMode"
  | "zoom"
  | "autoSaveEnabled"
  | "lastSavedAt"
  | "pendingSwitchNode"
  | "scrollToBlockId"
  | "findReplaceOpen"
  | "findReplaceMode"
  | "findQuery"
  | "replaceQuery"
  | "sidebarTab"
  | "printRequestedNonce"
  | "styleStudioOpen"
  | "templateStudioContext"
  | "settingsOpen"
  | "renderEnginePreference"
  | "toast"
  | "showToast"
  | "clearToast"
  | "setViewMode"
  | "setZoom"
  | "setStyleStudioOpen"
  | "openTemplateStudio"
  | "closeTemplateStudio"
  | "setSettingsOpen"
  | "setRenderEnginePreference"
  | "setSidebarTab"
  | "requestScrollToBlock"
  | "triggerPrintFallback"
  | "setAutoSaveEnabled"
  | "setFindReplaceOpen"
  | "setFindQuery"
  | "setReplaceQuery"
>;

export function createUiSlice(set: StoreSet, get: StoreGet): UiSlice {
  return {
    viewMode: "preview",
    zoom: 0.92,
    autoSaveEnabled: loadAutoSaveEnabled(),
    lastSavedAt: null,
    pendingSwitchNode: null,
    scrollToBlockId: null,
    findReplaceOpen: false,
    findReplaceMode: "find",
    findQuery: "",
    replaceQuery: "",
    sidebarTab: "files",
    printRequestedNonce: 0,
    styleStudioOpen: false,
    templateStudioContext: null,
    settingsOpen: false,
    renderEnginePreference: loadRenderEnginePreference(),
    toast: null,

  showToast: (type, text) => {
    const id = Date.now();
    set({ toast: { id, type, text } });
    setTimeout(() => {
      if (get().toast?.id === id) {
        set({ toast: null });
      }
    }, 4500);
  },

  clearToast: () => set({ toast: null }),

  setViewMode: (viewMode) => set({ viewMode }),
  setZoom: (zoom) => set({ zoom: Math.max(0.55, Math.min(1.6, zoom)) }),
  setStyleStudioOpen: (styleStudioOpen) =>
    set((state) => ({
      styleStudioOpen,
      templateStudioContext: styleStudioOpen
        ? state.templateStudioContext ?? { mode: "tune_active_doc" }
        : null,
    })),
  openTemplateStudio: (context) =>
    set({
      styleStudioOpen: true,
      templateStudioContext: context ?? { mode: "tune_active_doc" },
    }),
  closeTemplateStudio: () =>
    set({
      styleStudioOpen: false,
      templateStudioContext: null,
    }),
  setSettingsOpen: (settingsOpen) => set({ settingsOpen }),
  setRenderEnginePreference: (renderEnginePreference) => {
    persistRenderEnginePreference(renderEnginePreference);
    set({ renderEnginePreference });
  },
  setSidebarTab: (sidebarTab) => set({ sidebarTab }),

  requestScrollToBlock: (blockId) =>
    set({ scrollToBlockId: { id: blockId, nonce: Date.now() + Math.random() } }),

  triggerPrintFallback: () =>
    set((state) => ({ printRequestedNonce: state.printRequestedNonce + 1 })),

  setAutoSaveEnabled: (enabled) => {
    try {
      persistAutoSaveEnabled(enabled);
    } catch {
      // ignore
    }
    set({ autoSaveEnabled: enabled });
    if (enabled) {
      scheduleAutoSaveIfNeeded(get);
    } else {
      cancelAutoSaveTimer();
    }
  },

  setFindReplaceOpen: (open, mode) =>
    set((state) => ({
      findReplaceOpen: open,
      findReplaceMode: mode ?? state.findReplaceMode,
    })),

  setFindQuery: (findQuery) => set({ findQuery }),
  setReplaceQuery: (replaceQuery) => set({ replaceQuery }),
  };
}
