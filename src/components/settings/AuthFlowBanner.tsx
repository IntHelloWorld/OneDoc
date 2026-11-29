import {
  CheckCircle2,
  Copy,
  ExternalLink,
  Loader2,
  X,
  XCircle,
} from "lucide-react";
import { cancelPiLogin, respondPiLoginPrompt } from "../../lib/agentEngine";
import { openExternalUrl } from "../../lib/tauri/workspaceApi";
import type { AuthUiState } from "../../types/agent";
import { INPUT_CLASS } from "./InferenceControls";

export interface AuthFlowBannerProps {
  authFlow: AuthUiState;
  promptInput: string;
  onPromptInputChange: (val: string) => void;
  onSubmitPrompt: () => void;
  onCopyDeviceCode: (code: string, url: string) => void;
  onDismiss: () => void;
}

export function AuthFlowBanner({
  authFlow,
  promptInput,
  onPromptInputChange,
  onSubmitPrompt,
  onCopyDeviceCode,
  onDismiss,
}: AuthFlowBannerProps) {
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
                type={authFlow.prompt.type === "secret" ? "password" : "text"}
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
