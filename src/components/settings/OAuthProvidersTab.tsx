import { AlertTriangle, Check, LogIn, LogOut, Sparkles } from "lucide-react";
import { startPiLogin } from "../../lib/agentEngine";
import type {
  AuthUiState,
  ModelApiProtocol,
  ProviderCatalogItem,
  ProviderConfig,
  ThinkingLevel,
} from "../../types/agent";
import { AuthFlowBanner } from "./AuthFlowBanner";
import { InferenceControls } from "./InferenceControls";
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
                  onClick={() => onSelectProvider(p)}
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
                          onSelectProvider(p);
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
                          {p.oauthAuthenticated ? "重新登录" : "OAuth 登录"}
                        </span>
                      </button>
                      {p.oauthAuthenticated && (
                        <button
                          type="button"
                          onClick={() => onLogoutProvider(p.id)}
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
                      onClick={() => onSelectProvider(p)}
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
