import { useAppStore } from "../../store/useAppStore";
import { validateProviderExecution } from "../providerUtils";
import { isTauriRuntime } from "../tauriBridge";
import type { ProviderConfig } from "../../types/agent";
import {
  validateConfigureAck,
  validateDeleteSessionAck,
  validateListSessionsAck,
  validateLoadSessionAck,
  validateResetAck,
  type DeleteSessionAckData,
} from "./ackValidators";
import {
  applySessionsListToStore,
  scheduleStateReconcileAfterUnknownOutcome,
} from "./reconciler";
import {
  buildConfigureCommand,
  buildConfigureExpectation,
  getCurrentDocKey,
  sendPiCommandWithAck,
} from "./rpcTransport";
import {
  agentRuntime,
  allocateNextConfigRevision,
  inFlightLoadSessionOps,
  pendingUnknownDeleteSessions,
} from "./runtimeState";
import { ensurePiSidecarWired } from "./sidecarLifecycle";

export async function syncPiProviderConfig(cfg: ProviderConfig): Promise<void> {
  // Record explicit user activation intent IMMEDIATELY before any await so neither
  // cold-start recovery nor in-flight OAuth completion can overtake the user's choice.
  const myUserIntentVersion = ++agentRuntime.userConfigIntentVersion;
  agentRuntime.configActivationVersion += 1;
  agentRuntime.activeManualConfigureCount += 1;
  try {
    if (!isTauriRuntime()) {
      const check = validateProviderExecution(cfg, {
        isDesktop: false,
        catalog: [],
        migrationPending: false,
      });
      if (!check.ok) {
        throw new Error(check.reason || "浏览器预览模式不支持该模型配置");
      }
      return;
    }
    await ensurePiSidecarWired({ skipInitialConfigure: true });
    if (agentRuntime.userConfigIntentVersion !== myUserIntentVersion) {
      throw new Error("当前模型配置请求已被更新的手动配置操作取代");
    }
    const rev = allocateNextConfigRevision();
    await sendPiCommandWithAck(
      buildConfigureCommand(cfg, rev),
      15000,
      (data) =>
        validateConfigureAck(data, buildConfigureExpectation(cfg, rev)),
      undefined,
      { expectedInstanceId: agentRuntime.currentSidecarInstanceId }
    );
  } finally {
    agentRuntime.activeManualConfigureCount = Math.max(0, agentRuntime.activeManualConfigureCount - 1);
  }
}

export async function refreshAgentSessions(docOnly?: boolean): Promise<void> {
  if (docOnly !== undefined) {
    agentRuntime.lastSessionDocOnly = docOnly;
  }
  if (!isTauriRuntime()) return;
  const st = useAppStore.getState();
  if (!st.workspacePath) {
    st.setSessions([]);
    return;
  }
  await ensurePiSidecarWired();
  const ack = await sendPiCommandWithAck(
    {
      type: "list_sessions",
      workspacePath: st.workspacePath,
      docKey: agentRuntime.lastSessionDocOnly ? getCurrentDocKey() : null,
    },
    15000,
    validateListSessionsAck,
    undefined,
    { expectedInstanceId: agentRuntime.currentSidecarInstanceId }
  );
  applySessionsListToStore(ack.sessions);
}

export async function loadAgentSession(sessionId: string): Promise<void> {
  if (!isTauriRuntime() || !sessionId) return;
  const st = useAppStore.getState();
  const loadGen = ++agentRuntime.sessionTransitionGeneration;
  agentRuntime.inFlightSessionTransitions += 1;
  let createdReqId: string | null = null;
  try {
    await ensurePiSidecarWired();
    if (agentRuntime.sessionTransitionGeneration !== loadGen) {
      return;
    }
    const targetInstanceId = agentRuntime.currentSidecarInstanceId;
    const ack = await sendPiCommandWithAck(
      {
        type: "load_session",
        workspacePath: st.workspacePath,
        sessionId,
      },
      15000,
      (data) => validateLoadSessionAck(data, sessionId),
      undefined,
      {
        expectedInstanceId: targetInstanceId,
        onRequestCreated: (reqId) => {
          createdReqId = reqId;
          inFlightLoadSessionOps.set(reqId, {
            requestId: reqId,
            sessionId,
            generation: loadGen,
            instanceId: targetInstanceId,
          });
        },
      }
    );
    if (agentRuntime.sessionTransitionGeneration === loadGen) {
      useAppStore.getState().setActiveSessionId(ack.sessionId);
    }
  } finally {
    if (createdReqId) {
      inFlightLoadSessionOps.delete(createdReqId);
    }
    agentRuntime.inFlightSessionTransitions = Math.max(0, agentRuntime.inFlightSessionTransitions - 1);
  }
}

export async function deleteAgentSession(
  sessionId: string,
  docOnly?: boolean
): Promise<boolean> {
  if (docOnly !== undefined) {
    agentRuntime.lastSessionDocOnly = docOnly;
  }
  if (!isTauriRuntime() || !sessionId) return false;
  const st = useAppStore.getState();
  const previousActiveSessionId = st.activeSessionId;
  const workspacePath = st.workspacePath;
  const deleteGen = ++agentRuntime.sessionTransitionGeneration;
  const wasActiveAtStart = previousActiveSessionId === sessionId;
  agentRuntime.inFlightSessionTransitions += 1;
  let ack: DeleteSessionAckData;
  try {
    await ensurePiSidecarWired();
    ack = await sendPiCommandWithAck(
      {
        type: "delete_session",
        workspacePath,
        sessionId,
        docKey: agentRuntime.lastSessionDocOnly ? getCurrentDocKey() : null,
      },
      15000,
      (data) => validateDeleteSessionAck(data, sessionId),
      {
        pendingDelete: {
          deletedSessionId: sessionId,
          previousActiveSessionId,
          workspacePath,
          generation: deleteGen,
        },
      },
      { expectedInstanceId: agentRuntime.currentSidecarInstanceId }
    );
  } catch (err) {
    useAppStore
      .getState()
      .showToast(
        "error",
        `删除会话失败（当前对话未清空）: ${
          err instanceof Error ? err.message : String(err)
        }`
      );
    return false;
  } finally {
    agentRuntime.inFlightSessionTransitions = Math.max(0, agentRuntime.inFlightSessionTransitions - 1);
  }

  pendingUnknownDeleteSessions.delete(sessionId);
  if (ack.sessions !== undefined) {
    applySessionsListToStore(ack.sessions);
  } else {
    const curSessions = useAppStore.getState().sessions;
    useAppStore
      .getState()
      .setSessions(
        curSessions.filter((s) => s.sessionId !== ack.deletedSessionId)
      );
  }

  // Atomically clear old messages & bind nextActiveSessionId using BOTH
  // operation generation AND ACK's { deletedSessionId, nextActiveSessionId }.
  // This handles the real server event order (state(newId) -> sessions_list ->
  // command_result ACK) while refusing to clear a third session if the user
  // manually switched during the delete!
  const latest = useAppStore.getState();
  const wasDeletedActive =
    ack.nextActiveSessionId !== null ||
    wasActiveAtStart ||
    latest.activeSessionId === ack.deletedSessionId;
  const activeStillMatches =
    latest.activeSessionId === null ||
    latest.activeSessionId === ack.deletedSessionId ||
    (ack.nextActiveSessionId !== null &&
      latest.activeSessionId === ack.nextActiveSessionId);

  if (
    agentRuntime.sessionTransitionGeneration === deleteGen &&
    wasDeletedActive &&
    activeStillMatches
  ) {
    agentRuntime.activeAssistantMsgId = null;
    agentRuntime.activeAssistantInstanceId = null;
    agentRuntime.needTurnParagraphBreak = false;
    agentRuntime.pendingNewAssistantBubble = false;
    latest.setQueuedSteerCount(0);
    latest.setAgentRunning(false, null);
    latest.setActiveSessionId(ack.nextActiveSessionId);
    latest.setMessages([]);
  }

  if (ack.listRefreshError) {
    useAppStore
      .getState()
      .showToast(
        "info",
        `已删除会话，但刷新会话列表失败（${ack.listRefreshError}），正在重新刷新`
      );
    void refreshAgentSessions().catch((refreshErr) => {
      console.warn(
        "[agentEngine] Retry refreshAgentSessions failed after delete_session:",
        refreshErr
      );
    });
  }
  return true;
}

export async function switchDocumentSession(
  docKey: string | null
): Promise<void> {
  if (docKey === agentRuntime.lastTrackedDocKey) return;
  const prevDocKey = agentRuntime.lastTrackedDocKey;
  agentRuntime.lastTrackedDocKey = docKey;
  const switchGen = ++agentRuntime.sessionTransitionGeneration;

  if (!isTauriRuntime()) {
    const store = useAppStore.getState();
    agentRuntime.activeAssistantMsgId = null;
    agentRuntime.activeAssistantInstanceId = null;
    agentRuntime.needTurnParagraphBreak = false;
    agentRuntime.pendingNewAssistantBubble = false;
    store.setQueuedSteerCount(0);
    store.setAgentRunning(false, null);
    store.setActiveSessionId(null);
    store.setMessages([]);
    return;
  }

  agentRuntime.inFlightSessionTransitions += 1;
  try {
    await ensurePiSidecarWired();
    const ack = await sendPiCommandWithAck(
      { type: "reset", docKey },
      15000,
      (data) => validateResetAck(data, docKey),
      undefined,
      { expectedInstanceId: agentRuntime.currentSidecarInstanceId }
    );
    if (agentRuntime.sessionTransitionGeneration === switchGen) {
      const store = useAppStore.getState();
      agentRuntime.activeAssistantMsgId = null;
      agentRuntime.activeAssistantInstanceId = null;
      agentRuntime.needTurnParagraphBreak = false;
      agentRuntime.pendingNewAssistantBubble = false;
      store.setQueuedSteerCount(0);
      store.setAgentRunning(false, null);
      store.setActiveSessionId(ack.sessionId);
      store.setMessages([]);
      if (store.workspacePath) {
        try {
          await refreshAgentSessions();
        } catch (refreshErr) {
          console.warn(
            "[agentEngine] Failed to refresh sessions after switching document:",
            refreshErr
          );
          useAppStore
            .getState()
            .showToast(
              "error",
              `切换文档后刷新会话列表失败: ${
                refreshErr instanceof Error
                  ? refreshErr.message
                  : String(refreshErr)
              }`
            );
        }
      }
    }
  } catch (err) {
    if (agentRuntime.sessionTransitionGeneration === switchGen) {
      agentRuntime.lastTrackedDocKey = prevDocKey;
    }
    useAppStore
      .getState()
      .showToast(
        "error",
        `切换文档时重置 AI 会话失败（会话可能未同步）: ${
          err instanceof Error ? err.message : String(err)
        }`
      );
    scheduleStateReconcileAfterUnknownOutcome(["reset"]);
  } finally {
    agentRuntime.inFlightSessionTransitions = Math.max(0, agentRuntime.inFlightSessionTransitions - 1);
  }
}


agentRuntime.refreshSessions = refreshAgentSessions;
