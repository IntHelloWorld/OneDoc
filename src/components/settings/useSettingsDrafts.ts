import { useEffect, useMemo, useRef, useState } from "react";
import {
  clearPiProviderApiKey,
  logoutPiProvider,
  refreshPiProviders,
  respondPiLoginPrompt,
  setPiProviderApiKey,
  syncPiProviderConfig,
  testPiProviderConnection,
} from "../../lib/agentEngine";
import {
  areProviderConfigsEqual,
  type CustomEndpointDraft,
  DEFAULT_CUSTOM_ENDPOINT_DRAFT,
  describeActiveProvider,
  getCatalogModelsForMode,
  isCustomApiProtocol,
  loadSavedCustomEndpointDraft,
  validateProviderExecution,
} from "../../lib/providerUtils";
import { isTauriRuntime } from "../../lib/tauri/runtime";
import { openExternalUrl } from "../../lib/tauri/workspaceApi";
import { useAppStore } from "../../store/useAppStore";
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

export function useSettingsDrafts(open: boolean) {
  const providerConfig = useAppStore((s) => s.providerConfig);
  const setProviderConfig = useAppStore((s) => s.setProviderConfig);
  const providerCatalog = useAppStore((s) => s.providerCatalog);
  const authFilePath = useAppStore((s) => s.authFilePath);
  const authFlow = useAppStore((s) => s.authFlow);
  const setAuthFlow = useAppStore((s) => s.setAuthFlow);
  const showToast = useAppStore((s) => s.showToast);

  const [activeTab, setActiveTab] = useState<ProviderMode>(providerConfig.mode);
  const [oauthDraft, setOauthDraft] = useState<BuiltinDraft>({
    providerId: "anthropic",
    model: "claude-sonnet-4-5",
    api: "anthropic-messages",
    thinkingLevel: providerConfig.thinkingLevel,
    temperature: providerConfig.temperature,
  });
  const [apiKeyDraft, setApiKeyDraft] = useState<BuiltinDraft>({
    providerId: "anthropic",
    model: "claude-sonnet-4-5",
    api: "anthropic-messages",
    thinkingLevel: providerConfig.thinkingLevel,
    temperature: providerConfig.temperature,
  });
  const [customDraft, setCustomDraft] = useState<CustomEndpointDraft>(
    DEFAULT_CUSTOM_ENDPOINT_DRAFT
  );
  // Keep custom endpoint secret strictly in volatile UI state (never in draft localStorage)
  const [customApiKeyInput, setCustomApiKeyInput] = useState("");

  const [searchQuery, setSearchQuery] = useState("");
  const [promptInput, setPromptInput] = useState("");
  const [apiKeyInput, setApiKeyInput] = useState("");
  const [savingKey, setSavingKey] = useState(false);
  const [applying, setApplying] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);

  const connTestSeqRef = useRef(0);
  const activeConfigVersionRef = useRef(0);
  const desktopMode = isTauriRuntime();

  const oauthProviders = useMemo(
    () => providerCatalog.filter((p) => p.hasOAuth),
    [providerCatalog]
  );
  const apiKeyProviders = useMemo(
    () => providerCatalog.filter((p) => p.hasApiKey),
    [providerCatalog]
  );

  // Initialize independent tab drafts when modal opens
  useEffect(() => {
    if (!open) {
      activeConfigVersionRef.current += 1;
      setTesting(false);
      setTestResult(null);
      return;
    }

    setActiveTab(providerConfig.mode);
    setTestResult(null);
    setTesting(false);
    setPromptInput("");
    setApiKeyInput("");
    setSearchQuery("");

    const defaultOAuth =
      (providerConfig.mode === "oauth"
        ? oauthProviders.find((p) => p.id === providerConfig.id)
        : undefined) ??
      oauthProviders.find((p) => p.oauthAuthenticated) ??
      oauthProviders[0];

    setOauthDraft(
      buildBuiltinDraft(defaultOAuth, "oauth", {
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
      })
    );

    const defaultApi =
      (providerConfig.mode === "apikey"
        ? apiKeyProviders.find((p) => p.id === providerConfig.id)
        : undefined) ??
      apiKeyProviders.find((p) => p.apiKeyAuthenticated) ??
      apiKeyProviders.find((p) => p.id === "deepseek") ??
      apiKeyProviders[0];

    setApiKeyDraft(
      buildBuiltinDraft(defaultApi, "apikey", {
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
      })
    );

    if (providerConfig.mode === "custom") {
      const safeCustomApi: CustomApiProtocol = isCustomApiProtocol(
        providerConfig.api
      )
        ? providerConfig.api
        : "openai-completions";
      setCustomDraft({
        name: providerConfig.name || "私有端点",
        api: safeCustomApi,
        baseUrl: providerConfig.baseUrl,
        model: providerConfig.model,
        temperature: providerConfig.temperature,
        thinkingLevel: providerConfig.thinkingLevel,
      });
      setCustomApiKeyInput(providerConfig.apiKey);
    } else {
      setCustomDraft(
        loadSavedCustomEndpointDraft({
          temperature: providerConfig.temperature,
          thinkingLevel: providerConfig.thinkingLevel,
        })
      );
      setCustomApiKeyInput("");
    }

    if (isTauriRuntime()) {
      void refreshPiProviders().catch((err) => {
        showToast(
          "error",
          `刷新服务商目录失败: ${err instanceof Error ? err.message : String(err)}`
        );
      });
    }
  }, [open]);

  // Backfill builtin drafts if catalog arrives after modal opened (or model is no longer in channel)
  useEffect(() => {
    if (!open || providerCatalog.length === 0) return;

    if (oauthProviders.length > 0) {
      setOauthDraft((prev) => {
        const matched = oauthProviders.find((p) => p.id === prev.providerId);
        if (
          matched &&
          prev.model &&
          matched.oauthModels.some((m) => m.id === prev.model)
        ) {
          return prev;
        }
        const target =
          matched ??
          oauthProviders.find((p) => p.oauthAuthenticated) ??
          oauthProviders[0];
        return buildBuiltinDraft(target, "oauth", {
          providerId: target.id,
          model: prev.model,
          api: prev.api,
          thinkingLevel: prev.thinkingLevel,
          temperature: prev.temperature,
        });
      });
    }

    if (apiKeyProviders.length > 0) {
      setApiKeyDraft((prev) => {
        const matched = apiKeyProviders.find((p) => p.id === prev.providerId);
        if (
          matched &&
          prev.model &&
          matched.apiKeyModels.some((m) => m.id === prev.model)
        ) {
          return prev;
        }
        const target =
          matched ??
          apiKeyProviders.find((p) => p.apiKeyAuthenticated) ??
          apiKeyProviders.find((p) => p.id === "deepseek") ??
          apiKeyProviders[0];
        return buildBuiltinDraft(target, "apikey", {
          providerId: target.id,
          model: prev.model,
          api: prev.api,
          thinkingLevel: prev.thinkingLevel,
          temperature: prev.temperature,
        });
      });
    }
  }, [open, providerCatalog.length, oauthProviders, apiKeyProviders]);

  // Keep OAuth draft aligned after OAuth login succeeds & auto-activates
  useEffect(() => {
    if (
      open &&
      authFlow?.status === "success" &&
      providerConfig.mode === "oauth"
    ) {
      setOauthDraft({
        providerId: providerConfig.id,
        model: providerConfig.model,
        api: providerConfig.api,
        thinkingLevel: providerConfig.thinkingLevel,
        temperature: providerConfig.temperature,
      });
    }
  }, [
    open,
    authFlow?.status,
    providerConfig.mode,
    providerConfig.id,
    providerConfig.model,
    providerConfig.api,
    providerConfig.thinkingLevel,
    providerConfig.temperature,
  ]);

  // Clear stale connection test results and bump config version whenever applied providerConfig changes
  const activeConfigSignature = `${providerConfig.mode}|${providerConfig.id}|${providerConfig.api}|${providerConfig.baseUrl}|${providerConfig.apiKey}|${providerConfig.model}`;
  useEffect(() => {
    activeConfigVersionRef.current += 1;
    setTesting(false);
    setTestResult(null);
  }, [activeConfigSignature]);

  useEffect(() => {
    setPromptInput("");
  }, [authFlow?.prompt?.promptId]);

  const sortedOAuthProviders = useMemo(() => {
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
  }, [oauthProviders, providerConfig.mode, providerConfig.id]);

  const envDetectedProviders = useMemo(
    () => apiKeyProviders.filter((p) => Boolean(p.envApiKeySource)),
    [apiKeyProviders]
  );

  const filteredApiKeyProviders = useMemo(() => {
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
  }, [apiKeyProviders, searchQuery, providerConfig.mode, providerConfig.id]);

  const activeSummary = describeActiveProvider(
    providerConfig,
    providerCatalog,
    desktopMode
  );
  const selectedOAuthProvider = oauthProviders.find(
    (p) => p.id === oauthDraft.providerId
  );
  const selectedApiProvider = apiKeyProviders.find(
    (p) => p.id === apiKeyDraft.providerId
  );

  const oauthLoggedInCount = oauthProviders.filter(
    (p) => p.oauthAuthenticated
  ).length;
  const oauthProbeErrors = oauthProviders.filter((p) =>
    Boolean(p.oauthProbeError)
  );
  const apiKeyProbeErrors = apiKeyProviders.filter((p) =>
    Boolean(p.apiKeyProbeError)
  );

  const selectOAuthProvider = (p: ProviderCatalogItem) => {
    setOauthDraft((prev) =>
      buildBuiltinDraft(p, "oauth", {
        providerId: p.id,
        model: prev.providerId === p.id ? prev.model : undefined,
        api: prev.providerId === p.id ? prev.api : undefined,
        thinkingLevel: prev.thinkingLevel,
        temperature: prev.temperature,
      })
    );
  };

  const selectApiKeyProvider = (p: ProviderCatalogItem) => {
    setApiKeyInput("");
    setApiKeyDraft((prev) =>
      buildBuiltinDraft(p, "apikey", {
        providerId: p.id,
        model: prev.providerId === p.id ? prev.model : undefined,
        api: prev.providerId === p.id ? prev.api : undefined,
        thinkingLevel: prev.thinkingLevel,
        temperature: prev.temperature,
      })
    );
  };

  const buildCandidateConfig = (mode: ProviderMode): ProviderConfig => {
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
  };

  /**
   * Commit active config ONLY after sidecar ACK (or browser preflight) succeeds.
   * On failure, previous active `providerConfig` stays untouched and error is raised.
   */
  const activateConfig = async (
    nextCfg: ProviderConfig,
    toastText?: string
  ) => {
    const switchedChannel = nextCfg.mode !== providerConfig.mode;
    await syncPiProviderConfig(nextCfg);
    setProviderConfig(nextCfg);
    const desc = describeActiveProvider(nextCfg, providerCatalog, desktopMode);
    showToast(
      "success",
      toastText ||
        (switchedChannel
          ? `已切换至「${desc.channelLabel}」：${desc.providerTitle} (${nextCfg.model})`
          : `已更新生效模型：${desc.providerTitle} (${nextCfg.model})`)
    );
  };

  const handleSaveApiKeyOnly = async () => {
    const trimmed = apiKeyInput.trim();
    if (!trimmed || !selectedApiProvider) return;
    setSavingKey(true);
    try {
      await setPiProviderApiKey(selectedApiProvider.id, trimmed);
      setApiKeyInput("");
    } catch (err) {
      showToast(
        "error",
        `保存 API Key 失败: ${err instanceof Error ? err.message : String(err)}`
      );
    } finally {
      setSavingKey(false);
    }
  };

  const handleClearStoredApiKey = (providerId: string) => {
    // Always use single-lock atomic clear_api_key so
    // concurrently written env-only config is never deleted.
    void clearPiProviderApiKey(providerId).catch((err) => {
      showToast(
        "error",
        `清除本地密钥失败: ${err instanceof Error ? err.message : String(err)}`
      );
    });
  };

  const handleLogoutProvider = async (
    providerId: string,
    authType: "oauth" | "api_key"
  ) => {
    try {
      await logoutPiProvider(providerId, authType);
    } catch (err) {
      showToast(
        "error",
        `清除本地凭证失败: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  };

  const handleAdoptEnvProvider = async (p: ProviderCatalogItem) => {
    if (!p.envApiKeySource) return;
    const nextDraft = buildBuiltinDraft(p, "apikey", {
      providerId: p.id,
      model: apiKeyDraft.providerId === p.id ? apiKeyDraft.model : undefined,
      api: apiKeyDraft.providerId === p.id ? apiKeyDraft.api : undefined,
      thinkingLevel: apiKeyDraft.thinkingLevel,
      temperature: apiKeyDraft.temperature,
    });
    const nextCfg: ProviderConfig = {
      mode: "apikey",
      id: nextDraft.providerId,
      name: p.name,
      api: nextDraft.api,
      baseUrl: "",
      apiKey: "",
      model: nextDraft.model.trim(),
      temperature: nextDraft.temperature,
      thinkingLevel: nextDraft.thinkingLevel,
    };

    setApplying(true);
    try {
      if (p.hasStoredApiKey) {
        const clearRes = await clearPiProviderApiKey(p.id);
        if (clearRes.reason === "type_mismatch") {
          throw new Error(
            `${p.name} 的本地凭证类型已变更，已中止清除操作，请刷新后重试`
          );
        }
      }
      await activateConfig(
        nextCfg,
        `已直接采用环境变量 ${p.envApiKeySource} 并启用 ${p.name} (${nextCfg.model})`
      );
      setApiKeyDraft(nextDraft);
      setApiKeyInput("");
    } catch (err) {
      showToast(
        "error",
        `采用环境变量失败: ${err instanceof Error ? err.message : String(err)}`
      );
    } finally {
      setApplying(false);
    }
  };

  const handleApplyActiveTab = async () => {
    setApplying(true);
    try {
      if (
        activeTab === "apikey" &&
        apiKeyInput.trim() &&
        selectedApiProvider &&
        desktopMode
      ) {
        await setPiProviderApiKey(selectedApiProvider.id, apiKeyInput.trim());
        setApiKeyInput("");
      }
      const nextCfg = buildCandidateConfig(activeTab);
      await activateConfig(nextCfg);
    } catch (err) {
      showToast(
        "error",
        `应用模型配置失败: ${err instanceof Error ? err.message : String(err)}`
      );
    } finally {
      setApplying(false);
    }
  };

  const handleTestAppliedConfig = async () => {
    const reqSeq = ++connTestSeqRef.current;
    const cfgVersion = activeConfigVersionRef.current;
    const targetCfg = providerConfig;

    setTesting(true);
    setTestResult(null);
    try {
      const res = await testPiProviderConnection(targetCfg);
      if (
        connTestSeqRef.current !== reqSeq ||
        activeConfigVersionRef.current !== cfgVersion
      ) {
        return;
      }
      setTestResult(res);
    } catch (e) {
      if (
        connTestSeqRef.current !== reqSeq ||
        activeConfigVersionRef.current !== cfgVersion
      ) {
        return;
      }
      setTestResult({
        ok: false,
        message: e instanceof Error ? e.message : String(e),
      });
    } finally {
      if (
        connTestSeqRef.current === reqSeq &&
        activeConfigVersionRef.current === cfgVersion
      ) {
        setTesting(false);
      }
    }
  };

  const handleCopyDeviceCode = async (code: string, url: string) => {
    try {
      await navigator.clipboard.writeText(code);
      showToast("success", `已复制授权码 ${code} 并打开验证网页`);
    } catch {
      showToast("info", `授权码：${code}`);
    }
    if (isTauriRuntime() && url) {
      await openExternalUrl(url);
    }
  };

  const handleSubmitPrompt = () => {
    if (!authFlow?.prompt) return;
    void respondPiLoginPrompt(authFlow.prompt.promptId, promptInput);
  };

  const handleRefreshProviders = () => {
    void refreshPiProviders().catch((err) => {
      showToast(
        "error",
        `刷新凭证状态失败: ${err instanceof Error ? err.message : String(err)}`
      );
    });
  };

  const candidateConfig = buildCandidateConfig(activeTab);

  // Validate active tab readiness for the primary apply button (shared rules with test/send)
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
    desktopMode,
    providerConfig,
    authFilePath,
    authFlow,
    setAuthFlow,
    activeTab,
    setActiveTab,
    oauthDraft,
    setOauthDraft,
    apiKeyDraft,
    setApiKeyDraft,
    customDraft,
    setCustomDraft,
    customApiKeyInput,
    setCustomApiKeyInput,
    searchQuery,
    setSearchQuery,
    promptInput,
    setPromptInput,
    apiKeyInput,
    setApiKeyInput,
    savingKey,
    applying,
    testing,
    testResult,
    setTestResult,
    oauthProviders,
    apiKeyProviders,
    sortedOAuthProviders,
    envDetectedProviders,
    filteredApiKeyProviders,
    activeSummary,
    selectedOAuthProvider,
    selectedApiProvider,
    oauthLoggedInCount,
    oauthProbeErrors,
    apiKeyProbeErrors,
    selectOAuthProvider,
    selectApiKeyProvider,
    handleSaveApiKeyOnly,
    handleClearStoredApiKey,
    handleLogoutProvider,
    handleAdoptEnvProvider,
    handleApplyActiveTab,
    handleTestAppliedConfig,
    handleCopyDeviceCode,
    handleSubmitPrompt,
    handleRefreshProviders,
    draftBlockedReason,
    isCurrentTabUnchanged,
    applyButtonDisabled,
    applyButtonLabel,
  };
}
