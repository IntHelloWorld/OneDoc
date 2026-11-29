import type {
  ActiveProviderMode,
  BuiltinApiProtocol,
  CatalogModelSummary,
  CustomApiProtocol,
  ModelApiProtocol,
  NormalizedAgentEvent,
  OneDocToolDefinition,
  OneDocToolName,
  OpenAiFunctionToolSchema,
  PiToolRequestEvent,
  ProviderSummary,
  RestoredUiMessage,
  RpcCommand,
  RpcCommandType,
  RpcEvent,
  SerializedAuthPrompt,
  SessionSummary,
  SidecarProviderConfig,
  SidecarRpcEvent,
  ThinkingLevelOption,
} from "@onedoc/agent-protocol";

export type {
  BuiltinApiProtocol,
  CustomApiProtocol,
  ModelApiProtocol,
  NormalizedAgentEvent,
  OneDocToolDefinition,
  OneDocToolName,
  OpenAiFunctionToolSchema,
  PiToolRequestEvent,
  RestoredUiMessage,
  RpcCommand,
  RpcCommandType,
  RpcEvent,
  SerializedAuthPrompt,
  SessionSummary,
  SidecarProviderConfig,
  SidecarRpcEvent,
};

export type ProviderMode = ActiveProviderMode;

export type ThinkingLevel = ThinkingLevelOption;

export interface ProviderConfig {
  mode: ProviderMode;
  id: string;
  name: string;
  api: ModelApiProtocol;
  baseUrl: string;
  apiKey: string;
  model: string;
  temperature: number;
  thinkingLevel: ThinkingLevel;
}

export type CatalogModelInfo = CatalogModelSummary;

export type ProviderCatalogItem = ProviderSummary;

export type AuthPromptOption = NonNullable<SerializedAuthPrompt["options"]>[number];

export interface AuthPromptUi extends SerializedAuthPrompt {
  promptId: string;
}

export interface AuthUiState {
  loginId: string;
  providerId: string;
  providerName: string;
  authUrl?: string;
  instructions?: string;
  deviceCode?: {
    userCode: string;
    verificationUri: string;
  };
  progressMessages: string[];
  prompt?: AuthPromptUi;
  status: "idle" | "running" | "success" | "error";
  autoActivated?: boolean;
  error?: string;
}

export interface ToolExecutionLog {
  id: string;
  name: string;
  argsPreview: string;
  resultPreview?: string;
  status: "running" | "done" | "error";
}

export interface AgentMessage {
  id: string;
  role: "user" | "assistant" | "system";
  content: string;
  thinking?: string;
  isSteering?: boolean;
  tools?: ToolExecutionLog[];
  timestamp: string;
  isStreaming?: boolean;
  error?: string;
}

export interface AttachedContextFile {
  path: string;
  name: string;
  kind: string;
}

export interface PiSidecarStatus {
  running: boolean;
  instanceId?: number;
  entryPath?: string;
  lastError?: string;
}

export interface PiSidecarExitEvent {
  instanceId: number;
  reason: string;
  lastError?: string;
}
