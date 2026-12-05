import {
  CheckCircle2,
  Copy,
  ExternalLink,
  Loader2,
  X,
  XCircle,
} from "lucide-react";
import { cancelPiLogin, respondPiLoginPrompt } from "../../lib/agent";
import { openExternalUrl } from "../../lib/tauri/workspaceApi";
import type { AuthUiState } from "../../types/agent";
import {
  UI_BTN_COBALT_CLS,
  UI_BTN_SECONDARY_CLS,
  UI_BTN_SOFT_COBALT_CLS,
} from "../common/FormControls";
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
          ? "bg-[#FDECEE] border-[#F5C2C8]"
          : authFlow.status === "success"
          ? "bg-[#E3F6EF] border-[#A7F3D0]"
          : "bg-[#EFF6FF]/75 border-[#BFDBFE]"
      }`}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs font-semibold text-[#0F172A]">
          {authFlow.status === "running" && (
            <Loader2 className="w-4 h-4 animate-spin text-[#2563EB]" strokeWidth={1.5} />
          )}
          {authFlow.status === "success" && (
            <CheckCircle2 className="w-4 h-4 text-[#0E7A5F]" strokeWidth={1.5} />
          )}
          {authFlow.status === "error" && (
            <XCircle className="w-4 h-4 text-[#C2253A]" strokeWidth={1.5} />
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
            className={`${UI_BTN_SECONDARY_CLS} px-2.5 py-1 text-[11px] bg-white`}
          >
            取消登录
          </button>
        ) : (
          <button
            type="button"
            onClick={onDismiss}
            aria-label="关闭登录提示"
            className="p-1 rounded-md text-[#64748B] hover:text-[#0F172A] hover:bg-white/70 transition-colors cursor-pointer"
          >
            <X className="w-3.5 h-3.5" strokeWidth={1.5} />
          </button>
        )}
      </div>

      {authFlow.deviceCode && (
        <div className="p-3.5 rounded-xl bg-white border border-[rgba(15,23,42,0.06)] flex items-center justify-between gap-3">
          <div>
            <div className="text-[11px] text-[#475569]">
              请在浏览器页面输入以下一次性设备授权码：
            </div>
            <div className="text-xl font-mono font-semibold tracking-[0.2em] text-[#0F172A] tabular-nums mt-1 select-text">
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
            className={`${UI_BTN_COBALT_CLS} px-3 shrink-0`}
          >
            <Copy className="w-3.5 h-3.5" strokeWidth={1.5} />
            <span>复制并打开网页</span>
          </button>
        </div>
      )}

      {authFlow.authUrl && (
        <div className="p-3 rounded-xl bg-white border border-[rgba(15,23,42,0.06)] flex items-center justify-between gap-3">
          <div className="min-w-0">
            {authFlow.instructions && (
              <div className="text-[11.5px] text-[#475569] mb-0.5">
                {authFlow.instructions}
              </div>
            )}
            <div className="text-[11px] text-[#2563EB] font-mono truncate select-text">
              {authFlow.authUrl}
            </div>
          </div>
          <button
            type="button"
            onClick={() => void openExternalUrl(authFlow.authUrl!)}
            className={`${UI_BTN_SOFT_COBALT_CLS} px-2.5 py-1.5 text-[11px] shrink-0`}
          >
            <ExternalLink className="w-3 h-3" strokeWidth={1.5} />
            <span>打开浏览器</span>
          </button>
        </div>
      )}

      {authFlow.prompt && (
        <div className="p-3.5 rounded-xl bg-white border border-[rgba(15,23,42,0.06)] space-y-2.5">
          <div className="text-xs font-medium text-[#0F172A]">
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
                  className="px-3 py-1.5 rounded-lg text-xs font-medium bg-[#FAFBFC] hover:bg-[#EFF6FF] text-[#0F172A] hover:text-[#1D4ED8] border border-[rgba(15,23,42,0.08)] hover:border-[#BFDBFE] transition-colors duration-150 cursor-pointer"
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
                className={`${UI_BTN_COBALT_CLS} px-3.5 py-2 shrink-0`}
              >
                提交
              </button>
            </div>
          )}
        </div>
      )}

      {authFlow.progressMessages.length > 0 &&
        authFlow.status === "running" && (
          <div className="text-[11px] text-[#475569] space-y-0.5 pl-0.5">
            {authFlow.progressMessages.map((m, i) => (
              <div key={i}>· {m}</div>
            ))}
          </div>
        )}

      {authFlow.error && (
        <div className="text-xs text-[#C2253A] break-all select-text">
          {authFlow.error}
        </div>
      )}
    </div>
  );
}
