import type { Agent, StreamFn } from "@earendil-works/pi-agent-core";
import {
  createInitialSystemMessage,
  toToolDeclaration,
} from "@earendil-works/pi-ai";
import type { RpcCommand, SessionSummary } from "./protocol/index.js";
import type { RuntimeConfigController } from "./runtimeConfig.js";
import { compactAgentTranscript } from "./sessionCompaction.js";
import {
  appendSessionMessages,
  buildSessionSummary,
  deleteSession,
  listSessions,
  loadSession,
  replaceSessionMessages,
  saveSessionMeta,
} from "./sessionStore.js";
import type { RpcEventEmitter } from "./transport.js";

type ResetCommand = Extract<RpcCommand, { type: "reset" }>;
type ListSessionsCommand = Extract<RpcCommand, { type: "list_sessions" }>;
type LoadSessionCommand = Extract<RpcCommand, { type: "load_session" }>;
type DeleteSessionCommand = Extract<RpcCommand, { type: "delete_session" }>;

export interface RuntimeSessionHandlers {
  getCurrentSessionId: () => string;
  getCurrentDocKey: () => string | null;
  waitForIdle: () => Promise<void>;
  persistOnAgentEnd: () => void;
  handleCompact: () => Promise<{ removedCount: number; messageCount: number }>;
  handleReset: (
    cmd: ResetCommand
  ) => Promise<{ sessionId: string; docKey: string | null }>;
  handleListSessions: (
    cmd: ListSessionsCommand
  ) => Promise<{ sessions: SessionSummary[]; unfiltered: boolean }>;
  handleLoadSession: (
    cmd: LoadSessionCommand,
    requestId?: string
  ) => Promise<{ sessionId: string; docKey: string | null }>;
  handleDeleteSession: (cmd: DeleteSessionCommand) => Promise<{
    sessionId: string;
    deleted: boolean;
    deletedSessionId: string;
    nextActiveSessionId: string | null;
    sessions?: SessionSummary[];
    listRefreshError?: string;
  }>;
}

export function createRuntimeSessionHandlers(deps: {
  initialSessionId: string;
  agent: Agent;
  streamFn: StreamFn;
  configController: RuntimeConfigController;
  listSessionsFn: typeof listSessions;
  emit: RpcEventEmitter;
}): RuntimeSessionHandlers {
  const { agent, streamFn, configController, listSessionsFn, emit } = deps;

  let currentSessionId = deps.initialSessionId;
  let currentDocKey: string | null = null;
  let lastPersistedCount = 0;
  let sessionQueue: Promise<void> = Promise.resolve();
  const suppressedPersistenceSessionIds = new Set<string>();

  function enqueueSessionOp<T>(task: () => Promise<T>): Promise<T> {
    const prev = sessionQueue;
    const run = prev.then(task);
    sessionQueue = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }

  return {
    getCurrentSessionId: () => currentSessionId,
    getCurrentDocKey: () => currentDocKey,
    waitForIdle: () => sessionQueue,

    persistOnAgentEnd: () => {
      const total = agent.state.messages.length;
      const wsPath = configController.getConfig().workspacePath;
      // Never write back / recreate session files when the active session is
      // being deleted while streaming.
      const persistenceSuppressed =
        suppressedPersistenceSessionIds.has(currentSessionId);
      if (!persistenceSuppressed) {
        if (total > lastPersistedCount) {
          const fresh = agent.state.messages.slice(lastPersistedCount);
          appendSessionMessages(wsPath, currentSessionId, fresh);
          lastPersistedCount = total;
        }
        if (wsPath) {
          const existing = loadSession(wsPath, currentSessionId);
          const meta = buildSessionSummary({
            sessionId: currentSessionId,
            docKey: currentDocKey,
            agentMessages: agent.state.messages,
            updatedAt: new Date().toISOString(),
            existingTitle: existing?.meta?.title,
          });
          if (meta) {
            saveSessionMeta(wsPath, meta);
          }
        }
      }
    },

    handleCompact: () =>
      enqueueSessionOp(async () => {
        if (agent.state.isStreaming) {
          throw new Error("生成进行中，无法立即压缩上下文");
        }
        const targetSessionId = currentSessionId;
        const targetWorkspacePath = configController.getConfig().workspacePath;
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
      }),

    handleReset: (cmd) =>
      enqueueSessionOp(async () => {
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
        configController.updateSessionBinding({
          sessionId: currentSessionId,
          docKey: currentDocKey,
        });
        agent.sessionId = currentSessionId;
        lastPersistedCount = agent.state.messages.length;
        configController.emitState(agent, currentSessionId);
        return { sessionId: currentSessionId, docKey: currentDocKey };
      }),

    handleListSessions: async (cmd) => {
      await sessionQueue;
      const wsPath =
        cmd.workspacePath !== undefined
          ? cmd.workspacePath
          : configController.getConfig().workspacePath;
      const effectiveDocKey = cmd.unfiltered ? null : cmd.docKey;
      const sessions = listSessionsFn(wsPath, effectiveDocKey, undefined, {
        strict: Boolean(cmd.unfiltered),
      });
      if (!cmd.unfiltered) {
        emit({ type: "sessions_list", sessions });
      }
      return { sessions, unfiltered: Boolean(cmd.unfiltered) };
    },

    handleLoadSession: (cmd, requestId) =>
      enqueueSessionOp(async () => {
        const wsPath =
          cmd.workspacePath !== undefined
            ? cmd.workspacePath
            : configController.getConfig().workspacePath;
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
        configController.bumpWorkspaceBinding();
        configController.updateSessionBinding({
          workspacePath: wsPath,
          sessionId: currentSessionId,
          docKey: currentDocKey,
        });
        agent.sessionId = currentSessionId;
        lastPersistedCount = agent.state.messages.length;
        emit({
          type: "session_loaded",
          ...(requestId ? { requestId } : {}),
          sessionId: currentSessionId,
          docKey: currentDocKey,
          messages: loaded.uiMessages,
        });
        configController.emitState(agent, currentSessionId);
        return { sessionId: currentSessionId, docKey: currentDocKey };
      }),

    handleDeleteSession: (cmd) =>
      enqueueSessionOp(async () => {
        const wsPath =
          cmd.workspacePath !== undefined
            ? cmd.workspacePath
            : configController.getConfig().workspacePath;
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
            configController.bumpWorkspaceBinding();
            configController.updateSessionBinding({
              workspacePath: wsPath,
              sessionId: currentSessionId,
            });
            agent.sessionId = currentSessionId;
            lastPersistedCount = agent.state.messages.length;
            configController.emitState(agent, currentSessionId);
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
      }),
  };
}
