import {
  type CustomEndpointDraft,
  isBrowserSupportedCustomApi,
  isCustomApiProtocol,
  isLocalCustomUrl,
} from "../../lib/providerUtils";
import type { ThinkingLevel } from "../../types/agent";
import {
  INPUT_CLASS,
  InferenceControls,
  SELECT_CLASS,
} from "./InferenceControls";

export interface CustomEndpointTabProps {
  desktopMode: boolean;
  customDraft: CustomEndpointDraft;
  customApiKeyInput: string;
  onUpdateDraft: (
    updater: (prev: CustomEndpointDraft) => CustomEndpointDraft
  ) => void;
  onApiKeyInputChange: (val: string) => void;
}

export function CustomEndpointTab({
  desktopMode,
  customDraft,
  customApiKeyInput,
  onUpdateDraft,
  onApiKeyInputChange,
}: CustomEndpointTabProps) {
  return (
    <div className="p-4 rounded-xl border border-zinc-200/75 bg-[#FAFAFB] space-y-4">
      <div className="flex items-center justify-between gap-3">
        <div>
          <div className="text-xs font-semibold text-zinc-900">
            私有端点与协议参数
          </div>
          <div className="text-[11px] text-zinc-500 mt-0.5">
            本地 Ollama 与局域网兼容服务无需 API Key，填写 Base URL
            与模型名即可直连
          </div>
        </div>
        <button
          type="button"
          onClick={() => {
            onUpdateDraft((prev) => ({
              ...prev,
              name: "本地 Ollama",
              api: "openai-completions",
              baseUrl: "http://127.0.0.1:11434/v1",
              model: "qwen2.5:14b",
            }));
            onApiKeyInputChange("");
          }}
          className="px-3 py-1.5 rounded-lg text-[11px] font-medium bg-white hover:bg-zinc-100/80 text-zinc-700 border border-zinc-200/90 transition-colors shrink-0 cursor-pointer"
        >
          填入本地 Ollama 模板
        </button>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
        <div>
          <label className="block text-[11px] font-medium text-zinc-600 mb-1.5">
            端点显示名称
          </label>
          <input
            type="text"
            value={customDraft.name}
            onChange={(e) =>
              onUpdateDraft((prev) => ({
                ...prev,
                name: e.target.value,
              }))
            }
            placeholder="企业内部网关 / 本地 Ollama"
            className={INPUT_CLASS}
          />
        </div>

        <div>
          <label className="block text-[11px] font-medium text-zinc-600 mb-1.5">
            接口协议 (Pi AI Wire API)
          </label>
          <select
            value={customDraft.api}
            onChange={(e) => {
              const val = e.target.value;
              if (isCustomApiProtocol(val)) {
                onUpdateDraft((prev) => ({
                  ...prev,
                  api: val,
                }));
              }
            }}
            className={SELECT_CLASS}
          >
            <option value="openai-completions">OpenAI Completions 兼容</option>
            <option
              value="anthropic-messages"
              disabled={
                !desktopMode &&
                !isBrowserSupportedCustomApi("anthropic-messages")
              }
            >
              Anthropic Messages{desktopMode ? "" : "（仅桌面端）"}
            </option>
            <option
              value="google-generative-ai"
              disabled={
                !desktopMode &&
                !isBrowserSupportedCustomApi("google-generative-ai")
              }
            >
              Google Gemini{desktopMode ? "" : "（仅桌面端）"}
            </option>
            <option
              value="openai-responses"
              disabled={
                !desktopMode && !isBrowserSupportedCustomApi("openai-responses")
              }
            >
              OpenAI Responses{desktopMode ? "" : "（仅桌面端）"}
            </option>
          </select>
        </div>
      </div>

      {!desktopMode && (
        <div className="text-[11px] text-amber-700 bg-amber-50/75 border border-amber-200/70 rounded-lg px-2.5 py-1.5">
          浏览器预览模式仅支持 OpenAI Completions 兼容协议直连；如需使用
          Anthropic / Gemini / OpenAI Responses 协议，请在 Tauri 桌面端中运行。
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
        <div>
          <label className="block text-[11px] font-medium text-zinc-600 mb-1.5">
            API Base URL
          </label>
          <input
            type="text"
            value={customDraft.baseUrl}
            onChange={(e) =>
              onUpdateDraft((prev) => ({
                ...prev,
                baseUrl: e.target.value,
              }))
            }
            placeholder="https://api.example.com/v1"
            className={`${INPUT_CLASS} font-mono`}
          />
        </div>

        <div>
          <label className="block text-[11px] font-medium text-zinc-600 mb-1.5">
            API Key
          </label>
          <input
            type="password"
            value={customApiKeyInput}
            onChange={(e) => onApiKeyInputChange(e.target.value)}
            placeholder={
              isLocalCustomUrl(customDraft.baseUrl)
                ? "本地 / 局域网地址已允许免密直连（可留空）"
                : "sk-..."
            }
            className={INPUT_CLASS}
          />
        </div>
      </div>

      <div className="pt-3 border-t border-zinc-200/70">
        <InferenceControls
          model={customDraft.model}
          thinkingLevel={customDraft.thinkingLevel}
          temperature={customDraft.temperature}
          modelPlaceholder="qwen2.5:14b / deepseek-chat"
          onModelChange={(modelId) =>
            onUpdateDraft((prev) => ({ ...prev, model: modelId }))
          }
          onThinkingChange={(thinkingLevel: ThinkingLevel) =>
            onUpdateDraft((prev) => ({ ...prev, thinkingLevel }))
          }
          onTemperatureChange={(temperature) =>
            onUpdateDraft((prev) => ({ ...prev, temperature }))
          }
        />
      </div>
    </div>
  );
}
