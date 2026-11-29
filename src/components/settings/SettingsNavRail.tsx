import {
  CheckCircle2,
  KeyRound,
  Loader2,
  PlugZap,
  RefreshCw,
  Server,
  ShieldCheck,
  Sparkles,
  X,
  XCircle,
} from "lucide-react";
import {
  describeActiveProvider,
  getThinkingLevelLabel,
} from "../../lib/providerUtils";
import type { ProviderConfig, ProviderMode } from "../../types/agent";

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
          : `${oauthProviderCount}`,
      badgeTone: oauthLoggedInCount > 0 ? "emerald" : "zinc",
    },
    {
      mode: "apikey",
      label: "API 配置",
      icon: KeyRound,
      badgeText:
        envDetectedCount > 0
          ? `${envDetectedCount} 环境变量`
          : `${apiKeyProviderCount}`,
      badgeTone: envDetectedCount > 0 ? "emerald" : "zinc",
    },
    {
      mode: "custom",
      label: "私有端点 / Ollama",
      icon: Server,
    },
  ];

  return (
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
                onClick={() => onSelectTab(item.mode)}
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
              <span title={activeSummary.authSourceLabel} className="truncate">
                {activeSummary.authSourceLabel}
              </span>
              <span className="shrink-0 tabular-nums text-zinc-400">
                思考:{getThinkingLevelLabel(providerConfig.thinkingLevel)} · T{" "}
                {providerConfig.temperature.toFixed(1)}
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
              onClick={onTestConnection}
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
                  onClick={onClearTestResult}
                  aria-label="关闭测试结果"
                  className="p-0.5 rounded text-zinc-400 hover:text-zinc-700 shrink-0 cursor-pointer"
                >
                  <X className="w-3 h-3" />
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
                className="text-[10px] font-mono text-zinc-400 truncate"
              >
                {authFilePath}
              </span>
            ) : (
              <span className="text-[10px] text-zinc-400">Pi 本地凭证库</span>
            )}
            {desktopMode && (
              <button
                type="button"
                onClick={onRefreshProviders}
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
  );
}
