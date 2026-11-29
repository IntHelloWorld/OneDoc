import type {
  Api,
  Context,
  Credential,
  Model,
  SimpleStreamOptions,
} from "@earendil-works/pi-ai";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import {
  defaultRegistries,
  getBuiltinModelsForMode,
  type ChannelRegistries,
} from "./channelRegistries.js";
import {
  buildIsolatedCustomRequestContext,
  CUSTOM_PROVIDER_ID,
  type CustomRequestContext,
} from "./customEndpoint.js";
import {
  classifyNonStoredApiAuth,
  hasRealStoredApiKey,
  hasStoredApiEnvConfig,
} from "./providerCatalog.js";
import {
  isProviderMode,
  type ModelApiProtocol,
  type ProviderMode,
  type SidecarProviderConfig,
} from "./protocol/index.js";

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
  const ctx = buildIsolatedCustomRequestContext(cfg);
  executionChannelsByModel.set(
    ctx.model as Model<Api>,
    Object.freeze({
      mode: "custom",
      providerId: CUSTOM_PROVIDER_ID,
      modelId: ctx.model.id,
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

/**
 * Important: Never inject an empty or stale apiKey here, because Models.applyAuth()
 * prioritizes `options.apiKey` over stored OAuth tokens in FileCredentialStore.
 * Every model (builtin oauth/apikey/builtin AND custom) MUST execute strictly
 * through its immutable WeakMap `BoundExecutionChannel` binding; unbound or
 * mismatched models immediately abort instead of falling back to active config.
 */
export function createPiStreamFn(
  getConfig?: () => SidecarProviderConfig
): StreamFn {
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
