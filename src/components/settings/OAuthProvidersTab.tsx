import { AlertTriangle, Check, LogIn, LogOut } from "lucide-react";
import { startPiLogin } from "../../lib/agent";
import type {
  AuthUiState,
  ModelApiProtocol,
  ProviderCatalogItem,
  ProviderConfig,
  ThinkingLevel,
} from "../../types/agent";
import { OneDocAiPrismIcon } from "../common/BrandIcons";
import { UI_BTN_SOFT_COBALT_CLS } from "../common/FormControls";
import { AuthFlowBanner } from "./AuthFlowBanner";
import { InferenceControls } from "./InferenceControls";
import { ProviderMicroIcon } from "./ProviderMicroIcon";
import type { BuiltinDraft } from "./useSettingsDrafts";

export interface OAuthProvidersTabProps {
  desktopMode: boolean;
  authFlow: AuthUiState | null;
  promptInput: string;
  providerConfig: ProviderConfig;
  sortedOAuthProviders: ProviderCatalogItem[];
  oauthProbeErrors: ProviderCatalogItem[];
  selectedOAuthProvider: ProviderCatalogItem | undefined;
  oauthDraft: BuiltinDraft;
  onPromptInputChange: (val: string) => void;
  onSubmitPrompt: () => void;
  onCopyDeviceCode: (code: string, url: string) => void;
  onDismissAuthFlow: () => void;
  onSelectProvider: (p: ProviderCatalogItem) => void;
  onLogoutProvider: (providerId: string) => void;
  onUpdateDraft: (updater: (prev: BuiltinDraft) => BuiltinDraft) => void;
}

export function OAuthProvidersTab({
  desktopMode,
  authFlow,
  promptInput,
  providerConfig,
  sortedOAuthProviders,
  oauthProbeErrors,
  selectedOAuthProvider,
  oauthDraft,
  onPromptInputChange,
  onSubmitPrompt,
  onCopyDeviceCode,
  onDismissAuthFlow,
  onSelectProvider,
  onLogoutProvider,
  onUpdateDraft,
}: OAuthProvidersTabProps) {
  return (
    <div className="space-y-4">
      {authFlow && (
        <AuthFlowBanner
          authFlow={authFlow}
          promptInput={promptInput}
          onPromptInputChange={onPromptInputChange}
          onSubmitPrompt={onSubmitPrompt}
          onCopyDeviceCode={onCopyDeviceCode}
          onDismiss={onDismissAuthFlow}
        />
      )}

      {!desktopMode ? (
        <div className="p-4 rounded-xl bg-[#FEF3C7]/75 border border-[#FDE68A] text-xs text-[#92400E] leading-relaxed">
          当前为浏览器预览模式；订阅账号 OAuth 登录与{" "}
          <code className="bg-white/80 px-1.5 py-0.5 rounded font-mono text-[11px] text-[#B45309]">
            ~/.pi/agent/auth.json
          </code>{" "}
          凭证读写请在 Tauri 桌面端（
          <code className="bg-white/80 px-1.5 py-0.5 rounded font-mono text-[11px] text-[#B45309]">
            npm run tauri dev
          </code>
          ）中使用。
        </div>
      ) : (
        <>
          {oauthProbeErrors.length > 0 && (
            <div className="p-3 rounded-xl bg-[#FDECEE] border border-[#F5C2C8] text-xs text-[#C2253A] flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-[#C2253A]" strokeWidth={1.5} />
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
                  onClick={() => onSelectProvider(p)}
                  className={`p-3.5 rounded-xl border transition-all duration-150 cursor-pointer flex flex-col justify-between gap-3 ${
                    isSelected
                      ? "border-[#2563EB] bg-white ring-2 ring-[#2563EB]/15 shadow-[0_1px_3px_rgba(37,99,235,0.08)]"
                      : "border-[rgba(15,23,42,0.06)] bg-[#FAFBFC] hover:bg-[#F2F4F7] hover:border-[rgba(15,23,42,0.12)]"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-start gap-2.5 min-w-0">
                      <div className="mt-0.5">
                        <ProviderMicroIcon providerId={p.id} active={isSelected} />
                      </div>
                      <div className="min-w-0">
                        <div className="text-[13px] font-semibold text-[#0F172A] truncate">
                          {p.oauthName || p.name}
                        </div>
                        <div className="text-[11px] text-[#64748B] mt-0.5 tabular-nums flex items-center gap-1.5">
                          <span className="font-mono text-[10.5px] text-[#94A3B8]">
                            {p.id}
                          </span>
                          <span className="text-[#CBD5E1]">·</span>
                          <span>{p.oauthModels.length} 个模型</span>
                        </div>
                      </div>
                    </div>

                    <span
                      title={p.oauthProbeError}
                      className={`inline-flex items-center gap-1 text-[10.5px] font-medium px-2 py-0.5 rounded-full shrink-0 border ${
                        p.oauthAuthenticated
                          ? "bg-[#E3F6EF] text-[#0E7A5F] border-[#A7F3D0]"
                          : hasProbeErr
                          ? "bg-[#FDECEE] text-[#C2253A] border-[#F5C2C8]"
                          : "bg-[#EEF1F5] text-[#64748B] border-[rgba(15,23,42,0.06)]"
                      }`}
                    >
                      <span
                        className={`w-1.5 h-1.5 rounded-full ${
                          p.oauthAuthenticated
                            ? "bg-[#0E7A5F]"
                            : hasProbeErr
                            ? "bg-[#C2253A]"
                            : "bg-[#94A3B8]"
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
                    className="flex items-center justify-between gap-2 pt-2.5 border-t border-[rgba(15,23,42,0.06)]"
                  >
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          onSelectProvider(p);
                          void startPiLogin(
                            p.id,
                            p.oauthName || p.name,
                            "oauth"
                          );
                        }}
                        className={
                          p.oauthAuthenticated
                            ? "inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-medium bg-white hover:bg-[#EEF1F5] text-[#475569] hover:text-[#0F172A] border border-[rgba(15,23,42,0.08)] transition-colors duration-150 cursor-pointer"
                            : `${UI_BTN_SOFT_COBALT_CLS} px-2.5 py-1 text-[11px]`
                        }
                      >
                        <LogIn className="w-3 h-3" strokeWidth={1.5} />
                        <span>
                          {p.oauthAuthenticated ? "重新登录" : "OAuth 登录"}
                        </span>
                      </button>
                      {p.oauthAuthenticated && (
                        <button
                          type="button"
                          onClick={() => onLogoutProvider(p.id)}
                          title="退出该服务商订阅登录"
                          className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] text-[#64748B] hover:text-[#C2253A] hover:bg-[#FDECEE] transition-colors duration-150 cursor-pointer"
                        >
                          <LogOut className="w-3 h-3" strokeWidth={1.5} />
                          <span>退出</span>
                        </button>
                      )}
                    </div>

                    <button
                      type="button"
                      onClick={() => onSelectProvider(p)}
                      className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium transition-colors duration-150 cursor-pointer ${
                        isSelected
                          ? "bg-[#EFF6FF] text-[#1D4ED8] border border-[#BFDBFE]"
                          : "bg-[#EEF1F5] hover:bg-[#E4E8EE] text-[#475569] hover:text-[#0F172A]"
                      }`}
                    >
                      {isSelected && <Check className="w-3 h-3" strokeWidth={1.75} />}
                      <span>{isSelected ? "已选中" : "选择"}</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          {/* OAuth Provider Model & Inference Controls */}
          {selectedOAuthProvider && (
            <div className="p-4 rounded-xl border border-[rgba(15,23,42,0.06)] bg-[#FAFBFC] space-y-3.5">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <span className="flex items-center gap-2 text-xs font-semibold text-[#0F172A]">
                  <OneDocAiPrismIcon size="xs" variant="plain" />
                  <span>
                    模型与推理参数 ·{" "}
                    {selectedOAuthProvider.oauthName ||
                      selectedOAuthProvider.name}
                  </span>
                </span>
                {selectedOAuthProvider.oauthAuthenticated ? (
                  <span className="inline-flex items-center gap-1 text-[10.5px] font-medium px-2 py-0.5 rounded-full bg-[#E3F6EF] text-[#0E7A5F] border border-[#A7F3D0]">
                    <span className="w-1.5 h-1.5 rounded-full bg-[#0E7A5F]" />
                    OAuth 订阅凭证已就绪
                  </span>
                ) : selectedOAuthProvider.oauthProbeError ? (
                  <span
                    title={selectedOAuthProvider.oauthProbeError}
                    className="inline-flex items-center gap-1 text-[10.5px] font-medium px-2 py-0.5 rounded-full bg-[#FDECEE] text-[#C2253A] border border-[#F5C2C8]"
                  >
                    <AlertTriangle className="w-3 h-3" strokeWidth={1.5} />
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
                    className="inline-flex items-center gap-1 text-[10.5px] font-medium px-2.5 py-0.5 rounded-full bg-[#FEF3C7] hover:bg-[#FDE68A] text-[#B45309] border border-[#FCD34D] transition-colors cursor-pointer"
                  >
                    <LogIn className="w-3 h-3" strokeWidth={1.5} />
                    <span>尚未登录，点击 OAuth 登录</span>
                  </button>
                )}
              </div>

              <InferenceControls
                models={selectedOAuthProvider.oauthModels}
                model={oauthDraft.model}
                thinkingLevel={oauthDraft.thinkingLevel}
                temperature={oauthDraft.temperature}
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
        </>
      )}
    </div>
  );
}
