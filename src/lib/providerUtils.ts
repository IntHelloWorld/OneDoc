import type {
  BuiltinApiProtocol,
  CatalogModelInfo,
  CustomApiProtocol,
  ModelApiProtocol,
  ProviderCatalogItem,
  ProviderConfig,
  ProviderMode,
  ThinkingLevel,
} from "../types/agent";

export const STORAGE_PROVIDER_KEY = "onedoc.providerConfig.v1";
export const STORAGE_CUSTOM_ENDPOINT_DRAFT_KEY =
  "onedoc.customEndpointDraft.v1";

export const CUSTOM_API_PROTOCOLS: readonly CustomApiProtocol[] = [
  "openai-completions",
  "openai-responses",
  "anthropic-messages",
  "google-generative-ai",
];

export const BUILTIN_API_PROTOCOLS: readonly BuiltinApiProtocol[] = [
  ...CUSTOM_API_PROTOCOLS,
  "openai-codex-responses",
  "azure-openai-responses",
  "bedrock-converse-stream",
  "google-vertex",
  "mistral-conversations",
  "pi-messages",
];

/**
 * Browser preview mode (non-Tauri) currently implements OpenAI Chat Completions
 * directly over fetch. Test connection, prompt sending, and Settings UI all
 * enforce this exact protocol boundary.
 */
export const BROWSER_SUPPORTED_CUSTOM_APIS: readonly CustomApiProtocol[] = [
  "openai-completions",
];

export function isCustomApiProtocol(value: unknown): value is CustomApiProtocol {
  return (
    typeof value === "string" &&
    (CUSTOM_API_PROTOCOLS as readonly string[]).includes(value)
  );
}

export function isModelApiProtocol(value: unknown): value is ModelApiProtocol {
  return (
    typeof value === "string" &&
    (BUILTIN_API_PROTOCOLS as readonly string[]).includes(value)
  );
}

export function isBrowserSupportedCustomApi(
  value: unknown
): value is CustomApiProtocol {
  return (
    typeof value === "string" &&
    (BROWSER_SUPPORTED_CUSTOM_APIS as readonly string[]).includes(value)
  );
}

function isThinkingLevel(value: unknown): value is ThinkingLevel {
  return (
    value === "off" ||
    value === "low" ||
    value === "medium" ||
    value === "high"
  );
}

export const DEFAULT_PROVIDER_CONFIG: ProviderConfig = {
  mode: "oauth",
  id: "anthropic",
  name: "Anthropic (Claude Pro/Max)",
  api: "anthropic-messages",
  baseUrl: "",
  apiKey: "",
  model: "claude-sonnet-4-5",
  temperature: 0.4,
  thinkingLevel: "off",
};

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

export interface StoredProviderLoadResult {
  config: ProviderConfig;
  /**
   * True when the stored config is a legacy builtin entry (`mode: "builtin"` or
   * missing `mode` with empty `apiKey` & `baseUrl`) whose final channel
   * (`oauth` vs `apikey`) cannot be determined until `providers_catalog` arrives.
   * No sidecar/remote requests may be sent before migration completes.
   */
  needsCatalogMigration: boolean;
}

/**
 * Pure parser for persisted `onedoc.providerConfig.v1` enforcing the exact
 * legacy migration contract:
 * 1. Explicit legacy `mode: "builtin"` has HIGHEST priority even if leftover
 *    custom `apiKey`/`baseUrl` fields exist; unrelated custom fields are
 *    stripped immediately and catalog migration is flagged.
 * 2. Missing `mode` strictly follows the pre-3-channel contract:
 *    `apiKey || baseUrl` -> `"custom"` (preserving `id + baseUrl` passwordless
 *    endpoints such as Ollama); otherwise legacy builtin migration.
 * 3. Explicit `"oauth"` / `"apikey"` strips any stale `baseUrl`/`apiKey`.
 */
export function parseStoredProviderConfig(
  raw: string | null,
  defaultConfig: ProviderConfig = DEFAULT_PROVIDER_CONFIG
): StoredProviderLoadResult {
  if (!raw || !raw.trim()) {
    return { config: { ...defaultConfig }, needsCatalogMigration: false };
  }

  let parsedUnknown: unknown;
  try {
    parsedUnknown = JSON.parse(raw);
  } catch {
    return { config: { ...defaultConfig }, needsCatalogMigration: false };
  }

  if (
    !parsedUnknown ||
    typeof parsedUnknown !== "object" ||
    Array.isArray(parsedUnknown)
  ) {
    return { config: { ...defaultConfig }, needsCatalogMigration: false };
  }

  const parsed = parsedUnknown as Record<string, unknown>;
  const rawMode = typeof parsed.mode === "string" ? parsed.mode.trim() : "";
  const id =
    typeof parsed.id === "string" && parsed.id.trim()
      ? parsed.id.trim()
      : defaultConfig.id;
  const name =
    typeof parsed.name === "string" && parsed.name.trim()
      ? parsed.name.trim()
      : defaultConfig.name;
  const api: ModelApiProtocol = isModelApiProtocol(parsed.api)
    ? parsed.api
    : defaultConfig.api;
  const baseUrl = typeof parsed.baseUrl === "string" ? parsed.baseUrl : "";
  const apiKey = typeof parsed.apiKey === "string" ? parsed.apiKey : "";
  const model =
    typeof parsed.model === "string" ? parsed.model : defaultConfig.model;
  const temperature =
    typeof parsed.temperature === "number" && Number.isFinite(parsed.temperature)
      ? parsed.temperature
      : defaultConfig.temperature;
  const thinkingLevel: ThinkingLevel = isThinkingLevel(parsed.thinkingLevel)
    ? parsed.thinkingLevel
    : defaultConfig.thinkingLevel;

  const baseFields = {
    id,
    name,
    api,
    model,
    temperature,
    thinkingLevel,
  };

  // Explicit modern channels
  if (rawMode === "oauth" || rawMode === "apikey") {
    return {
      config: {
        ...defaultConfig,
        ...baseFields,
        mode: rawMode,
        baseUrl: "",
        apiKey: "",
      },
      needsCatalogMigration: false,
    };
  }

  if (rawMode === "custom") {
    return {
      config: {
        ...defaultConfig,
        ...baseFields,
        mode: "custom",
        api: isCustomApiProtocol(parsed.api)
          ? parsed.api
          : "openai-completions",
        baseUrl,
        apiKey,
      },
      needsCatalogMigration: false,
    };
  }

  // Explicit legacy `mode: "builtin"` takes HIGHEST priority regardless of
  // leftover custom `apiKey` or `baseUrl` fields.
  if (rawMode === "builtin") {
    const provisionalMode: ProviderMode =
      id === "openai-codex" ? "oauth" : "apikey";
    return {
      config: {
        ...defaultConfig,
        ...baseFields,
        mode: provisionalMode,
        baseUrl: "",
        apiKey: "",
      },
      needsCatalogMigration: true,
    };
  }

  // Missing `mode`: strictly follow the pre-3-channel contract
  // `parsed.apiKey || parsed.baseUrl ? "custom" : "builtin"`
  if (!rawMode) {
    const hasLegacyCustomEndpoint = Boolean(apiKey.trim() || baseUrl.trim());
    if (hasLegacyCustomEndpoint) {
      return {
        config: {
          ...defaultConfig,
          ...baseFields,
          mode: "custom",
          api: isCustomApiProtocol(parsed.api)
            ? parsed.api
            : "openai-completions",
          baseUrl,
          apiKey,
        },
        needsCatalogMigration: false,
      };
    }

    const provisionalMode: ProviderMode =
      id === "openai-codex" ? "oauth" : "apikey";
    return {
      config: {
        ...defaultConfig,
        ...baseFields,
        mode: provisionalMode,
        baseUrl: "",
        apiKey: "",
      },
      needsCatalogMigration: true,
    };
  }

  // Unknown unrecognized mode string: fall back safely to default config
  return { config: { ...defaultConfig }, needsCatalogMigration: false };
}

export function isLegacyProviderMigrationPending(
  raw: string | null,
  defaultConfig: ProviderConfig = DEFAULT_PROVIDER_CONFIG
): boolean {
  return parseStoredProviderConfig(raw, defaultConfig).needsCatalogMigration;
}

/**
 * Completes catalog-dependent legacy builtin migration once `providers_catalog`
 * arrives from the sidecar. Always strips unrelated `baseUrl` and `apiKey`.
 */
export function completeLegacyBuiltinMigration(
  currentConfig: ProviderConfig,
  catalog: ProviderCatalogItem[]
): ProviderConfig {
  const cur = catalog.find((p) => p.id === currentConfig.id);
  const resolvedMode: ProviderMode = cur?.oauthAuthenticated
    ? "oauth"
    : cur?.apiKeyAuthenticated
    ? "apikey"
    : cur?.hasOAuth && !cur?.hasApiKey
    ? "oauth"
    : cur?.hasApiKey
    ? "apikey"
    : cur?.hasOAuth
    ? "oauth"
    : currentConfig.id === "openai-codex"
    ? "oauth"
    : "apikey";

  const channelModels = cur
    ? getCatalogModelsForMode(cur, resolvedMode)
    : [];
  const matchedModel = channelModels.find((m) => m.id === currentConfig.model);
  const chosenModel = matchedModel ?? channelModels[0];

  return {
    ...currentConfig,
    mode: resolvedMode,
    name:
      resolvedMode === "oauth"
        ? cur?.oauthName || cur?.name || currentConfig.name
        : cur?.name || currentConfig.name,
    api: chosenModel?.api ?? currentConfig.api,
    model: chosenModel?.id ?? currentConfig.model,
    baseUrl: "",
    apiKey: "",
  };
}

export function getCatalogModelsForMode(
  item: ProviderCatalogItem | undefined,
  mode: ProviderMode
): CatalogModelInfo[] {
  if (!item) return [];
  if (mode === "oauth") return item.oauthModels;
  if (mode === "apikey") return item.apiKeyModels;
  return [];
}

const EXPLICIT_HTTP_AUTHORITY_RE = /^https?:\/\/[^/\\\s]/i;

export interface HttpBaseUrlValidation {
  ok: boolean;
  normalized?: string;
  chatCompletionsUrl?: string;
  origin?: string;
  reason?: string;
}

export function validateHttpBaseUrl(rawUrl: string): HttpBaseUrlValidation {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { ok: false, reason: "请先填写私有端点 Base URL" };
  }
  if (!EXPLICIT_HTTP_AUTHORITY_RE.test(trimmed)) {
    return {
      ok: false,
      reason:
        "私有端点 Base URL 必须以 http:// 或 https:// 开头并包含有效主机名",
    };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      ok: false,
      reason:
        "私有端点 Base URL 格式无效，请填写完整的 http:// 或 https:// 地址",
    };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return {
      ok: false,
      reason: "私有端点 Base URL 仅支持 http:// 或 https:// 协议",
    };
  }
  if (!parsed.hostname || parsed.origin === "null") {
    return { ok: false, reason: "私有端点 Base URL 缺少有效主机名" };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, reason: "私有端点 Base URL 不允许内嵌用户名或密码" };
  }
  if (parsed.search || parsed.hash) {
    return { ok: false, reason: "私有端点 Base URL 不允许包含查询参数或锚点" };
  }
  const cleanPath = parsed.pathname.replace(/\/+$/, "");
  const normalizedUrl = new URL(parsed.href);
  if (cleanPath) {
    normalizedUrl.pathname = cleanPath;
  }
  if (normalizedUrl.origin !== parsed.origin) {
    return {
      ok: false,
      reason: "私有端点 Base URL 规范化后发生跨源偏移，已拒绝使用",
    };
  }
  const normalized = cleanPath
    ? `${normalizedUrl.origin}${normalizedUrl.pathname}`
    : parsed.origin;

  // Clone parsed URL and append via pathname setter so a legal pathname
  // starting with `//` (e.g. https://api.example.com//evil.com/v1) is never
  // re-parsed as a network-path reference targeting a different host.
  const endpoint = new URL(parsed.href);
  endpoint.pathname = cleanPath
    ? `${cleanPath}/chat/completions`
    : "/chat/completions";
  if (endpoint.origin !== parsed.origin) {
    return {
      ok: false,
      reason: "私有端点构造最终请求地址时发生跨源偏移，已拒绝使用",
    };
  }
  return {
    ok: true,
    normalized,
    chatCompletionsUrl: endpoint.href,
    origin: parsed.origin,
  };
}

export function isLocalCustomUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  let hostname = "";
  const urlCheck = validateHttpBaseUrl(trimmed);
  if (urlCheck.ok && urlCheck.normalized) {
    hostname = new URL(urlCheck.normalized).hostname.toLowerCase();
  } else if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
    try {
      hostname = new URL(`http://${trimmed}`).hostname.toLowerCase();
    } catch {
      return false;
    }
  } else {
    return false;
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

export interface ProviderExecutionCheck {
  ok: boolean;
  reason?: string;
  normalizedBaseUrl?: string;
  chatCompletionsUrl?: string;
  origin?: string;
}

/**
 * Single shared capability & preflight validator used by BOTH connection tests
 * and actual prompt sending (and UI guards) across Tauri desktop and browser
 * preview modes.
 */
export function validateProviderExecution(
  cfg: ProviderConfig,
  options: {
    isDesktop: boolean;
    catalog: ProviderCatalogItem[];
    migrationPending?: boolean;
  }
): ProviderExecutionCheck {
  if (options.migrationPending) {
    return {
      ok: false,
      reason:
        "旧版模型配置正在完成迁移，请稍候片刻或在【模型与账号设置】中确认后再试",
    };
  }

  if (!cfg.model?.trim()) {
    return {
      ok: false,
      reason: "请先在【模型与账号设置】中选择或填写 Model 名称",
    };
  }

  if (!options.isDesktop) {
    if (cfg.mode !== "custom") {
      return {
        ok: false,
        reason:
          "浏览器预览模式不支持桌面专属通道（订阅账号 OAuth / 内置 API 服务商），请切换至「私有端点 / Ollama」或在 Tauri 桌面端中使用",
      };
    }
    if (!isBrowserSupportedCustomApi(cfg.api)) {
      return {
        ok: false,
        reason:
          "浏览器预览模式仅支持 OpenAI Completions 兼容协议；Anthropic / Gemini / OpenAI Responses 协议请在 Tauri 桌面端中使用",
      };
    }
    const urlCheck = validateHttpBaseUrl(cfg.baseUrl);
    if (!urlCheck.ok || !urlCheck.normalized || !urlCheck.chatCompletionsUrl) {
      return { ok: false, reason: urlCheck.reason };
    }
    if (!cfg.apiKey.trim() && !isLocalCustomUrl(urlCheck.normalized)) {
      return {
        ok: false,
        reason: "请先配置有效的 API Key（本地 Ollama / 局域网地址除外）",
      };
    }
    return {
      ok: true,
      normalizedBaseUrl: urlCheck.normalized,
      chatCompletionsUrl: urlCheck.chatCompletionsUrl,
      origin: urlCheck.origin,
    };
  }

  // Desktop (Tauri + Pi Sidecar) validation
  if (cfg.mode === "oauth") {
    const catItem = options.catalog.find((p) => p.id === cfg.id);
    if (options.catalog.length > 0) {
      if (!catItem || !catItem.hasOAuth) {
        return {
          ok: false,
          reason: `服务商「${cfg.id}」不支持订阅账号 OAuth 通道`,
        };
      }
      if (!catItem.oauthAuthenticated && catItem.oauthProbeError) {
        return {
          ok: false,
          reason: `「${catItem.oauthName || catItem.name}」凭证状态探测失败：${catItem.oauthProbeError}`,
        };
      }
      if (!catItem.oauthAuthenticated) {
        return {
          ok: false,
          reason: `请先在「订阅账号登录」中登录「${
            catItem.oauthName || catItem.name || cfg.id
          }」`,
        };
      }
    }
    return { ok: true };
  }

  if (cfg.mode === "apikey") {
    const catItem = options.catalog.find((p) => p.id === cfg.id);
    if (options.catalog.length > 0) {
      if (!catItem || !catItem.hasApiKey) {
        return {
          ok: false,
          reason: `服务商「${cfg.id}」不支持 API Key 通道`,
        };
      }
      if (!catItem.apiKeyAuthenticated && catItem.apiKeyProbeError) {
        return {
          ok: false,
          reason: `「${catItem.name}」API 凭证状态探测失败：${catItem.apiKeyProbeError}`,
        };
      }
      if (!catItem.apiKeyAuthenticated) {
        return {
          ok: false,
          reason: `请先在「API 配置」中配置「${
            catItem.name || cfg.id
          }」的 API Key 或设置对应环境变量`,
        };
      }
    }
    return { ok: true };
  }

  // Custom mode on desktop
  if (!isCustomApiProtocol(cfg.api)) {
    return {
      ok: false,
      reason: `私有端点不支持协议 "${String(cfg.api)}"`,
    };
  }
  const urlCheck = validateHttpBaseUrl(cfg.baseUrl);
  if (!urlCheck.ok || !urlCheck.normalized || !urlCheck.chatCompletionsUrl) {
    return { ok: false, reason: urlCheck.reason };
  }
  if (!cfg.apiKey.trim() && !isLocalCustomUrl(urlCheck.normalized)) {
    return {
      ok: false,
      reason: "请先配置有效的 API Key（本地 Ollama / 局域网地址除外）",
    };
  }
  return {
    ok: true,
    normalizedBaseUrl: urlCheck.normalized,
    chatCompletionsUrl: urlCheck.chatCompletionsUrl,
    origin: urlCheck.origin,
  };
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
  probeError?: string;
}

export function isProviderConfigReady(
  cfg: ProviderConfig,
  catalog: ProviderCatalogItem[],
  isDesktop = true
): boolean {
  return describeActiveProvider(cfg, catalog, isDesktop).ready;
}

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
