import {
  createModels,
  createProvider,
  type Api,
  type Context,
  type Credential,
  type CredentialStore,
  type Model,
  type MutableModels,
  type ProviderStreams,
  type SimpleStreamOptions,
} from "@earendil-works/pi-ai";
import { builtinModels } from "@earendil-works/pi-ai/providers/all";
import * as openAICompletionsApi from "@earendil-works/pi-ai/api/openai-completions";
import * as openAIResponsesApi from "@earendil-works/pi-ai/api/openai-responses";
import * as anthropicApi from "@earendil-works/pi-ai/api/anthropic-messages";
import * as googleApi from "@earendil-works/pi-ai/api/google-generative-ai";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import { FileCredentialStore, getAuthFilePath } from "./credentialStore.js";
import {
  isCustomApiProtocol,
  isProviderMode,
  type CatalogModelSummary,
  type CustomApiProtocol,
  type ModelApiProtocol,
  type ProviderMode,
  type ProviderSummary,
  type SidecarProviderConfig,
} from "./protocol.js";

const CUSTOM_PROVIDER_ID = "custom-endpoint";
const EXPLICIT_HTTP_AUTHORITY_RE = /^https?:\/\/[^/\\\s]/i;

const OAUTH_PRIORITY = [
  "anthropic",
  "openai-codex",
  "openai",
  "github-copilot",
  "kimi-coding",
  "xai",
  "openrouter",
  "meta",
  "radius",
];

const POPULAR_KEY_PRIORITY = [
  "deepseek",
  "google",
  "qwen-token-plan-cn",
  "qwen-token-plan-individual-cn",
  "zai-coding-cn",
  "moonshotai-cn",
  "minimax-cn",
  "xiaomi",
  "groq",
  "mistral",
];

/**
 * Ambient identity / role / profile sources returned by @earendil-works/pi-ai
 * providers (e.g., Vertex ADC, Bedrock ECS/IAM/profile, Anthropic WIF).
 * These are NOT environment-variable API keys and must never be labeled or
 * auto-adopted as env API keys.
 */
const AMBIENT_AUTH_SOURCES = new Set([
  "gcloud application default credentials",
  "ECS task role",
  "web identity token",
  "AWS access keys",
  "AWS_PROFILE",
  "workload identity federation",
]);

const ENV_VAR_NAME_RE = /^[A-Z][A-Z0-9_]*$/;

export function classifyNonStoredApiAuth(source: string | undefined): {
  envApiKeySource?: string;
  ambientAuthSource?: string;
} {
  if (!source) return {};
  const trimmed = source.trim();
  if (!trimmed || trimmed === "stored credential" || trimmed === "OAuth") {
    return {};
  }
  if (AMBIENT_AUTH_SOURCES.has(trimmed)) {
    return { ambientAuthSource: trimmed };
  }
  if (ENV_VAR_NAME_RE.test(trimmed)) {
    return { envApiKeySource: trimmed };
  }
  return { ambientAuthSource: trimmed };
}

/**
 * True ONLY when a stored credential contains an actual non-empty API key
 * string (`type: "api_key"` with non-empty `key`). Env-only identity records
 * such as Vertex ADC `{ type: "api_key", env: { GOOGLE_CLOUD_PROJECT, ... } }`
 * return `false`.
 */
export function hasRealStoredApiKey(cred: Credential | undefined): boolean {
  return Boolean(
    cred?.type === "api_key" &&
      typeof cred.key === "string" &&
      cred.key.trim().length > 0
  );
}

/**
 * True when a stored `api_key` entry carries provider environment/identity
 * configuration (e.g., Vertex project/location/ADC path in `cred.env`).
 */
export function hasStoredApiEnvConfig(cred: Credential | undefined): boolean {
  return Boolean(
    cred?.type === "api_key" &&
      cred.env &&
      typeof cred.env === "object" &&
      !Array.isArray(cred.env) &&
      Object.keys(cred.env).length > 0
  );
}

function createScopedCredentialStore(
  base: CredentialStore,
  allowedType: "oauth" | "api_key"
): CredentialStore {
  return {
    async read(providerId, options) {
      const cred = await base.read(providerId, options);
      return cred?.type === allowedType ? cred : undefined;
    },
    async list(options) {
      const items = await base.list(options);
      return items.filter((item) => item.type === allowedType);
    },
    modify(providerId, fn, options) {
      return base.modify(providerId, fn, options);
    },
    delete(providerId, options) {
      return base.delete(providerId, options);
    },
  };
}

const emptyCredentialStore: CredentialStore = {
  async read() {
    return undefined;
  },
  async list() {
    return [];
  },
  async modify() {
    return undefined;
  },
  async delete() {},
};

export interface ChannelRegistries {
  credentials: CredentialStore;
  authFilePath: () => string;
  piModels: MutableModels;
  oauthModels: MutableModels;
  apiKeyModels: MutableModels;
  envOnlyModels: MutableModels;
}

export function createChannelRegistries(
  store: CredentialStore,
  authFilePath: () => string = getAuthFilePath
): ChannelRegistries {
  const fullModels: MutableModels = builtinModels({ credentials: store });
  const oauthStore = createScopedCredentialStore(store, "oauth");
  const apiKeyStore = createScopedCredentialStore(store, "api_key");

  const oauthReg: MutableModels = createModels({ credentials: oauthStore });
  const apiKeyReg: MutableModels = createModels({ credentials: apiKeyStore });
  const envReg: MutableModels = createModels({
    credentials: emptyCredentialStore,
  });

  for (const p of fullModels.getProviders()) {
    if (p.auth.oauth) {
      oauthReg.setProvider({ ...p, auth: { oauth: p.auth.oauth } });
    }
    if (p.auth.apiKey) {
      apiKeyReg.setProvider({ ...p, auth: { apiKey: p.auth.apiKey } });
      envReg.setProvider({ ...p, auth: { apiKey: p.auth.apiKey } });
    }
  }

  return {
    credentials: store,
    authFilePath,
    piModels: fullModels,
    oauthModels: oauthReg,
    apiKeyModels: apiKeyReg,
    envOnlyModels: envReg,
  };
}

export const credentialStore = new FileCredentialStore();
const defaultRegistries = createChannelRegistries(credentialStore, () =>
  credentialStore.getFilePath()
);
export const piModels: MutableModels = defaultRegistries.piModels;

function getBuiltinModelsForMode(
  mode: Exclude<ProviderMode, "custom">,
  registries: ChannelRegistries = defaultRegistries
): MutableModels {
  switch (mode) {
    case "oauth":
      return registries.oauthModels;
    case "apikey":
      return registries.apiKeyModels;
    case "builtin":
      // Explicit legacy compatibility entry only; never reached via unknown mode fallback
      return registries.piModels;
  }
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

/**
 * Immutable per-model execution channel binding for BOTH builtin (oauth /
 * apikey / legacy builtin) and custom private endpoints. `createPiStreamFn`
 * strictly routes ONLY via this binding and NEVER synthesizes or reroutes a
 * model using the current active config.
 */
export type BoundExecutionChannel =
  | {
      readonly mode: "custom";
      readonly providerId: string;
      readonly modelId: string;
      readonly authChannel: "custom";
      readonly temperature?: number;
      readonly customContext: CustomRequestContext;
    }
  | {
      readonly mode: "oauth" | "apikey" | "builtin";
      readonly providerId: string;
      readonly modelId: string;
      readonly authChannel: "oauth" | "apikey" | "builtin";
      readonly temperature?: number;
      readonly registries: ChannelRegistries;
      readonly rawModel: Model<Api>;
    };

const executionChannelsByModel = new WeakMap<
  Model<Api>,
  BoundExecutionChannel
>();

export function getBoundExecutionChannel(
  model: Model<Api>
): BoundExecutionChannel | undefined {
  return executionChannelsByModel.get(model);
}

export function createCustomRequestContext(cfg: {
  api: ModelApiProtocol;
  baseUrl: string;
  apiKey: string;
  model: string;
  temperature?: number;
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

  const ctx: CustomRequestContext = Object.freeze({
    providerId: CUSTOM_PROVIDER_ID,
    api: cfg.api,
    baseUrl,
    apiKey: resolvedKey,
    model,
    models: isolatedModels,
  });
  executionChannelsByModel.set(
    model as Model<Api>,
    Object.freeze({
      mode: "custom",
      providerId: CUSTOM_PROVIDER_ID,
      modelId: model.id,
      authChannel: "custom",
      ...(typeof cfg.temperature === "number" && Number.isFinite(cfg.temperature)
        ? { temperature: cfg.temperature }
        : {}),
      customContext: ctx,
    })
  );
  return ctx;
}

export interface ResolveModelInput {
  mode: ProviderMode;
  provider: string;
  api: ModelApiProtocol;
  baseUrl: string;
  apiKey: string;
  model: string;
  temperature?: number;
  thinkingLevel?: string;
}

/**
 * Strictly resolves (mode, provider, model) against the exact target channel
 * registry and binds an immutable execution channel to the returned model
 * handle (for BOTH builtin and custom modes).
 */
export function resolveActiveModel(
  cfg: ResolveModelInput,
  registries: ChannelRegistries = defaultRegistries
): Model<Api> {
  if (!isProviderMode(cfg.mode)) {
    throw new Error(`不支持的接入通道 mode: ${String(cfg.mode)}`);
  }

  if (cfg.mode === "custom") {
    return createCustomRequestContext(cfg).model as Model<Api>;
  }

  const providerId = cfg.provider?.trim();
  if (!providerId) {
    throw new Error("未指定服务商 ID");
  }

  const modelId = cfg.model?.trim();
  if (!modelId) {
    throw new Error("未指定模型 ID");
  }

  const registry = getBuiltinModelsForMode(cfg.mode, registries);
  const provider = registry.getProvider(providerId);
  if (!provider) {
    const channelName =
      cfg.mode === "oauth"
        ? "OAuth 订阅账号"
        : cfg.mode === "apikey"
        ? "API Key"
        : "内置";
    throw new Error(`服务商 "${providerId}" 不支持${channelName}通道`);
  }

  const exact = registry.getModel(providerId, modelId);
  if (!exact) {
    throw new Error(
      `服务商 "${providerId}" 在 ${cfg.mode} 通道中不支持模型 "${modelId}"`
    );
  }

  // Create a distinct frozen handle per resolution so concurrent oauth/apikey/
  // custom runs never alias or overwrite each other's WeakMap channel binding.
  const boundModel: Readonly<Model<Api>> = Object.freeze({ ...exact });
  executionChannelsByModel.set(
    boundModel,
    Object.freeze({
      mode: cfg.mode,
      providerId: exact.provider,
      modelId: exact.id,
      authChannel: cfg.mode,
      ...(typeof cfg.temperature === "number" && Number.isFinite(cfg.temperature)
        ? { temperature: cfg.temperature }
        : {}),
      registries,
      rawModel: exact,
    })
  );
  return boundModel;
}

/**
 * Async validation used by `configure` and `test_connection`:
 * validates `(mode, provider, model)` strictly in the target channel registry,
 * and if the provider filters models by that channel's active credential
 * (e.g. GitHub Copilot OAuth `availableModelIds`), verifies membership there too.
 */
export async function validateAndResolveActiveModel(
  cfg: ResolveModelInput,
  registries: ChannelRegistries = defaultRegistries
): Promise<Model<Api>> {
  const model = resolveActiveModel(cfg, registries);
  if (cfg.mode === "oauth" || cfg.mode === "apikey") {
    const registry = getBuiltinModelsForMode(cfg.mode, registries);
    const provider = registry.getProvider(model.provider);
    if (provider?.filterModels) {
      const stored = await registries.credentials.read(model.provider);
      const channelCred: Credential | undefined =
        cfg.mode === "oauth"
          ? stored?.type === "oauth"
            ? stored
            : undefined
          : stored?.type === "api_key"
          ? stored
          : undefined;
      if (channelCred) {
        const allowed = provider.filterModels(provider.getModels(), channelCred);
        if (!allowed.some((m) => m.id === model.id)) {
          throw new Error(
            `模型 "${model.id}" 不在当前 "${model.provider}" (${cfg.mode}) 凭证允许的模型列表中`
          );
        }
      }
    }
  }
  return model;
}

function toCatalogModels(models: readonly Model<Api>[]): CatalogModelSummary[] {
  return models.map((m) => ({
    id: m.id,
    name: m.name,
    api: m.api as ModelApiProtocol,
    reasoning: Boolean(m.reasoning),
    contextWindow: m.contextWindow,
    maxTokens: m.maxTokens,
  }));
}

function formatErr(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export async function listProvidersCatalog(
  registries: ChannelRegistries = defaultRegistries
): Promise<{
  authFilePath: string;
  authStoreError?: string;
  providers: ProviderSummary[];
}> {
  const all = registries.piModels
    .getProviders()
    .filter((p) => p.id !== CUSTOM_PROVIDER_ID);

  let authStoreError: string | undefined;

  const settledProviders = await Promise.allSettled(
    all.map(async (p): Promise<ProviderSummary> => {
      const [credRes, oauthRes, apiKeyRes, envRes] = await Promise.allSettled([
        registries.credentials.read(p.id),
        p.auth.oauth
          ? registries.oauthModels.checkAuth(p.id)
          : Promise.resolve(undefined),
        p.auth.apiKey
          ? registries.apiKeyModels.checkAuth(p.id)
          : Promise.resolve(undefined),
        p.auth.apiKey
          ? registries.envOnlyModels.checkAuth(p.id)
          : Promise.resolve(undefined),
      ]);

      let cred: Credential | undefined;
      let credError: string | undefined;
      if (credRes.status === "fulfilled") {
        cred = credRes.value;
      } else {
        credError = formatErr(credRes.reason);
        if (!authStoreError) {
          authStoreError = credError;
        }
      }

      let oauthProbeError: string | undefined;
      let oauthAuthenticated = false;
      if (p.auth.oauth) {
        if (oauthRes.status === "fulfilled") {
          oauthAuthenticated = Boolean(oauthRes.value);
        } else {
          oauthProbeError = formatErr(oauthRes.reason);
        }
        if (!oauthProbeError && credError) {
          oauthProbeError = credError;
        }
      }

      // Strictly distinguish an actual stored API key string vs an env-only stored
      // identity configuration (e.g. Vertex `{ type: "api_key", env: { GOOGLE_CLOUD_PROJECT, ... } }`).
      const hasStoredApiKey = Boolean(p.auth.apiKey && hasRealStoredApiKey(cred));
      const hasStoredConfig = Boolean(
        p.auth.apiKey && hasStoredApiEnvConfig(cred)
      );

      let apiKeyProbeError: string | undefined;
      let envApiKeySource: string | undefined;
      let ambientAuthSource: string | undefined;
      if (p.auth.apiKey) {
        if (envRes.status === "fulfilled") {
          const classified = classifyNonStoredApiAuth(envRes.value?.source);
          envApiKeySource = classified.envApiKeySource;
          ambientAuthSource = classified.ambientAuthSource;
        } else {
          apiKeyProbeError = formatErr(envRes.reason);
        }
        if (apiKeyRes.status === "rejected" && !apiKeyProbeError) {
          apiKeyProbeError = formatErr(apiKeyRes.reason);
        }
        if (credError && !apiKeyProbeError) {
          apiKeyProbeError = credError;
        }
      }

      const apiKeyAuthenticated = Boolean(
        p.auth.apiKey &&
          apiKeyRes.status === "fulfilled" &&
          Boolean(apiKeyRes.value)
      );

      // When authenticated via stored env-only identity config (e.g. Vertex ADC
      // configured in auth.json without a real API key or process.env vars),
      // classify it under ambientAuthSource rather than hasStoredApiKey.
      if (
        apiKeyAuthenticated &&
        !hasStoredApiKey &&
        !envApiKeySource &&
        !ambientAuthSource &&
        apiKeyRes.status === "fulfilled"
      ) {
        const fromResolved = classifyNonStoredApiAuth(apiKeyRes.value?.source);
        if (fromResolved.envApiKeySource) {
          envApiKeySource = fromResolved.envApiKeySource;
        } else if (fromResolved.ambientAuthSource) {
          ambientAuthSource = fromResolved.ambientAuthSource;
        } else if (hasStoredConfig) {
          ambientAuthSource = "stored identity config";
        }
      }

      // Channel-independent model lists: never let one channel's credential
      // (e.g. GitHub Copilot OAuth availableModelIds) truncate the other channel!
      const rawModels = p.getModels();
      const oauthCred = cred?.type === "oauth" ? cred : undefined;
      const apiKeyCred = cred?.type === "api_key" ? cred : undefined;

      const oauthFiltered = p.auth.oauth
        ? oauthAuthenticated && p.filterModels
          ? p.filterModels(rawModels, oauthCred)
          : rawModels
        : [];
      const apiKeyFiltered = p.auth.apiKey
        ? apiKeyAuthenticated && p.filterModels
          ? p.filterModels(rawModels, apiKeyCred)
          : rawModels
        : [];

      return {
        id: p.id,
        name: p.name,
        hasOAuth: Boolean(p.auth.oauth),
        oauthName: p.auth.oauth?.name,
        hasApiKey: Boolean(p.auth.apiKey),
        oauthAuthenticated,
        hasStoredApiKey,
        hasStoredConfig,
        ...(envApiKeySource ? { envApiKeySource } : {}),
        ...(ambientAuthSource ? { ambientAuthSource } : {}),
        apiKeyAuthenticated,
        ...(oauthProbeError ? { oauthProbeError } : {}),
        ...(apiKeyProbeError ? { apiKeyProbeError } : {}),
        oauthModels: toCatalogModels(oauthFiltered),
        apiKeyModels: toCatalogModels(apiKeyFiltered),
      };
    })
  );

  const summaries: ProviderSummary[] = settledProviders.map((res, idx) => {
    if (res.status === "fulfilled") {
      return res.value;
    }
    const p = all[idx];
    const errMsg = formatErr(res.reason);
    const rawModels = p.getModels();
    return {
      id: p.id,
      name: p.name,
      hasOAuth: Boolean(p.auth.oauth),
      oauthName: p.auth.oauth?.name,
      hasApiKey: Boolean(p.auth.apiKey),
      oauthAuthenticated: false,
      hasStoredApiKey: false,
      hasStoredConfig: false,
      apiKeyAuthenticated: false,
      ...(p.auth.oauth ? { oauthProbeError: errMsg } : {}),
      ...(p.auth.apiKey ? { apiKeyProbeError: errMsg } : {}),
      oauthModels: p.auth.oauth ? toCatalogModels(rawModels) : [],
      apiKeyModels: p.auth.apiKey ? toCatalogModels(rawModels) : [],
    };
  });

  summaries.sort((a, b) => {
    const aAuth = a.oauthAuthenticated || a.apiKeyAuthenticated ? 0 : 1;
    const bAuth = b.oauthAuthenticated || b.apiKeyAuthenticated ? 0 : 1;
    if (aAuth !== bAuth) return aAuth - bAuth;

    const aO = OAUTH_PRIORITY.indexOf(a.id);
    const bO = OAUTH_PRIORITY.indexOf(b.id);
    if (aO !== -1 || bO !== -1) {
      if (aO === -1) return 1;
      if (bO === -1) return -1;
      return aO - bO;
    }

    const aP = POPULAR_KEY_PRIORITY.indexOf(a.id);
    const bP = POPULAR_KEY_PRIORITY.indexOf(b.id);
    if (aP !== -1 || bP !== -1) {
      if (aP === -1) return 1;
      if (bP === -1) return -1;
      return aP - bP;
    }

    return a.name.localeCompare(b.name);
  });

  return {
    authFilePath: registries.authFilePath(),
    ...(authStoreError ? { authStoreError } : {}),
    providers: summaries,
  };
}

/**
 * Important: Never inject an empty or stale apiKey here, because Models.applyAuth()
 * prioritizes `options.apiKey` over stored OAuth tokens in FileCredentialStore.
 * Every model (builtin oauth/apikey/builtin AND custom) MUST execute strictly
 * through its immutable WeakMap `BoundExecutionChannel` binding; unbound or
 * mismatched models immediately abort instead of falling back to active config.
 */
export function createPiStreamFn(
  getConfig?: () => SidecarProviderConfig,
  _registries?: ChannelRegistries
): StreamFn {
  void _registries;
  return (model, context, options) => {
    const bound = executionChannelsByModel.get(model);
    if (!bound) {
      throw new Error(
        `模型 "${model?.provider ?? "unknown"}/${
          model?.id ?? "unknown"
        }" 缺少已绑定的执行通道上下文，已拒绝使用当前活动配置改发请求`
      );
    }

    if (bound.providerId !== model.provider || bound.modelId !== model.id) {
      throw new Error(
        `模型 "${model.provider}/${model.id}" 与已绑定的执行通道 (${bound.mode}:${bound.providerId}/${bound.modelId}) 不匹配，已中止发送`
      );
    }

    const fallbackTemp =
      bound.temperature !== undefined
        ? bound.temperature
        : getConfig?.().temperature;
    const mergedOptions: SimpleStreamOptions = {
      ...options,
      ...(options?.temperature !== undefined
        ? { temperature: options.temperature }
        : fallbackTemp !== undefined
        ? { temperature: fallbackTemp }
        : {}),
    };

    if (bound.mode === "custom") {
      if (
        bound.authChannel !== "custom" ||
        bound.customContext.model !== model ||
        bound.customContext.providerId !== model.provider
      ) {
        throw new Error(
          `私有端点模型 "${model.id}" 的执行通道绑定校验失败，已中止发送`
        );
      }
      return bound.customContext.models.streamSimple(
        bound.customContext.model as Model<Api>,
        context as unknown as Context,
        mergedOptions
      );
    }

    if (
      bound.authChannel !== bound.mode ||
      bound.rawModel.provider !== model.provider ||
      bound.rawModel.id !== model.id
    ) {
      throw new Error(
        `内置模型 "${model.provider}/${model.id}" 的执行通道绑定校验失败，已中止发送`
      );
    }

    return getBuiltinModelsForMode(bound.mode, bound.registries).streamSimple(
      bound.rawModel,
      context as unknown as Context,
      mergedOptions
    );
  };
}

export async function testPiConnection(
  cfg: {
    mode: ProviderMode;
    provider: string;
    api: ModelApiProtocol;
    baseUrl: string;
    apiKey: string;
    model: string;
  },
  registries: ChannelRegistries = defaultRegistries
): Promise<{ ok: boolean; message: string }> {
  try {
    if (!isProviderMode(cfg.mode)) {
      throw new Error(`不支持的接入通道 mode: ${String(cfg.mode)}`);
    }

    if (cfg.mode === "custom") {
      // Strictly isolated immutable context — never touches any shared registry
      const customCtx = createCustomRequestContext({
        ...cfg,
        thinkingLevel: "off",
      });
      const startedAt = Date.now();
      const stream = customCtx.models.streamSimple(
        customCtx.model as Model<Api>,
        {
          systemPrompt: "You are a connectivity check assistant.",
          messages: [
            {
              role: "user",
              content: "Reply with OK",
              timestamp: Date.now(),
            },
          ],
        },
        {
          maxTokens: 16,
          temperature: 0,
        }
      );
      const finalMsg = await stream.result();
      const elapsedMs = Date.now() - startedAt;
      if (finalMsg.stopReason === "error" || finalMsg.stopReason === "aborted") {
        return {
          ok: false,
          message: finalMsg.errorMessage || `停止原因: ${finalMsg.stopReason}`,
        };
      }
      return {
        ok: true,
        message: `连接成功 · 私有端点 (${customCtx.model.id} · ${elapsedMs}ms)`,
      };
    }

    const model = await validateAndResolveActiveModel(
      { ...cfg, thinkingLevel: "off" },
      registries
    );
    let apiAuthSourceLabel = "API 凭证";

    if (cfg.mode === "oauth") {
      const oauthAuth = await registries.oauthModels.checkAuth(model.provider);
      if (!oauthAuth) {
        return {
          ok: false,
          message:
            "尚未完成该服务商的订阅账号 OAuth 登录，请先在「订阅账号登录」中完成登录",
        };
      }
    } else if (cfg.mode === "apikey") {
      const apiAuth = await registries.apiKeyModels.checkAuth(model.provider);
      if (!apiAuth) {
        return {
          ok: false,
          message:
            "未检测到该服务商的 API Key 或有效环境身份，请先保存本地密钥或配置对应环境变量",
        };
      }
      const cred = await registries.credentials.read(model.provider);
      if (hasRealStoredApiKey(cred)) {
        apiAuthSourceLabel = "本地 API Key";
      } else {
        const classified = classifyNonStoredApiAuth(apiAuth.source);
        if (classified.envApiKeySource) {
          apiAuthSourceLabel = `环境变量 ${classified.envApiKeySource}`;
        } else if (classified.ambientAuthSource) {
          apiAuthSourceLabel = `系统环境身份 (${classified.ambientAuthSource})`;
        } else if (hasStoredApiEnvConfig(cred)) {
          apiAuthSourceLabel = "本地存储身份配置 (auth.json)";
        }
      }
    }

    const startedAt = Date.now();
    const bound = executionChannelsByModel.get(model);
    if (!bound || bound.mode === "custom") {
      throw new Error(
        `内置模型 "${model.provider}/${model.id}" 缺少有效执行通道绑定`
      );
    }
    const stream = getBuiltinModelsForMode(
      bound.mode,
      bound.registries
    ).streamSimple(
      bound.rawModel,
      {
        systemPrompt: "You are a connectivity check assistant.",
        messages: [
          {
            role: "user",
            content: "Reply with OK",
            timestamp: Date.now(),
          },
        ],
      },
      {
        maxTokens: 16,
        temperature: 0,
      }
    );
    const finalMsg = await stream.result();
    const elapsedMs = Date.now() - startedAt;
    if (finalMsg.stopReason === "error" || finalMsg.stopReason === "aborted") {
      return {
        ok: false,
        message: finalMsg.errorMessage || `停止原因: ${finalMsg.stopReason}`,
      };
    }

    if (cfg.mode === "oauth") {
      return {
        ok: true,
        message: `连接成功 · 订阅账号 OAuth (${model.provider} / ${model.id} · ${elapsedMs}ms)`,
      };
    }
    if (cfg.mode === "apikey") {
      return {
        ok: true,
        message: `连接成功 · ${apiAuthSourceLabel} (${model.provider} / ${model.id} · ${elapsedMs}ms)`,
      };
    }
    return {
      ok: true,
      message: `连接成功 (${model.provider} · ${model.id} · ${elapsedMs}ms)`,
    };
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : String(err),
    };
  }
}
