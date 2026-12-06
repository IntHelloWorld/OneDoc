import { getCatalogModelsForMode } from "../../lib/providerCatalog";
import {
  areProviderConfigsEqual,
  type CustomEndpointDraft,
  loadSavedCustomEndpointDraft,
} from "../../lib/providerUtils";
import {
  isCustomApiProtocol,
  validateProviderExecution,
} from "../../lib/providerValidation";
import type {
  CustomApiProtocol,
  ModelApiProtocol,
  ProviderCatalogItem,
  ProviderConfig,
  ProviderMode,
  ThinkingLevel,
} from "../../types/agent";

export interface BuiltinDraft {
  providerId: string;
  model: string;
  api: ModelApiProtocol;
  thinkingLevel: ThinkingLevel;
  temperature: number;
}

export const TAB_DESCRIPTIONS: Record<
  ProviderMode,
  { title: string; subtitle: string }
> = {
  oauth: {
    title: "订阅账号登录 (OAuth)",
    subtitle:
      "使用 Claude Pro/Max、ChatGPT Plus/Pro、GitHub Copilot 等订阅授权登录，与环境变量及 API Key 完全独立",
  },
  apikey: {
    title: "API 配置 (内置服务商)",
    subtitle:
      "自动识别系统环境变量 API Key 一键采用，或将手动输入的密钥保存至 Pi 本地凭证库",
  },
  custom: {
    title: "私有端点 / Ollama",
    subtitle:
      "接入企业内部网关、OpenAI / Anthropic / Gemini 兼容代理或本地免密 Ollama 服务",
  },
};

export function buildBuiltinDraft(
  provider: ProviderCatalogItem | undefined,
  mode: "oauth" | "apikey",
  fallback: {
    providerId: string;
    model?: string;
    api?: ModelApiProtocol;
    thinkingLevel: ThinkingLevel;
    temperature: number;
  }
): BuiltinDraft {
  const models = getCatalogModelsForMode(provider, mode);
  const matchedModel = models.find((m) => m.id === fallback.model);
  const chosen = matchedModel ?? models[0];
  return {
    providerId: provider?.id ?? fallback.providerId,
    model: chosen?.id ?? fallback.model ?? "",
    api: chosen?.api ?? fallback.api ?? "openai-completions",
    thinkingLevel: fallback.thinkingLevel,
    temperature: fallback.temperature,
  };
}

export function createInitialOAuthDraft(
  providerConfig: ProviderConfig,
  oauthProviders: ProviderCatalogItem[]
): BuiltinDraft {
  const defaultOAuth =
    (providerConfig.mode === "oauth"
      ? oauthProviders.find((p) => p.id === providerConfig.id)
      : undefined) ??
    oauthProviders.find((p) => p.oauthAuthenticated) ??
    oauthProviders[0];
  return buildBuiltinDraft(defaultOAuth, "oauth", {
    providerId:
      providerConfig.mode === "oauth"
        ? providerConfig.id
        : defaultOAuth?.id ?? "anthropic",
    model:
      providerConfig.mode === "oauth"
        ? providerConfig.model
        : defaultOAuth?.oauthModels[0]?.id ?? "claude-sonnet-4-5",
    api:
      providerConfig.mode === "oauth"
        ? providerConfig.api
        : defaultOAuth?.oauthModels[0]?.api ?? "anthropic-messages",
    thinkingLevel: providerConfig.thinkingLevel,
    temperature: providerConfig.temperature,
  });
}

export function createInitialApiKeyDraft(
  providerConfig: ProviderConfig,
  apiKeyProviders: ProviderCatalogItem[]
): BuiltinDraft {
  const defaultApi =
    (providerConfig.mode === "apikey"
      ? apiKeyProviders.find((p) => p.id === providerConfig.id)
      : undefined) ??
    apiKeyProviders.find((p) => p.apiKeyAuthenticated) ??
    apiKeyProviders.find((p) => p.id === "deepseek") ??
    apiKeyProviders[0];
  return buildBuiltinDraft(defaultApi, "apikey", {
    providerId:
      providerConfig.mode === "apikey"
        ? providerConfig.id
        : defaultApi?.id ?? "deepseek",
    model:
      providerConfig.mode === "apikey"
        ? providerConfig.model
        : defaultApi?.apiKeyModels[0]?.id ?? "",
    api:
      providerConfig.mode === "apikey"
        ? providerConfig.api
        : defaultApi?.apiKeyModels[0]?.api ?? "openai-completions",
    thinkingLevel: providerConfig.thinkingLevel,
    temperature: providerConfig.temperature,
  });
}

export function createInitialCustomDraft(
  providerConfig: ProviderConfig
): CustomEndpointDraft {
  if (providerConfig.mode === "custom") {
    const safeCustomApi: CustomApiProtocol = isCustomApiProtocol(
      providerConfig.api
    )
      ? providerConfig.api
      : "openai-completions";
    return {
      name: providerConfig.name || "私有端点",
      api: safeCustomApi,
      baseUrl: providerConfig.baseUrl,
      model: providerConfig.model,
      temperature: providerConfig.temperature,
      thinkingLevel: providerConfig.thinkingLevel,
    };
  }
  return loadSavedCustomEndpointDraft({
    temperature: providerConfig.temperature,
    thinkingLevel: providerConfig.thinkingLevel,
  });
}

export function sortOAuthProviders(
  oauthProviders: ProviderCatalogItem[],
  providerConfig: ProviderConfig
): ProviderCatalogItem[] {
  return [...oauthProviders].sort((a, b) => {
    const aActive =
      providerConfig.mode === "oauth" && providerConfig.id === a.id ? 0 : 1;
    const bActive =
      providerConfig.mode === "oauth" && providerConfig.id === b.id ? 0 : 1;
    if (aActive !== bActive) return aActive - bActive;
    const aAuth = a.oauthAuthenticated ? 0 : 1;
    const bAuth = b.oauthAuthenticated ? 0 : 1;
    return aAuth - bAuth;
  });
}

export function filterAndSortApiKeyProviders(
  apiKeyProviders: ProviderCatalogItem[],
  searchQuery: string,
  providerConfig: ProviderConfig
): ProviderCatalogItem[] {
  const q = searchQuery.trim().toLowerCase();
  const list = apiKeyProviders.filter((p) => {
    if (!q) return true;
    return (
      p.id.toLowerCase().includes(q) ||
      p.name.toLowerCase().includes(q) ||
      (p.envApiKeySource?.toLowerCase().includes(q) ?? false) ||
      (p.ambientAuthSource?.toLowerCase().includes(q) ?? false)
    );
  });
  return [...list].sort((a, b) => {
    const aActive =
      providerConfig.mode === "apikey" && providerConfig.id === a.id ? 0 : 1;
    const bActive =
      providerConfig.mode === "apikey" && providerConfig.id === b.id ? 0 : 1;
    if (aActive !== bActive) return aActive - bActive;
    const aAuth = a.apiKeyAuthenticated ? 0 : 1;
    const bAuth = b.apiKeyAuthenticated ? 0 : 1;
    return aAuth - bAuth;
  });
}

export function buildCandidateProviderConfig(params: {
  mode: ProviderMode;
  oauthProviders: ProviderCatalogItem[];
  apiKeyProviders: ProviderCatalogItem[];
  oauthDraft: BuiltinDraft;
  apiKeyDraft: BuiltinDraft;
  customDraft: CustomEndpointDraft;
  customApiKeyInput: string;
}): ProviderConfig {
  const {
    mode,
    oauthProviders,
    apiKeyProviders,
    oauthDraft,
    apiKeyDraft,
    customDraft,
    customApiKeyInput,
  } = params;
  if (mode === "oauth") {
    const cat = oauthProviders.find((p) => p.id === oauthDraft.providerId);
    return {
      mode: "oauth",
      id: oauthDraft.providerId,
      name: cat?.oauthName || cat?.name || oauthDraft.providerId,
      api: oauthDraft.api,
      baseUrl: "",
      apiKey: "",
      model: oauthDraft.model.trim(),
      temperature: oauthDraft.temperature,
      thinkingLevel: oauthDraft.thinkingLevel,
    };
  }
  if (mode === "apikey") {
    const cat = apiKeyProviders.find((p) => p.id === apiKeyDraft.providerId);
    return {
      mode: "apikey",
      id: apiKeyDraft.providerId,
      name: cat?.name || apiKeyDraft.providerId,
      api: apiKeyDraft.api,
      baseUrl: "",
      apiKey: "",
      model: apiKeyDraft.model.trim(),
      temperature: apiKeyDraft.temperature,
      thinkingLevel: apiKeyDraft.thinkingLevel,
    };
  }
  return {
    mode: "custom",
    id: "custom-endpoint",
    name: customDraft.name.trim() || "私有端点",
    api: customDraft.api,
    baseUrl: customDraft.baseUrl.trim(),
    apiKey: customApiKeyInput.trim(),
    model: customDraft.model.trim(),
    temperature: customDraft.temperature,
    thinkingLevel: customDraft.thinkingLevel,
  };
}

export function computeSettingsApplyState(params: {
  activeTab: ProviderMode;
  desktopMode: boolean;
  providerConfig: ProviderConfig;
  providerCatalog: ProviderCatalogItem[];
  candidateConfig: ProviderConfig;
  selectedOAuthProvider: ProviderCatalogItem | undefined;
  selectedApiProvider: ProviderCatalogItem | undefined;
  oauthDraft: BuiltinDraft;
  apiKeyDraft: BuiltinDraft;
  apiKeyInput: string;
  applying: boolean;
}): {
  draftBlockedReason: string | null;
  isCurrentTabUnchanged: boolean;
  applyButtonDisabled: boolean;
  applyButtonLabel: string;
} {
  const {
    activeTab,
    desktopMode,
    providerConfig,
    providerCatalog,
    candidateConfig,
    selectedOAuthProvider,
    selectedApiProvider,
    oauthDraft,
    apiKeyDraft,
    apiKeyInput,
    applying,
  } = params;

  let draftBlockedReason: string | null = null;
  if (activeTab === "oauth") {
    if (!desktopMode) {
      draftBlockedReason = "订阅账号登录与切换请在 Tauri 桌面端中使用";
    } else if (!selectedOAuthProvider) {
      draftBlockedReason = "请选择一个订阅账号服务商";
    } else if (
      !selectedOAuthProvider.oauthAuthenticated &&
      selectedOAuthProvider.oauthProbeError
    ) {
      draftBlockedReason = `凭证状态探测失败：${selectedOAuthProvider.oauthProbeError}`;
    } else if (!selectedOAuthProvider.oauthAuthenticated) {
      draftBlockedReason = `请先完成「${
        selectedOAuthProvider.oauthName || selectedOAuthProvider.name
      }」的 OAuth 登录`;
    } else if (!oauthDraft.model.trim()) {
      draftBlockedReason = "请选择或填写模型 ID";
    }
  } else if (activeTab === "apikey") {
    if (!desktopMode) {
      draftBlockedReason = "内置 API 服务商凭证请在 Tauri 桌面端中配置";
    } else if (!selectedApiProvider) {
      draftBlockedReason = "请选择一个 API 服务商";
    } else if (
      !selectedApiProvider.apiKeyAuthenticated &&
      !apiKeyInput.trim()
    ) {
      draftBlockedReason = selectedApiProvider.apiKeyProbeError
        ? `凭证状态探测失败：${selectedApiProvider.apiKeyProbeError}`
        : `请先输入「${selectedApiProvider.name}」的 API Key 或使用系统环境变量`;
    } else if (!apiKeyDraft.model.trim()) {
      draftBlockedReason = "请选择或填写模型 ID";
    }
  } else {
    const customCheck = validateProviderExecution(candidateConfig, {
      isDesktop: desktopMode,
      catalog: providerCatalog,
    });
    if (!customCheck.ok) {
      draftBlockedReason = customCheck.reason || "私有端点配置尚未完成";
    }
  }

  const isCurrentTabUnchanged =
    activeTab === providerConfig.mode &&
    areProviderConfigsEqual(candidateConfig, providerConfig) &&
    !(activeTab === "apikey" && apiKeyInput.trim());

  const applyButtonDisabled =
    applying || Boolean(draftBlockedReason) || isCurrentTabUnchanged;

  const applyButtonLabel = isCurrentTabUnchanged
    ? "当前已激活"
    : activeTab === providerConfig.mode
    ? "更新生效配置"
    : activeTab === "oauth"
    ? "启用此订阅配置"
    : activeTab === "apikey"
    ? "启用此 API 配置"
    : "启用此私有端点";

  return {
    draftBlockedReason,
    isCurrentTabUnchanged,
    applyButtonDisabled,
    applyButtonLabel,
  };
}
