import type { SessionSummary } from "../../types/agent";

export interface LogoutResult {
  removed: boolean;
  reason: "deleted" | "not_found" | "type_mismatch";
  committed: true;
  catalogRefreshed: boolean;
  catalogError?: string;
}

export interface SetApiKeyResult {
  providerId: string;
  cleared: boolean;
  committed: true;
  catalogRefreshed: boolean;
  catalogError?: string;
}

export interface ClearApiKeyResult {
  providerId: string;
  removed: boolean;
  preservedEnv: boolean;
  reason:
    | "key_cleared_env_preserved"
    | "deleted"
    | "not_found"
    | "type_mismatch";
  cleared: boolean;
  committed: true;
  catalogRefreshed: boolean;
  catalogError?: string;
}

export type RpcCommandOutcome =
  | "rejected"
  | "transport_error"
  | "unknown_disconnected"
  | "unknown_timeout"
  | "unknown_invalid_ack";

export class RpcCommandError extends Error {
  readonly outcome: RpcCommandOutcome;
  readonly command: string;
  readonly requestId: string;
  readonly instanceId: number | null;

  constructor(
    outcome: RpcCommandOutcome,
    command: string,
    requestId: string,
    instanceId: number | null,
    message: string
  ) {
    super(message);
    this.name = "RpcCommandError";
    this.outcome = outcome;
    this.command = command;
    this.requestId = requestId;
    this.instanceId = instanceId;
  }
}

export interface ActiveLoginIntent {
  loginId: string;
  generation: number;
  activationVersion: number;
  initialConfigSig: string;
  providerId: string;
  authType: "oauth" | "api_key";
  instanceId: number | null;
}

export type ReconcileCategory = "providers" | "state" | "sessions";

export interface PendingUnknownDeleteRecord {
  deletedSessionId: string;
  previousActiveSessionId: string | null;
  workspacePath: string | null;
  generation: number;
}

export interface ReconcileMetadata {
  pendingDelete?: PendingUnknownDeleteRecord;
}

export interface InFlightLoadSessionOp {
  requestId: string;
  sessionId: string;
  generation: number;
  instanceId: number | null;
}

export interface ConfigureAckExpectation {
  configRevision: number;
  mode: string;
  provider: string;
  model: string;
}

export interface ConfigureAckData {
  mode: string;
  provider: string;
  model: string;
  api: string;
  configRevision: number;
}

export interface PromptAckExpectation {
  configRevision: number;
  mode: string;
  model: string;
}

export interface PromptAckData {
  started: true;
  configRevision: number;
  sessionId?: string;
  model: string;
  mode: string;
}

export interface ListProvidersAckData {
  authFilePath: string;
  providerCount: number;
  catalogRefreshed?: boolean;
  authStoreError?: string;
}

export interface DeleteSessionAckData {
  sessionId?: string;
  deleted: true;
  deletedSessionId: string;
  nextActiveSessionId: string | null;
  sessions?: SessionSummary[];
  listRefreshError?: string;
}

export interface ResetAckData {
  sessionId: string;
  docKey: string | null;
}

export interface LoadSessionAckData {
  sessionId: string;
  docKey: string | null;
}

export interface CompactAckData {
  removedCount: number;
  messageCount: number;
}

export interface StateConfigSnapshot {
  mode: string;
  provider: string;
  api: string;
  baseUrl: string;
  model: string;
  temperature: number;
  thinkingLevel: string;
  workspacePath?: string | null;
  sessionId?: string;
  docKey?: string | null;
  hasApiKey?: boolean;
}

export interface GetStateAckData {
  sessionId: string;
  isStreaming: boolean;
  messageCount: number;
  tools: string[];
  config: StateConfigSnapshot;
  configRevision: number;
  maxSeenConfigRevision: number;
}

export interface ListSessionsAckData {
  sessions: SessionSummary[];
  unfiltered?: boolean;
}

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function validateSessionSummaryElement(
  item: unknown,
  label: string
): SessionSummary {
  if (
    !isPlainRecord(item) ||
    typeof item.sessionId !== "string" ||
    !item.sessionId.trim() ||
    (item.docKey !== undefined &&
      item.docKey !== null &&
      typeof item.docKey !== "string") ||
    typeof item.title !== "string" ||
    typeof item.updatedAt !== "string" ||
    typeof item.messageCount !== "number" ||
    !Number.isFinite(item.messageCount) ||
    item.messageCount < 0 ||
    typeof item.preview !== "string"
  ) {
    throw new Error(`${label} 包含非法 SessionSummary 元素`);
  }
  return {
    sessionId: item.sessionId,
    docKey: item.docKey ?? null,
    title: item.title,
    updatedAt: item.updatedAt,
    messageCount: item.messageCount,
    preview: item.preview,
  };
}

export function validateSessionSummaryList(
  raw: unknown,
  label: string
): SessionSummary[] {
  if (!Array.isArray(raw)) {
    throw new Error(`${label} 缺少合法的 sessions 数组`);
  }
  return raw.map((item) => validateSessionSummaryElement(item, label));
}

export function validateConfigureAck(
  data: unknown,
  expected: ConfigureAckExpectation
): ConfigureAckData {
  if (
    !isPlainRecord(data) ||
    typeof data.mode !== "string" ||
    !data.mode.trim() ||
    typeof data.provider !== "string" ||
    typeof data.model !== "string" ||
    !data.model.trim() ||
    typeof data.api !== "string" ||
    !data.api.trim() ||
    typeof data.configRevision !== "number" ||
    !Number.isInteger(data.configRevision) ||
    data.configRevision < 0
  ) {
    throw new Error("configure ACK 缺少合法的模型配置或 configRevision 确认数据");
  }
  if (data.configRevision !== expected.configRevision) {
    throw new Error(
      `configure ACK 代次不匹配（期望 rev=${expected.configRevision}，收到 rev=${data.configRevision}）`
    );
  }
  if (data.mode !== expected.mode) {
    throw new Error(
      `configure ACK 通道 mode 不匹配（期望 ${expected.mode}，收到 ${data.mode}）`
    );
  }
  if (data.provider !== expected.provider) {
    throw new Error(
      `configure ACK provider 不匹配（期望 ${expected.provider}，收到 ${data.provider}）`
    );
  }
  if (data.model !== expected.model) {
    throw new Error(
      `configure ACK model 不匹配（期望 ${expected.model}，收到 ${data.model}）`
    );
  }
  return {
    mode: data.mode,
    provider: data.provider,
    model: data.model,
    api: data.api,
    configRevision: data.configRevision,
  };
}

export function validatePromptAck(
  data: unknown,
  expected: PromptAckExpectation
): PromptAckData {
  if (
    !isPlainRecord(data) ||
    data.started !== true ||
    typeof data.configRevision !== "number" ||
    !Number.isInteger(data.configRevision) ||
    data.configRevision < 0 ||
    typeof data.model !== "string" ||
    !data.model.trim() ||
    typeof data.mode !== "string" ||
    !data.mode.trim() ||
    (data.sessionId !== undefined && typeof data.sessionId !== "string")
  ) {
    throw new Error(
      "prompt ACK 缺少合法的 started=true / configRevision / model / mode 启动确认字段"
    );
  }
  if (data.configRevision !== expected.configRevision) {
    throw new Error(
      `prompt ACK configRevision 不匹配（期望 rev=${expected.configRevision}，收到 rev=${data.configRevision}）`
    );
  }
  if (data.mode !== expected.mode) {
    throw new Error(
      `prompt ACK mode 不匹配（期望 ${expected.mode}，收到 ${data.mode}）`
    );
  }
  if (data.model !== expected.model) {
    throw new Error(
      `prompt ACK model 不匹配（期望 ${expected.model}，收到 ${data.model}）`
    );
  }
  return {
    started: true,
    configRevision: data.configRevision,
    model: data.model,
    mode: data.mode,
    ...(typeof data.sessionId === "string" ? { sessionId: data.sessionId } : {}),
  };
}

export function validateListProvidersAck(data: unknown): ListProvidersAckData {
  if (
    !isPlainRecord(data) ||
    typeof data.authFilePath !== "string" ||
    typeof data.providerCount !== "number" ||
    !Number.isFinite(data.providerCount)
  ) {
    throw new Error("list_providers ACK 缺少合法的服务商目录元数据");
  }
  return {
    authFilePath: data.authFilePath,
    providerCount: data.providerCount,
    ...(typeof data.catalogRefreshed === "boolean"
      ? { catalogRefreshed: data.catalogRefreshed }
      : {}),
    ...(typeof data.authStoreError === "string"
      ? { authStoreError: data.authStoreError }
      : {}),
  };
}

export function validateLogoutAck(data: unknown): LogoutResult {
  if (
    !isPlainRecord(data) ||
    typeof data.removed !== "boolean" ||
    (data.reason !== "deleted" &&
      data.reason !== "not_found" &&
      data.reason !== "type_mismatch") ||
    data.committed !== true ||
    typeof data.catalogRefreshed !== "boolean" ||
    (data.catalogError !== undefined && typeof data.catalogError !== "string")
  ) {
    throw new Error("logout ACK 缺少合法的提交与目录刷新确认字段");
  }
  return {
    removed: data.removed,
    reason: data.reason,
    committed: true,
    catalogRefreshed: data.catalogRefreshed,
    ...(data.catalogError !== undefined
      ? { catalogError: data.catalogError }
      : {}),
  };
}

export function validateSetApiKeyAck(
  data: unknown,
  expectedProviderId: string
): SetApiKeyResult {
  if (
    !isPlainRecord(data) ||
    typeof data.providerId !== "string" ||
    data.providerId !== expectedProviderId ||
    typeof data.cleared !== "boolean" ||
    data.committed !== true ||
    typeof data.catalogRefreshed !== "boolean" ||
    (data.catalogError !== undefined && typeof data.catalogError !== "string")
  ) {
    throw new Error("set_api_key ACK 缺少合法的提交与目录刷新确认字段");
  }
  return {
    providerId: data.providerId,
    cleared: data.cleared,
    committed: true,
    catalogRefreshed: data.catalogRefreshed,
    ...(data.catalogError !== undefined
      ? { catalogError: data.catalogError }
      : {}),
  };
}

export function validateClearApiKeyAck(
  data: unknown,
  expectedProviderId: string
): ClearApiKeyResult {
  if (
    !isPlainRecord(data) ||
    typeof data.providerId !== "string" ||
    data.providerId !== expectedProviderId ||
    typeof data.removed !== "boolean" ||
    typeof data.preservedEnv !== "boolean" ||
    (data.reason !== "key_cleared_env_preserved" &&
      data.reason !== "deleted" &&
      data.reason !== "not_found" &&
      data.reason !== "type_mismatch") ||
    typeof data.cleared !== "boolean" ||
    data.committed !== true ||
    typeof data.catalogRefreshed !== "boolean" ||
    (data.catalogError !== undefined && typeof data.catalogError !== "string")
  ) {
    throw new Error("clear_api_key ACK 缺少合法的原子清除确认字段");
  }
  return {
    providerId: data.providerId,
    removed: data.removed,
    preservedEnv: data.preservedEnv,
    reason: data.reason,
    cleared: data.cleared,
    committed: true,
    catalogRefreshed: data.catalogRefreshed,
    ...(data.catalogError !== undefined
      ? { catalogError: data.catalogError }
      : {}),
  };
}

export function validateDeleteSessionAck(
  data: unknown,
  expectedSessionId: string
): DeleteSessionAckData {
  if (
    !isPlainRecord(data) ||
    data.deleted !== true ||
    typeof data.deletedSessionId !== "string" ||
    data.deletedSessionId !== expectedSessionId ||
    (data.nextActiveSessionId !== null &&
      (typeof data.nextActiveSessionId !== "string" ||
        !data.nextActiveSessionId.trim())) ||
    (data.listRefreshError !== undefined &&
      (typeof data.listRefreshError !== "string" ||
        !data.listRefreshError.trim()))
  ) {
    throw new Error(
      "delete_session ACK 缺少合法的 deletedSessionId / nextActiveSessionId 字段"
    );
  }
  const hasListRefreshError = typeof data.listRefreshError === "string";
  let sessions: SessionSummary[] | undefined;
  if (data.sessions !== undefined) {
    sessions = validateSessionSummaryList(data.sessions, "delete_session ACK");
  } else if (!hasListRefreshError) {
    throw new Error("delete_session ACK 缺少合法的 sessions 数组");
  }
  return {
    deleted: true,
    deletedSessionId: data.deletedSessionId,
    nextActiveSessionId: data.nextActiveSessionId,
    ...(sessions !== undefined ? { sessions } : {}),
    ...(hasListRefreshError
      ? { listRefreshError: data.listRefreshError }
      : {}),
  };
}

export function validateResetAck(
  data: unknown,
  expectedDocKey?: string | null
): ResetAckData {
  if (
    !isPlainRecord(data) ||
    typeof data.sessionId !== "string" ||
    !data.sessionId.trim() ||
    (data.docKey !== null && typeof data.docKey !== "string")
  ) {
    throw new Error("reset ACK 缺少合法的 sessionId / docKey 字段");
  }
  if (expectedDocKey !== undefined) {
    const normalizedExpected = expectedDocKey ?? null;
    if (data.docKey !== normalizedExpected) {
      throw new Error(
        `reset ACK docKey 不匹配（期望 ${String(normalizedExpected)}，收到 ${String(data.docKey)}）`
      );
    }
  }
  return {
    sessionId: data.sessionId,
    docKey: data.docKey,
  };
}

export function validateLoadSessionAck(
  data: unknown,
  expectedSessionId: string
): LoadSessionAckData {
  if (
    !isPlainRecord(data) ||
    typeof data.sessionId !== "string" ||
    data.sessionId !== expectedSessionId ||
    (data.docKey !== null &&
      data.docKey !== undefined &&
      typeof data.docKey !== "string")
  ) {
    throw new Error("load_session ACK 缺少合法的 sessionId / docKey 字段");
  }
  return {
    sessionId: data.sessionId,
    docKey: data.docKey ?? null,
  };
}

export function validateCompactAck(data: unknown): CompactAckData {
  if (
    !isPlainRecord(data) ||
    typeof data.removedCount !== "number" ||
    !Number.isFinite(data.removedCount) ||
    typeof data.messageCount !== "number" ||
    !Number.isFinite(data.messageCount)
  ) {
    throw new Error("compact ACK 缺少合法的压缩结果字段");
  }
  return {
    removedCount: data.removedCount,
    messageCount: data.messageCount,
  };
}

export function validateGetStateAck(data: unknown): GetStateAckData {
  if (
    !isPlainRecord(data) ||
    typeof data.sessionId !== "string" ||
    typeof data.isStreaming !== "boolean" ||
    typeof data.messageCount !== "number" ||
    !Number.isFinite(data.messageCount) ||
    !Array.isArray(data.tools) ||
    !data.tools.every((t) => typeof t === "string") ||
    !isPlainRecord(data.config) ||
    typeof data.config.mode !== "string" ||
    typeof data.config.provider !== "string" ||
    typeof data.config.api !== "string" ||
    typeof data.config.model !== "string" ||
    typeof data.config.baseUrl !== "string" ||
    typeof data.config.temperature !== "number" ||
    !Number.isFinite(data.config.temperature) ||
    typeof data.config.thinkingLevel !== "string" ||
    typeof data.configRevision !== "number" ||
    !Number.isInteger(data.configRevision) ||
    data.configRevision < 0 ||
    typeof data.maxSeenConfigRevision !== "number" ||
    !Number.isInteger(data.maxSeenConfigRevision) ||
    data.maxSeenConfigRevision < 0 ||
    data.maxSeenConfigRevision < data.configRevision
  ) {
    throw new Error(
      "get_state ACK 缺少合法的状态快照或配置代次字段 (configRevision / maxSeenConfigRevision)"
    );
  }
  return {
    sessionId: data.sessionId,
    isStreaming: data.isStreaming,
    messageCount: data.messageCount,
    tools: data.tools as string[],
    config: data.config as unknown as StateConfigSnapshot,
    configRevision: data.configRevision,
    maxSeenConfigRevision: data.maxSeenConfigRevision,
  };
}

export function validateListSessionsAck(
  data: unknown,
  opts?: { requireUnfiltered?: boolean }
): ListSessionsAckData {
  if (!isPlainRecord(data)) {
    throw new Error("list_sessions ACK 缺少合法的对象载荷");
  }
  if (opts?.requireUnfiltered && data.unfiltered !== true) {
    throw new Error("list_sessions 权威核销 ACK 缺少 unfiltered=true 标志");
  }
  const sessions = validateSessionSummaryList(data.sessions, "list_sessions ACK");
  return {
    sessions,
    ...(typeof data.unfiltered === "boolean"
      ? { unfiltered: data.unfiltered }
      : {}),
  };
}
