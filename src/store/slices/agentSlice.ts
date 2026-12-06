import {
  STORAGE_PROVIDER_KEY,
  saveCustomEndpointDraft,
  scrubLegacyCustomDraftApiKey,
} from "../../lib/providerUtils";
import { isCustomApiProtocol } from "../../lib/providerValidation";
import type { ProviderConfig } from "../../types/agent";
import type { AppState, StoreGet, StoreSet } from "../types";
import { loadProviderConfig } from "../services/workspaceHelpers";

export type AgentSlice = Pick<
  AppState,
  | "attachedFiles"
  | "messages"
  | "sessions"
  | "activeSessionId"
  | "isAgentRunning"
  | "activeRequestId"
  | "providerConfig"
  | "piSidecarStatus"
  | "queuedSteerCount"
  | "providerCatalog"
  | "authFilePath"
  | "authFlow"
  | "setProviderConfig"
  | "attachContextFile"
  | "detachContextFile"
  | "addMessage"
  | "updateMessage"
  | "setMessages"
  | "clearMessages"
  | "setSessions"
  | "setActiveSessionId"
  | "setAgentRunning"
  | "setPiSidecarStatus"
  | "setQueuedSteerCount"
  | "setProviderCatalog"
  | "setAuthFlow"
>;

export function createAgentSlice(set: StoreSet, get: StoreGet): AgentSlice {
  return {
    attachedFiles: [],
    messages: [],
    sessions: [],
    activeSessionId: null,
    isAgentRunning: false,
    activeRequestId: null,
    providerConfig: loadProviderConfig(),
    piSidecarStatus: { running: false },
    queuedSteerCount: 0,
    providerCatalog: [],
    authFilePath: "",
    authFlow: null,

  setProviderConfig: (cfg) => {
    const customApi = isCustomApiProtocol(cfg.api)
      ? cfg.api
      : "openai-completions";
    const normalized: ProviderConfig =
      cfg.mode === "custom"
        ? {
            ...cfg,
            api: customApi,
          }
        : {
            ...cfg,
            baseUrl: "",
            apiKey: "",
          };
    try {
      localStorage.setItem(STORAGE_PROVIDER_KEY, JSON.stringify(normalized));
    } catch (err) {
      console.warn("[useAppStore] Failed to persist provider config:", err);
    }
    if (normalized.mode === "custom") {
      saveCustomEndpointDraft({
        name: normalized.name,
        api: customApi,
        baseUrl: normalized.baseUrl,
        model: normalized.model,
        temperature: normalized.temperature,
        thinkingLevel: normalized.thinkingLevel,
      });
    } else {
      scrubLegacyCustomDraftApiKey();
    }
    set({ providerConfig: normalized });
  },

  attachContextFile: (file) => {
    const exists = get().attachedFiles.some((f) => f.path === file.path);
    if (!exists) {
      set({ attachedFiles: [...get().attachedFiles, file] });
    }
  },

  detachContextFile: (path) => {
    set({
      attachedFiles: get().attachedFiles.filter((f) => f.path !== path),
    });
  },

  addMessage: (msg) => set({ messages: [...get().messages, msg] }),

  updateMessage: (id, patch) =>
    set({
      messages: get().messages.map((m) => (m.id === id ? { ...m, ...patch } : m)),
    }),

  setMessages: (messages) => set({ messages }),

  clearMessages: () => set({ messages: [] }),

  setSessions: (sessions) => set({ sessions }),

  setActiveSessionId: (activeSessionId) => set({ activeSessionId }),

  setAgentRunning: (isAgentRunning, requestId = null) =>
    set({ isAgentRunning, activeRequestId: requestId }),

  setPiSidecarStatus: (piSidecarStatus) => set({ piSidecarStatus }),

  setQueuedSteerCount: (queuedSteerCount) => set({ queuedSteerCount }),

  setProviderCatalog: (providerCatalog, authFilePath) =>
    set({ providerCatalog, authFilePath }),

  setAuthFlow: (updater) =>
    set((state) => ({
      authFlow: typeof updater === "function" ? updater(state.authFlow) : updater,
    })),
  };
}
