import { isMultiBodyWriting } from "../../lib/writingPolicy";
import type {
  AppState,
  StoreGet,
  StoreSet,
  StudioEntryIntent,
  TemplateStudioContext,
  TemplateStudioMode,
} from "../types";

function resolveModeFromIntent(intent: StudioEntryIntent): TemplateStudioMode {
  switch (intent) {
    case "from_exemplar":
      return "create_from_word";
    case "tune_active_doc":
      return "tune_active_doc";
    case "attach_exemplar":
    case "browse_builtin":
    case "edit_saved_template":
      return "edit_library";
  }
}

function normalizeStudioContext(
  context?: TemplateStudioContext
): TemplateStudioContext {
  if (!context) {
    return { mode: "tune_active_doc" };
  }
  if (context.mode) {
    // Each opening owns a distinct identity, including a reused launch request.
    return { ...context };
  }
  return {
    ...context,
    mode: context.intent
      ? resolveModeFromIntent(context.intent)
      : "tune_active_doc",
  };
}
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
  | "pendingCreateFromTemplate"
  | "scrollToBlockId"
  | "findReplaceOpen"
  | "findReplaceMode"
  | "findQuery"
  | "replaceQuery"
  | "sidebarTab"
  | "printRequestedNonce"
  | "agentPanelOpen"
  | "styleStudioOpen"
  | "templateStudioContext"
  | "settingsOpen"
  | "renderEnginePreference"
  | "toast"
  | "showToast"
  | "clearToast"
  | "setViewMode"
  | "setZoom"
  | "setAgentPanelOpen"
  | "setPendingCreateFromTemplate"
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
    pendingCreateFromTemplate: null,
    scrollToBlockId: null,
    findReplaceOpen: false,
    findReplaceMode: "find",
    findQuery: "",
    replaceQuery: "",
    sidebarTab: "files",
    printRequestedNonce: 0,
    agentPanelOpen: true,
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
  setAgentPanelOpen: (open) =>
    set((state) => ({
      agentPanelOpen:
        typeof open === "function" ? open(state.agentPanelOpen) : open,
    })),
  setPendingCreateFromTemplate: (pendingCreateFromTemplate) =>
    set({ pendingCreateFromTemplate }),
  setStyleStudioOpen: (styleStudioOpen) =>
    set((state) => ({
      styleStudioOpen,
      pendingCreateFromTemplate: styleStudioOpen ? state.pendingCreateFromTemplate : null,
      templateStudioContext: styleStudioOpen
        ? state.templateStudioContext ?? { mode: "tune_active_doc" }
        : null,
    })),
  openTemplateStudio: (context) =>
    set({
      styleStudioOpen: true,
      pendingCreateFromTemplate: null,
      templateStudioContext: normalizeStudioContext(context),
    }),
  closeTemplateStudio: () =>
    set({
      styleStudioOpen: false,
      pendingCreateFromTemplate: null,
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

  triggerPrintFallback: () => {
    if (!isMultiBodyWriting(get())) set(state => ({ printRequestedNonce: state.printRequestedNonce + 1 }));
  },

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
