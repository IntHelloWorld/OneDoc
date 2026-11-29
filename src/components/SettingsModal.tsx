import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  KeyRound,
  Loader2,
  LogIn,
  LogOut,
  PlugZap,
  RefreshCw,
  Search,
  Server,
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
  XCircle,
} from "lucide-react";
import {
  cancelPiLogin,
  logoutPiProvider,
  refreshPiProviders,
  respondPiLoginPrompt,
  setPiProviderApiKey,
  startPiLogin,
  syncPiProviderConfig,
  testPiProviderConnection,
} from "../lib/agentEngine";
import {
  areProviderConfigsEqual,
  type CustomEndpointDraft,
  DEFAULT_CUSTOM_ENDPOINT_DRAFT,
  describeActiveProvider,
  getCatalogModelsForMode,
  getThinkingLevelLabel,
  isBrowserSupportedCustomApi,
  isCustomApiProtocol,
  isLocalCustomUrl,
  loadSavedCustomEndpointDraft,
  validateProviderExecution,
} from "../lib/providerUtils";
import { isTauriRuntime, openExternalUrl } from "../lib/tauriBridge";
import { useAppStore } from "../store/useAppStore";
import type {
  AuthUiState,
  CatalogModelInfo,
  CustomApiProtocol,
  ModelApiProtocol,
  ProviderCatalogItem,
  ProviderConfig,
  ProviderMode,
  ThinkingLevel,
} from "../types/agent";

interface BuiltinDraft {
  providerId: string;
  model: string;
  api: ModelApiProtocol;
  thinkingLevel: ThinkingLevel;
  temperature: number;
}

const TAB_DESCRIPTIONS: Record<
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

const INPUT_CLASS =
  "w-full px-3 py-2 text-xs text-zinc-900 placeholder:text-zinc-400 bg-white border border-zinc-200/90 rounded-lg outline-none focus:border-indigo-400 focus:ring-2 focus:ring-indigo-500/10 transition-all select-text";

const SELECT_CLASS =
  "w-full px-2.5 py-2 text-xs text-zinc-900 bg-white border border-zinc-200/90 rounded-lg outline-none focus:border-indigo-400 focus:ring-2 focus:ring-indigo-500/10 transition-all cursor-pointer";

function buildBuiltinDraft(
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

function InferenceControls({
  models,
  model,
  thinkingLevel,
  temperature,
  modelPlaceholder,
  onModelChange,
  onThinkingChange,
  onTemperatureChange,
}: {
  models?: CatalogModelInfo[];
  model: string;
  thinkingLevel: ThinkingLevel;
  temperature: number;
  modelPlaceholder?: string;
  onModelChange: (modelId: string, api?: ModelApiProtocol) => void;
  onThinkingChange: (level: ThinkingLevel) => void;
  onTemperatureChange: (temp: number) => void;
}) {
  const hasCatalogModels = Boolean(models && models.length > 0);
  const isModelInCatalog = Boolean(
    models && models.some((m) => m.id === model)
  );

  return (
    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
      <div>
        <label className="block text-[11px] font-medium text-zinc-600 mb-1.5">
          模型 (Model ID)
        </label>
        {hasCatalogModels && models ? (
          <select
            value={isModelInCatalog ? model : ""}
            onChange={(e) => {
              const found = models.find((item) => item.id === e.target.value);
              if (found) {
                onModelChange(found.id, found.api);
              }
            }}
            className={SELECT_CLASS}
          >
            {!isModelInCatalog && (
              <option value="">自定义: {model || "未选择"}</option>
            )}
            {models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name} ({m.id})
              </option>
            ))}
          </select>
        ) : (
          <input
            type="text"
            value={model}
            onChange={(e) => onModelChange(e.target.value)}
            placeholder={modelPlaceholder || "claude-sonnet-4-5"}
            className={`${INPUT_CLASS} font-mono`}
          />
        )}
      </div>

      <div>
        <label className="block text-[11px] font-medium text-zinc-600 mb-1.5">
          深度思考 (Thinking)
        </label>
        <select
          value={thinkingLevel}
          onChange={(e) => onThinkingChange(e.target.value as ThinkingLevel)}
          className={SELECT_CLASS}
        >
          <option value="off">关闭 (Off)</option>
          <option value="low">轻量 (Low)</option>
          <option value="medium">均衡 (Medium)</option>
          <option value="high">深度 (High)</option>
        </select>
      </div>

      <div>
        <div className="flex items-center justify-between mb-1.5">
          <label className="text-[11px] font-medium text-zinc-600">
            随机度 (Temperature)
          </label>
          <span className="text-[11px] font-mono font-medium text-zinc-700 bg-white border border-zinc-200/80 px-1.5 py-0.5 rounded tabular-nums">
            {temperature.toFixed(1)}
          </span>
        </div>
        <div className="pt-1.5">
          <input
            type="range"
            min={0}
            max={1}
            step={0.1}
            value={temperature}
            onChange={(e) => onTemperatureChange(Number(e.target.value))}
            className="w-full accent-indigo-600 cursor-pointer"
          />
        </div>
      </div>
    </div>
  );
}

function AuthFlowBanner({
  authFlow,
  promptInput,
  onPromptInputChange,
  onSubmitPrompt,
  onCopyDeviceCode,
  onDismiss,
}: {
  authFlow: AuthUiState;
  promptInput: string;
  onPromptInputChange: (val: string) => void;
  onSubmitPrompt: () => void;
  onCopyDeviceCode: (code: string, url: string) => void;
  onDismiss: () => void;
}) {
  return (
    <div
      className={`p-4 rounded-xl border space-y-3 ${
        authFlow.status === "error"
          ? "bg-rose-50/75 border-rose-200/80"
          : authFlow.status === "success"
          ? "bg-emerald-50/75 border-emerald-200/80"
          : "bg-indigo-50/60 border-indigo-200/75"
      }`}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs font-semibold text-zinc-900">
          {authFlow.status === "running" && (
            <Loader2 className="w-4 h-4 animate-spin text-indigo-600" />
          )}
          {authFlow.status === "success" && (
            <CheckCircle2 className="w-4 h-4 text-emerald-600" />
          )}
          {authFlow.status === "error" && (
            <XCircle className="w-4 h-4 text-rose-600" />
          )}
          <span>
            {authFlow.providerName}{" "}
            {authFlow.status === "running"
              ? "正在进行 OAuth 授权登录..."
              : authFlow.status === "success"
              ? authFlow.autoActivated === false
                ? "订阅登录成功（已保留当前手动配置）"
                : "订阅登录成功（已自动激活）"
              : "登录未完成"}
          </span>
        </div>
        {authFlow.status === "running" ? (
          <button
            type="button"
            onClick={() => void cancelPiLogin()}
            className="px-2.5 py-1 rounded-lg text-[11px] font-medium bg-white border border-zinc-200/90 text-zinc-700 hover:bg-zinc-100 transition-colors cursor-pointer"
          >
            取消登录
          </button>
        ) : (
          <button
            type="button"
            onClick={onDismiss}
            className="p-1 rounded-md text-zinc-400 hover:text-zinc-800 hover:bg-white/60 transition-colors cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      {authFlow.deviceCode && (
        <div className="p-3.5 rounded-xl bg-white border border-zinc-200/80 flex items-center justify-between gap-3">
          <div>
            <div className="text-[11px] text-zinc-500">
              请在浏览器页面输入以下一次性设备授权码：
            </div>
            <div className="text-xl font-mono font-semibold tracking-[0.2em] text-zinc-900 tabular-nums mt-1 select-text">
              {authFlow.deviceCode.userCode}
            </div>
          </div>
          <button
            type="button"
            onClick={() =>
              onCopyDeviceCode(
                authFlow.deviceCode!.userCode,
                authFlow.deviceCode!.verificationUri
              )
            }
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-zinc-900 hover:bg-zinc-800 text-white transition-colors cursor-pointer shrink-0"
          >
            <Copy className="w-3.5 h-3.5" />
            <span>复制并打开网页</span>
          </button>
        </div>
      )}

      {authFlow.authUrl && (
        <div className="p-3 rounded-xl bg-white border border-zinc-200/80 flex items-center justify-between gap-3">
          <div className="min-w-0">
            {authFlow.instructions && (
              <div className="text-[11.5px] text-zinc-600 mb-0.5">
                {authFlow.instructions}
              </div>
            )}
            <div className="text-[11px] text-indigo-600 font-mono truncate select-text">
              {authFlow.authUrl}
            </div>
          </div>
          <button
            type="button"
            onClick={() => void openExternalUrl(authFlow.authUrl!)}
            className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-medium bg-indigo-50/80 hover:bg-indigo-100/80 text-indigo-700 border border-indigo-200/60 transition-colors shrink-0 cursor-pointer"
          >
            <ExternalLink className="w-3 h-3" />
            <span>打开浏览器</span>
          </button>
        </div>
      )}

      {authFlow.prompt && (
        <div className="p-3.5 rounded-xl bg-white border border-zinc-200/80 space-y-2.5">
          <div className="text-xs font-medium text-zinc-800">
            {authFlow.prompt.message}
          </div>
          {authFlow.prompt.type === "select" && authFlow.prompt.options ? (
            <div className="flex flex-wrap gap-2">
              {authFlow.prompt.options.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() =>
                    void respondPiLoginPrompt(
                      authFlow.prompt!.promptId,
                      opt.id
                    )
                  }
                  className="px-3 py-1.5 rounded-lg text-xs font-medium bg-[#FAFAFB] hover:bg-indigo-50/70 text-zinc-800 hover:text-indigo-700 border border-zinc-200/80 hover:border-indigo-200/80 transition-colors cursor-pointer"
                >
                  {opt.label}
                  {opt.description ? ` · ${opt.description}` : ""}
                </button>
              ))}
            </div>
          ) : (
            <div className="flex items-center gap-2">
              <input
                type={
                  authFlow.prompt.type === "secret" ? "password" : "text"
                }
                value={promptInput}
                onChange={(e) => onPromptInputChange(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") onSubmitPrompt();
                }}
                placeholder={
                  authFlow.prompt.placeholder ||
                  "粘贴授权回调 URL 或授权码..."
                }
                autoFocus
                className={INPUT_CLASS}
              />
              <button
                type="button"
                onClick={onSubmitPrompt}
                className="px-3.5 py-2 rounded-lg text-xs font-medium bg-zinc-900 hover:bg-zinc-800 text-white transition-colors shrink-0 cursor-pointer"
              >
                提交
              </button>
            </div>
          )}
        </div>
      )}

      {authFlow.progressMessages.length > 0 &&
        authFlow.status === "running" && (
          <div className="text-[11px] text-zinc-500 space-y-0.5 pl-0.5">
            {authFlow.progressMessages.map((m, i) => (
              <div key={i}>· {m}</div>
            ))}
          </div>
        )}

      {authFlow.error && (
        <div className="text-xs text-rose-700 break-all select-text">
          {authFlow.error}
        </div>
      )}
    </div>
  );
}

export function SettingsModal() {
  const open = useAppStore((s) => s.settingsOpen);
  const setOpen = useAppStore((s) => s.setSettingsOpen);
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

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && authFlow?.status !== "running") {
        setOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, authFlow?.status, setOpen]);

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

  if (!open) return null;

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
        if (p.hasStoredConfig) {
          // Preserve stored env/identity config (e.g. Vertex project/location)
          // while clearing only the overriding manual API key.
          await setPiProviderApiKey(p.id, "");
        } else {
          const logoutRes = await logoutPiProvider(p.id, "api_key");
          if (logoutRes.reason === "type_mismatch") {
            throw new Error(
              `${p.name} 的本地凭证类型已变更，已中止清除操作，请刷新后重试`
            );
          }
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

  const navItems: {
    mode: ProviderMode;
    label: string;
    icon: typeof ShieldCheck;
    badgeText?: string;
    badgeTone?: "emerald" | "zinc";
  }[] = [
    {
      mode: "oauth",
      label: "订阅账号登录",
      icon: ShieldCheck,
      badgeText:
        oauthLoggedInCount > 0
          ? `${oauthLoggedInCount} 已登`
          : `${oauthProviders.length}`,
      badgeTone: oauthLoggedInCount > 0 ? "emerald" : "zinc",
    },
    {
      mode: "apikey",
      label: "API 配置",
      icon: KeyRound,
      badgeText:
        envDetectedProviders.length > 0
          ? `${envDetectedProviders.length} 环境变量`
          : `${apiKeyProviders.length}`,
      badgeTone: envDetectedProviders.length > 0 ? "emerald" : "zinc",
    },
    {
      mode: "custom",
      label: "私有端点 / Ollama",
      icon: Server,
    },
  ];

  return (
    <div
      onClick={() => {
        if (authFlow?.status !== "running") setOpen(false);
      }}
      className="fixed inset-0 z-50 bg-zinc-950/35 backdrop-blur-xs flex items-center justify-center p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[940px] h-[84vh] max-h-[760px] bg-white rounded-2xl border border-zinc-200/80 shadow-[0_24px_64px_-16px_rgba(15,23,42,0.18)] flex overflow-hidden"
      >
        {/* Left Navigation Rail + Active Config & Standalone Connection Test */}
        <nav className="w-[272px] shrink-0 bg-[#FAFAFB] border-r border-zinc-200/75 flex flex-col justify-between p-3.5 gap-3">
          <div className="space-y-5">
            {/* Brand Header */}
            <div className="flex items-center gap-2.5 px-1.5 pt-0.5">
              <div className="w-7 h-7 rounded-lg bg-gradient-to-br from-indigo-600 to-violet-600 text-white flex items-center justify-center shadow-[0_4px_12px_-3px_rgba(79,70,229,0.45)] shrink-0">
                <Sparkles className="w-3.5 h-3.5" />
              </div>
              <div className="min-w-0">
                <div className="text-[13px] font-semibold tracking-tight text-zinc-900 truncate">
                  模型与 API 配置
                </div>
                <div className="text-[10.5px] text-zinc-500 truncate">
                  全局单模型激活 · Pi 引擎
                </div>
              </div>
            </div>

            {/* 3 Mutually Exclusive Connection Channels */}
            <div className="space-y-1">
              <div className="px-2 pb-1 text-[10.5px] font-medium text-zinc-400">
                接入方式（三选一生效）
              </div>
              {navItems.map((item) => {
                const Icon = item.icon;
                const isViewing = activeTab === item.mode;
                const isActiveChannel = providerConfig.mode === item.mode;
                return (
                  <button
                    key={item.mode}
                    type="button"
                    onClick={() => setActiveTab(item.mode)}
                    className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-xs font-medium transition-all cursor-pointer border ${
                      isViewing
                        ? "bg-white text-zinc-900 border-zinc-200/80 shadow-2xs"
                        : "text-zinc-600 hover:text-zinc-900 hover:bg-zinc-200/45 border-transparent"
                    }`}
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <Icon
                        className={`w-3.5 h-3.5 shrink-0 ${
                          isViewing ? "text-indigo-600" : "text-zinc-400"
                        }`}
                      />
                      <span className="truncate">{item.label}</span>
                    </span>

                    {isActiveChannel ? (
                      <span className="inline-flex items-center gap-1 text-[10px] font-medium px-1.5 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200/70 shrink-0">
                        <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                        已激活
                      </span>
                    ) : item.badgeText ? (
                      <span
                        className={`text-[10px] tabular-nums shrink-0 px-1.5 py-0.5 rounded-full ${
                          item.badgeTone === "emerald"
                            ? "bg-emerald-50/80 text-emerald-700"
                            : "text-zinc-400"
                        }`}
                      >
                        {item.badgeText}
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Standalone Active Config + Connection Test Module */}
          <div className="space-y-2 pt-3 border-t border-zinc-200/70">
            <div className="rounded-xl bg-white border border-zinc-200/80 shadow-2xs overflow-hidden">
              {/* Applied Config Summary */}
              <div className="p-3 space-y-2">
                <div className="flex items-center justify-between gap-1.5">
                  <span className="text-[10.5px] font-medium text-zinc-400">
                    当前已应用配置
                  </span>
                  <span
                    title={activeSummary.probeError}
                    className={`inline-flex items-center gap-1 text-[10px] font-medium px-1.5 py-0.5 rounded-full border ${
                      activeSummary.ready
                        ? "bg-emerald-50/90 text-emerald-700 border-emerald-200/60"
                        : activeSummary.probeError
                        ? "bg-rose-50/90 text-rose-700 border-rose-200/60"
                        : "bg-amber-50/90 text-amber-700 border-amber-200/60"
                    }`}
                  >
                    <span
                      className={`w-1.5 h-1.5 rounded-full ${
                        activeSummary.ready
                          ? "bg-emerald-500"
                          : activeSummary.probeError
                          ? "bg-rose-500"
                          : "bg-amber-500"
                      }`}
                    />
                    {activeSummary.statusLabel}
                  </span>
                </div>

                <div className="flex items-center gap-1.5 min-w-0">
                  <span className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 border border-indigo-200/60 shrink-0">
                    {activeSummary.channelLabel}
                  </span>
                  <span
                    title={activeSummary.providerTitle}
                    className="text-xs font-semibold text-zinc-900 truncate"
                  >
                    {activeSummary.providerTitle}
                  </span>
                </div>

                <div
                  title={providerConfig.model || "未填写模型 ID"}
                  className="text-[11px] font-mono text-zinc-700 bg-zinc-50 border border-zinc-200/60 rounded-md px-2 py-1 truncate select-text"
                >
                  {providerConfig.model || "未填写模型 ID"}
                </div>

                <div className="flex items-center justify-between gap-2 text-[10.5px] text-zinc-500">
                  <span
                    title={activeSummary.authSourceLabel}
                    className="truncate"
                  >
                    {activeSummary.authSourceLabel}
                  </span>
                  <span className="shrink-0 tabular-nums text-zinc-400">
                    思考:{getThinkingLevelLabel(providerConfig.thinkingLevel)} ·
                    T {providerConfig.temperature.toFixed(1)}
                  </span>
                </div>

                {providerConfig.mode === "custom" &&
                  providerConfig.baseUrl.trim() && (
                    <div
                      title={providerConfig.baseUrl}
                      className="text-[10px] font-mono text-zinc-400 truncate"
                    >
                      {providerConfig.baseUrl}
                    </div>
                  )}
              </div>

              {/* Independent Connection Test Area */}
              <div className="px-3 py-2.5 bg-[#FAFAFB]/85 border-t border-zinc-100 space-y-2">
                <button
                  type="button"
                  onClick={() => void handleTestAppliedConfig()}
                  disabled={testing}
                  className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg text-[11.5px] font-medium bg-white hover:bg-zinc-100/80 text-zinc-800 border border-zinc-200/90 disabled:opacity-50 transition-colors cursor-pointer"
                >
                  {testing ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-indigo-600" />
                  ) : (
                    <PlugZap className="w-3.5 h-3.5 text-indigo-600" />
                  )}
                  <span>{testing ? "正在测试连接..." : "测试当前连接"}</span>
                </button>

                {testResult && (
                  <div
                    className={`p-2 rounded-lg text-[11px] flex items-start gap-1.5 border ${
                      testResult.ok
                        ? "bg-emerald-50/90 text-emerald-800 border-emerald-200/80"
                        : "bg-rose-50/90 text-rose-700 border-rose-200/80"
                    }`}
                  >
                    {testResult.ok ? (
                      <CheckCircle2 className="w-3.5 h-3.5 shrink-0 mt-0.5 text-emerald-600" />
                    ) : (
                      <XCircle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-rose-600" />
                    )}
                    <span className="flex-1 min-w-0 max-h-20 overflow-y-auto break-all select-text leading-relaxed">
                      {testResult.message}
                    </span>
                    <button
                      type="button"
                      onClick={() => setTestResult(null)}
                      aria-label="关闭测试结果"
                      className="p-0.5 rounded text-zinc-400 hover:text-zinc-700 shrink-0 cursor-pointer"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                )}
              </div>
            </div>

            {(authFilePath || isTauriRuntime()) && (
              <div className="flex items-center justify-between gap-1.5 px-1">
                {authFilePath ? (
                  <span
                    title={`Pi 凭证库：${authFilePath}`}
                    className="text-[10px] font-mono text-zinc-400 truncate"
                  >
                    {authFilePath}
                  </span>
                ) : (
                  <span className="text-[10px] text-zinc-400">
                    Pi 本地凭证库
                  </span>
                )}
                {desktopMode && (
                  <button
                    type="button"
                    onClick={() =>
                      void refreshPiProviders().catch((err) => {
                        showToast(
                          "error",
                          `刷新凭证状态失败: ${
                            err instanceof Error ? err.message : String(err)
                          }`
                        );
                      })
                    }
                    title="刷新本地凭证与环境变量状态"
                    className="p-1 rounded-md text-zinc-400 hover:text-zinc-900 hover:bg-zinc-200/60 transition-colors shrink-0 cursor-pointer"
                  >
                    <RefreshCw className="w-3 h-3" />
                  </button>
                )}
              </div>
            )}
          </div>
        </nav>

        {/* Right Main Area */}
        <div className="flex-1 min-w-0 flex flex-col overflow-hidden bg-white">
          {/* Header */}
          <div className="px-6 py-4 border-b border-zinc-200/75 flex items-start justify-between gap-4 shrink-0">
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-[15px] font-semibold tracking-tight text-zinc-900">
                  {TAB_DESCRIPTIONS[activeTab].title}
                </h2>
                {providerConfig.mode === activeTab ? (
                  <span className="inline-flex items-center gap-1 text-[10.5px] font-medium px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200/70">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                    当前激活方式
                  </span>
                ) : (
                  <span className="text-[10.5px] font-medium px-2 py-0.5 rounded-full bg-zinc-100 text-zinc-500">
                    预览配置（启用后切换至此方式）
                  </span>
                )}
              </div>
              <p className="text-xs text-zinc-500 mt-1 leading-relaxed">
                {TAB_DESCRIPTIONS[activeTab].subtitle}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setOpen(false)}
              title="关闭 (Esc)"
              className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-900 hover:bg-zinc-100 transition-colors cursor-pointer shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Scrollable Body */}
          <div className="flex-1 overflow-y-auto px-6 py-5 space-y-5">
            {/* TAB 1: OAuth Subscription Providers */}
            {activeTab === "oauth" && (
              <div className="space-y-4">
                {authFlow && (
                  <AuthFlowBanner
                    authFlow={authFlow}
                    promptInput={promptInput}
                    onPromptInputChange={setPromptInput}
                    onSubmitPrompt={handleSubmitPrompt}
                    onCopyDeviceCode={(code, url) =>
                      void handleCopyDeviceCode(code, url)
                    }
                    onDismiss={() => setAuthFlow(null)}
                  />
                )}

                {!desktopMode ? (
                  <div className="p-4 rounded-xl bg-amber-50/80 border border-amber-200/75 text-xs text-amber-800 leading-relaxed">
                    当前为浏览器预览模式；订阅账号 OAuth 登录与{" "}
                    <code className="bg-amber-100/80 px-1.5 py-0.5 rounded font-mono text-[11px]">
                      ~/.pi/agent/auth.json
                    </code>{" "}
                    凭证读写请在 Tauri 桌面端（
                    <code className="bg-amber-100/80 px-1.5 py-0.5 rounded font-mono text-[11px]">
                      npm run tauri dev
                    </code>
                    ）中使用。
                  </div>
                ) : (
                  <>
                    {oauthProbeErrors.length > 0 && (
                      <div className="p-3 rounded-xl bg-rose-50/80 border border-rose-200/80 text-xs text-rose-700 flex items-start gap-2">
                        <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-rose-600" />
                        <div className="min-w-0 space-y-0.5">
                          <div className="font-semibold">
                            部分订阅账号状态探测失败（未视为“未登录”，原凭证文件未被覆盖）
                          </div>
                          <div className="text-[11px] break-all select-text">
                            {oauthProbeErrors[0].oauthProbeError}
                          </div>
                        </div>
                      </div>
                    )}

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      {sortedOAuthProviders.map((p) => {
                        const isSelected = oauthDraft.providerId === p.id;
                        const isCurrentlyActive =
                          providerConfig.mode === "oauth" &&
                          providerConfig.id === p.id &&
                          p.oauthAuthenticated;
                        const hasProbeErr = Boolean(
                          !p.oauthAuthenticated && p.oauthProbeError
                        );
                        return (
                          <div
                            key={p.id}
                            onClick={() => selectOAuthProvider(p)}
                            className={`p-3.5 rounded-xl border transition-all cursor-pointer flex flex-col justify-between gap-3 ${
                              isSelected
                                ? "border-indigo-400/80 bg-indigo-50/25 ring-2 ring-indigo-500/10"
                                : "border-zinc-200/80 hover:border-zinc-300 bg-white"
                            }`}
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0">
                                <div className="text-[13px] font-semibold text-zinc-900 truncate">
                                  {p.oauthName || p.name}
                                </div>
                                <div className="text-[11px] text-zinc-500 mt-0.5 tabular-nums flex items-center gap-1.5">
                                  <span className="font-mono text-[10.5px] text-zinc-400">
                                    {p.id}
                                  </span>
                                  <span className="text-zinc-300">·</span>
                                  <span>{p.oauthModels.length} 个模型</span>
                                </div>
                              </div>

                              <span
                                title={p.oauthProbeError}
                                className={`inline-flex items-center gap-1 text-[10.5px] font-medium px-2 py-0.5 rounded-full shrink-0 border ${
                                  p.oauthAuthenticated
                                    ? "bg-emerald-50/90 text-emerald-700 border-emerald-200/70"
                                    : hasProbeErr
                                    ? "bg-rose-50/90 text-rose-700 border-rose-200/70"
                                    : "bg-zinc-100/80 text-zinc-500 border-zinc-200/60"
                                }`}
                              >
                                <span
                                  className={`w-1.5 h-1.5 rounded-full ${
                                    p.oauthAuthenticated
                                      ? "bg-emerald-500"
                                      : hasProbeErr
                                      ? "bg-rose-500"
                                      : "bg-zinc-400"
                                  }`}
                                />
                                {isCurrentlyActive
                                  ? "当前生效"
                                  : p.oauthAuthenticated
                                  ? "已登录订阅"
                                  : hasProbeErr
                                  ? "探测失败"
                                  : "未登录"}
                              </span>
                            </div>

                            <div
                              onClick={(e) => e.stopPropagation()}
                              className="flex items-center justify-between gap-2 pt-2.5 border-t border-zinc-100"
                            >
                              <div className="flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => {
                                    selectOAuthProvider(p);
                                    void startPiLogin(
                                      p.id,
                                      p.oauthName || p.name,
                                      "oauth"
                                    );
                                  }}
                                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-medium transition-colors cursor-pointer ${
                                    p.oauthAuthenticated
                                      ? "bg-white hover:bg-zinc-100/80 text-zinc-700 border border-zinc-200/90"
                                      : "bg-zinc-900 hover:bg-zinc-800 text-white"
                                  }`}
                                >
                                  <LogIn className="w-3 h-3" />
                                  <span>
                                    {p.oauthAuthenticated
                                      ? "重新登录"
                                      : "OAuth 登录"}
                                  </span>
                                </button>
                                {p.oauthAuthenticated && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      void handleLogoutProvider(p.id, "oauth")
                                    }
                                    title="退出该服务商订阅登录"
                                    className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] text-zinc-500 hover:text-rose-600 hover:bg-rose-50/80 transition-colors cursor-pointer"
                                  >
                                    <LogOut className="w-3 h-3" />
                                    <span>退出</span>
                                  </button>
                                )}
                              </div>

                              <button
                                type="button"
                                onClick={() => selectOAuthProvider(p)}
                                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium transition-colors cursor-pointer ${
                                  isSelected
                                    ? "bg-indigo-50 text-indigo-700 border border-indigo-200/70"
                                    : "bg-zinc-100 hover:bg-zinc-200/75 text-zinc-700"
                                }`}
                              >
                                {isSelected && <Check className="w-3 h-3" />}
                                <span>{isSelected ? "已选中" : "选择"}</span>
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>

                    {/* OAuth Provider Model & Inference Controls */}
                    {selectedOAuthProvider && (
                      <div className="p-4 rounded-xl border border-zinc-200/75 bg-[#FAFAFB] space-y-3.5">
                        <div className="flex items-center justify-between gap-2 flex-wrap">
                          <span className="flex items-center gap-2 text-xs font-semibold text-zinc-900">
                            <Sparkles className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
                            <span>
                              模型与推理参数 ·{" "}
                              {selectedOAuthProvider.oauthName ||
                                selectedOAuthProvider.name}
                            </span>
                          </span>
                          {selectedOAuthProvider.oauthAuthenticated ? (
                            <span className="inline-flex items-center gap-1 text-[10.5px] font-medium px-2 py-0.5 rounded-full bg-emerald-50/90 text-emerald-700 border border-emerald-200/70">
                              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                              OAuth 订阅凭证已就绪
                            </span>
                          ) : selectedOAuthProvider.oauthProbeError ? (
                            <span
                              title={selectedOAuthProvider.oauthProbeError}
                              className="inline-flex items-center gap-1 text-[10.5px] font-medium px-2 py-0.5 rounded-full bg-rose-50/90 text-rose-700 border border-rose-200/70"
                            >
                              <AlertTriangle className="w-3 h-3" />
                              <span>凭证状态探测失败</span>
                            </span>
                          ) : (
                            <button
                              type="button"
                              onClick={() =>
                                void startPiLogin(
                                  selectedOAuthProvider.id,
                                  selectedOAuthProvider.oauthName ||
                                    selectedOAuthProvider.name,
                                  "oauth"
                                )
                              }
                              className="inline-flex items-center gap-1 text-[10.5px] font-medium px-2.5 py-0.5 rounded-full bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200/80 transition-colors cursor-pointer"
                            >
                              <LogIn className="w-3 h-3" />
                              <span>尚未登录，点击 OAuth 登录</span>
                            </button>
                          )}
                        </div>

                        <InferenceControls
                          models={selectedOAuthProvider.oauthModels}
                          model={oauthDraft.model}
                          thinkingLevel={oauthDraft.thinkingLevel}
                          temperature={oauthDraft.temperature}
                          onModelChange={(modelId, api) =>
                            setOauthDraft((prev) => ({
                              ...prev,
                              model: modelId,
                              api: api || prev.api,
                            }))
                          }
                          onThinkingChange={(thinkingLevel) =>
                            setOauthDraft((prev) => ({
                              ...prev,
                              thinkingLevel,
                            }))
                          }
                          onTemperatureChange={(temperature) =>
                            setOauthDraft((prev) => ({ ...prev, temperature }))
                          }
                        />
                      </div>
                    )}
                  </>
                )}
              </div>
            )}

            {/* TAB 2: Built-in API Key Providers & Env Detection */}
            {activeTab === "apikey" && (
              <div className="space-y-4">
                {desktopMode && apiKeyProbeErrors.length > 0 && (
                  <div className="p-3 rounded-xl bg-rose-50/80 border border-rose-200/80 text-xs text-rose-700 flex items-start gap-2">
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-rose-600" />
                    <div className="min-w-0 space-y-0.5">
                      <div className="font-semibold">
                        部分 API 服务商凭证状态探测失败（已隔离处理，原凭证文件未被覆盖）
                      </div>
                      <div className="text-[11px] break-all select-text">
                        {apiKeyProbeErrors[0].apiKeyProbeError}
                      </div>
                    </div>
                  </div>
                )}

                {/* Detected Genuine Environment Variable API Keys Quick-Adopt Card */}
                {envDetectedProviders.length > 0 && (
                  <div className="p-3.5 rounded-xl border border-emerald-200/80 bg-emerald-50/45 space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <div className="text-xs font-semibold text-emerald-950 flex items-center gap-1.5">
                          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                          <span>已识别系统环境变量 API Key</span>
                        </div>
                        <p className="text-[11px] text-emerald-800/85 mt-0.5">
                          检测到本机已设置以下环境变量，无需手动输入密钥即可直接采用
                        </p>
                      </div>
                      <span className="text-[10.5px] font-medium px-2 py-0.5 rounded-full bg-white text-emerald-700 border border-emerald-200/80 tabular-nums shrink-0">
                        {envDetectedProviders.length} 项可用
                      </span>
                    </div>

                    <div className="space-y-1.5">
                      {envDetectedProviders.map((p) => {
                        const isAdoptedActive =
                          providerConfig.mode === "apikey" &&
                          providerConfig.id === p.id &&
                          !p.hasStoredApiKey;
                        return (
                          <div
                            key={p.id}
                            className="px-3 py-2 rounded-lg bg-white border border-emerald-200/70 flex items-center justify-between gap-3"
                          >
                            <div className="min-w-0 flex items-center gap-2 flex-wrap">
                              <span className="text-xs font-semibold text-zinc-900">
                                {p.name}
                              </span>
                              <code className="px-1.5 py-0.5 rounded bg-emerald-50 border border-emerald-200/70 text-emerald-800 font-mono text-[10.5px]">
                                {p.envApiKeySource}
                              </code>
                              {p.hasStoredApiKey && (
                                <span className="text-[10.5px] text-amber-700">
                                  当前被本地 auth.json 密钥覆盖
                                </span>
                              )}
                            </div>

                            <div className="shrink-0">
                              {isAdoptedActive ? (
                                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium bg-emerald-50 text-emerald-700 border border-emerald-200/70">
                                  <Check className="w-3 h-3" />
                                  <span>当前已采用</span>
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  disabled={applying}
                                  onClick={() => void handleAdoptEnvProvider(p)}
                                  className="px-2.5 py-1 rounded-lg text-[11px] font-medium bg-zinc-900 hover:bg-zinc-800 text-white disabled:opacity-45 transition-colors cursor-pointer"
                                >
                                  {p.hasStoredApiKey
                                    ? "清除覆盖并采用"
                                    : "直接采用"}
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Search + Compact Provider List */}
                <div className="space-y-2.5">
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="text"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="搜索服务商名称、ID 或环境变量（如 deepseek / anthropic / google / qwen / moonshot）"
                      className="w-full pl-9 pr-16 py-2 text-xs text-zinc-900 placeholder:text-zinc-400 bg-[#FAFAFB] focus:bg-white border border-zinc-200/90 rounded-lg outline-none focus:border-indigo-400 focus:ring-2 focus:ring-indigo-500/10 transition-all"
                    />
                    <div className="absolute right-2.5 top-1/2 -translate-y-1/2 flex items-center gap-1.5">
                      {searchQuery && (
                        <button
                          type="button"
                          onClick={() => setSearchQuery("")}
                          className="p-0.5 rounded text-zinc-400 hover:text-zinc-700 cursor-pointer"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      )}
                      <span className="text-[10.5px] text-zinc-400 tabular-nums">
                        {filteredApiKeyProviders.length}
                      </span>
                    </div>
                  </div>

                  <div className="space-y-1.5 max-h-[200px] overflow-y-auto pr-1">
                    {!desktopMode ? (
                      <div className="p-4 rounded-xl bg-amber-50/80 border border-amber-200/75 text-xs text-amber-800 leading-relaxed">
                        当前为浏览器预览模式；内置 API 服务商目录与环境变量识别请在 Tauri 桌面端中使用，或切换至「私有端点 / Ollama」测试兼容接口。
                      </div>
                    ) : filteredApiKeyProviders.length === 0 ? (
                      <div className="py-8 text-center text-xs text-zinc-400 rounded-xl border border-dashed border-zinc-200">
                        未找到匹配 “{searchQuery}” 的内置 API 服务商
                      </div>
                    ) : (
                      filteredApiKeyProviders.map((p) => {
                        const isSelected = apiKeyDraft.providerId === p.id;
                        const isCurrentlyActive =
                          providerConfig.mode === "apikey" &&
                          providerConfig.id === p.id;
                        return (
                          <button
                            key={p.id}
                            type="button"
                            onClick={() => selectApiKeyProvider(p)}
                            className={`w-full text-left px-3.5 py-2 rounded-xl border flex items-center justify-between gap-3 cursor-pointer transition-all ${
                              isSelected
                                ? "border-indigo-400/80 bg-indigo-50/25 ring-2 ring-indigo-500/10"
                                : "border-zinc-200/80 hover:border-zinc-300 bg-white"
                            }`}
                          >
                            <div className="min-w-0 flex items-center gap-2 flex-wrap">
                              <span className="text-xs font-semibold text-zinc-900">
                                {p.name}
                              </span>
                              <span className="text-[10.5px] font-mono text-zinc-400">
                                {p.id}
                              </span>
                              <span className="text-[10.5px] text-zinc-400 tabular-nums">
                                · {p.apiKeyModels.length} 模型
                              </span>
                            </div>

                            <div className="flex items-center gap-1.5 shrink-0">
                              {isCurrentlyActive && (
                                <span className="inline-flex items-center gap-1 text-[10px] font-medium px-1.5 py-0.5 rounded-full bg-indigo-50 text-indigo-700 border border-indigo-200/70">
                                  当前生效
                                </span>
                              )}
                              {p.hasStoredApiKey && (
                                <span className="inline-flex items-center gap-1 text-[10px] font-medium px-1.5 py-0.5 rounded-full bg-emerald-50/90 text-emerald-700 border border-emerald-200/60">
                                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                                  本地密钥
                                </span>
                              )}
                              {!p.hasStoredApiKey && p.hasStoredConfig && (
                                <span className="inline-flex items-center gap-1 text-[10px] font-medium px-1.5 py-0.5 rounded-full bg-sky-50/90 text-sky-700 border border-sky-200/60">
                                  本地身份配置
                                </span>
                              )}
                              {p.envApiKeySource && (
                                <span className="inline-flex items-center gap-1 text-[10px] font-mono px-1.5 py-0.5 rounded-full bg-teal-50/90 text-teal-700 border border-teal-200/60">
                                  环境变量 · {p.envApiKeySource}
                                </span>
                              )}
                              {!p.envApiKeySource &&
                                !p.hasStoredConfig &&
                                p.ambientAuthSource && (
                                  <span className="inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded-full bg-sky-50/90 text-sky-700 border border-sky-200/60">
                                    系统身份 · {p.ambientAuthSource}
                                  </span>
                                )}
                              {p.apiKeyProbeError && (
                                <span
                                  title={p.apiKeyProbeError}
                                  className="inline-flex items-center gap-1 text-[10px] font-medium px-1.5 py-0.5 rounded-full bg-rose-50/90 text-rose-700 border border-rose-200/60"
                                >
                                  探测异常
                                </span>
                              )}
                            </div>
                          </button>
                        );
                      })
                    )}
                  </div>
                </div>

                {/* Selected API Provider Credential & Model Detail Card */}
                {selectedApiProvider && (
                  <div className="p-4 rounded-xl border border-zinc-200/75 bg-[#FAFAFB] space-y-4">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <div className="flex items-center gap-2 min-w-0">
                        <KeyRound className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
                        <span className="text-xs font-semibold text-zinc-900 truncate">
                          配置详情 · {selectedApiProvider.name}
                        </span>
                        <span className="text-[10.5px] font-mono text-zinc-400">
                          {selectedApiProvider.id}
                        </span>
                      </div>

                      <span
                        title={selectedApiProvider.apiKeyProbeError}
                        className={`inline-flex items-center gap-1 text-[10.5px] font-medium px-2 py-0.5 rounded-full border ${
                          selectedApiProvider.apiKeyAuthenticated
                            ? "bg-emerald-50/90 text-emerald-700 border-emerald-200/70"
                            : selectedApiProvider.apiKeyProbeError
                            ? "bg-rose-50/90 text-rose-700 border-rose-200/70"
                            : "bg-amber-50/90 text-amber-700 border-amber-200/70"
                        }`}
                      >
                        <span
                          className={`w-1.5 h-1.5 rounded-full ${
                            selectedApiProvider.apiKeyAuthenticated
                              ? "bg-emerald-500"
                              : selectedApiProvider.apiKeyProbeError
                              ? "bg-rose-500"
                              : "bg-amber-500"
                          }`}
                        />
                        {selectedApiProvider.hasStoredApiKey
                          ? "本地 API Key 已就绪"
                          : selectedApiProvider.envApiKeySource
                          ? `环境变量 ${selectedApiProvider.envApiKeySource} 已就绪`
                          : selectedApiProvider.hasStoredConfig
                          ? selectedApiProvider.apiKeyAuthenticated
                            ? `本地身份配置 (${
                                selectedApiProvider.ambientAuthSource ||
                                "auth.json"
                              }) 已就绪`
                            : "已存本地身份配置（缺少系统 ADC / 密钥）"
                          : selectedApiProvider.ambientAuthSource
                          ? `系统环境身份 (${selectedApiProvider.ambientAuthSource}) 已就绪`
                          : selectedApiProvider.apiKeyProbeError
                          ? "凭证探测失败"
                          : "待配置 API Key"}
                      </span>
                    </div>

                    {/* Credential Status & Input */}
                    <div className="p-3 rounded-xl bg-white border border-zinc-200/80 space-y-2.5">
                      {selectedApiProvider.apiKeyProbeError && (
                        <div className="flex items-start gap-1.5 text-[11px] text-rose-700 bg-rose-50/75 border border-rose-200/70 rounded-lg px-2.5 py-1.5 break-all select-text">
                          <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-rose-600" />
                          <span>
                            状态探测异常：{selectedApiProvider.apiKeyProbeError}
                          </span>
                        </div>
                      )}

                      {selectedApiProvider.hasStoredApiKey ? (
                        <div className="flex items-center justify-between gap-2 flex-wrap">
                          <div className="text-[11.5px] text-emerald-800 flex items-center gap-1.5">
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                            <span>
                              已保存本地 API Key（~/.pi/agent/auth.json）
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              if (selectedApiProvider.hasStoredConfig) {
                                void setPiProviderApiKey(
                                  selectedApiProvider.id,
                                  ""
                                ).catch((err) => {
                                  showToast(
                                    "error",
                                    `清除本地密钥失败: ${
                                      err instanceof Error
                                        ? err.message
                                        : String(err)
                                    }`
                                  );
                                });
                              } else {
                                void handleLogoutProvider(
                                  selectedApiProvider.id,
                                  "api_key"
                                );
                              }
                            }}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium text-rose-600 hover:bg-rose-50 transition-colors cursor-pointer"
                          >
                            <Trash2 className="w-3 h-3" />
                            <span>
                              {selectedApiProvider.envApiKeySource
                                ? "清除覆盖并恢复环境变量"
                                : "清除本地密钥"}
                            </span>
                          </button>
                        </div>
                      ) : selectedApiProvider.envApiKeySource ? (
                        <div className="text-[11.5px] text-emerald-800 flex items-center gap-1.5">
                          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                          <span>
                            已识别系统环境变量{" "}
                            <code className="px-1.5 py-0.5 rounded bg-emerald-50 border border-emerald-200/70 font-mono text-[10.5px]">
                              {selectedApiProvider.envApiKeySource}
                            </code>
                            ，无需再输入 API Key，可直接启用。
                          </span>
                        </div>
                      ) : selectedApiProvider.hasStoredConfig ? (
                        <div className="text-[11.5px] text-sky-800 flex items-center gap-1.5">
                          <ShieldCheck className="w-3.5 h-3.5 text-sky-600 shrink-0" />
                          <span>
                            已检测到本地存储的身份/环境配置（
                            <code className="px-1.5 py-0.5 rounded bg-sky-50 border border-sky-200/70 font-mono text-[10.5px]">
                              auth.json env
                            </code>
                            {selectedApiProvider.ambientAuthSource
                              ? ` · ${selectedApiProvider.ambientAuthSource}`
                              : ""}
                            ），不含明文 API Key；
                            {selectedApiProvider.apiKeyAuthenticated
                              ? "可直接启用或保存手动 API Key。"
                              : "当前尚未检测到对应系统 ADC 凭证，请登录 ADC 或保存手动 API Key。"}
                          </span>
                        </div>
                      ) : selectedApiProvider.ambientAuthSource ? (
                        <div className="text-[11.5px] text-sky-800 flex items-center gap-1.5">
                          <ShieldCheck className="w-3.5 h-3.5 text-sky-600 shrink-0" />
                          <span>
                            已检测到 SDK 系统环境身份（
                            <code className="px-1.5 py-0.5 rounded bg-sky-50 border border-sky-200/70 font-mono text-[10.5px]">
                              {selectedApiProvider.ambientAuthSource}
                            </code>
                            ），并非 API Key 环境变量；可直接启用或保存手动 API Key。
                          </span>
                        </div>
                      ) : (
                        <div className="text-[11.5px] text-zinc-500">
                          输入 {selectedApiProvider.name} 的 API Key 并保存至 Pi
                          本地凭证库，或配置对应环境变量后刷新。
                        </div>
                      )}

                      <div className="flex items-center gap-2">
                        <input
                          type="password"
                          value={apiKeyInput}
                          onChange={(e) => setApiKeyInput(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" && apiKeyInput.trim()) {
                              void handleSaveApiKeyOnly();
                            }
                          }}
                          placeholder={
                            selectedApiProvider.hasStoredApiKey
                              ? "输入新的 API Key 以更新..."
                              : selectedApiProvider.envApiKeySource
                              ? "可选：输入手动 API Key 覆盖环境变量..."
                              : `输入 ${selectedApiProvider.name} API Key...`
                          }
                          className={INPUT_CLASS}
                        />
                        <button
                          type="button"
                          onClick={() => void handleSaveApiKeyOnly()}
                          disabled={!apiKeyInput.trim() || savingKey}
                          className="px-3.5 py-2 rounded-lg text-xs font-medium bg-zinc-900 hover:bg-zinc-800 text-white disabled:opacity-35 transition-colors shrink-0 cursor-pointer"
                        >
                          {savingKey
                            ? "保存中..."
                            : selectedApiProvider.hasStoredApiKey
                            ? "更新密钥"
                            : selectedApiProvider.envApiKeySource
                            ? "保存覆盖"
                            : "保存密钥"}
                        </button>
                      </div>

                      {selectedApiProvider.oauthAuthenticated &&
                        apiKeyInput.trim() && (
                          <div className="flex items-start gap-1.5 text-[11px] text-amber-700 bg-amber-50/75 border border-amber-200/70 rounded-lg px-2.5 py-1.5">
                            <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-amber-600" />
                            <span>
                              提示：保存手动 API Key 会替换「
                              {selectedApiProvider.name}」在 auth.json 中的
                              OAuth 订阅凭证；若需保留 OAuth
                              登录，建议直接使用系统环境变量。
                            </span>
                          </div>
                        )}
                    </div>

                    <InferenceControls
                      models={selectedApiProvider.apiKeyModels}
                      model={apiKeyDraft.model}
                      thinkingLevel={apiKeyDraft.thinkingLevel}
                      temperature={apiKeyDraft.temperature}
                      onModelChange={(modelId, api) =>
                        setApiKeyDraft((prev) => ({
                          ...prev,
                          model: modelId,
                          api: api || prev.api,
                        }))
                      }
                      onThinkingChange={(thinkingLevel) =>
                        setApiKeyDraft((prev) => ({ ...prev, thinkingLevel }))
                      }
                      onTemperatureChange={(temperature) =>
                        setApiKeyDraft((prev) => ({ ...prev, temperature }))
                      }
                    />
                  </div>
                )}
              </div>
            )}

            {/* TAB 3: Custom Private Endpoint / Ollama */}
            {activeTab === "custom" && (
              <div className="p-4 rounded-xl border border-zinc-200/75 bg-[#FAFAFB] space-y-4">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <div className="text-xs font-semibold text-zinc-900">
                      私有端点与协议参数
                    </div>
                    <div className="text-[11px] text-zinc-500 mt-0.5">
                      本地 Ollama 与局域网兼容服务无需 API Key，填写 Base URL
                      与模型名即可直连
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setCustomDraft((prev) => ({
                        ...prev,
                        name: "本地 Ollama",
                        api: "openai-completions",
                        baseUrl: "http://127.0.0.1:11434/v1",
                        model: "qwen2.5:14b",
                      }));
                      setCustomApiKeyInput("");
                    }}
                    className="px-3 py-1.5 rounded-lg text-[11px] font-medium bg-white hover:bg-zinc-100/80 text-zinc-700 border border-zinc-200/90 transition-colors shrink-0 cursor-pointer"
                  >
                    填入本地 Ollama 模板
                  </button>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div>
                    <label className="block text-[11px] font-medium text-zinc-600 mb-1.5">
                      端点显示名称
                    </label>
                    <input
                      type="text"
                      value={customDraft.name}
                      onChange={(e) =>
                        setCustomDraft((prev) => ({
                          ...prev,
                          name: e.target.value,
                        }))
                      }
                      placeholder="企业内部网关 / 本地 Ollama"
                      className={INPUT_CLASS}
                    />
                  </div>

                  <div>
                    <label className="block text-[11px] font-medium text-zinc-600 mb-1.5">
                      接口协议 (Pi AI Wire API)
                    </label>
                    <select
                      value={customDraft.api}
                      onChange={(e) => {
                        const val = e.target.value;
                        if (isCustomApiProtocol(val)) {
                          setCustomDraft((prev) => ({
                            ...prev,
                            api: val,
                          }));
                        }
                      }}
                      className={SELECT_CLASS}
                    >
                      <option value="openai-completions">
                        OpenAI Completions 兼容
                      </option>
                      <option
                        value="anthropic-messages"
                        disabled={
                          !desktopMode &&
                          !isBrowserSupportedCustomApi("anthropic-messages")
                        }
                      >
                        Anthropic Messages{desktopMode ? "" : "（仅桌面端）"}
                      </option>
                      <option
                        value="google-generative-ai"
                        disabled={
                          !desktopMode &&
                          !isBrowserSupportedCustomApi("google-generative-ai")
                        }
                      >
                        Google Gemini{desktopMode ? "" : "（仅桌面端）"}
                      </option>
                      <option
                        value="openai-responses"
                        disabled={
                          !desktopMode &&
                          !isBrowserSupportedCustomApi("openai-responses")
                        }
                      >
                        OpenAI Responses{desktopMode ? "" : "（仅桌面端）"}
                      </option>
                    </select>
                  </div>
                </div>

                {!desktopMode && (
                  <div className="text-[11px] text-amber-700 bg-amber-50/75 border border-amber-200/70 rounded-lg px-2.5 py-1.5">
                    浏览器预览模式仅支持 OpenAI Completions 兼容协议直连；如需使用 Anthropic / Gemini / OpenAI Responses 协议，请在 Tauri 桌面端中运行。
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div>
                    <label className="block text-[11px] font-medium text-zinc-600 mb-1.5">
                      API Base URL
                    </label>
                    <input
                      type="text"
                      value={customDraft.baseUrl}
                      onChange={(e) =>
                        setCustomDraft((prev) => ({
                          ...prev,
                          baseUrl: e.target.value,
                        }))
                      }
                      placeholder="https://api.example.com/v1"
                      className={`${INPUT_CLASS} font-mono`}
                    />
                  </div>

                  <div>
                    <label className="block text-[11px] font-medium text-zinc-600 mb-1.5">
                      API Key
                    </label>
                    <input
                      type="password"
                      value={customApiKeyInput}
                      onChange={(e) => setCustomApiKeyInput(e.target.value)}
                      placeholder={
                        isLocalCustomUrl(customDraft.baseUrl)
                          ? "本地 / 局域网地址已允许免密直连（可留空）"
                          : "sk-..."
                      }
                      className={INPUT_CLASS}
                    />
                  </div>
                </div>

                <div className="pt-3 border-t border-zinc-200/70">
                  <InferenceControls
                    model={customDraft.model}
                    thinkingLevel={customDraft.thinkingLevel}
                    temperature={customDraft.temperature}
                    modelPlaceholder="qwen2.5:14b / deepseek-chat"
                    onModelChange={(modelId) =>
                      setCustomDraft((prev) => ({ ...prev, model: modelId }))
                    }
                    onThinkingChange={(thinkingLevel) =>
                      setCustomDraft((prev) => ({ ...prev, thinkingLevel }))
                    }
                    onTemperatureChange={(temperature) =>
                      setCustomDraft((prev) => ({ ...prev, temperature }))
                    }
                  />
                </div>
              </div>
            )}
          </div>

          {/* Clean Footer: Activation Control Only (Connection Test lives with Active Config on the Left) */}
          <div className="px-6 py-3.5 bg-[#FAFAFB]/80 border-t border-zinc-200/75 flex items-center justify-between gap-3 shrink-0">
            <div className="min-w-0 text-[11.5px] truncate">
              {draftBlockedReason ? (
                <span className="text-amber-700">{draftBlockedReason}</span>
              ) : isCurrentTabUnchanged ? (
                <span className="text-emerald-700 font-medium">
                  当前页面配置已作为唯一模型生效
                </span>
              ) : providerConfig.mode !== activeTab ? (
                <span className="text-zinc-500">
                  启用后将自动切换并停用当前「{activeSummary.channelLabel} ·{" "}
                  {activeSummary.providerTitle}」
                </span>
              ) : (
                <span className="text-zinc-500">
                  已修改参数，点击右侧按钮立即应用生效
                </span>
              )}
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="px-3.5 py-1.5 rounded-lg text-xs font-medium text-zinc-600 hover:text-zinc-900 hover:bg-zinc-100 transition-colors cursor-pointer"
              >
                关闭
              </button>
              <button
                type="button"
                onClick={() => void handleApplyActiveTab()}
                disabled={applyButtonDisabled}
                className="px-4 py-1.5 rounded-lg text-xs font-medium bg-zinc-900 hover:bg-zinc-800 text-white disabled:opacity-40 transition-colors cursor-pointer"
              >
                {applying ? "应用中..." : applyButtonLabel}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
