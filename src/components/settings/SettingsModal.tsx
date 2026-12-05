import { Lock, X } from "lucide-react";
import { useAppStore } from "../../store/useAppStore";
import { UI_BTN_COBALT_CLS, UI_BTN_GHOST_CLS } from "../common/FormControls";
import { ModalDialog } from "../common/ModalDialog";
import { ApiKeyProvidersTab } from "./ApiKeyProvidersTab";
import { CustomEndpointTab } from "./CustomEndpointTab";
import { OAuthProvidersTab } from "./OAuthProvidersTab";
import { SettingsNavRail } from "./SettingsNavRail";
import { TAB_DESCRIPTIONS, useSettingsDrafts } from "./useSettingsDrafts";

/**
 * Mount-gated shell: subscribes only to `settingsOpen` while closed so provider
 * catalog sorting, draft state, and sidecar refresh effects never run off-screen.
 */
export function SettingsModal() {
  const open = useAppStore((s) => s.settingsOpen);
  if (!open) return null;
  return <SettingsModalBody />;
}

function SettingsModalBody() {
  const setOpen = useAppStore((s) => s.setSettingsOpen);
  const s = useSettingsDrafts();

  return (
    <ModalDialog
      open
      onClose={() => setOpen(false)}
      layer="base"
      closeDisabled={s.authFlow?.status === "running"}
      ariaLabelledBy="settings-modal-title"
      panelClassName="w-full max-w-[940px] h-[84vh] max-h-[760px] bg-white rounded-xl onedoc-modal-shadow flex overflow-hidden"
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
        <div className="px-6 py-4 border-b border-[rgba(15,23,42,0.06)] flex items-start justify-between gap-4 shrink-0">
          <div className="min-w-0">
            <div className="flex items-center gap-2.5 flex-wrap">
              <h2
                id="settings-modal-title"
                className="text-[17px] font-semibold tracking-[-0.015em] text-[#0F172A]"
              >
                {TAB_DESCRIPTIONS[s.activeTab].title}
              </h2>
              {s.providerConfig.mode === s.activeTab ? (
                <span className="inline-flex items-center gap-1.5 text-[11px] font-medium px-2 py-0.5 rounded-full bg-[#EFF6FF] text-[#1D4ED8] border border-[#BFDBFE]">
                  <span className="w-1.5 h-1.5 rounded-full bg-[#2563EB]" />
                  当前激活方式
                </span>
              ) : (
                <span className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-[#EEF1F5] text-[#475569]">
                  预览配置（启用后切换至此方式）
                </span>
              )}
            </div>
            <p className="text-xs text-[#475569] mt-1 leading-relaxed">
              {TAB_DESCRIPTIONS[s.activeTab].subtitle}
            </p>
          </div>
          <button
            type="button"
            onClick={() => setOpen(false)}
            title="关闭 (Esc)"
            aria-label="关闭设置"
            className="p-1.5 rounded-lg text-[#64748B] hover:text-[#0F172A] hover:bg-[#EEF1F5] transition-colors duration-150 cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" strokeWidth={1.5} />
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

        {/* Clean Footer: Status, Truthful Local Persistence Note & Cobalt CTA */}
        <div className="px-6 py-3.5 bg-[#FAFBFC] border-t border-[rgba(15,23,42,0.06)] flex items-center justify-between gap-4 shrink-0">
          <div className="min-w-0 space-y-0.5">
            <div className="text-[11.5px] truncate">
              {s.draftBlockedReason ? (
                <span className="text-[#B45309]">{s.draftBlockedReason}</span>
              ) : s.isCurrentTabUnchanged ? (
                <span className="text-[#0E7A5F] font-medium">
                  当前页面配置已作为唯一模型生效
                </span>
              ) : s.providerConfig.mode !== s.activeTab ? (
                <span className="text-[#475569]">
                  启用后将自动切换并停用当前「{s.activeSummary.channelLabel} ·{" "}
                  {s.activeSummary.providerTitle}」
                </span>
              ) : (
                <span className="text-[#475569]">
                  已修改参数，点击右侧按钮立即应用生效
                </span>
              )}
            </div>
            <div className="flex items-center gap-1.5 text-[11px] text-[#64748B] truncate">
              <Lock className="w-3 h-3 text-[#64748B] shrink-0" strokeWidth={1.5} />
              <span className="truncate">
                凭证读取自环境变量或保存于本机 ~/.pi/agent/auth.json · 直接连接所选模型服务商
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setOpen(false)}
              className={UI_BTN_GHOST_CLS}
            >
              关闭
            </button>
            <button
              type="button"
              onClick={() => void s.handleApplyActiveTab()}
              disabled={s.applyButtonDisabled}
              title={
                s.isCurrentTabUnchanged
                  ? "当前配置已激活生效"
                  : s.draftBlockedReason ?? undefined
              }
              className={`${UI_BTN_COBALT_CLS} px-4 py-2`}
            >
              {s.applying ? "应用中..." : "保存并启用此通道"}
            </button>
          </div>
        </div>
      </div>
    </ModalDialog>
  );
}
