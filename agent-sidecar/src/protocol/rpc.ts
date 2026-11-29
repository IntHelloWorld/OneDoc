import type { AuthEvent, KnownApi } from "@earendil-works/pi-ai";

export const CUSTOM_API_PROTOCOLS = [
  "openai-completions",
  "openai-responses",
  "anthropic-messages",
  "google-generative-ai",
] as const;

export type CustomApiProtocol = (typeof CUSTOM_API_PROTOCOLS)[number];

export const BUILTIN_API_PROTOCOLS = [
  ...CUSTOM_API_PROTOCOLS,
  "openai-codex-responses",
  "azure-openai-responses",
  "bedrock-converse-stream",
  "google-vertex",
  "mistral-conversations",
  "pi-messages",
] as const satisfies readonly KnownApi[];

export type BuiltinApiProtocol = (typeof BUILTIN_API_PROTOCOLS)[number];

// Compile-time bidirectional assertion: BuiltinApiProtocol === KnownApi (incl. openai-codex-responses)
export type AssertKnownApiExhaustive = Exclude<KnownApi, BuiltinApiProtocol> extends never
  ? Exclude<BuiltinApiProtocol, KnownApi> extends never
    ? true
    : never
  : never;

export type ModelApiProtocol = BuiltinApiProtocol | CustomApiProtocol;

export function isCustomApiProtocol(value: unknown): value is CustomApiProtocol {
  return (
    typeof value === "string" &&
    (CUSTOM_API_PROTOCOLS as readonly string[]).includes(value)
  );
}

export function isModelApiProtocol(value: unknown): value is ModelApiProtocol {
  return (
    typeof value === "string" &&
    (BUILTIN_API_PROTOCOLS as readonly string[]).includes(value)
  );
}

export const ACTIVE_PROVIDER_MODES = ["oauth", "apikey", "custom"] as const;

export type ActiveProviderMode = (typeof ACTIVE_PROVIDER_MODES)[number];

export const PROVIDER_MODES = ["oauth", "apikey", "custom", "builtin"] as const;

export type ProviderMode = (typeof PROVIDER_MODES)[number];

export function isProviderMode(value: unknown): value is ProviderMode {
  return (
    typeof value === "string" &&
    (PROVIDER_MODES as readonly string[]).includes(value)
  );
}

export type ThinkingLevelOption = "off" | "low" | "medium" | "high";

export function isThinkingLevelOption(
  value: unknown
): value is ThinkingLevelOption {
  return (
    value === "off" ||
    value === "low" ||
    value === "medium" ||
    value === "high"
  );
}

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
  hasApiKey: boolean;
  oauthAuthenticated: boolean;
  /** True ONLY when auth.json stores an actual non-empty API key string (`type: "api_key"` with non-empty `key`). */
  hasStoredApiKey: boolean;
  /** True when auth.json stores a provider env/identity config object (`type: "api_key"` with non-empty `env`, e.g. Vertex project/location). */
  hasStoredConfig: boolean;
  /** Genuine environment-variable API key/token name (e.g. ANTHROPIC_API_KEY, OPENAI_API_KEY). */
  envApiKeySource?: string;
  /** Ambient SDK identity/profile/role or stored identity config (e.g. gcloud ADC, ECS task role, AWS_PROFILE). */
  ambientAuthSource?: string;
  apiKeyAuthenticated: boolean;
  /** Isolated probe errors so probing failures are never conflated with "unauthenticated". */
  oauthProbeError?: string;
  apiKeyProbeError?: string;
  /** Per-channel model lists (filtered strictly with that channel's credential). */
  oauthModels: CatalogModelSummary[];
  apiKeyModels: CatalogModelSummary[];
}

export const KNOWN_RPC_COMMAND_TYPES = [
  "configure",
  "list_providers",
  "login_start",
  "login_prompt_response",
  "login_cancel",
  "logout",
  "set_api_key",
  "clear_api_key",
  "prompt",
  "steer",
  "follow_up",
  "abort",
  "compact",
  "reset",
  "list_sessions",
  "load_session",
  "delete_session",
  "get_state",
  "test_connection",
  "tool_call_result",
] as const;

export type RpcCommandType = (typeof KNOWN_RPC_COMMAND_TYPES)[number];

const KNOWN_RPC_COMMAND_SET = new Set<string>(KNOWN_RPC_COMMAND_TYPES);

export function isKnownRpcCommandType(value: unknown): value is RpcCommandType {
  return typeof value === "string" && KNOWN_RPC_COMMAND_SET.has(value);
}

export type RpcCommand =
  | ({
      type: "configure";
      requestId?: string;
      configRevision?: number;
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
      type: "clear_api_key";
      requestId?: string;
      providerId: string;
    }
  | {
      type: "prompt";
      requestId?: string;
      message: string;
      systemPrompt: string;
      expectedConfigRevision?: number;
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
      requestId?: string;
      workspacePath?: string | null;
      docKey?: string | null;
      unfiltered?: boolean;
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
      requestId?: string;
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

export type ValidatedRpcCommandResult =
  | { ok: true; command: RpcCommand; requestId?: string }
  | {
      ok: false;
      error: string;
      requestId?: string;
      testRequestId?: string;
      commandName?: string;
    };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isOptionalNullableString(value: unknown): value is string | null | undefined {
  return value === undefined || value === null || typeof value === "string";
}

function isAuthType(value: unknown): value is "oauth" | "api_key" {
  return value === "oauth" || value === "api_key";
}

/**
 * Strictly validates an inbound JSON-decoded RPC payload BEFORE dispatch.
 * Guarantees non-object JSON, unknown command names, malformed requestIds, and
 * invalid field shapes are rejected cleanly and NEVER fall through to `ok: true`.
 */
export function validateInboundRpcCommand(raw: unknown): ValidatedRpcCommandResult {
  if (!isPlainObject(raw)) {
    return {
      ok: false,
      error: "无效 RPC 指令：载荷必须是 JSON 对象",
    };
  }

  const rawType = raw.type;
  const commandName =
    typeof rawType === "string" && rawType.trim().length > 0
      ? rawType
      : "unknown";

  let requestId: string | undefined;
  if (Object.prototype.hasOwnProperty.call(raw, "requestId") && raw.requestId !== undefined) {
    if (!isNonEmptyString(raw.requestId)) {
      const fallbackTestId =
        rawType === "test_connection" && isNonEmptyString(raw.testId)
          ? raw.testId
          : undefined;
      return {
        ok: false,
        commandName,
        ...(fallbackTestId ? { testRequestId: fallbackTestId } : {}),
        error: `无效 RPC 指令 (${commandName})：requestId 必须是非空字符串`,
      };
    }
    requestId = raw.requestId;
  }

  if (!isKnownRpcCommandType(rawType)) {
    return {
      ok: false,
      requestId,
      commandName,
      error: `未知或无效的 RPC 指令类型: ${String(rawType)}`,
    };
  }

  const ackRequestId = rawType === "test_connection" ? undefined : requestId;
  const testRequestId =
    rawType === "test_connection"
      ? requestId ?? (isNonEmptyString(raw.testId) ? raw.testId : undefined)
      : undefined;
  const fail = (reason: string): ValidatedRpcCommandResult => ({
    ok: false,
    requestId: ackRequestId,
    ...(testRequestId ? { testRequestId } : {}),
    commandName: rawType,
    error: `无效 ${rawType} 指令：${reason}`,
  });

  switch (rawType) {
    case "configure": {
      if (!isProviderMode(raw.mode)) {
        return fail(`不支持的接入通道 mode: ${String(raw.mode)}`);
      }
      if (typeof raw.provider !== "string") return fail("provider 必须是字符串");
      if (typeof raw.api !== "string") return fail("api 必须是字符串");
      if (typeof raw.baseUrl !== "string") return fail("baseUrl 必须是字符串");
      if (typeof raw.apiKey !== "string") return fail("apiKey 必须是字符串");
      if (typeof raw.model !== "string") return fail("model 必须是字符串");
      if (typeof raw.temperature !== "number" || !Number.isFinite(raw.temperature)) {
        return fail("temperature 必须是有限数字");
      }
      if (!isThinkingLevelOption(raw.thinkingLevel)) {
        return fail(`无效 thinkingLevel: ${String(raw.thinkingLevel)}`);
      }
      if (!isOptionalNullableString(raw.workspacePath)) {
        return fail("workspacePath 必须是字符串或 null");
      }
      if (raw.sessionId !== undefined && typeof raw.sessionId !== "string") {
        return fail("sessionId 必须是字符串");
      }
      if (!isOptionalNullableString(raw.docKey)) {
        return fail("docKey 必须是字符串或 null");
      }
      if (
        raw.configRevision !== undefined &&
        (typeof raw.configRevision !== "number" ||
          !Number.isInteger(raw.configRevision) ||
          raw.configRevision < 0)
      ) {
        return fail("configRevision 必须是非负整数");
      }
      return {
        ok: true,
        requestId: ackRequestId,
        command: raw as unknown as RpcCommand,
      };
    }

    case "list_providers":
    case "abort":
    case "compact":
    case "get_state":
      return {
        ok: true,
        requestId: ackRequestId,
        command: raw as unknown as RpcCommand,
      };

    case "login_start":
      if (!isNonEmptyString(raw.loginId)) return fail("loginId 必须是非空字符串");
      if (!isNonEmptyString(raw.providerId)) return fail("providerId 必须是非空字符串");
      if (!isAuthType(raw.authType)) return fail("authType 必须是 oauth 或 api_key");
      return { ok: true, requestId: ackRequestId, command: raw as unknown as RpcCommand };

    case "login_prompt_response":
      if (!isNonEmptyString(raw.promptId)) return fail("promptId 必须是非空字符串");
      if (raw.value !== undefined && typeof raw.value !== "string") {
        return fail("value 必须是字符串");
      }
      if (raw.cancelled !== undefined && typeof raw.cancelled !== "boolean") {
        return fail("cancelled 必须是布尔值");
      }
      return { ok: true, requestId: ackRequestId, command: raw as unknown as RpcCommand };

    case "login_cancel":
      if (!isNonEmptyString(raw.loginId)) return fail("loginId 必须是非空字符串");
      return { ok: true, requestId: ackRequestId, command: raw as unknown as RpcCommand };

    case "logout":
      if (!isNonEmptyString(raw.providerId)) return fail("providerId 必须是非空字符串");
      if (raw.authType !== undefined && !isAuthType(raw.authType)) {
        return fail("authType 必须是 oauth 或 api_key");
      }
      return { ok: true, requestId: ackRequestId, command: raw as unknown as RpcCommand };

    case "set_api_key":
      if (!isNonEmptyString(raw.providerId)) return fail("providerId 必须是非空字符串");
      if (typeof raw.apiKey !== "string") return fail("apiKey 必须是字符串");
      return { ok: true, requestId: ackRequestId, command: raw as unknown as RpcCommand };

    case "clear_api_key":
      if (!isNonEmptyString(raw.providerId)) return fail("providerId 必须是非空字符串");
      return { ok: true, requestId: ackRequestId, command: raw as unknown as RpcCommand };

    case "prompt":
      if (typeof raw.message !== "string") return fail("message 必须是字符串");
      if (typeof raw.systemPrompt !== "string") return fail("systemPrompt 必须是字符串");
      if (
        raw.expectedConfigRevision !== undefined &&
        (typeof raw.expectedConfigRevision !== "number" ||
          !Number.isInteger(raw.expectedConfigRevision) ||
          raw.expectedConfigRevision < 0)
      ) {
        return fail("expectedConfigRevision 必须是非负整数");
      }
      return { ok: true, requestId: ackRequestId, command: raw as unknown as RpcCommand };

    case "steer":
    case "follow_up":
      if (typeof raw.message !== "string") return fail("message 必须是字符串");
      return { ok: true, requestId: ackRequestId, command: raw as unknown as RpcCommand };

    case "reset":
      if (raw.sessionId !== undefined && typeof raw.sessionId !== "string") {
        return fail("sessionId 必须是字符串");
      }
      if (!isOptionalNullableString(raw.docKey)) {
        return fail("docKey 必须是字符串或 null");
      }
      return { ok: true, requestId: ackRequestId, command: raw as unknown as RpcCommand };

    case "list_sessions":
      if (!isOptionalNullableString(raw.workspacePath)) {
        return fail("workspacePath 必须是字符串或 null");
      }
      if (!isOptionalNullableString(raw.docKey)) {
        return fail("docKey 必须是字符串或 null");
      }
      if (raw.unfiltered !== undefined && typeof raw.unfiltered !== "boolean") {
        return fail("unfiltered 必须是布尔值");
      }
      return { ok: true, requestId: ackRequestId, command: raw as unknown as RpcCommand };

    case "load_session":
      if (!isNonEmptyString(raw.sessionId)) return fail("sessionId 必须是非空字符串");
      if (!isOptionalNullableString(raw.workspacePath)) {
        return fail("workspacePath 必须是字符串或 null");
      }
      return { ok: true, requestId: ackRequestId, command: raw as unknown as RpcCommand };

    case "delete_session":
      if (!isNonEmptyString(raw.sessionId)) return fail("sessionId 必须是非空字符串");
      if (!isOptionalNullableString(raw.workspacePath)) {
        return fail("workspacePath 必须是字符串或 null");
      }
      if (!isOptionalNullableString(raw.docKey)) {
        return fail("docKey 必须是字符串或 null");
      }
      return { ok: true, requestId: ackRequestId, command: raw as unknown as RpcCommand };

    case "test_connection":
      if (!isNonEmptyString(raw.requestId)) return fail("requestId 必须是非空字符串");
      if (raw.mode !== undefined && !isProviderMode(raw.mode)) {
        return fail(`不支持的接入通道 mode: ${String(raw.mode)}`);
      }
      if (typeof raw.provider !== "string") return fail("provider 必须是字符串");
      if (typeof raw.api !== "string") return fail("api 必须是字符串");
      if (typeof raw.baseUrl !== "string") return fail("baseUrl 必须是字符串");
      if (typeof raw.apiKey !== "string") return fail("apiKey 必须是字符串");
      if (typeof raw.model !== "string") return fail("model 必须是字符串");
      return { ok: true, requestId: undefined, command: raw as unknown as RpcCommand };

    case "tool_call_result":
      if (!isNonEmptyString(raw.callId)) return fail("callId 必须是非空字符串");
      if (typeof raw.result !== "string") return fail("result 必须是字符串");
      if (raw.isError !== undefined && typeof raw.isError !== "boolean") {
        return fail("isError 必须是布尔值");
      }
      return { ok: true, requestId: ackRequestId, command: raw as unknown as RpcCommand };
  }
}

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
      command: string;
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
      configRevision: number;
      maxSeenConfigRevision: number;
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
      requestId?: string;
      sessionId: string;
      docKey?: string | null;
      messages: RestoredUiMessage[];
    }
  | { type: "error"; error: string };

export type SidecarRpcEvent = RpcEvent & {
  instanceId?: number;
  sidecarInstanceId?: number;
};

export interface PiToolRequestEvent {
  callId: string;
  name: string;
  args: unknown;
  instanceId?: number;
  sidecarInstanceId?: number;
}
