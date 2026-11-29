import { useEffect } from "react";
import { X } from "lucide-react";
import { useAppStore } from "../../store/useAppStore";
import { ApiKeyProvidersTab } from "./ApiKeyProvidersTab";
import { CustomEndpointTab } from "./CustomEndpointTab";
import { OAuthProvidersTab } from "./OAuthProvidersTab";
import { SettingsNavRail } from "./SettingsNavRail";
import { TAB_DESCRIPTIONS, useSettingsDrafts } from "./useSettingsDrafts";

export function SettingsModal() {
  const open = useAppStore((s) => s.settingsOpen);
  const setOpen = useAppStore((s) => s.setSettingsOpen);

  const s = useSettingsDrafts(open);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && s.authFlow?.status !== "running") {
        setOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, s.authFlow?.status, setOpen]);

  if (!open) return null;

  return (
    <div
      onClick={() => {
        if (s.authFlow?.status !== "running") setOpen(false);
      }}
      className="fixed inset-0 z-50 bg-zinc-950/35 backdrop-blur-xs flex items-center justify-center p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[940px] h-[84vh] max-h-[760px] bg-white rounded-2xl border border-zinc-200/80 shadow-[0_24px_64px_-16px_rgba(15,23,42,0.18)] flex overflow-hidden"
      >
        <SettingsNavRail
          activeTab={s.activeTab}
          providerConfig={s.providerConfig}
          activeSummary={s.activeSummary}
          oauthLoggedInCount={s.oauthLoggedInCount}
          oauthProviderCount={s.oauthProviders.length}
          envDetectedCount={s.envDetectedProviders.length}
          apiKeyProviderCount={s.apiKeyProviders.length}
          desktopMode={s.desktopMode}
          authFilePath={s.authFilePath}
          testing={s.testing}
          testResult={s.testResult}
          onSelectTab={s.setActiveTab}
          onTestConnection={() => void s.handleTestAppliedConfig()}
          onClearTestResult={() => s.setTestResult(null)}
          onRefreshProviders={s.handleRefreshProviders}
        />

        {/* Right Main Area */}
        <div className="flex-1 min-w-0 flex flex-col overflow-hidden bg-white">
          {/* Header */}
          <div className="px-6 py-4 border-b border-zinc-200/75 flex items-start justify-between gap-4 shrink-0">
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-[15px] font-semibold tracking-tight text-zinc-900">
                  {TAB_DESCRIPTIONS[s.activeTab].title}
                </h2>
                {s.providerConfig.mode === s.activeTab ? (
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
                {TAB_DESCRIPTIONS[s.activeTab].subtitle}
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
            {s.activeTab === "oauth" && (
              <OAuthProvidersTab
                desktopMode={s.desktopMode}
                authFlow={s.authFlow}
                promptInput={s.promptInput}
                providerConfig={s.providerConfig}
                sortedOAuthProviders={s.sortedOAuthProviders}
                oauthProbeErrors={s.oauthProbeErrors}
                selectedOAuthProvider={s.selectedOAuthProvider}
                oauthDraft={s.oauthDraft}
                onPromptInputChange={s.setPromptInput}
                onSubmitPrompt={s.handleSubmitPrompt}
                onCopyDeviceCode={(code, url) =>
                  void s.handleCopyDeviceCode(code, url)
                }
                onDismissAuthFlow={() => s.setAuthFlow(null)}
                onSelectProvider={s.selectOAuthProvider}
                onLogoutProvider={(id) =>
                  void s.handleLogoutProvider(id, "oauth")
                }
                onUpdateDraft={s.setOauthDraft}
              />
            )}

            {s.activeTab === "apikey" && (
              <ApiKeyProvidersTab
                desktopMode={s.desktopMode}
                providerConfig={s.providerConfig}
                apiKeyProbeErrors={s.apiKeyProbeErrors}
                envDetectedProviders={s.envDetectedProviders}
                filteredApiKeyProviders={s.filteredApiKeyProviders}
                selectedApiProvider={s.selectedApiProvider}
                apiKeyDraft={s.apiKeyDraft}
                searchQuery={s.searchQuery}
                apiKeyInput={s.apiKeyInput}
                savingKey={s.savingKey}
                applying={s.applying}
                onSearchQueryChange={s.setSearchQuery}
                onSelectProvider={s.selectApiKeyProvider}
                onAdoptEnvProvider={(p) => void s.handleAdoptEnvProvider(p)}
                onApiKeyInputChange={s.setApiKeyInput}
                onSaveApiKeyOnly={() => void s.handleSaveApiKeyOnly()}
                onClearStoredApiKey={s.handleClearStoredApiKey}
                onUpdateDraft={s.setApiKeyDraft}
              />
            )}

            {s.activeTab === "custom" && (
              <CustomEndpointTab
                desktopMode={s.desktopMode}
                customDraft={s.customDraft}
                customApiKeyInput={s.customApiKeyInput}
                onUpdateDraft={s.setCustomDraft}
                onApiKeyInputChange={s.setCustomApiKeyInput}
              />
            )}
          </div>

          {/* Clean Footer: Activation Control Only */}
          <div className="px-6 py-3.5 bg-[#FAFAFB]/80 border-t border-zinc-200/75 flex items-center justify-between gap-3 shrink-0">
            <div className="min-w-0 text-[11.5px] truncate">
              {s.draftBlockedReason ? (
                <span className="text-amber-700">{s.draftBlockedReason}</span>
              ) : s.isCurrentTabUnchanged ? (
                <span className="text-emerald-700 font-medium">
                  当前页面配置已作为唯一模型生效
                </span>
              ) : s.providerConfig.mode !== s.activeTab ? (
                <span className="text-zinc-500">
                  启用后将自动切换并停用当前「{s.activeSummary.channelLabel} ·{" "}
                  {s.activeSummary.providerTitle}」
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
                onClick={() => void s.handleApplyActiveTab()}
                disabled={s.applyButtonDisabled}
                className="px-4 py-1.5 rounded-lg text-xs font-medium bg-zinc-900 hover:bg-zinc-800 text-white disabled:opacity-40 transition-colors cursor-pointer"
              >
                {s.applying ? "应用中..." : s.applyButtonLabel}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
