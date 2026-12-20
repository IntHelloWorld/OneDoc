import { isDeepStrictEqual } from "node:util";
import { Agent, type StreamFn } from "@earendil-works/pi-agent-core";
import {
  createInitialSystemMessage,
  toToolDeclaration,
  type Api,
  type Model,
} from "@earendil-works/pi-ai";
import { PiAuthManager } from "./authManager.js";
import {
  credentialStore,
  piModels,
  type ChannelRegistries,
} from "./channelRegistries.js";
import type { AtomicCredentialStore } from "./credentials/index.js";
import {
  validateInboundRpcCommand,
  type RpcCommand,
  type SidecarProviderConfig,
} from "./protocol/index.js";
import { listProvidersCatalog } from "./providerCatalog.js";
import { createRuntimeConfigController } from "./runtimeConfig.js";
import { createRuntimeSessionHandlers } from "./runtimeSessionHandlers.js";
import {
  compactAgentTranscript,
  estimateTranscriptTokens,
} from "./sessionCompaction.js";
import { listSessions } from "./sessionStore.js";
import {
  createPiStreamFn,
  resolveActiveModel,
  testPiConnection,
  validateAndResolveActiveModel,
} from "./streamRouter.js";
import { createOneDocTools, HostToolBridge } from "./tools.js";
import { emitEvent, type RpcEventEmitter } from "./transport.js";

export interface SidecarRuntimeOptions {
  emit?: RpcEventEmitter;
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

  const configController = createRuntimeConfigController(emit);
  const bridge = new HostToolBridge(emit);
  const tools = createOneDocTools(bridge);
  const authManager = new PiAuthManager(
    activeModels,
    activeCredentials,
    catalogLoader,
    emit
  );
  const streamFn = options.streamFnFactory
    ? options.streamFnFactory(() => configController.getConfig())
    : createPiStreamFn(() => configController.getConfig());

  const initialSessionId = `session-${Date.now().toString(36)}`;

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

  const initialConfig = configController.getConfig();
  const agent = new Agent({
    initialState: {
      systemPrompt: "你是 OneDoc 专业文档写作助手。",
      model: resolveActiveModel(initialConfig, registries),
      thinkingLevel: initialConfig.thinkingLevel,
      tools,
    },
    sessionId: initialSessionId,
    streamFn,
    toolExecution: "sequential",
    steeringMode: "one-at-a-time",
    followUpMode: "one-at-a-time",
    beforeToolCall: async ({ toolCall, args }) => {
      // Pi's schema validator can coerce raw model values, even null to a string.
      if (toolCall.name === "od_edit" && !isDeepStrictEqual(toolCall.arguments, args)) {
        return {
          block: true,
          reason: "od_edit 参数类型不匹配，请按协议传入 edits 数组和字符串 newText（删除请显式传空字符串）",
        };
      }
      return undefined;
    },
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
          : Object.assign(new Error("Agent run aborted"), {
              name: "AbortError",
            });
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
            : Object.assign(new Error("Agent run aborted"), {
                name: "AbortError",
              });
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

  const sessionHandlers = createRuntimeSessionHandlers({
    initialSessionId,
    agent,
    streamFn,
    configController,
    listSessionsFn,
    emit,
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
        sessionHandlers.persistOnAgentEnd();
        emit({
          type: "agent_event",
          event: {
            type: "agent_end",
            messageCount: agent.state.messages.length,
            errorMessage: agent.state.errorMessage,
          },
        });
        runBindingsBySignal.delete(signal);
        break;
      }
    }
  });

  async function handleCommand(
    cmd: RpcCommand,
    requestId?: string
  ): Promise<unknown> {
    switch (cmd.type) {
      case "configure":
        return configController.handleConfigure(cmd, {
          agent,
          validateModel,
          getCurrentSessionId: sessionHandlers.getCurrentSessionId,
          getCurrentDocKey: sessionHandlers.getCurrentDocKey,
        });

      case "list_providers":
        return await authManager.emitCatalog();

      case "login_start":
        authManager.startLogin(cmd.loginId, cmd.providerId, cmd.authType);
        return undefined;

      case "login_prompt_response":
        authManager.respondPrompt(cmd.promptId, cmd.value, cmd.cancelled);
        return undefined;

      case "login_cancel":
        authManager.cancelLogin(cmd.loginId);
        return undefined;

      case "logout":
        return await authManager.logout(cmd.providerId, cmd.authType);

      case "set_api_key":
        return await authManager.setApiKey(cmd.providerId, cmd.apiKey);

      case "clear_api_key":
        return await authManager.clearApiKey(cmd.providerId);

      case "prompt": {
        const committedRev = configController.getCommittedConfigRevision();
        if (
          typeof cmd.expectedConfigRevision === "number" &&
          cmd.expectedConfigRevision !== committedRev
        ) {
          throw new Error(
            `[CONFIG_REVISION_MISMATCH] prompt 期望配置代次 ${cmd.expectedConfigRevision}，但后端已提交代次为 ${committedRev}，已拒绝启动 run`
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
        const cfg = configController.getConfig();
        return {
          started: true,
          configRevision: committedRev,
          sessionId: sessionHandlers.getCurrentSessionId(),
          model: cfg.model,
          mode: cfg.mode,
        };
      }

      case "steer":
        agent.steer({
          role: "user",
          content: [{ type: "text", text: cmd.message }],
          timestamp: Date.now(),
        });
        return undefined;

      case "follow_up":
        agent.followUp({
          role: "user",
          content: [{ type: "text", text: cmd.message }],
          timestamp: Date.now(),
        });
        return undefined;

      case "abort":
        agent.abort();
        return undefined;

      case "compact":
        return sessionHandlers.handleCompact();

      case "reset":
        return sessionHandlers.handleReset(cmd);

      case "list_sessions":
        return sessionHandlers.handleListSessions(cmd);

      case "load_session":
        return sessionHandlers.handleLoadSession(cmd, requestId);

      case "delete_session":
        return sessionHandlers.handleDeleteSession(cmd);

      case "get_state": {
        await Promise.all([
          configController.waitForIdle(),
          sessionHandlers.waitForIdle(),
        ]);
        return configController.emitState(
          agent,
          sessionHandlers.getCurrentSessionId()
        );
      }

      case "test_connection": {
        try {
          const mode =
            cmd.mode !== undefined
              ? cmd.mode
              : configController.getConfig().mode;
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

      case "tool_call_result":
        bridge.resolveHostResult(cmd.callId, cmd.result, cmd.isError);
        return undefined;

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
    getConfig: () => configController.getConfigCopy(),
    getCommittedConfigRevision: () =>
      configController.getCommittedConfigRevision(),
    getCurrentSessionId: () => sessionHandlers.getCurrentSessionId(),
    dispatchRaw,
    dispatchLine,
    emitInitialReadyAndCatalog,
  };
}
