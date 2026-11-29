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
  type CustomEndpointDraft,
  describeActiveProvider,
} from "../../lib/providerUtils";
import { isTauriRuntime } from "../../lib/tauri/runtime";
import { openExternalUrl } from "../../lib/tauri/workspaceApi";
import { useAppStore } from "../../store/useAppStore";
import type {
  ProviderCatalogItem,
  ProviderConfig,
  ProviderMode,
} from "../../types/agent";
import {
  type BuiltinDraft,
  TAB_DESCRIPTIONS,
  buildBuiltinDraft,
  buildCandidateProviderConfig,
  computeSettingsApplyState,
  createInitialApiKeyDraft,
  createInitialCustomDraft,
  createInitialOAuthDraft,
  filterAndSortApiKeyProviders,
  sortOAuthProviders,
} from "./settingsHelpers";

export { TAB_DESCRIPTIONS, type BuiltinDraft };

export function useSettingsDrafts() {
  const providerConfig = useAppStore((s) => s.providerConfig);
  const setProviderConfig = useAppStore((s) => s.setProviderConfig);
  const providerCatalog = useAppStore((s) => s.providerCatalog);
  const authFilePath = useAppStore((s) => s.authFilePath);
  const authFlow = useAppStore((s) => s.authFlow);
  const setAuthFlow = useAppStore((s) => s.setAuthFlow);
  const showToast = useAppStore((s) => s.showToast);

  const desktopMode = isTauriRuntime();

  const oauthProviders = useMemo(
    () => providerCatalog.filter((p) => p.hasOAuth),
    [providerCatalog]
  );
  const apiKeyProviders = useMemo(
    () => providerCatalog.filter((p) => p.hasApiKey),
    [providerCatalog]
  );

  const [activeTab, setActiveTab] = useState<ProviderMode>(providerConfig.mode);
  const [oauthDraft, setOauthDraft] = useState<BuiltinDraft>(() =>
    createInitialOAuthDraft(providerConfig, oauthProviders)
  );
  const [apiKeyDraft, setApiKeyDraft] = useState<BuiltinDraft>(() =>
    createInitialApiKeyDraft(providerConfig, apiKeyProviders)
  );
  const [customDraft, setCustomDraft] = useState<CustomEndpointDraft>(() =>
    createInitialCustomDraft(providerConfig)
  );
  // Keep custom endpoint secret strictly in volatile UI state (never in draft localStorage)
  const [customApiKeyInput, setCustomApiKeyInput] = useState(() =>
    providerConfig.mode === "custom" ? providerConfig.apiKey : ""
  );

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

  // Refresh provider catalog on mount and invalidate any in-flight test on unmount
  useEffect(() => {
    if (isTauriRuntime()) {
      void refreshPiProviders().catch((err) => {
        showToast(
          "error",
          `刷新服务商目录失败: ${err instanceof Error ? err.message : String(err)}`
        );
      });
    }
    return () => {
      activeConfigVersionRef.current += 1;
    };
  }, []);

  // Backfill builtin drafts if catalog arrives after modal opened (or model is no longer in channel)
  useEffect(() => {
    if (providerCatalog.length === 0) return;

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
  }, [providerCatalog.length, oauthProviders, apiKeyProviders]);

  // Keep OAuth draft aligned after OAuth login succeeds & auto-activates
  useEffect(() => {
    if (authFlow?.status === "success" && providerConfig.mode === "oauth") {
      setOauthDraft({
        providerId: providerConfig.id,
        model: providerConfig.model,
        api: providerConfig.api,
        thinkingLevel: providerConfig.thinkingLevel,
        temperature: providerConfig.temperature,
      });
    }
  }, [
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

  const sortedOAuthProviders = useMemo(
    () => sortOAuthProviders(oauthProviders, providerConfig),
    [oauthProviders, providerConfig]
  );

  const envDetectedProviders = useMemo(
    () => apiKeyProviders.filter((p) => Boolean(p.envApiKeySource)),
    [apiKeyProviders]
  );

  const filteredApiKeyProviders = useMemo(
    () =>
      filterAndSortApiKeyProviders(
        apiKeyProviders,
        searchQuery,
        providerConfig
      ),
    [apiKeyProviders, searchQuery, providerConfig]
  );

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
      const nextCfg = buildCandidateProviderConfig({
        mode: activeTab,
        oauthProviders,
        apiKeyProviders,
        oauthDraft,
        apiKeyDraft,
        customDraft,
        customApiKeyInput,
      });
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

  const candidateConfig = buildCandidateProviderConfig({
    mode: activeTab,
    oauthProviders,
    apiKeyProviders,
    oauthDraft,
    apiKeyDraft,
    customDraft,
    customApiKeyInput,
  });

  const {
    draftBlockedReason,
    isCurrentTabUnchanged,
    applyButtonDisabled,
    applyButtonLabel,
  } = computeSettingsApplyState({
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
  });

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
