export type CustomApiProtocol =
  | "openai-completions"
  | "openai-responses"
  | "anthropic-messages"
  | "google-generative-ai";

export type BuiltinApiProtocol =
  | CustomApiProtocol
  | "openai-codex-responses"
  | "azure-openai-responses"
  | "bedrock-converse-stream"
  | "google-vertex"
  | "mistral-conversations"
  | "pi-messages";

export type ModelApiProtocol = BuiltinApiProtocol;

export type ProviderMode = "oauth" | "apikey" | "custom";

export type ThinkingLevel = "off" | "low" | "medium" | "high";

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

export interface CatalogModelInfo {
  id: string;
  name: string;
  api: ModelApiProtocol;
  reasoning: boolean;
  contextWindow: number;
  maxTokens: number;
}

export interface ProviderCatalogItem {
  id: string;
  name: string;
  hasOAuth: boolean;
  oauthName?: string;
  hasApiKey: boolean;
  oauthAuthenticated: boolean;
  /** True ONLY when auth.json stores an actual non-empty API key string. */
  hasStoredApiKey: boolean;
  /** True when auth.json stores a provider env/identity config (e.g. Vertex project/location). */
  hasStoredConfig: boolean;
  /** Genuine environment-variable API key / token name (e.g. ANTHROPIC_API_KEY). */
  envApiKeySource?: string;
  /** Ambient SDK identity / role / profile or stored identity config (e.g. gcloud ADC, ECS task role, AWS_PROFILE). */
  ambientAuthSource?: string;
  apiKeyAuthenticated: boolean;
  /** Per-channel isolated probe errors (distinct from unauthenticated). */
  oauthProbeError?: string;
  apiKeyProbeError?: string;
  /** Per-channel available model lists. */
  oauthModels: CatalogModelInfo[];
  apiKeyModels: CatalogModelInfo[];
}

export interface AuthPromptOption {
  id: string;
  label: string;
  description?: string;
}

export interface AuthPromptUi {
  promptId: string;
  type: "text" | "secret" | "select" | "manual_code";
  message: string;
  placeholder?: string;
  options?: AuthPromptOption[];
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
  entryPath?: string | null;
  lastError?: string | null;
}

export interface PiSidecarExitEvent {
  instanceId: number;
  reason: string;
  lastError?: string | null;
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
