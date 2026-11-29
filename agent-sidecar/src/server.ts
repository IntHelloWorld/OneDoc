import readline from "node:readline";
import { Agent } from "@earendil-works/pi-agent-core";
import {
  createInitialSystemMessage,
  toToolDeclaration,
} from "@earendil-works/pi-ai";
import { PiAuthManager } from "./authManager.js";
import {
  emitEvent,
  isProviderMode,
  validateInboundRpcCommand,
  type RpcCommand,
  type SidecarProviderConfig,
} from "./protocol.js";
import {
  appendSessionMessages,
  buildSessionSummary,
  compactAgentTranscript,
  deleteSession,
  estimateTranscriptTokens,
  listSessions,
  loadSession,
  saveSessionMeta,
} from "./sessionStore.js";
import {
  createPiStreamFn,
  credentialStore,
  piModels,
  resolveActiveModel,
  testPiConnection,
  validateAndResolveActiveModel,
} from "./streamRouter.js";
import { createOneDocTools, HostToolBridge } from "./tools.js";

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

const bridge = new HostToolBridge();
const tools = createOneDocTools(bridge);
const authManager = new PiAuthManager(piModels, credentialStore);
const streamFn = createPiStreamFn(() => config);

let currentSessionId = `session-${Date.now().toString(36)}`;
let currentDocKey: string | null = null;
let lastPersistedCount = 0;

const agent = new Agent({
  initialState: {
    systemPrompt: "你是 OneDoc 专业文档写作助手。",
    model: resolveActiveModel(config),
    thinkingLevel: config.thinkingLevel,
    tools,
  },
  streamFn,
  toolExecution: "sequential",
  steeringMode: "one-at-a-time",
  followUpMode: "one-at-a-time",
  transformContext: async (messages) => {
    const estTokens = estimateTranscriptTokens(messages);
    if (messages.length > 24 || estTokens > 60000) {
      const { compactedMessages, removedCount, summary } =
        await compactAgentTranscript({
          messages,
          model: agent.state.model,
          streamFn,
          keepRecent: 8,
        });
      if (removedCount > 0) {
        emitEvent({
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

agent.subscribe((ev) => {
  switch (ev.type) {
    case "agent_start":
      emitEvent({ type: "agent_event", event: { type: "agent_start" } });
      break;
    case "turn_start":
      emitEvent({ type: "agent_event", event: { type: "turn_start" } });
      break;
    case "message_update": {
      const inner = ev.assistantMessageEvent;
      if (inner.type === "text_delta" && inner.delta) {
        emitEvent({
          type: "agent_event",
          event: { type: "text_delta", delta: inner.delta },
        });
      } else if (inner.type === "thinking_delta" && inner.delta) {
        emitEvent({
          type: "agent_event",
          event: { type: "thinking_delta", delta: inner.delta },
        });
      } else if (inner.type === "toolcall_start") {
        const block = inner.partial.content[inner.contentIndex];
        emitEvent({
          type: "agent_event",
          event: {
            type: "toolcall_start",
            id: block && block.type === "toolCall" ? block.id : undefined,
            name: block && block.type === "toolCall" ? block.name : undefined,
          },
        });
      } else if (inner.type === "error") {
        emitEvent({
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
      emitEvent({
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
      emitEvent({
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
      emitEvent({ type: "agent_event", event: { type: "turn_end" } });
      break;
    case "agent_end": {
      const total = agent.state.messages.length;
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
      emitEvent({
        type: "agent_event",
        event: {
          type: "agent_end",
          messageCount: total,
          errorMessage: agent.state.errorMessage,
        },
      });
      break;
    }
  }
});

function emitState(): void {
  const { apiKey, ...restCfg } = config;
  emitEvent({
    type: "state",
    sessionId: currentSessionId,
    isStreaming: agent.state.isStreaming,
    messageCount: agent.state.messages.length,
    tools: agent.state.tools.map((t) => t.name),
    config: { ...restCfg, hasApiKey: Boolean(apiKey?.trim()) },
  });
}

async function handleCommand(cmd: RpcCommand): Promise<unknown> {
  switch (cmd.type) {
    case "configure": {
      if (!isProviderMode(cmd.mode)) {
        throw new Error(`不支持的接入通道 mode: ${String(cmd.mode)}`);
      }
      const nextDocKey =
        cmd.docKey !== undefined ? cmd.docKey ?? null : currentDocKey;
      const nextSessionId = cmd.sessionId || currentSessionId;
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
        sessionId: nextSessionId,
        docKey: nextDocKey,
      };

      // Validate (mode, provider, model, custom URL/protocol) BEFORE mutating active state
      const resolvedModel = await validateAndResolveActiveModel(candidateConfig);

      currentDocKey = nextDocKey;
      currentSessionId = nextSessionId;
      config = {
        ...candidateConfig,
        baseUrl:
          candidateConfig.mode === "custom"
            ? resolvedModel.baseUrl || candidateConfig.baseUrl
            : "",
        api: resolvedModel.api as SidecarProviderConfig["api"],
        model: resolvedModel.id,
      };
      agent.state.model = resolvedModel;
      agent.state.thinkingLevel = config.thinkingLevel;
      agent.sessionId = currentSessionId;
      emitState();
      return {
        mode: config.mode,
        provider: config.provider,
        model: resolvedModel.id,
        api: resolvedModel.api,
      };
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

    case "prompt": {
      if (agent.state.isStreaming) {
        agent.steer({
          role: "user",
          content: [{ type: "text", text: cmd.message }],
          timestamp: Date.now(),
        });
        return undefined;
      }
      setLeadingSystemPrompt(cmd.systemPrompt);
      void agent.prompt(cmd.message).catch((err) => {
        emitEvent({
          type: "agent_event",
          event: {
            type: "error",
            error: err instanceof Error ? err.message : String(err),
          },
        });
      });
      return undefined;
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
      if (agent.state.isStreaming) {
        throw new Error("生成进行中，无法立即压缩上下文");
      }
      const res = await compactAgentTranscript({
        messages: agent.state.messages,
        model: agent.state.model,
        streamFn,
        keepRecent: 6,
      });
      agent.state.messages = res.compactedMessages;
      lastPersistedCount = agent.state.messages.length;
      emitEvent({
        type: "compacted",
        removedCount: res.removedCount,
        summary: res.summary,
        messageCount: res.compactedMessages.length,
      });
      return {
        removedCount: res.removedCount,
        messageCount: res.compactedMessages.length,
      };
    }

    case "reset": {
      if (agent.state.isStreaming) {
        agent.abort();
        await agent.waitForIdle();
      }
      agent.reset();
      currentSessionId = cmd.sessionId || `session-${Date.now().toString(36)}`;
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
    }

    case "list_sessions": {
      const wsPath =
        cmd.workspacePath !== undefined
          ? cmd.workspacePath
          : config.workspacePath;
      const sessions = listSessions(wsPath, cmd.docKey);
      emitEvent({ type: "sessions_list", sessions });
      return undefined;
    }

    case "load_session": {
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
      const nonSystem = loaded.agentMessages.filter((m) => m.role !== "system");
      agent.state.messages = [...leadingSys, ...nonSystem];
      currentSessionId = cmd.sessionId;
      currentDocKey = loaded.meta?.docKey ?? null;
      config = {
        ...config,
        workspacePath: wsPath,
        sessionId: currentSessionId,
        docKey: currentDocKey,
      };
      agent.sessionId = currentSessionId;
      lastPersistedCount = agent.state.messages.length;
      emitEvent({
        type: "session_loaded",
        sessionId: currentSessionId,
        docKey: currentDocKey,
        messages: loaded.uiMessages,
      });
      emitState();
      return { sessionId: currentSessionId, docKey: currentDocKey };
    }

    case "delete_session": {
      const wsPath =
        cmd.workspacePath !== undefined
          ? cmd.workspacePath
          : config.workspacePath;
      if (!wsPath) {
        throw new Error("未指定工作区路径，无法删除历史会话");
      }
      const deleted = deleteSession(wsPath, cmd.sessionId);
      if (!deleted) {
        throw new Error(`未找到可删除的历史会话: ${cmd.sessionId}`);
      }
      if (currentSessionId === cmd.sessionId) {
        if (agent.state.isStreaming) {
          agent.abort();
          await agent.waitForIdle();
        }
        agent.reset();
        currentSessionId = `session-${Date.now().toString(36)}`;
        config = {
          ...config,
          sessionId: currentSessionId,
        };
        agent.sessionId = currentSessionId;
        lastPersistedCount = agent.state.messages.length;
        emitState();
      }
      const sessions = listSessions(wsPath, cmd.docKey);
      emitEvent({ type: "sessions_list", sessions });
      return { sessionId: cmd.sessionId, deleted: true };
    }

    case "get_state": {
      emitState();
      return undefined;
    }

    case "test_connection": {
      const mode = cmd.mode !== undefined ? cmd.mode : config.mode;
      const res = await testPiConnection({
        mode,
        provider: cmd.provider,
        api: cmd.api,
        baseUrl: cmd.baseUrl,
        apiKey: cmd.apiKey,
        model: cmd.model,
      });
      emitEvent({
        type: "test_connection_result",
        requestId: cmd.requestId,
        ok: res.ok,
        message: res.message,
      });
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

const rl = readline.createInterface({
  input: process.stdin,
  crlfDelay: Infinity,
});

rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let rawParsed: unknown;
  try {
    rawParsed = JSON.parse(trimmed);
  } catch (err) {
    emitEvent({
      type: "error",
      error: `无效 RPC 指令 JSON: ${err instanceof Error ? err.message : String(err)}`,
    });
    return;
  }

  const validated = validateInboundRpcCommand(rawParsed);
  if (!validated.ok) {
    if (validated.requestId) {
      emitEvent({
        type: "command_result",
        requestId: validated.requestId,
        command: validated.commandName ?? "unknown",
        ok: false,
        error: validated.error,
      });
    } else {
      emitEvent({
        type: "error",
        error: validated.error,
      });
    }
    return;
  }

  const { command, requestId } = validated;
  void handleCommand(command).then(
    (data) => {
      if (requestId) {
        emitEvent({
          type: "command_result",
          requestId,
          command: command.type,
          ok: true,
          ...(data !== undefined ? { data } : {}),
        });
      }
    },
    (err) => {
      const message = err instanceof Error ? err.message : String(err);
      if (requestId) {
        emitEvent({
          type: "command_result",
          requestId,
          command: command.type,
          ok: false,
          error: message,
        });
      } else {
        emitEvent({
          type: "error",
          error: message,
        });
      }
    }
  );
});

rl.on("close", () => {
  process.exit(0);
});

emitEvent({
  type: "ready",
  version: "1.6.0",
  tools: tools.map((t) => t.name),
});
void authManager.emitCatalog().catch((err) => {
  process.stderr.write(`[pi-sidecar] initial catalog failed: ${String(err)}\n`);
});
