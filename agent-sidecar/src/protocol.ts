import type { AuthEvent, KnownApi } from "@earendil-works/pi-ai";

export const CUSTOM_API_PROTOCOLS = [
  "openai-completions",
  "openai-responses",
  "anthropic-messages",
  "google-generative-ai",
] as const;

export type CustomApiProtocol = (typeof CUSTOM_API_PROTOCOLS)[number];

export type BuiltinApiProtocol = KnownApi;

export type ModelApiProtocol = BuiltinApiProtocol | CustomApiProtocol;

export function isCustomApiProtocol(value: unknown): value is CustomApiProtocol {
  return (
    typeof value === "string" &&
    (CUSTOM_API_PROTOCOLS as readonly string[]).includes(value)
  );
}

export const PROVIDER_MODES = ["oauth", "apikey", "custom", "builtin"] as const;

export type ProviderMode = (typeof PROVIDER_MODES)[number];

export function isProviderMode(value: unknown): value is ProviderMode {
  return (
    typeof value === "string" &&
    (PROVIDER_MODES as readonly string[]).includes(value)
  );
}

export type ThinkingLevelOption = "off" | "low" | "medium" | "high";

export interface SidecarProviderConfig {
  mode: ProviderMode;
  provider: string;
  api: ModelApiProtocol;
  baseUrl: string;
  apiKey: string;
  model: string;
  temperature: number;
  thinkingLevel: ThinkingLevelOption;
  workspacePath?: string | null;
  sessionId?: string;
  docKey?: string | null;
}

export interface SessionSummary {
  sessionId: string;
  docKey?: string | null;
  title: string;
  updatedAt: string;
  messageCount: number;
  preview: string;
}

export interface RestoredUiMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  thinking?: string;
  timestamp: string;
}

export interface CatalogModelSummary {
  id: string;
  name: string;
  api: ModelApiProtocol;
  reasoning: boolean;
  contextWindow: number;
  maxTokens: number;
}

export interface ProviderSummary {
  id: string;
  name: string;
  hasOAuth: boolean;
  oauthName?: string;
  oauthLabel?: string;
  isSubscription?: boolean;
  hasApiKey: boolean;
  oauthAuthenticated: boolean;
  hasStoredApiKey: boolean;
  /** Genuine environment-variable API key/token name (e.g. ANTHROPIC_API_KEY, OPENAI_API_KEY). */
  envApiKeySource?: string;
  /** Ambient SDK identity/profile/role (e.g. gcloud ADC, ECS task role, AWS_PROFILE, workload identity federation). */
  ambientAuthSource?: string;
  apiKeyAuthenticated: boolean;
  authenticated: boolean;
  authType?: "oauth" | "api_key";
  authSource?: string;
  /** Isolated probe errors so probing failures are never conflated with "unauthenticated". */
  oauthProbeError?: string;
  apiKeyProbeError?: string;
  /** Per-channel model lists (filtered strictly with that channel's credential). */
  oauthModels: CatalogModelSummary[];
  apiKeyModels: CatalogModelSummary[];
}

export type RpcCommand =
  | ({
      type: "configure";
      requestId?: string;
    } & SidecarProviderConfig)
  | {
      type: "list_providers";
      requestId?: string;
    }
  | {
      type: "login_start";
      loginId: string;
      providerId: string;
      authType: "oauth" | "api_key";
    }
  | {
      type: "login_prompt_response";
      promptId: string;
      value?: string;
      cancelled?: boolean;
    }
  | {
      type: "login_cancel";
      loginId: string;
    }
  | {
      type: "logout";
      requestId?: string;
      providerId: string;
      authType?: "oauth" | "api_key";
    }
  | {
      type: "set_api_key";
      requestId?: string;
      providerId: string;
      apiKey: string;
    }
  | {
      type: "prompt";
      message: string;
      systemPrompt: string;
    }
  | {
      type: "steer";
      message: string;
    }
  | {
      type: "follow_up";
      message: string;
    }
  | {
      type: "abort";
    }
  | {
      type: "compact";
      requestId?: string;
    }
  | {
      type: "reset";
      requestId?: string;
      sessionId?: string;
      docKey?: string | null;
    }
  | {
      type: "list_sessions";
      workspacePath?: string | null;
      docKey?: string | null;
    }
  | {
      type: "load_session";
      requestId?: string;
      workspacePath?: string | null;
      sessionId: string;
    }
  | {
      type: "delete_session";
      requestId?: string;
      workspacePath?: string | null;
      sessionId: string;
      docKey?: string | null;
    }
  | {
      type: "get_state";
    }
  | {
      type: "test_connection";
      requestId: string;
      mode?: ProviderMode;
      provider: string;
      api: ModelApiProtocol;
      baseUrl: string;
      apiKey: string;
      model: string;
    }
  | {
      type: "tool_call_result";
      callId: string;
      result: string;
      isError?: boolean;
    };

export type NormalizedAgentEvent =
  | { type: "agent_start" }
  | { type: "turn_start" }
  | { type: "text_delta"; delta: string }
  | { type: "thinking_delta"; delta: string }
  | { type: "toolcall_start"; id?: string; name?: string }
  | { type: "tool_execution_start"; toolCallId: string; toolName: string; args: unknown }
  | {
      type: "tool_execution_end";
      toolCallId: string;
      toolName: string;
      resultPreview: string;
      isError: boolean;
      durationMs?: number;
    }
  | { type: "turn_end" }
  | { type: "agent_end"; messageCount: number; errorMessage?: string }
  | { type: "error"; error: string };

export interface SerializedAuthPrompt {
  type: "text" | "secret" | "select" | "manual_code";
  message: string;
  placeholder?: string;
  options?: { id: string; label: string; description?: string }[];
}

export type RpcEvent =
  | { type: "ready"; version: string; tools: string[] }
  | {
      type: "command_result";
      requestId: string;
      command: RpcCommand["type"];
      ok: boolean;
      error?: string;
      data?: unknown;
    }
  | {
      type: "state";
      sessionId: string;
      isStreaming: boolean;
      messageCount: number;
      tools: string[];
      config: Omit<SidecarProviderConfig, "apiKey"> & { hasApiKey: boolean };
    }
  | {
      type: "providers_catalog";
      authFilePath: string;
      authStoreError?: string;
      providers: ProviderSummary[];
    }
  | {
      type: "auth_event";
      loginId: string;
      event: AuthEvent;
    }
  | {
      type: "auth_prompt";
      loginId: string;
      promptId: string;
      prompt: SerializedAuthPrompt;
    }
  | {
      type: "auth_prompt_cancelled";
      loginId: string;
      promptId: string;
    }
  | {
      type: "auth_complete";
      loginId: string;
      providerId: string;
      credentialType: "oauth" | "api_key";
    }
  | {
      type: "auth_error";
      loginId: string;
      providerId: string;
      error: string;
    }
  | { type: "agent_event"; event: NormalizedAgentEvent }
  | {
      type: "tool_call_request";
      callId: string;
      name: string;
      args: unknown;
    }
  | {
      type: "compacted";
      removedCount: number;
      summary: string;
      messageCount: number;
    }
  | {
      type: "test_connection_result";
      requestId: string;
      ok: boolean;
      message: string;
    }
  | {
      type: "sessions_list";
      sessions: SessionSummary[];
    }
  | {
      type: "session_loaded";
      sessionId: string;
      docKey?: string | null;
      messages: RestoredUiMessage[];
    }
  | { type: "error"; error: string };

export function emitEvent(ev: RpcEvent): void {
  process.stdout.write(`${JSON.stringify(ev)}\n`);
}
