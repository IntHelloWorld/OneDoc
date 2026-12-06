import type {
  BuiltinApiProtocol,
  CustomApiProtocol,
  ModelApiProtocol,
  ProviderCatalogItem,
  ProviderConfig,
  ThinkingLevel,
} from "../types/agent";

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

/** Checks whether an arbitrary value is one of the supported custom endpoint API protocols. */
export function isCustomApiProtocol(value: unknown): value is CustomApiProtocol {
  return (
    typeof value === "string" &&
    (CUSTOM_API_PROTOCOLS as readonly string[]).includes(value)
  );
}

/** Checks whether an arbitrary value is one of the built-in or custom model API protocols. */
export function isModelApiProtocol(value: unknown): value is ModelApiProtocol {
  return (
    typeof value === "string" &&
    (BUILTIN_API_PROTOCOLS as readonly string[]).includes(value)
  );
}

/** Checks whether an arbitrary value is allowed in browser preview mode. */
export function isBrowserSupportedCustomApi(
  value: unknown
): value is CustomApiProtocol {
  return (
    typeof value === "string" &&
    (BROWSER_SUPPORTED_CUSTOM_APIS as readonly string[]).includes(value)
  );
}

/** Checks whether an arbitrary value is a valid reasoning/thinking level. */
export function isThinkingLevel(value: unknown): value is ThinkingLevel {
  return (
    value === "off" ||
    value === "low" ||
    value === "medium" ||
    value === "high"
  );
}

const EXPLICIT_HTTP_AUTHORITY_RE = /^https?:\/\/[^/\\\s]/i;

export interface HttpBaseUrlValidation {
  ok: boolean;
  normalized?: string;
  chatCompletionsUrl?: string;
  origin?: string;
  reason?: string;
}

/** Validates and canonicalizes an HTTP(S) custom endpoint base URL without origin drift. */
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

/** Checks whether a custom endpoint URL targets localhost or a private LAN host. */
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
