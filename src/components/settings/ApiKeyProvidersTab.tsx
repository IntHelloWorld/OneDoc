import { useState } from "react";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Eye,
  EyeOff,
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
import { UI_BTN_SOFT_COBALT_CLS } from "../common/FormControls";
import { INPUT_CLASS, InferenceControls } from "./InferenceControls";
import { ProviderMicroIcon } from "./ProviderMicroIcon";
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
  const [showKey, setShowKey] = useState(false);

  return (
    <div className="space-y-4">
      {desktopMode && apiKeyProbeErrors.length > 0 && (
        <div className="p-3 rounded-xl bg-[#FDECEE] border border-[#F5C2C8] text-xs text-[#C2253A] flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-[#C2253A]" strokeWidth={1.5} />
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
        <div className="p-3.5 rounded-xl border border-[#A7F3D0] bg-[#E3F6EF]/55 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div>
              <div className="text-xs font-semibold text-[#0F172A] flex items-center gap-1.5">
                <CheckCircle2 className="w-3.5 h-3.5 text-[#0E7A5F] shrink-0" strokeWidth={1.5} />
                <span>已识别系统环境变量 API Key</span>
              </div>
              <p className="text-[11px] text-[#0E7A5F] mt-0.5">
                检测到本机已设置以下环境变量，无需手动输入密钥即可直接采用
              </p>
            </div>
            <span className="text-[10.5px] font-medium px-2 py-0.5 rounded-full bg-white text-[#0E7A5F] border border-[#A7F3D0] tabular-nums shrink-0">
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
                  className="px-3 py-2 rounded-lg bg-white border border-[#A7F3D0]/80 flex items-center justify-between gap-3"
                >
                  <div className="min-w-0 flex items-center gap-2 flex-wrap">
                    <ProviderMicroIcon providerId={p.id} active={isAdoptedActive} />
                    <span className="text-xs font-semibold text-[#0F172A]">
                      {p.name}
                    </span>
                    <code className="px-1.5 py-0.5 rounded bg-[#E3F6EF] border border-[#A7F3D0] text-[#0E7A5F] font-mono text-[10.5px]">
                      {p.envApiKeySource}
                    </code>
                    {p.hasStoredApiKey && (
                      <span className="text-[10.5px] text-[#B45309]">
                        当前被本地 auth.json 密钥覆盖
                      </span>
                    )}
                  </div>

                  <div className="shrink-0">
                    {isAdoptedActive ? (
                      <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium bg-[#E3F6EF] text-[#0E7A5F] border border-[#A7F3D0]">
                        <Check className="w-3 h-3" strokeWidth={1.75} />
                        <span>当前已采用</span>
                      </span>
                    ) : (
                      <button
                        type="button"
                        disabled={applying}
                        onClick={() => onAdoptEnvProvider(p)}
                        className={`${UI_BTN_SOFT_COBALT_CLS} px-2.5 py-1 text-[11px]`}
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

      {/* Search + Provider Grid */}
      <div className="space-y-2.5">
        <div className="relative">
          <Search
            className="w-3.5 h-3.5 text-[#94A3B8] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
            strokeWidth={1.5}
          />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => onSearchQueryChange(e.target.value)}
            placeholder="搜索服务商名称、ID 或环境变量（如 deepseek / anthropic / google / qwen / moonshot）"
            className="w-full pl-9 pr-16 py-2 text-xs text-[#0F172A] placeholder:text-[#94A3B8] bg-[#FAFBFC] focus:bg-white border border-[rgba(15,23,42,0.10)] rounded-lg outline-none focus:border-[#2563EB] focus:ring-2 focus:ring-[#2563EB]/12 transition-all duration-150"
          />
          <div className="absolute right-2.5 top-1/2 -translate-y-1/2 flex items-center gap-1.5">
            {searchQuery && (
              <button
                type="button"
                onClick={() => onSearchQueryChange("")}
                aria-label="清除搜索"
                className="p-0.5 rounded text-[#94A3B8] hover:text-[#0F172A] cursor-pointer"
              >
                <X className="w-3 h-3" strokeWidth={1.5} />
              </button>
            )}
            <span className="text-[11px] text-[#94A3B8] tabular-nums">
              {filteredApiKeyProviders.length}
            </span>
          </div>
        </div>

        <div className="space-y-1.5 max-h-[210px] overflow-y-auto pr-1">
          {!desktopMode ? (
            <div className="p-4 rounded-xl bg-[#FEF3C7]/75 border border-[#FDE68A] text-xs text-[#92400E] leading-relaxed">
              当前为浏览器预览模式；内置 API 服务商目录与环境变量识别请在
              Tauri 桌面端中使用，或切换至「私有端点 / Ollama」测试兼容接口。
            </div>
          ) : filteredApiKeyProviders.length === 0 ? (
            <div className="py-8 text-center text-xs text-[#94A3B8] rounded-xl border border-dashed border-[rgba(15,23,42,0.12)]">
              未找到匹配 “{searchQuery}” 的内置 API 服务商
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {filteredApiKeyProviders.map((p) => {
                const isSelected = apiKeyDraft.providerId === p.id;
                const isCurrentlyActive =
                  providerConfig.mode === "apikey" && providerConfig.id === p.id;
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => onSelectProvider(p)}
                    className={`w-full text-left px-3 py-2.5 rounded-lg border flex items-center justify-between gap-2.5 cursor-pointer transition-all duration-150 ${
                      isSelected
                        ? "border-[#2563EB] bg-white ring-2 ring-[#2563EB]/15 shadow-[0_1px_3px_rgba(37,99,235,0.08)]"
                        : "border-[rgba(15,23,42,0.06)] bg-[#FAFBFC] hover:bg-[#F2F4F7] hover:border-[rgba(15,23,42,0.12)]"
                    }`}
                  >
                    <div className="min-w-0 flex items-center gap-2">
                      <ProviderMicroIcon providerId={p.id} active={isSelected} />
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-[#0F172A] truncate">
                          {p.name}
                        </div>
                        <div className="text-[10.5px] text-[#94A3B8] font-mono tabular-nums truncate">
                          {p.id} · {p.apiKeyModels.length} 模型
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-1 shrink-0 flex-wrap justify-end">
                      {isCurrentlyActive && (
                        <span className="inline-flex items-center text-[10px] font-medium px-1.5 py-0.5 rounded-md bg-[#EFF6FF] text-[#1D4ED8] border border-[#BFDBFE]">
                          当前生效
                        </span>
                      )}
                      {p.hasStoredApiKey && (
                        <span className="inline-flex items-center gap-1 text-[10px] font-medium px-1.5 py-0.5 rounded-md bg-[#E3F6EF] text-[#0E7A5F]">
                          <span className="w-1.5 h-1.5 rounded-full bg-[#0E7A5F]" />
                          已配置
                        </span>
                      )}
                      {!p.hasStoredApiKey && p.hasStoredConfig && (
                        <span className="inline-flex items-center text-[10px] font-medium px-1.5 py-0.5 rounded-md bg-[#E0F2FE] text-[#0369A1]">
                          本地配置
                        </span>
                      )}
                      {p.envApiKeySource && (
                        <span
                          title={`环境变量 ${p.envApiKeySource}`}
                          className="inline-flex items-center text-[10px] font-medium px-1.5 py-0.5 rounded-md bg-[#EFF6FF] text-[#1D4ED8]"
                        >
                          环境变量
                        </span>
                      )}
                      {!p.envApiKeySource &&
                        !p.hasStoredConfig &&
                        p.ambientAuthSource && (
                          <span
                            title={`系统身份 ${p.ambientAuthSource}`}
                            className="inline-flex items-center text-[10px] px-1.5 py-0.5 rounded-md bg-[#E0F2FE] text-[#0369A1]"
                          >
                            系统身份
                          </span>
                        )}
                      {p.apiKeyProbeError && (
                        <span
                          title={p.apiKeyProbeError}
                          className="inline-flex items-center text-[10px] font-medium px-1.5 py-0.5 rounded-md bg-[#FDECEE] text-[#C2253A]"
                        >
                          探测异常
                        </span>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Selected API Provider Credential & Model Detail Card */}
      {selectedApiProvider && (
        <div className="p-4 rounded-xl border border-[rgba(15,23,42,0.06)] bg-[#FAFBFC] space-y-4">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2 min-w-0">
              <KeyRound className="w-3.5 h-3.5 text-[#2563EB] shrink-0" strokeWidth={1.5} />
              <span className="text-xs font-semibold text-[#0F172A] truncate">
                配置详情 · {selectedApiProvider.name}
              </span>
              <span className="text-[10.5px] font-mono text-[#94A3B8]">
                {selectedApiProvider.id}
              </span>
            </div>

            <span
              title={selectedApiProvider.apiKeyProbeError}
              className={`inline-flex items-center gap-1 text-[10.5px] font-medium px-2 py-0.5 rounded-full border ${
                selectedApiProvider.apiKeyAuthenticated
                  ? "bg-[#E3F6EF] text-[#0E7A5F] border-[#A7F3D0]"
                  : selectedApiProvider.apiKeyProbeError
                  ? "bg-[#FDECEE] text-[#C2253A] border-[#F5C2C8]"
                  : "bg-[#FEF3C7] text-[#B45309] border-[#FDE68A]"
              }`}
            >
              <span
                className={`w-1.5 h-1.5 rounded-full ${
                  selectedApiProvider.apiKeyAuthenticated
                    ? "bg-[#0E7A5F]"
                    : selectedApiProvider.apiKeyProbeError
                    ? "bg-[#C2253A]"
                    : "bg-[#D97706]"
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
          <div className="p-3 rounded-xl bg-white border border-[rgba(15,23,42,0.06)] space-y-2.5">
            {selectedApiProvider.apiKeyProbeError && (
              <div className="flex items-start gap-1.5 text-[11px] text-[#C2253A] bg-[#FDECEE] border border-[#F5C2C8] rounded-lg px-2.5 py-1.5 break-all select-text">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-[#C2253A]" strokeWidth={1.5} />
                <span>状态探测异常：{selectedApiProvider.apiKeyProbeError}</span>
              </div>
            )}

            {selectedApiProvider.hasStoredApiKey ? (
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="text-[11.5px] text-[#0E7A5F] flex items-center gap-1.5">
                  <CheckCircle2 className="w-3.5 h-3.5 text-[#0E7A5F] shrink-0" strokeWidth={1.5} />
                  <span>已保存本地 API Key（~/.pi/agent/auth.json）</span>
                </div>
                <button
                  type="button"
                  onClick={() => onClearStoredApiKey(selectedApiProvider.id)}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium text-[#C2253A] hover:bg-[#FDECEE] transition-colors duration-150 cursor-pointer"
                >
                  <Trash2 className="w-3 h-3" strokeWidth={1.5} />
                  <span>
                    {selectedApiProvider.envApiKeySource
                      ? "清除覆盖并恢复环境变量"
                      : "清除本地密钥"}
                  </span>
                </button>
              </div>
            ) : selectedApiProvider.envApiKeySource ? (
              <div className="text-[11.5px] text-[#0E7A5F] flex items-center gap-1.5">
                <CheckCircle2 className="w-3.5 h-3.5 text-[#0E7A5F] shrink-0" strokeWidth={1.5} />
                <span>
                  已识别系统环境变量{" "}
                  <code className="px-1.5 py-0.5 rounded bg-[#E3F6EF] border border-[#A7F3D0] font-mono text-[10.5px]">
                    {selectedApiProvider.envApiKeySource}
                  </code>
                  ，无需再输入 API Key，可直接启用。
                </span>
              </div>
            ) : selectedApiProvider.hasStoredConfig ? (
              <div className="text-[11px] text-[#0369A1] flex items-center gap-1.5">
                <ShieldCheck className="w-3.5 h-3.5 text-[#0369A1] shrink-0" strokeWidth={1.5} />
                <span>
                  已检测到本地存储的身份/环境配置（
                  <code className="px-1.5 py-0.5 rounded bg-[#E0F2FE] border border-[#BAE6FD] font-mono text-[10.5px]">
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
              <div className="text-[11px] text-[#0369A1] flex items-center gap-1.5">
                <ShieldCheck className="w-3.5 h-3.5 text-[#0369A1] shrink-0" strokeWidth={1.5} />
                <span>
                  已检测到 SDK 系统环境身份（
                  <code className="px-1.5 py-0.5 rounded bg-[#E0F2FE] border border-[#BAE6FD] font-mono text-[10.5px]">
                    {selectedApiProvider.ambientAuthSource}
                  </code>
                  ），并非 API Key 环境变量；可直接启用或保存手动 API Key。
                </span>
              </div>
            ) : (
              <div className="text-[11.5px] text-[#475569]">
                输入 {selectedApiProvider.name} 的 API Key 并保存至 Pi
                本地凭证库，或配置对应环境变量后刷新。
              </div>
            )}

            <div className="flex items-center gap-2">
              <div className="relative flex-1 min-w-0">
                <input
                  type={showKey ? "text" : "password"}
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
                  className={`${INPUT_CLASS} pr-9 font-mono`}
                />
                <button
                  type="button"
                  onClick={() => setShowKey((prev) => !prev)}
                  aria-label="切换密钥可见性"
                  title={showKey ? "隐藏密钥" : "显示密钥"}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#64748B] hover:text-[#0F172A] transition-colors cursor-pointer"
                >
                  {showKey ? (
                    <EyeOff className="w-3.5 h-3.5" strokeWidth={1.5} />
                  ) : (
                    <Eye className="w-3.5 h-3.5" strokeWidth={1.5} />
                  )}
                </button>
              </div>
              <button
                type="button"
                onClick={onSaveApiKeyOnly}
                disabled={!apiKeyInput.trim() || savingKey}
                className={`${UI_BTN_SOFT_COBALT_CLS} px-3.5 py-2 shrink-0`}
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
              <div className="flex items-start gap-1.5 text-[11px] text-[#B45309] bg-[#FEF3C7]/75 border border-[#FDE68A] rounded-lg px-2.5 py-1.5">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-[#B45309]" strokeWidth={1.5} />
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
