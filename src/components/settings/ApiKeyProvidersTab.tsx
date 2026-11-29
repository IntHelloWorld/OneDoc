import {
  AlertTriangle,
  Check,
  CheckCircle2,
  KeyRound,
  Search,
  ShieldCheck,
  Trash2,
  X,
} from "lucide-react";
import type {
  ModelApiProtocol,
  ProviderCatalogItem,
  ProviderConfig,
  ThinkingLevel,
} from "../../types/agent";
import { INPUT_CLASS, InferenceControls } from "./InferenceControls";
import type { BuiltinDraft } from "./useSettingsDrafts";

export interface ApiKeyProvidersTabProps {
  desktopMode: boolean;
  providerConfig: ProviderConfig;
  apiKeyProbeErrors: ProviderCatalogItem[];
  envDetectedProviders: ProviderCatalogItem[];
  filteredApiKeyProviders: ProviderCatalogItem[];
  selectedApiProvider: ProviderCatalogItem | undefined;
  apiKeyDraft: BuiltinDraft;
  searchQuery: string;
  apiKeyInput: string;
  savingKey: boolean;
  applying: boolean;
  onSearchQueryChange: (val: string) => void;
  onSelectProvider: (p: ProviderCatalogItem) => void;
  onAdoptEnvProvider: (p: ProviderCatalogItem) => void;
  onApiKeyInputChange: (val: string) => void;
  onSaveApiKeyOnly: () => void;
  onClearStoredApiKey: (providerId: string) => void;
  onUpdateDraft: (updater: (prev: BuiltinDraft) => BuiltinDraft) => void;
}

export function ApiKeyProvidersTab({
  desktopMode,
  providerConfig,
  apiKeyProbeErrors,
  envDetectedProviders,
  filteredApiKeyProviders,
  selectedApiProvider,
  apiKeyDraft,
  searchQuery,
  apiKeyInput,
  savingKey,
  applying,
  onSearchQueryChange,
  onSelectProvider,
  onAdoptEnvProvider,
  onApiKeyInputChange,
  onSaveApiKeyOnly,
  onClearStoredApiKey,
  onUpdateDraft,
}: ApiKeyProvidersTabProps) {
  return (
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
                        onClick={() => onAdoptEnvProvider(p)}
                        className="px-2.5 py-1 rounded-lg text-[11px] font-medium bg-zinc-900 hover:bg-zinc-800 text-white disabled:opacity-45 transition-colors cursor-pointer"
                      >
                        {p.hasStoredApiKey ? "清除覆盖并采用" : "直接采用"}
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
            onChange={(e) => onSearchQueryChange(e.target.value)}
            placeholder="搜索服务商名称、ID 或环境变量（如 deepseek / anthropic / google / qwen / moonshot）"
            className="w-full pl-9 pr-16 py-2 text-xs text-zinc-900 placeholder:text-zinc-400 bg-[#FAFAFB] focus:bg-white border border-zinc-200/90 rounded-lg outline-none focus:border-indigo-400 focus:ring-2 focus:ring-indigo-500/10 transition-all"
          />
          <div className="absolute right-2.5 top-1/2 -translate-y-1/2 flex items-center gap-1.5">
            {searchQuery && (
              <button
                type="button"
                onClick={() => onSearchQueryChange("")}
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
              当前为浏览器预览模式；内置 API 服务商目录与环境变量识别请在
              Tauri 桌面端中使用，或切换至「私有端点 / Ollama」测试兼容接口。
            </div>
          ) : filteredApiKeyProviders.length === 0 ? (
            <div className="py-8 text-center text-xs text-zinc-400 rounded-xl border border-dashed border-zinc-200">
              未找到匹配 “{searchQuery}” 的内置 API 服务商
            </div>
          ) : (
            filteredApiKeyProviders.map((p) => {
              const isSelected = apiKeyDraft.providerId === p.id;
              const isCurrentlyActive =
                providerConfig.mode === "apikey" && providerConfig.id === p.id;
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => onSelectProvider(p)}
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
                      selectedApiProvider.ambientAuthSource || "auth.json"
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
                <span>状态探测异常：{selectedApiProvider.apiKeyProbeError}</span>
              </div>
            )}

            {selectedApiProvider.hasStoredApiKey ? (
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="text-[11.5px] text-emerald-800 flex items-center gap-1.5">
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                  <span>已保存本地 API Key（~/.pi/agent/auth.json）</span>
                </div>
                <button
                  type="button"
                  onClick={() => onClearStoredApiKey(selectedApiProvider.id)}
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
                onChange={(e) => onApiKeyInputChange(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && apiKeyInput.trim()) {
                    onSaveApiKeyOnly();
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
                onClick={onSaveApiKeyOnly}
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

            {selectedApiProvider.oauthAuthenticated && apiKeyInput.trim() && (
              <div className="flex items-start gap-1.5 text-[11px] text-amber-700 bg-amber-50/75 border border-amber-200/70 rounded-lg px-2.5 py-1.5">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-amber-600" />
                <span>
                  提示：保存手动 API Key 会替换「{selectedApiProvider.name}」在
                  auth.json 中的 OAuth 订阅凭证；若需保留 OAuth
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
            onModelChange={(modelId: string, api?: ModelApiProtocol) =>
              onUpdateDraft((prev) => ({
                ...prev,
                model: modelId,
                api: api || prev.api,
              }))
            }
            onThinkingChange={(thinkingLevel: ThinkingLevel) =>
              onUpdateDraft((prev) => ({ ...prev, thinkingLevel }))
            }
            onTemperatureChange={(temperature: number) =>
              onUpdateDraft((prev) => ({ ...prev, temperature }))
            }
          />
        </div>
      )}
    </div>
  );
}
