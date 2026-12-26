import { isMultiBodyWriting } from "../../lib/writingPolicy";
import { BUILTIN_STYLE_PRESETS } from "../../presets/stylePresets";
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
  setStyleStudioOpen: (styleStudioOpen) => {
    if (styleStudioOpen && !get().styleStudioOpen && isMultiBodyWriting(get())) {
      get().openTemplateStudio({ mode: "edit_library" });
      return;
    }
    set((state) => ({
      styleStudioOpen,
      pendingCreateFromTemplate: styleStudioOpen ? state.pendingCreateFromTemplate : null,
      templateStudioContext: styleStudioOpen
        ? state.templateStudioContext ?? { mode: "tune_active_doc" }
        : null,
    }));
  },
  openTemplateStudio: (context) => {
    const state = get();
    const { dotxTemplates, templateSnapshot } = state;
    const multiBody = isMultiBodyWriting(state);
    const target = normalizeStudioContext(context);
    // With no target Studio otherwise resolves the current snapshot or a
    // same-ID library row, neither of which is editable for multi-body files.
    if (target.mode === "edit_library" && !target.templateId &&
        (multiBody || dotxTemplates.some(t => t.id === templateSnapshot.id && t.sourceKind === "multibody_master"))) {
      const base = BUILTIN_STYLE_PRESETS.find(p => p.id !== templateSnapshot.id && !dotxTemplates.some(t => t.id === p.id));
      if (!base) {
        state.showToast("info", "未找到可用的内置模板。");
        return;
      }
      target.templateId = base.id;
      target.intent = "browse_builtin";
    }
    const entry = dotxTemplates.find(t => t.id === target.templateId);
    const installedMaster = entry?.sourceKind === "multibody_master";
    if (installedMaster ? target.mode !== "edit_library" || !!target.sourceDocxPath ||
          (target.intent !== undefined && target.intent !== "edit_saved_template")
        : multiBody && (target.mode === "tune_active_doc" || target.templateId === templateSnapshot.id ||
          (target.mode === "edit_library" && !entry && !BUILTIN_STYLE_PRESETS.some(p => p.id === target.templateId)))) {
      state.showToast("info", "请从模板库打开已保存的多正文模板，不能改写当前文档的模板快照。");
      return;
    }
    set({
      styleStudioOpen: true,
      pendingCreateFromTemplate: null,
      templateStudioContext: target,
    });
  },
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
