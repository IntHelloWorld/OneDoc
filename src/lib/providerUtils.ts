import type {
  CustomApiProtocol,
  ProviderCatalogItem,
  ProviderConfig,
  ProviderMode,
  ThinkingLevel,
} from "../types/agent";
import {
  isBrowserSupportedCustomApi,
  isCustomApiProtocol,
  isLocalCustomUrl,
  isThinkingLevel,
  validateHttpBaseUrl,
} from "./providerValidation";

export {
  BUILTIN_API_PROTOCOLS,
  CUSTOM_API_PROTOCOLS,
} from "./providerValidation";

export const STORAGE_PROVIDER_KEY = "onedoc.providerConfig.v1";
export const STORAGE_CUSTOM_ENDPOINT_DRAFT_KEY =
  "onedoc.customEndpointDraft.v1";

/**
 * Non-sensitive custom endpoint draft stored in localStorage.
 * Intentionally excludes `apiKey` so switching away from custom mode never
 * leaves a second plaintext secret copy behind.
 */
export interface CustomEndpointDraft {
  name: string;
  api: CustomApiProtocol;
  baseUrl: string;
  model: string;
  temperature: number;
  thinkingLevel: ThinkingLevel;
}

export const DEFAULT_CUSTOM_ENDPOINT_DRAFT: CustomEndpointDraft = {
  name: "本地 Ollama",
  api: "openai-completions",
  baseUrl: "http://127.0.0.1:11434/v1",
  model: "qwen2.5:14b",
  temperature: 0.4,
  thinkingLevel: "off",
};

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function getDefaultStorage(): StorageLike | null {
  try {
    if (typeof localStorage !== "undefined") {
      return localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

/** Normalizes an untrusted draft payload and strips any disallowed fields such as `apiKey`. */
export function sanitizeCustomEndpointDraft(
  raw: unknown,
  fallback?: Partial<CustomEndpointDraft>
): CustomEndpointDraft {
  const base: CustomEndpointDraft = {
    name: fallback?.name ?? DEFAULT_CUSTOM_ENDPOINT_DRAFT.name,
    api: isCustomApiProtocol(fallback?.api)
      ? fallback.api
      : DEFAULT_CUSTOM_ENDPOINT_DRAFT.api,
    baseUrl: fallback?.baseUrl ?? DEFAULT_CUSTOM_ENDPOINT_DRAFT.baseUrl,
    model: fallback?.model ?? DEFAULT_CUSTOM_ENDPOINT_DRAFT.model,
    temperature:
      typeof fallback?.temperature === "number" &&
      Number.isFinite(fallback.temperature)
        ? fallback.temperature
        : DEFAULT_CUSTOM_ENDPOINT_DRAFT.temperature,
    thinkingLevel: isThinkingLevel(fallback?.thinkingLevel)
      ? fallback.thinkingLevel
      : DEFAULT_CUSTOM_ENDPOINT_DRAFT.thinkingLevel,
  };

  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return base;
  }

  const obj = raw as Record<string, unknown>;
  return {
    name: typeof obj.name === "string" ? obj.name : base.name,
    api: isCustomApiProtocol(obj.api) ? obj.api : base.api,
    baseUrl: typeof obj.baseUrl === "string" ? obj.baseUrl : base.baseUrl,
    model: typeof obj.model === "string" ? obj.model : base.model,
    temperature:
      typeof obj.temperature === "number" && Number.isFinite(obj.temperature)
        ? obj.temperature
        : base.temperature,
    thinkingLevel: isThinkingLevel(obj.thinkingLevel)
      ? obj.thinkingLevel
      : base.thinkingLevel,
  };
}

/**
 * Actively purges any historical plaintext `apiKey` field saved in
 * `onedoc.customEndpointDraft.v1`.
 */
export function scrubLegacyCustomDraftApiKey(
  storage: StorageLike | null = getDefaultStorage()
): boolean {
  if (!storage) return false;
  try {
    const raw = storage.getItem(STORAGE_CUSTOM_ENDPOINT_DRAFT_KEY);
    if (!raw) return false;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return false;
    }
    if (Object.prototype.hasOwnProperty.call(parsed, "apiKey")) {
      const cleaned = sanitizeCustomEndpointDraft(parsed);
      storage.setItem(
        STORAGE_CUSTOM_ENDPOINT_DRAFT_KEY,
        JSON.stringify(cleaned)
      );
      return true;
    }
  } catch (err) {
    console.warn("[providerUtils] Failed to scrub legacy custom draft:", err);
  }
  return false;
}

/** Loads the saved non-sensitive custom endpoint draft and scrubs any legacy plaintext `apiKey`. */
export function loadSavedCustomEndpointDraft(
  fallback?: Partial<CustomEndpointDraft>,
  storage: StorageLike | null = getDefaultStorage()
): CustomEndpointDraft {
  const base = sanitizeCustomEndpointDraft(undefined, fallback);
  if (!storage) return base;
  try {
    const raw = storage.getItem(STORAGE_CUSTOM_ENDPOINT_DRAFT_KEY);
    if (!raw) return base;
    const parsed: unknown = JSON.parse(raw);
    const cleaned = sanitizeCustomEndpointDraft(parsed, fallback);
    if (
      parsed &&
      typeof parsed === "object" &&
      !Array.isArray(parsed) &&
      Object.prototype.hasOwnProperty.call(parsed, "apiKey")
    ) {
      // Rewrite immediately without the legacy plaintext apiKey copy
      try {
        storage.setItem(
          STORAGE_CUSTOM_ENDPOINT_DRAFT_KEY,
          JSON.stringify(sanitizeCustomEndpointDraft(parsed))
        );
      } catch (writeErr) {
        console.warn(
          "[providerUtils] Failed to rewrite scrubbed custom draft:",
          writeErr
        );
      }
    }
    return cleaned;
  } catch {
    return base;
  }
}

/** Persists a sanitized non-sensitive custom endpoint draft to storage. */
export function saveCustomEndpointDraft(
  draft: CustomEndpointDraft,
  storage: StorageLike | null = getDefaultStorage()
): { ok: boolean; error?: string } {
  const sanitized = sanitizeCustomEndpointDraft(draft);
  if (!storage) {
    return { ok: false, error: "localStorage is unavailable" };
  }
  try {
    storage.setItem(
      STORAGE_CUSTOM_ENDPOINT_DRAFT_KEY,
      JSON.stringify(sanitized)
    );
    return { ok: true };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.warn("[providerUtils] Failed to save custom endpoint draft:", err);
    return { ok: false, error: message };
  }
}

/** Returns the localized display label for a provider channel mode. */
export function getProviderChannelLabel(mode: ProviderMode): string {
  switch (mode) {
    case "oauth":
      return "订阅账号";
    case "apikey":
      return "API 配置";
    case "custom":
      return "私有端点";
  }
}

/** Returns the localized display label for a thinking/reasoning level. */
export function getThinkingLevelLabel(level: ThinkingLevel): string {
  switch (level) {
    case "off":
      return "关闭";
    case "low":
      return "轻量";
    case "medium":
      return "均衡";
    case "high":
      return "深度";
  }
}

export interface ActiveProviderDescription {
  channelLabel: string;
  providerTitle: string;
  authSourceLabel: string;
  ready: boolean;
  statusLabel: string;
  probeError?: string;
}

/** Returns whether the active provider configuration is ready to serve requests. */
export function isProviderConfigReady(
  cfg: ProviderConfig,
  catalog: ProviderCatalogItem[],
  isDesktop = true
): boolean {
  return describeActiveProvider(cfg, catalog, isDesktop).ready;
}

/** Summarizes the active provider's channel, auth source, and readiness state for UI display. */
export function describeActiveProvider(
  cfg: ProviderConfig,
  catalog: ProviderCatalogItem[],
  isDesktop = true
): ActiveProviderDescription {
  const channelLabel = getProviderChannelLabel(cfg.mode);
  const hasModel = Boolean(cfg.model?.trim());

  if (cfg.mode === "oauth") {
    const cat = catalog.find((p) => p.id === cfg.id);
    const providerTitle = cat?.oauthName || cat?.name || cfg.name || cfg.id;
    if (!isDesktop) {
      return {
        channelLabel,
        providerTitle,
        authSourceLabel: "仅 Tauri 桌面端可用",
        ready: false,
        statusLabel: "仅桌面端",
      };
    }
    const authed = Boolean(cat?.oauthAuthenticated);
    const probeError = cat?.oauthProbeError;
    const ready = Boolean(hasModel && authed);
    return {
      channelLabel,
      providerTitle,
      authSourceLabel: authed
        ? "OAuth 订阅凭证"
        : probeError
        ? "凭证探测异常"
        : "未登录订阅账号",
      ready,
      statusLabel: ready ? "已就绪" : probeError ? "探测异常" : "待登录",
      ...(probeError ? { probeError } : {}),
    };
  }

  if (cfg.mode === "apikey") {
    const cat = catalog.find((p) => p.id === cfg.id);
    const providerTitle = cat?.name || cfg.name || cfg.id;
    if (!isDesktop) {
      return {
        channelLabel,
        providerTitle,
        authSourceLabel: "仅 Tauri 桌面端可用",
        ready: false,
        statusLabel: "仅桌面端",
      };
    }
    const probeError = cat?.apiKeyProbeError;
    let authSourceLabel = probeError ? "凭证探测异常" : "未配置 API Key";
    if (cat?.hasStoredApiKey) {
      authSourceLabel = "本地 API Key";
    } else if (cat?.envApiKeySource) {
      authSourceLabel = `环境变量 ${cat.envApiKeySource}`;
    } else if (cat?.hasStoredConfig && cat?.ambientAuthSource) {
      authSourceLabel = `本地身份配置 (${cat.ambientAuthSource})`;
    } else if (cat?.hasStoredConfig) {
      authSourceLabel = "本地存储身份配置 (auth.json)";
    } else if (cat?.ambientAuthSource) {
      authSourceLabel = `系统环境身份 (${cat.ambientAuthSource})`;
    }
    const ready = Boolean(hasModel && cat?.apiKeyAuthenticated);
    return {
      channelLabel,
      providerTitle,
      authSourceLabel,
      ready,
      statusLabel: ready ? "已就绪" : probeError ? "探测异常" : "待配置",
      ...(probeError ? { probeError } : {}),
    };
  }

  const providerTitle = cfg.name?.trim() || "私有端点";
  const urlCheck = validateHttpBaseUrl(cfg.baseUrl || "");
  const hasKey = Boolean(cfg.apiKey?.trim());
  const isLocal = urlCheck.normalized
    ? isLocalCustomUrl(urlCheck.normalized)
    : false;

  if (!isDesktop && !isBrowserSupportedCustomApi(cfg.api)) {
    return {
      channelLabel,
      providerTitle,
      authSourceLabel: "浏览器仅支持 OpenAI Completions",
      ready: false,
      statusLabel: "协议受限",
    };
  }

  let authSourceLabel = "未填写 API Key";
  if (!cfg.baseUrl?.trim()) {
    authSourceLabel = "未填写 Base URL";
  } else if (!urlCheck.ok) {
    authSourceLabel = "Base URL 格式无效";
  } else if (hasKey) {
    authSourceLabel = "自定义 API Key";
  } else if (isLocal) {
    authSourceLabel = "本地免密直连";
  }

  const ready = Boolean(
    urlCheck.ok &&
      hasModel &&
      (hasKey || isLocal) &&
      (isDesktop
        ? isCustomApiProtocol(cfg.api)
        : isBrowserSupportedCustomApi(cfg.api))
  );
  return {
    channelLabel,
    providerTitle,
    authSourceLabel,
    ready,
    statusLabel: ready ? "已就绪" : "待配置",
  };
}

/** Compares two provider configs by semantic fields (trimming `baseUrl` and `model`). */
export function areProviderConfigsEqual(
  a: ProviderConfig,
  b: ProviderConfig
): boolean {
  return (
    a.mode === b.mode &&
    a.id === b.id &&
    a.name === b.name &&
    a.api === b.api &&
    a.baseUrl.trim() === b.baseUrl.trim() &&
    a.apiKey === b.apiKey &&
    a.model.trim() === b.model.trim() &&
    a.temperature === b.temperature &&
    a.thinkingLevel === b.thinkingLevel
  );
}
