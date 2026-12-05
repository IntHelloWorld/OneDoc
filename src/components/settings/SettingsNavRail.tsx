import {
  Activity,
  CheckCircle2,
  KeyRound,
  Loader2,
  RefreshCw,
  Server,
  User,
  X,
  XCircle,
} from "lucide-react";
import {
  describeActiveProvider,
  getThinkingLevelLabel,
} from "../../lib/providerUtils";
import type { ProviderConfig, ProviderMode } from "../../types/agent";
import { OneDocAiPrismIcon } from "../common/BrandIcons";
import { UI_BTN_SECONDARY_CLS } from "../common/FormControls";

export type ActiveProviderSummary = ReturnType<typeof describeActiveProvider>;

export interface SettingsNavRailProps {
  activeTab: ProviderMode;
  providerConfig: ProviderConfig;
  activeSummary: ActiveProviderSummary;
  oauthLoggedInCount: number;
  oauthProviderCount: number;
  envDetectedCount: number;
  apiKeyProviderCount: number;
  desktopMode: boolean;
  authFilePath: string | null;
  testing: boolean;
  testResult: { ok: boolean; message: string } | null;
  onSelectTab: (mode: ProviderMode) => void;
  onTestConnection: () => void;
  onClearTestResult: () => void;
  onRefreshProviders: () => void;
}

export function SettingsNavRail({
  activeTab,
  providerConfig,
  activeSummary,
  oauthLoggedInCount,
  oauthProviderCount,
  envDetectedCount,
  apiKeyProviderCount,
  desktopMode,
  authFilePath,
  testing,
  testResult,
  onSelectTab,
  onTestConnection,
  onClearTestResult,
  onRefreshProviders,
}: SettingsNavRailProps) {
  const navItems: {
    mode: ProviderMode;
    label: string;
    icon: typeof User;
    badgeText?: string;
    badgeTone?: "emerald" | "neutral";
  }[] = [
    {
      mode: "oauth",
      label: "订阅账号登录",
      icon: User,
      badgeText:
        oauthLoggedInCount > 0
          ? `${oauthLoggedInCount} 已登`
          : `${oauthProviderCount}`,
      badgeTone: oauthLoggedInCount > 0 ? "emerald" : "neutral",
    },
    {
      mode: "apikey",
      label: "API 配置",
      icon: KeyRound,
      badgeText:
        envDetectedCount > 0
          ? `${envDetectedCount} 环境变量`
          : `${apiKeyProviderCount}`,
      badgeTone: envDetectedCount > 0 ? "emerald" : "neutral",
    },
    {
      mode: "custom",
      label: "私有端点 / Ollama",
      icon: Server,
    },
  ];

  return (
    <nav className="w-[272px] shrink-0 bg-[#FAFBFC] border-r border-[rgba(15,23,42,0.06)] flex flex-col justify-between p-4 gap-3">
      <div className="space-y-5">
        {/* Brand Header */}
        <div className="flex items-start gap-3 px-1 pt-0.5">
          <div className="w-9 h-9 rounded-lg bg-[#EFF6FF] flex items-center justify-center shrink-0">
            <OneDocAiPrismIcon size="sm" variant="plain" />
          </div>
          <div className="min-w-0">
            <div className="text-[13.5px] font-semibold tracking-[-0.01em] text-[#0F172A] truncate">
              模型与 API 配置
            </div>
            <div className="text-[11px] text-[#64748B] truncate mt-0.5">
              全局单模型激活 · Pi 引擎
            </div>
          </div>
        </div>

        {/* 3 Mutually Exclusive Connection Channels */}
        <div className="space-y-1">
          <div className="px-2 pb-1 text-[11px] font-medium text-[#94A3B8]">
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
                onClick={() => onSelectTab(item.mode)}
                className={`w-full flex items-center justify-between gap-2 px-3 py-2.5 rounded-lg text-xs transition-colors duration-150 cursor-pointer ${
                  isViewing
                    ? "bg-[#EEF1F5] text-[#0F172A] font-semibold"
                    : "text-[#475569] hover:text-[#0F172A] hover:bg-[#EEF1F5]/70 font-medium"
                }`}
              >
                <span className="flex items-center gap-2.5 min-w-0">
                  <Icon
                    className={`w-4 h-4 shrink-0 ${
                      isViewing ? "text-[#0F172A]" : "text-[#64748B]"
                    }`}
                    strokeWidth={1.5}
                  />
                  <span className="truncate">{item.label}</span>
                </span>

                {isActiveChannel ? (
                  <span className="inline-flex items-center gap-1 text-[10.5px] font-medium px-2 py-0.5 rounded-full bg-[#E3F6EF] text-[#0E7A5F] shrink-0">
                    <span className="w-1.5 h-1.5 rounded-full bg-[#0E7A5F]" />
                    已激活
                  </span>
                ) : item.badgeText ? (
                  <span
                    className={`text-[10.5px] tabular-nums shrink-0 px-1.5 py-0.5 rounded-md ${
                      item.badgeTone === "emerald"
                        ? "bg-[#E3F6EF] text-[#0E7A5F] font-medium"
                        : "bg-[#EEF1F5] text-[#64748B]"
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
      <div className="space-y-2">
        <div className="rounded-xl bg-white border border-[rgba(15,23,42,0.06)] shadow-[0_1px_2px_rgba(15,23,42,0.04)] overflow-hidden">
          {/* Applied Config Summary */}
          <div className="p-3.5 space-y-2">
            <div className="flex items-center justify-between gap-1.5">
              <span className="text-[11px] font-medium text-[#94A3B8]">
                当前已应用配置
              </span>
              <span
                title={activeSummary.probeError}
                className={`inline-flex items-center gap-1 text-[10.5px] font-medium px-2 py-0.5 rounded-full ${
                  activeSummary.ready
                    ? "bg-[#E3F6EF] text-[#0E7A5F]"
                    : activeSummary.probeError
                    ? "bg-[#FDECEE] text-[#C2253A]"
                    : "bg-[#FEF3C7] text-[#B45309]"
                }`}
              >
                <span
                  className={`w-1.5 h-1.5 rounded-full ${
                    activeSummary.ready
                      ? "bg-[#0E7A5F]"
                      : activeSummary.probeError
                      ? "bg-[#C2253A]"
                      : "bg-[#D97706]"
                  }`}
                />
                {activeSummary.statusLabel}
              </span>
            </div>

            <div className="flex items-center gap-1.5 min-w-0">
              <span className="text-[10.5px] font-medium px-1.5 py-0.5 rounded-md bg-[#EFF6FF] text-[#1D4ED8] border border-[#BFDBFE] shrink-0">
                {activeSummary.channelLabel}
              </span>
              <span
                title={activeSummary.providerTitle}
                className="text-xs font-semibold text-[#0F172A] truncate"
              >
                {activeSummary.providerTitle}
              </span>
            </div>

            <div
              title={providerConfig.model || "未填写模型 ID"}
              className="text-[11px] font-mono text-[#0F172A] bg-[#FAFBFC] border border-[rgba(15,23,42,0.06)] rounded-lg px-2.5 py-1 truncate select-text tabular-nums"
            >
              {providerConfig.model || "未填写模型 ID"}
            </div>

            <div className="flex items-center justify-between gap-2 text-[10.5px] text-[#64748B]">
              <span title={activeSummary.authSourceLabel} className="truncate">
                {activeSummary.authSourceLabel}
              </span>
              <span className="shrink-0 tabular-nums text-[#94A3B8]">
                思考:{getThinkingLevelLabel(providerConfig.thinkingLevel)} · T{" "}
                {providerConfig.temperature.toFixed(1)}
              </span>
            </div>

            {providerConfig.mode === "custom" &&
              providerConfig.baseUrl.trim() && (
                <div
                  title={providerConfig.baseUrl}
                  className="text-[10.5px] font-mono text-[#94A3B8] truncate"
                >
                  {providerConfig.baseUrl}
                </div>
              )}
          </div>

          {/* Independent Connection Test Area */}
          <div className="px-3.5 py-2.5 bg-[#FAFBFC] border-t border-[rgba(15,23,42,0.06)] space-y-2">
            <button
              type="button"
              onClick={onTestConnection}
              disabled={testing}
              className={`${UI_BTN_SECONDARY_CLS} w-full bg-white hover:bg-[#EEF1F5]`}
            >
              {testing ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin text-[#2563EB]" strokeWidth={1.5} />
              ) : (
                <Activity className="w-3.5 h-3.5 text-[#2563EB]" strokeWidth={1.5} />
              )}
              <span>{testing ? "正在测试连接..." : "测试当前连接"}</span>
            </button>

            {testResult && (
              <div
                className={`p-2 rounded-lg text-[11px] flex items-start gap-1.5 border ${
                  testResult.ok
                    ? "bg-[#E3F6EF] text-[#0E7A5F] border-[#A7F3D0]"
                    : "bg-[#FDECEE] text-[#C2253A] border-[#F5C2C8]"
                }`}
              >
                {testResult.ok ? (
                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0 mt-0.5 text-[#0E7A5F]" strokeWidth={1.5} />
                ) : (
                  <XCircle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-[#C2253A]" strokeWidth={1.5} />
                )}
                <span className="flex-1 min-w-0 max-h-20 overflow-y-auto break-all select-text leading-relaxed">
                  {testResult.message}
                </span>
                <button
                  type="button"
                  onClick={onClearTestResult}
                  aria-label="关闭测试结果"
                  className="p-0.5 rounded text-[#64748B] hover:text-[#0F172A] shrink-0 cursor-pointer"
                >
                  <X className="w-3 h-3" strokeWidth={1.5} />
                </button>
              </div>
            )}
          </div>
        </div>

        {(authFilePath || desktopMode) && (
          <div className="flex items-center justify-between gap-1.5 px-1">
            {authFilePath ? (
              <span
                title={`Pi 凭证库：${authFilePath}`}
                className="text-[10.5px] font-mono text-[#94A3B8] truncate"
              >
                {authFilePath}
              </span>
            ) : (
              <span className="text-[10.5px] text-[#94A3B8]">Pi 本地凭证库</span>
            )}
            {desktopMode && (
              <button
                type="button"
                onClick={onRefreshProviders}
                title="刷新本地凭证与环境变量状态"
                aria-label="刷新本地凭证与环境变量状态"
                className="p-1 rounded-md text-[#64748B] hover:text-[#0F172A] hover:bg-[#EEF1F5] transition-colors shrink-0 cursor-pointer"
              >
                <RefreshCw className="w-3 h-3" strokeWidth={1.5} />
              </button>
            )}
          </div>
        )}
      </div>
    </nav>
  );
}
