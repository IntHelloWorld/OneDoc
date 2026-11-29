import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import { Agent, type StreamFn } from "@earendil-works/pi-agent-core";
import {
  createInitialSystemMessage,
  toToolDeclaration,
  type Api,
  type Model,
} from "@earendil-works/pi-ai";
import { PiAuthManager } from "./authManager.js";
import type { AtomicCredentialStore } from "./credentialStore.js";
import {
  emitEvent,
  isProviderMode,
  validateInboundRpcCommand,
  type ProviderMode,
  type RpcCommand,
  type RpcEvent,
  type SessionSummary,
  type SidecarProviderConfig,
  type ThinkingLevelOption,
} from "./protocol.js";
import {
  appendSessionMessages,
  buildSessionSummary,
  compactAgentTranscript,
  deleteSession,
  estimateTranscriptTokens,
  listSessions,
  loadSession,
  replaceSessionMessages,
  saveSessionMeta,
} from "./sessionStore.js";
import {
  createPiStreamFn,
  credentialStore,
  listProvidersCatalog,
  piModels,
  resolveActiveModel,
  testPiConnection,
  validateAndResolveActiveModel,
  type ChannelRegistries,
} from "./streamRouter.js";
import { createOneDocTools, HostToolBridge } from "./tools.js";

export interface SidecarRuntimeOptions {
  emit?: (ev: RpcEvent) => void;
  registries?: ChannelRegistries;
  credentials?: AtomicCredentialStore;
  validateModel?: typeof validateAndResolveActiveModel;
  testConnection?: typeof testPiConnection;
  streamFnFactory?: (getConfig: () => SidecarProviderConfig) => StreamFn;
  catalogLoader?: typeof listProvidersCatalog;
  listSessionsImpl?: typeof listSessions;
}

export interface SidecarRuntime {
  agent: Agent;
  getConfig: () => SidecarProviderConfig;
  getCommittedConfigRevision: () => number;
  getCurrentSessionId: () => string;
  dispatchRaw: (raw: unknown) => Promise<void>;
  dispatchLine: (line: string) => Promise<void>;
  emitInitialReadyAndCatalog: () => void;
}

export function createSidecarRuntime(
  options: SidecarRuntimeOptions = {}
): SidecarRuntime {
  const emit = options.emit ?? emitEvent;
  const registries = options.registries;
  const activeModels = registries?.piModels ?? piModels;
  const activeCredentials = options.credentials ?? credentialStore;
  const validateModel =
    options.validateModel ??
    ((cfg) => validateAndResolveActiveModel(cfg, registries));
  const runTestConnection =
    options.testConnection ?? ((cfg) => testPiConnection(cfg, registries));
  const catalogLoader =
    options.catalogLoader ?? (() => listProvidersCatalog(registries));
  const listSessionsFn = options.listSessionsImpl ?? listSessions;

  let config: SidecarProviderConfig = {
    mode: "builtin",
    provider: "anthropic",
    api: "anthropic-messages",
    baseUrl: "",
    apiKey: "",
    model: "claude-sonnet-4-5",
    temperature: 0.4,
    thinkingLevel: "off",
    workspacePath: null,
    sessionId: "default",
    docKey: null,
  };

  const bridge = new HostToolBridge(emit);
  const tools = createOneDocTools(bridge);
  const authManager = new PiAuthManager(
    activeModels,
    activeCredentials,
    catalogLoader,
    emit
  );
  const streamFn = options.streamFnFactory
    ? options.streamFnFactory(() => config)
    : createPiStreamFn(() => config);

  let currentSessionId = `session-${Date.now().toString(36)}`;
  let currentDocKey: string | null = null;
  let lastPersistedCount = 0;

  // Serialized queues to guarantee FIFO ordering and prevent slow async
  // validations or session transitions from overtaking newer user intents.
  let configureQueue: Promise<void> = Promise.resolve();
  let latestRequestedConfigRevision = 0;
  let committedConfigRevision = 0;
  let hasCommittedConfig = false;
  let committedRawConfigFingerprint: string | null = null;
  let committedResolvedConfigFingerprint: string | null = null;
  let committedRequestWorkspacePath: string | null | undefined = undefined;
  let workspaceBindingSeq = 0;

  let sessionQueue: Promise<void> = Promise.resolve();
  const suppressedPersistenceSessionIds = new Set<string>();

  function buildNormalizedConfigFingerprint(cfg: {
    mode: ProviderMode;
    provider: string;
    api: string;
    baseUrl: string;
    apiKey: string;
    model: string;
    temperature: number;
    thinkingLevel: ThinkingLevelOption;
  }): string {
    const isCustom = cfg.mode === "custom";
    return JSON.stringify({
      mode: cfg.mode,
      provider: cfg.provider.trim(),
      api: cfg.api.trim(),
      baseUrl: isCustom ? cfg.baseUrl.trim().replace(/\/+$/, "") : "",
      apiKey: isCustom ? cfg.apiKey : "",
      model: cfg.model.trim(),
      temperature: cfg.temperature,
      thinkingLevel: cfg.thinkingLevel,
    });
  }

  // Immutable per-run binding keyed strictly by each run's unique AbortSignal.
  // Production `transformContext` MUST use ONLY this run's immutable `{ model, signal }`
  // and MUST NEVER read mutable `agent.state.model`.
  interface ActiveRunBinding {
    readonly model: Model<Api>;
    readonly signal: AbortSignal;
  }
  const runBindingsBySignal = new WeakMap<AbortSignal, ActiveRunBinding>();

  function bindRunContext(
    signal: AbortSignal | undefined,
    model: Model<Api>
  ): ActiveRunBinding | undefined {
    if (!signal) return undefined;
    const existing = runBindingsBySignal.get(signal);
    if (existing) return existing;
    const binding: ActiveRunBinding = Object.freeze({
      model,
      signal,
    });
    runBindingsBySignal.set(signal, binding);
    return binding;
  }

  const agent = new Agent({
    initialState: {
      systemPrompt: "你是 OneDoc 专业文档写作助手。",
      model: resolveActiveModel(config, registries),
      thinkingLevel: config.thinkingLevel,
      tools,
    },
    sessionId: currentSessionId,
    streamFn,
    toolExecution: "sequential",
    steeringMode: "one-at-a-time",
    followUpMode: "one-at-a-time",
    prepareRequest: (request, signal) => {
      if (signal) {
        bindRunContext(signal, request.model);
      }
    },
    transformContext: async (messages, signal) => {
      const runBinding = signal ? runBindingsBySignal.get(signal) : undefined;
      if (!runBinding || runBinding.signal !== signal) {
        // Never fall back to mutable `agent.state.model`; if no run binding exists,
        // skip auto-compaction completely (zero outbound summary requests).
        return messages;
      }
      if (runBinding.signal.aborted) {
        throw runBinding.signal.reason instanceof Error
          ? runBinding.signal.reason
          : Object.assign(new Error("Agent run aborted"), { name: "AbortError" });
      }
      const estTokens = estimateTranscriptTokens(messages);
      if (messages.length > 24 || estTokens > 60000) {
        const { compactedMessages, removedCount, summary } =
          await compactAgentTranscript({
            messages,
            model: runBinding.model,
            streamFn,
            keepRecent: 8,
            signal: runBinding.signal,
          });
        if (runBinding.signal.aborted) {
          throw runBinding.signal.reason instanceof Error
            ? runBinding.signal.reason
            : Object.assign(new Error("Agent run aborted"), { name: "AbortError" });
        }
        if (removedCount > 0) {
          emit({
            type: "compacted",
            removedCount,
            summary,
            messageCount: compactedMessages.length,
          });
          return compactedMessages;
        }
      }
      return messages;
    },
  });

  function setLeadingSystemPrompt(systemPrompt: string): void {
    const leading = createInitialSystemMessage(
      systemPrompt,
      agent.state.tools.map(toToolDeclaration)
    );
    const rest = agent.state.messages.filter(
      (m, idx) => !(idx === 0 && m.role === "system")
    );
    agent.state.messages = leading ? [leading, ...rest] : rest;
  }

  function enqueueConfigure<T>(task: () => Promise<T>): Promise<T> {
    const prev = configureQueue;
    const run = prev.then(task);
    configureQueue = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }

  function enqueueSessionOp<T>(task: () => Promise<T>): Promise<T> {
    const prev = sessionQueue;
    const run = prev.then(task);
    sessionQueue = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }

  agent.subscribe((ev, signal) => {
    switch (ev.type) {
      case "agent_start":
        emit({ type: "agent_event", event: { type: "agent_start" } });
        break;
      case "turn_start":
        emit({ type: "agent_event", event: { type: "turn_start" } });
        break;
      case "message_update": {
        const inner = ev.assistantMessageEvent;
        if (inner.type === "text_delta" && inner.delta) {
          emit({
            type: "agent_event",
            event: { type: "text_delta", delta: inner.delta },
          });
        } else if (inner.type === "thinking_delta" && inner.delta) {
          emit({
            type: "agent_event",
            event: { type: "thinking_delta", delta: inner.delta },
          });
        } else if (inner.type === "toolcall_start") {
          const block = inner.partial.content[inner.contentIndex];
          emit({
            type: "agent_event",
            event: {
              type: "toolcall_start",
              id: block && block.type === "toolCall" ? block.id : undefined,
              name: block && block.type === "toolCall" ? block.name : undefined,
            },
          });
        } else if (inner.type === "error") {
          emit({
            type: "agent_event",
            event: {
              type: "error",
              error: inner.error.errorMessage || `模型错误 (${inner.reason})`,
            },
          });
        }
        break;
      }
      case "tool_execution_start":
        emit({
          type: "agent_event",
          event: {
            type: "tool_execution_start",
            toolCallId: ev.toolCallId,
            toolName: ev.toolName,
            args: ev.args,
          },
        });
        break;
      case "tool_execution_end": {
        const preview =
          ev.result?.content
            ?.map((c: { type?: string; text?: string }) => c.text ?? "")
            .join(" ")
            .slice(0, 180) ?? "";
        emit({
          type: "agent_event",
          event: {
            type: "tool_execution_end",
            toolCallId: ev.toolCallId,
            toolName: ev.toolName,
            resultPreview: preview,
            isError: ev.isError,
            durationMs: ev.durationMs,
          },
        });
        break;
      }
      case "turn_end":
        emit({ type: "agent_event", event: { type: "turn_end" } });
        break;
      case "agent_end": {
        const total = agent.state.messages.length;
        // Never write back / recreate session files when the active session is
        // being deleted while streaming.
        const persistenceSuppressed =
          suppressedPersistenceSessionIds.has(currentSessionId);
        if (!persistenceSuppressed) {
          if (total > lastPersistedCount) {
            const fresh = agent.state.messages.slice(lastPersistedCount);
            appendSessionMessages(config.workspacePath, currentSessionId, fresh);
            lastPersistedCount = total;
          }
          if (config.workspacePath) {
            const existing = loadSession(config.workspacePath, currentSessionId);
            const meta = buildSessionSummary({
              sessionId: currentSessionId,
              docKey: currentDocKey,
              agentMessages: agent.state.messages,
              updatedAt: new Date().toISOString(),
              existingTitle: existing?.meta?.title,
            });
            if (meta) {
              saveSessionMeta(config.workspacePath, meta);
            }
          }
        }
        emit({
          type: "agent_event",
          event: {
            type: "agent_end",
            messageCount: total,
            errorMessage: agent.state.errorMessage,
          },
        });
        runBindingsBySignal.delete(signal);
        break;
      }
    }
  });

  function buildStateSnapshot() {
    const { apiKey, ...restCfg } = config;
    const maxSeenConfigRevision = Math.max(
      committedConfigRevision,
      latestRequestedConfigRevision
    );
    return {
      sessionId: currentSessionId,
      isStreaming: agent.state.isStreaming,
      messageCount: agent.state.messages.length,
      tools: agent.state.tools.map((t) => t.name),
      config: { ...restCfg, hasApiKey: Boolean(apiKey?.trim()) },
      configRevision: committedConfigRevision,
      maxSeenConfigRevision,
    };
  }

  function emitState(): ReturnType<typeof buildStateSnapshot> {
    const snap = buildStateSnapshot();
    emit({
      type: "state",
      ...snap,
    });
    return snap;
  }

  async function handleCommand(
    cmd: RpcCommand,
    requestId?: string
  ): Promise<unknown> {
    switch (cmd.type) {
      case "configure": {
        const requestedRev = cmd.configRevision;
        const wsSeqAtStart = workspaceBindingSeq;
        const maxSeenAtArrival = Math.max(
          committedConfigRevision,
          latestRequestedConfigRevision
        );
        let claimedNewRevision = false;
        if (
          typeof requestedRev === "number" &&
          requestedRev > maxSeenAtArrival
        ) {
          latestRequestedConfigRevision = requestedRev;
          claimedNewRevision = true;
        }
        return enqueueConfigure(async () => {
          if (!isProviderMode(cmd.mode)) {
            throw new Error(`不支持的接入通道 mode: ${String(cmd.mode)}`);
          }

          // Provider/model configure MUST NEVER snapshot or write back session
          // identity (`currentSessionId` / `currentDocKey`) across async validation.
          const candidateConfig: SidecarProviderConfig = {
            ...config,
            mode: cmd.mode,
            provider: cmd.provider,
            api: cmd.api,
            baseUrl: cmd.mode === "custom" ? cmd.baseUrl : "",
            apiKey: cmd.mode === "custom" ? cmd.apiKey : "",
            model: cmd.model,
            temperature: cmd.temperature,
            thinkingLevel: cmd.thinkingLevel,
            workspacePath:
              cmd.workspacePath !== undefined
                ? cmd.workspacePath
                : config.workspacePath,
          };
          const candidateFingerprint =
            buildNormalizedConfigFingerprint(candidateConfig);

          if (typeof requestedRev === "number") {
            const latestSeen = Math.max(
              committedConfigRevision,
              latestRequestedConfigRevision
            );
            if (requestedRev < latestSeen) {
              throw new Error(
                `[CONFIG_REVISION_STALE] 配置请求已被更新的配置代次取代 (revision=${requestedRev}, latest=${latestSeen})`
              );
            }
            if (requestedRev <= committedConfigRevision) {
              const wsMatchesCommitted =
                cmd.workspacePath === undefined ||
                cmd.workspacePath === committedRequestWorkspacePath ||
                cmd.workspacePath === config.workspacePath;
              const isIdenticalReplay =
                hasCommittedConfig &&
                requestedRev === committedConfigRevision &&
                wsMatchesCommitted &&
                (candidateFingerprint === committedRawConfigFingerprint ||
                  candidateFingerprint === committedResolvedConfigFingerprint);
              if (isIdenticalReplay) {
                return {
                  mode: config.mode,
                  provider: config.provider,
                  model: config.model,
                  api: config.api,
                  configRevision: committedConfigRevision,
                };
              }
              throw new Error(
                `[CONFIG_REVISION_CONFLICT] 配置代次 ${requestedRev} 已被占用且配置内容与已提交配置不一致（当前已提交代次=${committedConfigRevision}），新配置必须使用严格递增的 configRevision`
              );
            }
            if (!claimedNewRevision) {
              throw new Error(
                `[CONFIG_REVISION_CONFLICT] 配置代次 ${requestedRev} 已被更早的配置请求占用，请使用严格递增的 configRevision`
              );
            }
          }

          // Validate (mode, provider, model, custom URL/protocol) BEFORE mutating active state
          const resolvedModel = await validateModel(candidateConfig);

          // Re-verify configRevision AFTER async validation so a slow configure(A)
          // can NEVER overwrite a newer configure(B) that arrived in the meantime!
          if (typeof requestedRev === "number") {
            const latestSeen = Math.max(
              committedConfigRevision,
              latestRequestedConfigRevision
            );
            if (
              requestedRev < latestSeen ||
              requestedRev <= committedConfigRevision
            ) {
              throw new Error(
                `[CONFIG_REVISION_STALE] 配置请求在校验期间已被更新的配置代次取代 (revision=${requestedRev}, latest=${latestSeen})`
              );
            }
          }

          // Adopt cmd.workspacePath ONLY if no session operation updated workspace
          // binding while this configure was queued or awaiting validation.
          const nextWorkspacePath =
            cmd.workspacePath !== undefined &&
            workspaceBindingSeq === wsSeqAtStart
              ? cmd.workspacePath
              : config.workspacePath;

          config = {
            ...config,
            mode: candidateConfig.mode,
            provider: candidateConfig.provider,
            api: resolvedModel.api as SidecarProviderConfig["api"],
            baseUrl:
              candidateConfig.mode === "custom"
                ? resolvedModel.baseUrl || candidateConfig.baseUrl
                : "",
            apiKey: candidateConfig.mode === "custom" ? candidateConfig.apiKey : "",
            model: resolvedModel.id,
            temperature: candidateConfig.temperature,
            thinkingLevel: candidateConfig.thinkingLevel,
            workspacePath: nextWorkspacePath,
            sessionId: currentSessionId,
            docKey: currentDocKey,
          };
          agent.state.model = resolvedModel;
          agent.state.thinkingLevel = config.thinkingLevel;
          if (typeof requestedRev === "number") {
            committedConfigRevision = requestedRev;
            latestRequestedConfigRevision = Math.max(
              latestRequestedConfigRevision,
              requestedRev
            );
          } else {
            const nextRev =
              Math.max(committedConfigRevision, latestRequestedConfigRevision) +
              1;
            committedConfigRevision = nextRev;
            latestRequestedConfigRevision = nextRev;
          }
          hasCommittedConfig = true;
          committedRawConfigFingerprint = candidateFingerprint;
          committedResolvedConfigFingerprint =
            buildNormalizedConfigFingerprint(config);
          committedRequestWorkspacePath = cmd.workspacePath;
          emitState();
          return {
            mode: config.mode,
            provider: config.provider,
            model: resolvedModel.id,
            api: resolvedModel.api,
            configRevision: committedConfigRevision,
          };
        });
      }

      case "list_providers": {
        return await authManager.emitCatalog();
      }

      case "login_start": {
        authManager.startLogin(cmd.loginId, cmd.providerId, cmd.authType);
        return undefined;
      }

      case "login_prompt_response": {
        authManager.respondPrompt(cmd.promptId, cmd.value, cmd.cancelled);
        return undefined;
      }

      case "login_cancel": {
        authManager.cancelLogin(cmd.loginId);
        return undefined;
      }

      case "logout": {
        return await authManager.logout(cmd.providerId, cmd.authType);
      }

      case "set_api_key": {
        return await authManager.setApiKey(cmd.providerId, cmd.apiKey);
      }

      case "clear_api_key": {
        return await authManager.clearApiKey(cmd.providerId);
      }

      case "prompt": {
        if (
          typeof cmd.expectedConfigRevision === "number" &&
          cmd.expectedConfigRevision !== committedConfigRevision
        ) {
          throw new Error(
            `[CONFIG_REVISION_MISMATCH] prompt 期望配置代次 ${cmd.expectedConfigRevision}，但后端已提交代次为 ${committedConfigRevision}，已拒绝启动 run`
          );
        }
        if (agent.state.isStreaming || Boolean(agent.signal)) {
          throw new Error(
            `[AGENT_BUSY] 当前仍有进行中的生成任务尚未结束，已拒绝启动新 prompt（如需向当前运行任务插话，请使用 steer 指令）`
          );
        }
        setLeadingSystemPrompt(cmd.systemPrompt);
        const runModel = agent.state.model;
        const promptPromise = agent.prompt(cmd.message);
        bindRunContext(agent.signal, runModel);
        void promptPromise.catch((err) => {
          emit({
            type: "agent_event",
            event: {
              type: "error",
              error: err instanceof Error ? err.message : String(err),
            },
          });
        });
        return {
          started: true,
          configRevision: committedConfigRevision,
          sessionId: currentSessionId,
          model: config.model,
          mode: config.mode,
        };
      }

      case "steer": {
        agent.steer({
          role: "user",
          content: [{ type: "text", text: cmd.message }],
          timestamp: Date.now(),
        });
        return undefined;
      }

      case "follow_up": {
        agent.followUp({
          role: "user",
          content: [{ type: "text", text: cmd.message }],
          timestamp: Date.now(),
        });
        return undefined;
      }

      case "abort": {
        agent.abort();
        return undefined;
      }

      case "compact": {
        return enqueueSessionOp(async () => {
          if (agent.state.isStreaming) {
            throw new Error("生成进行中，无法立即压缩上下文");
          }
          const targetSessionId = currentSessionId;
          const targetWorkspacePath = config.workspacePath;
          const targetDocKey = currentDocKey;
          const res = await compactAgentTranscript({
            messages: agent.state.messages,
            model: agent.state.model,
            streamFn,
            keepRecent: 6,
          });
          if (res.removedCount > 0) {
            if (
              targetWorkspacePath &&
              !suppressedPersistenceSessionIds.has(targetSessionId)
            ) {
              const existingTitle = loadSession(
                targetWorkspacePath,
                targetSessionId
              )?.meta?.title;
              replaceSessionMessages(
                targetWorkspacePath,
                targetSessionId,
                res.compactedMessages
              );
              const meta = buildSessionSummary({
                sessionId: targetSessionId,
                docKey: targetDocKey,
                agentMessages: res.compactedMessages,
                updatedAt: new Date().toISOString(),
                existingTitle,
              });
              if (meta) {
                saveSessionMeta(targetWorkspacePath, meta);
              }
            }
            agent.state.messages = res.compactedMessages;
            lastPersistedCount = agent.state.messages.length;
          }
          emit({
            type: "compacted",
            removedCount: res.removedCount,
            summary: res.summary,
            messageCount: res.compactedMessages.length,
          });
          return {
            removedCount: res.removedCount,
            messageCount: res.compactedMessages.length,
          };
        });
      }

      case "reset": {
        return enqueueSessionOp(async () => {
          if (agent.state.isStreaming) {
            agent.abort();
            await agent.waitForIdle();
          }
          agent.reset();
          currentSessionId =
            cmd.sessionId ||
            `session-${Date.now().toString(36)}-${Math.random()
              .toString(36)
              .slice(2, 6)}`;
          if (cmd.docKey !== undefined) {
            currentDocKey = cmd.docKey ?? null;
          }
          config = {
            ...config,
            sessionId: currentSessionId,
            docKey: currentDocKey,
          };
          agent.sessionId = currentSessionId;
          lastPersistedCount = agent.state.messages.length;
          emitState();
          return { sessionId: currentSessionId, docKey: currentDocKey };
        });
      }

      case "list_sessions": {
        await sessionQueue;
        const wsPath =
          cmd.workspacePath !== undefined
            ? cmd.workspacePath
            : config.workspacePath;
        const effectiveDocKey = cmd.unfiltered ? null : cmd.docKey;
        const sessions = listSessionsFn(wsPath, effectiveDocKey, undefined, {
          strict: Boolean(cmd.unfiltered),
        });
        if (!cmd.unfiltered) {
          emit({ type: "sessions_list", sessions });
        }
        return { sessions, unfiltered: Boolean(cmd.unfiltered) };
      }

      case "load_session": {
        return enqueueSessionOp(async () => {
          const wsPath =
            cmd.workspacePath !== undefined
              ? cmd.workspacePath
              : config.workspacePath;
          if (!wsPath) {
            throw new Error("未指定工作区路径，无法加载历史会话");
          }
          const initialLoaded = loadSession(wsPath, cmd.sessionId);
          if (!initialLoaded) {
            throw new Error(`未找到历史会话: ${cmd.sessionId}`);
          }
          if (agent.state.isStreaming) {
            agent.abort();
            await agent.waitForIdle();
          }
          const loaded = loadSession(wsPath, cmd.sessionId) ?? initialLoaded;
          agent.reset();
          const leadingSys =
            agent.state.messages[0]?.role === "system"
              ? [agent.state.messages[0]]
              : (() => {
                  const init = createInitialSystemMessage(
                    agent.state.systemPrompt || "你是 OneDoc 专业文档写作助手。",
                    agent.state.tools.map(toToolDeclaration)
                  );
                  return init ? [init] : [];
                })();
          const nonSystem = loaded.agentMessages.filter(
            (m) => m.role !== "system"
          );
          agent.state.messages = [...leadingSys, ...nonSystem];
          currentSessionId = cmd.sessionId;
          currentDocKey = loaded.meta?.docKey ?? null;
          workspaceBindingSeq += 1;
          config = {
            ...config,
            workspacePath: wsPath,
            sessionId: currentSessionId,
            docKey: currentDocKey,
          };
          agent.sessionId = currentSessionId;
          lastPersistedCount = agent.state.messages.length;
          emit({
            type: "session_loaded",
            ...(requestId ? { requestId } : {}),
            sessionId: currentSessionId,
            docKey: currentDocKey,
            messages: loaded.uiMessages,
          });
          emitState();
          return { sessionId: currentSessionId, docKey: currentDocKey };
        });
      }

      case "delete_session": {
        return enqueueSessionOp(async () => {
          const wsPath =
            cmd.workspacePath !== undefined
              ? cmd.workspacePath
              : config.workspacePath;
          if (!wsPath) {
            throw new Error("未指定工作区路径，无法删除历史会话");
          }
          const existing = loadSession(wsPath, cmd.sessionId);
          if (!existing) {
            throw new Error(`未找到可删除的历史会话: ${cmd.sessionId}`);
          }

          const isDeletingActive = currentSessionId === cmd.sessionId;
          let nextActiveSessionId: string | null = null;

          if (isDeletingActive) {
            // 1. Suppress agent_end persistence for this session BEFORE aborting
            //    so the aborted run cannot write back or recreate deleted files.
            suppressedPersistenceSessionIds.add(cmd.sessionId);
            try {
              if (agent.state.isStreaming) {
                agent.abort();
                await agent.waitForIdle();
              }
            } catch (err) {
              suppressedPersistenceSessionIds.delete(cmd.sessionId);
              throw err;
            }
          }

          try {
            // 2. Delete files AFTER the active run has fully stopped.
            const deleted = deleteSession(wsPath, cmd.sessionId);
            if (!deleted) {
              throw new Error(`未找到可删除的历史会话: ${cmd.sessionId}`);
            }

            if (isDeletingActive) {
              agent.reset();
              currentSessionId = `session-${Date.now().toString(36)}-${Math.random()
                .toString(36)
                .slice(2, 6)}`;
              nextActiveSessionId = currentSessionId;
              workspaceBindingSeq += 1;
              config = {
                ...config,
                workspacePath: wsPath,
                sessionId: currentSessionId,
              };
              agent.sessionId = currentSessionId;
              lastPersistedCount = agent.state.messages.length;
              emitState();
            }

            let sessions: SessionSummary[] | undefined;
            let listRefreshError: string | undefined;
            try {
              sessions = listSessionsFn(wsPath, cmd.docKey);
              emit({ type: "sessions_list", sessions });
            } catch (listErr) {
              listRefreshError =
                listErr instanceof Error ? listErr.message : String(listErr);
              process.stderr.write(
                `[pi-sidecar] delete_session committed (${cmd.sessionId}), but listSessions failed: ${listRefreshError}\n`
              );
            }
            return {
              sessionId: cmd.sessionId,
              deleted: true,
              deletedSessionId: cmd.sessionId,
              nextActiveSessionId,
              ...(sessions !== undefined ? { sessions } : {}),
              ...(listRefreshError !== undefined ? { listRefreshError } : {}),
            };
          } finally {
            if (isDeletingActive) {
              suppressedPersistenceSessionIds.delete(cmd.sessionId);
            }
          }
        });
      }

      case "get_state": {
        await Promise.all([configureQueue, sessionQueue]);
        return emitState();
      }

      case "test_connection": {
        try {
          const mode = cmd.mode !== undefined ? cmd.mode : config.mode;
          const res = await runTestConnection({
            mode,
            provider: cmd.provider,
            api: cmd.api,
            baseUrl: cmd.baseUrl,
            apiKey: cmd.apiKey,
            model: cmd.model,
          });
          emit({
            type: "test_connection_result",
            requestId: cmd.requestId,
            ok: res.ok,
            message: res.message,
          });
        } catch (err) {
          emit({
            type: "test_connection_result",
            requestId: cmd.requestId,
            ok: false,
            message: err instanceof Error ? err.message : String(err),
          });
        }
        return undefined;
      }

      case "tool_call_result": {
        bridge.resolveHostResult(cmd.callId, cmd.result, cmd.isError);
        return undefined;
      }

      default: {
        const unknownType = (cmd as { type?: unknown })?.type;
        throw new Error(`未实现的 RPC 指令: ${String(unknownType)}`);
      }
    }
  }

  async function dispatchRaw(rawParsed: unknown): Promise<void> {
    const validated = validateInboundRpcCommand(rawParsed);
    if (!validated.ok) {
      if (
        validated.commandName === "test_connection" &&
        validated.testRequestId
      ) {
        emit({
          type: "test_connection_result",
          requestId: validated.testRequestId,
          ok: false,
          message: validated.error,
        });
      } else if (validated.requestId) {
        emit({
          type: "command_result",
          requestId: validated.requestId,
          command: validated.commandName ?? "unknown",
          ok: false,
          error: validated.error,
        });
      } else {
        emit({
          type: "error",
          error: validated.error,
        });
      }
      return;
    }

    const { command, requestId } = validated;
    try {
      const data = await handleCommand(command, requestId);
      if (requestId) {
        emit({
          type: "command_result",
          requestId,
          command: command.type,
          ok: true,
          ...(data !== undefined ? { data } : {}),
        });
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (command.type === "test_connection") {
        emit({
          type: "test_connection_result",
          requestId: command.requestId,
          ok: false,
          message,
        });
      } else if (requestId) {
        emit({
          type: "command_result",
          requestId,
          command: command.type,
          ok: false,
          error: message,
        });
      } else {
        emit({
          type: "error",
          error: message,
        });
      }
    }
  }

  async function dispatchLine(line: string): Promise<void> {
    const trimmed = line.trim();
    if (!trimmed) return;
    let rawParsed: unknown;
    try {
      rawParsed = JSON.parse(trimmed);
    } catch (err) {
      emit({
        type: "error",
        error: `无效 RPC 指令 JSON: ${
          err instanceof Error ? err.message : String(err)
        }`,
      });
      return;
    }
    await dispatchRaw(rawParsed);
  }

  function emitInitialReadyAndCatalog(): void {
    emit({
      type: "ready",
      version: "1.6.0",
      tools: tools.map((t) => t.name),
    });
    void authManager.emitCatalog().catch((err) => {
      process.stderr.write(
        `[pi-sidecar] initial catalog failed: ${String(err)}\n`
      );
    });
  }

  return {
    agent,
    getConfig: () => ({ ...config }),
    getCommittedConfigRevision: () => committedConfigRevision,
    getCurrentSessionId: () => currentSessionId,
    dispatchRaw,
    dispatchLine,
    emitInitialReadyAndCatalog,
  };
}

function isExecutedAsMain(): boolean {
  const entryArg = process.argv[1];
  if (!entryArg) return false;
  try {
    const selfPath = fs.realpathSync(fileURLToPath(import.meta.url));
    const argPath = fs.realpathSync(path.resolve(entryArg));
    return process.platform === "win32"
      ? selfPath.toLowerCase() === argPath.toLowerCase()
      : selfPath === argPath;
  } catch {
    const selfPath = path.resolve(fileURLToPath(import.meta.url));
    const argPath = path.resolve(entryArg);
    return process.platform === "win32"
      ? selfPath.toLowerCase() === argPath.toLowerCase()
      : selfPath === argPath;
  }
}

if (isExecutedAsMain()) {
  const runtime = createSidecarRuntime();
  const rl = readline.createInterface({
    input: process.stdin,
    crlfDelay: Infinity,
  });

  rl.on("line", (line) => {
    void runtime.dispatchLine(line);
  });

  rl.on("close", () => {
    process.exit(0);
  });

  runtime.emitInitialReadyAndCatalog();
}
