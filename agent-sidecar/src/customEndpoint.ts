import {
  createModels,
  createProvider,
  type Model,
  type MutableModels,
  type ProviderStreams,
} from "@earendil-works/pi-ai";
import * as openAICompletionsApi from "@earendil-works/pi-ai/api/openai-completions";
import * as openAIResponsesApi from "@earendil-works/pi-ai/api/openai-responses";
import * as anthropicApi from "@earendil-works/pi-ai/api/anthropic-messages";
import * as googleApi from "@earendil-works/pi-ai/api/google-generative-ai";
import { emptyCredentialStore } from "./channelRegistries.js";
import {
  isCustomApiProtocol,
  type CustomApiProtocol,
  type ModelApiProtocol,
} from "./protocol/index.js";

export const CUSTOM_PROVIDER_ID = "custom-endpoint";
const EXPLICIT_HTTP_AUTHORITY_RE = /^https?:\/\/[^/\\\s]/i;

/**
 * Immutable per-request execution context for a custom private endpoint.
 * Each custom resolution or connection test gets its own isolated `Models`
 * instance, provider registration, wire protocol implementation, normalized
 * baseUrl, and API key binding — zero shared mutable `custom-endpoint` state.
 */
export interface CustomRequestContext {
  readonly providerId: string;
  readonly api: CustomApiProtocol;
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly model: Readonly<Model<CustomApiProtocol>>;
  readonly models: MutableModels;
}

export function validateCustomBaseUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new Error("请先填写私有端点 Base URL");
  }
  if (!EXPLICIT_HTTP_AUTHORITY_RE.test(trimmed)) {
    throw new Error(
      `私有端点 Base URL 必须以 http:// 或 https:// 开头并包含有效主机名: ${trimmed}`
    );
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(
      `私有端点 Base URL 格式无效（需要完整 http:// 或 https:// 地址）: ${trimmed}`
    );
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`私有端点 Base URL 仅支持 http/https 协议: ${trimmed}`);
  }
  if (!parsed.hostname || parsed.origin === "null") {
    throw new Error(`私有端点 Base URL 缺少有效主机名: ${trimmed}`);
  }
  if (parsed.username || parsed.password) {
    throw new Error(`私有端点 Base URL 不允许内嵌用户名或密码: ${trimmed}`);
  }
  if (parsed.search || parsed.hash) {
    throw new Error(`私有端点 Base URL 不允许包含查询参数或锚点: ${trimmed}`);
  }
  const cleanPath = parsed.pathname.replace(/\/+$/, "");
  const normalizedUrl = new URL(parsed.href);
  if (cleanPath) {
    normalizedUrl.pathname = cleanPath;
  }
  if (normalizedUrl.origin !== parsed.origin) {
    throw new Error(`私有端点 Base URL 规范化后发生跨源偏移: ${trimmed}`);
  }
  const normalized = cleanPath
    ? `${normalizedUrl.origin}${normalizedUrl.pathname}`
    : parsed.origin;
  if (new URL(normalized).origin !== parsed.origin) {
    throw new Error(`私有端点 Base URL 规范化后发生跨源偏移: ${trimmed}`);
  }
  return normalized;
}

function normalizeCustomBaseUrl(
  api: CustomApiProtocol,
  baseUrl: string
): string {
  const clean = validateCustomBaseUrl(baseUrl);
  if (api === "anthropic-messages") {
    const parsed = new URL(clean);
    const cleanPath = parsed.pathname.replace(/\/+$/, "");
    if (cleanPath.endsWith("/v1")) {
      const strippedPath = cleanPath.slice(0, -3).replace(/\/+$/, "");
      const target = new URL(parsed.href);
      if (strippedPath) {
        target.pathname = strippedPath;
      }
      const nextUrl = strippedPath
        ? `${target.origin}${target.pathname}`
        : parsed.origin;
      if (new URL(nextUrl).origin !== parsed.origin) {
        throw new Error(`私有端点 Base URL 规范化后发生跨源偏移: ${baseUrl}`);
      }
      return nextUrl;
    }
  }
  return clean;
}

function getApiStreams(api: CustomApiProtocol): ProviderStreams {
  switch (api) {
    case "openai-responses":
      return {
        stream: openAIResponsesApi.stream as ProviderStreams["stream"],
        streamSimple:
          openAIResponsesApi.streamSimple as ProviderStreams["streamSimple"],
      };
    case "anthropic-messages":
      return {
        stream: anthropicApi.stream as ProviderStreams["stream"],
        streamSimple: anthropicApi.streamSimple as ProviderStreams["streamSimple"],
      };
    case "google-generative-ai":
      return {
        stream: googleApi.stream as ProviderStreams["stream"],
        streamSimple: googleApi.streamSimple as ProviderStreams["streamSimple"],
      };
    case "openai-completions":
      return {
        stream: openAICompletionsApi.stream as ProviderStreams["stream"],
        streamSimple:
          openAICompletionsApi.streamSimple as ProviderStreams["streamSimple"],
      };
  }
}

export function buildIsolatedCustomRequestContext(cfg: {
  api: ModelApiProtocol;
  baseUrl: string;
  apiKey: string;
  model: string;
  thinkingLevel?: string;
}): CustomRequestContext {
  if (!isCustomApiProtocol(cfg.api)) {
    throw new Error(
      `私有端点不支持协议 "${String(cfg.api)}"，可选值：openai-completions / openai-responses / anthropic-messages / google-generative-ai`
    );
  }
  const modelId = cfg.model?.trim();
  if (!modelId) {
    throw new Error("请先填写私有端点模型 ID");
  }
  const baseUrl = normalizeCustomBaseUrl(cfg.api, cfg.baseUrl ?? "");
  const resolvedKey = cfg.apiKey?.trim() || "ollama";
  const model: Readonly<Model<CustomApiProtocol>> = Object.freeze<
    Model<CustomApiProtocol>
  >({
    id: modelId,
    name: modelId,
    api: cfg.api,
    provider: CUSTOM_PROVIDER_ID,
    baseUrl,
    reasoning: Boolean(cfg.thinkingLevel && cfg.thinkingLevel !== "off"),
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 128000,
    maxTokens: 8192,
  });

  const isolatedModels: MutableModels = createModels({
    credentials: emptyCredentialStore,
  });
  isolatedModels.setProvider(
    createProvider({
      id: CUSTOM_PROVIDER_ID,
      name: "自定义兼容接口",
      baseUrl,
      auth: {
        apiKey: {
          name: "Custom API key",
          resolve: async () => ({
            auth: { apiKey: resolvedKey },
            source: "Custom endpoint",
          }),
        },
      },
      models: [model],
      api: getApiStreams(cfg.api),
    })
  );

  return Object.freeze({
    providerId: CUSTOM_PROVIDER_ID,
    api: cfg.api,
    baseUrl,
    apiKey: resolvedKey,
    model,
    models: isolatedModels,
  });
}
