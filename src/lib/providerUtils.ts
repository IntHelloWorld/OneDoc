import type {
  LlmApiProtocol,
  ProviderCatalogItem,
  ProviderConfig,
  ProviderMode,
  ThinkingLevel,
} from "../types/agent";

export const STORAGE_PROVIDER_KEY = "onedoc.providerConfig.v1";
export const STORAGE_CUSTOM_ENDPOINT_DRAFT_KEY =
  "onedoc.customEndpointDraft.v1";

export interface CustomEndpointDraft {
  name: string;
  api: LlmApiProtocol;
  baseUrl: string;
  apiKey: string;
  model: string;
  temperature: number;
  thinkingLevel: ThinkingLevel;
}

export const DEFAULT_CUSTOM_ENDPOINT_DRAFT: CustomEndpointDraft = {
  name: "本地 Ollama",
  api: "openai-completions",
  baseUrl: "http://127.0.0.1:11434/v1",
  apiKey: "",
  model: "qwen2.5:14b",
  temperature: 0.4,
  thinkingLevel: "off",
};

export function loadSavedCustomEndpointDraft(
  fallback?: Partial<CustomEndpointDraft>
): CustomEndpointDraft {
  const base: CustomEndpointDraft = {
    ...DEFAULT_CUSTOM_ENDPOINT_DRAFT,
    ...fallback,
  };
  try {
    const raw = localStorage.getItem(STORAGE_CUSTOM_ENDPOINT_DRAFT_KEY);
    if (!raw) return base;
    const parsed = JSON.parse(raw) as Partial<CustomEndpointDraft>;
    return {
      ...base,
      ...parsed,
    };
  } catch {
    return base;
  }
}

export function saveCustomEndpointDraft(draft: CustomEndpointDraft): void {
  try {
    localStorage.setItem(
      STORAGE_CUSTOM_ENDPOINT_DRAFT_KEY,
      JSON.stringify(draft)
    );
  } catch {
    // ignore storage write failures
  }
}

export function isLocalCustomUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  let hostname = "";
  try {
    const withScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)
      ? trimmed
      : `http://${trimmed}`;
    hostname = new URL(withScheme).hostname.toLowerCase();
  } catch {
    const m = trimmed
      .replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//, "")
      .match(/^(\[[^\]]+\]|[^/:?#]+)/);
    hostname = (m?.[1] ?? "").toLowerCase();
  }
  hostname = hostname.replace(/^\[|\]$/g, "");
  if (!hostname) return false;
  if (
    hostname === "localhost" ||
    hostname === "127.0.0.1" ||
    hostname === "::1" ||
    hostname === "0.0.0.0" ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".local")
  ) {
    return true;
  }
  const ipv4 = hostname.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const a = Number(ipv4[1]);
    const b = Number(ipv4[2]);
    if (a === 10) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 127) return true;
  }
  return false;
}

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
}

export function isProviderConfigReady(
  cfg: ProviderConfig,
  catalog: ProviderCatalogItem[]
): boolean {
  return describeActiveProvider(cfg, catalog).ready;
}

export function describeActiveProvider(
  cfg: ProviderConfig,
  catalog: ProviderCatalogItem[]
): ActiveProviderDescription {
  const channelLabel = getProviderChannelLabel(cfg.mode);
  const hasModel = Boolean(cfg.model?.trim());

  if (cfg.mode === "oauth") {
    const cat = catalog.find((p) => p.id === cfg.id);
    const providerTitle = cat?.oauthName || cat?.name || cfg.name || cfg.id;
    const authed = Boolean(cat?.oauthAuthenticated);
    const ready = Boolean(hasModel && authed);
    return {
      channelLabel,
      providerTitle,
      authSourceLabel: authed ? "OAuth 订阅凭证" : "未登录订阅账号",
      ready,
      statusLabel: ready ? "已就绪" : "待登录",
    };
  }

  if (cfg.mode === "apikey") {
    const cat = catalog.find((p) => p.id === cfg.id);
    const providerTitle = cat?.name || cfg.name || cfg.id;
    let authSourceLabel = "未配置 API Key";
    if (cat?.hasStoredApiKey) {
      authSourceLabel = "本地 API Key";
    } else if (cat?.envAuthSource) {
      authSourceLabel = `环境变量 ${cat.envAuthSource}`;
    }
    const ready = Boolean(hasModel && cat?.apiKeyAuthenticated);
    return {
      channelLabel,
      providerTitle,
      authSourceLabel,
      ready,
      statusLabel: ready ? "已就绪" : "待配置",
    };
  }

  const providerTitle = cfg.name?.trim() || "私有端点";
  const trimmedUrl = cfg.baseUrl?.trim() || "";
  const hasKey = Boolean(cfg.apiKey?.trim());
  const isLocal = isLocalCustomUrl(trimmedUrl);

  let authSourceLabel = "未填写 API Key";
  if (!trimmedUrl) {
    authSourceLabel = "未填写 Base URL";
  } else if (hasKey) {
    authSourceLabel = "自定义 API Key";
  } else if (isLocal) {
    authSourceLabel = "本地免密直连";
  }

  const ready = Boolean(trimmedUrl && hasModel && (hasKey || isLocal));
  return {
    channelLabel,
    providerTitle,
    authSourceLabel,
    ready,
    statusLabel: ready ? "已就绪" : "待配置",
  };
}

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
