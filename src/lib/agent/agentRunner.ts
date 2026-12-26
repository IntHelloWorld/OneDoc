import { useAppStore } from "../../store/useAppStore";
import { validateProviderExecution } from "../providerValidation";
import { isTauriRuntime, piSendCommand } from "../tauri";
import type { ToolExecutionLog } from "../../types/agent";
import {
  validateCompactAck,
  validateConfigureAck,
  validatePromptAck,
  validateResetAck,
} from "./ackValidators";
import {
  abortActiveBrowserTurn,
  buildSystemPrompt,
  runSingleLlmTurn,
  type ChatApiMessage,
} from "./browserFallback";
import {
  buildConfigureCommand,
  buildConfigureExpectation,
  getCurrentDocKey,
  sendPiCommandWithAck,
  sendPiCommandWithAckMeta,
} from "./rpcTransport";
import {
  agentRuntime,
  toolDocumentKey,
  allocateNextConfigRevision,
  isSidecarInstanceExited,
  isStoredLegacyMigrationPending,
} from "./runtimeState";
import "./sessionClient";
import { ensurePiSidecarWired } from "./sidecarLifecycle";
import { executeTool } from "./toolRegistry";

export async function stopAgentExecution(): Promise<void> {
  const { setAgentRunning } = useAppStore.getState();
  if (isTauriRuntime()) {
    const abortInstanceId = agentRuntime.activeAssistantInstanceId ?? agentRuntime.currentSidecarInstanceId;
    if (abortInstanceId !== null && !isSidecarInstanceExited(abortInstanceId)) {
      try {
        await piSendCommand({ type: "abort" }, abortInstanceId);
      } catch (err) {
        console.warn("[agentEngine] abort send failed:", err);
      }
    }
    setAgentRunning(false, null);
    return;
  }
  setAgentRunning(false, null);
  abortActiveBrowserTurn();
}

export async function steerAgentPrompt(message: string): Promise<void> {
  const trimmed = message.trim();
  if (!trimmed || !isTauriRuntime()) return;
  const targetInstanceId = agentRuntime.activeAssistantInstanceId ?? agentRuntime.currentSidecarInstanceId;
  if (targetInstanceId === null || isSidecarInstanceExited(targetInstanceId)) {
    throw new Error(
      `[SIDECAR_INSTANCE_MISMATCH] 当前运行实例 #${targetInstanceId ?? 0} 已退出，无法发送 steer 指令`
    );
  }
  const store = useAppStore.getState();
  store.addMessage({
    id: `msg-steer-${Date.now()}`,
    role: "user",
    content: trimmed,
    isSteering: true,
    timestamp: new Date().toISOString(),
  });
  store.setQueuedSteerCount(store.queuedSteerCount + 1);
  agentRuntime.needTurnParagraphBreak = true;
  agentRuntime.pendingNewAssistantBubble = true;
  await piSendCommand({ type: "steer", message: trimmed }, targetInstanceId);
}

export async function followUpAgentPrompt(message: string): Promise<void> {
  const trimmed = message.trim();
  if (!trimmed || !isTauriRuntime()) return;
  const targetInstanceId = agentRuntime.activeAssistantInstanceId ?? agentRuntime.currentSidecarInstanceId;
  if (targetInstanceId === null || isSidecarInstanceExited(targetInstanceId)) {
    throw new Error(
      `[SIDECAR_INSTANCE_MISMATCH] 当前运行实例 #${targetInstanceId ?? 0} 已退出，无法发送 follow_up 指令`
    );
  }
  const store = useAppStore.getState();
  store.addMessage({
    id: `msg-fu-${Date.now()}`,
    role: "user",
    content: trimmed,
    timestamp: new Date().toISOString(),
  });
  store.setQueuedSteerCount(store.queuedSteerCount + 1);
  agentRuntime.needTurnParagraphBreak = true;
  agentRuntime.pendingNewAssistantBubble = true;
  await piSendCommand({ type: "follow_up", message: trimmed }, targetInstanceId);
}

export async function compactAgentSession(): Promise<void> {
  const store = useAppStore.getState();
  if (store.isAgentRunning) {
    store.showToast("info", "请等待当前轮次完成后再压缩上下文");
    return;
  }
  if (!isTauriRuntime()) {
    store.showToast("info", "上下文压缩由 Pi Agent Sidecar 桌面后端提供");
    return;
  }
  await ensurePiSidecarWired();
  await sendPiCommandWithAck(
    { type: "compact" },
    30000,
    validateCompactAck,
    undefined,
    { expectedInstanceId: agentRuntime.currentSidecarInstanceId }
  );
}

export async function resetAgentSession(): Promise<boolean> {
  const store = useAppStore.getState();
  if (!isTauriRuntime()) {
    agentRuntime.sessionTransitionGeneration += 1;
    abortActiveBrowserTurn();
    store.clearMessages();
    store.setActiveSessionId(null);
    store.setQueuedSteerCount(0);
    store.setAgentRunning(false, null);
    agentRuntime.activeAssistantMsgId = null;
    agentRuntime.activeAssistantInstanceId = null;
    agentRuntime.pendingNewAssistantBubble = false;
    return true;
  }

  const resetGen = ++agentRuntime.sessionTransitionGeneration;
  const expectedDocKey = getCurrentDocKey();
  agentRuntime.inFlightSessionTransitions += 1;
  try {
    await ensurePiSidecarWired();
    const ack = await sendPiCommandWithAck(
      { type: "reset", docKey: expectedDocKey },
      15000,
      (data) => validateResetAck(data, expectedDocKey),
      undefined,
      { expectedInstanceId: agentRuntime.currentSidecarInstanceId }
    );
    // Clear UI messages ONLY AFTER backend reset ACK confirms completion!
    if (agentRuntime.sessionTransitionGeneration === resetGen) {
      const latest = useAppStore.getState();
      agentRuntime.activeAssistantMsgId = null;
      agentRuntime.activeAssistantInstanceId = null;
      agentRuntime.needTurnParagraphBreak = false;
      agentRuntime.pendingNewAssistantBubble = false;
      latest.setQueuedSteerCount(0);
      latest.setAgentRunning(false, null);
      latest.clearMessages();
      latest.setActiveSessionId(ack.sessionId);
    }
    return true;
  } catch (err) {
    useAppStore
      .getState()
      .showToast(
        "error",
        `重置会话失败（当前对话未清空，后端可能未同步）: ${
          err instanceof Error ? err.message : String(err)
        }`
      );
    return false;
  } finally {
    agentRuntime.inFlightSessionTransitions = Math.max(0, agentRuntime.inFlightSessionTransitions - 1);
  }
}

export async function sendAgentPrompt(userPrompt: string): Promise<void> {
  const store = useAppStore.getState();
  if (store.isAgentRunning) {
    if (isTauriRuntime()) {
      await steerAgentPrompt(userPrompt);
    }
    return;
  }
  if (agentRuntime.promptStartInFlight) {
    return;
  }
  const desktop = isTauriRuntime();
  const preflight = validateProviderExecution(store.providerConfig, {
    isDesktop: desktop,
    catalog: store.providerCatalog,
    migrationPending: isStoredLegacyMigrationPending(),
  });
  if (!preflight.ok) {
    store.showToast(
      desktop ? "info" : "error",
      preflight.reason || "请先完成模型与账号配置"
    );
    store.setSettingsOpen(true);
    return;
  }

  const userMsgId = `msg-u-${Date.now()}`;
  store.addMessage({
    id: userMsgId,
    role: "user",
    content: userPrompt,
    timestamp: new Date().toISOString(),
  });

  const assistantMsgId = `msg-a-${Date.now()}`;
  store.addMessage({
    id: assistantMsgId,
    role: "assistant",
    content: "",
    tools: [],
    timestamp: new Date().toISOString(),
    isStreaming: !desktop,
  });

  // Edits and chained proposals can advance the writing generation. Only
  // a change of document binding or Agent session retires the whole turn.
  const generation = desktop ? ++agentRuntime.sessionTransitionGeneration : agentRuntime.sessionTransitionGeneration;
  const documentKey = toolDocumentKey(store);
  const currentTurn = () => generation === agentRuntime.sessionTransitionGeneration &&
    toolDocumentKey(useAppStore.getState()) === documentKey;

  // Primary path: Pi Agent Sidecar via Tauri JSONL RPC
  if (desktop) {
    agentRuntime.promptStartInFlight = true;
    let promptStartedOnServer = false;
    try {
      await ensurePiSidecarWired();
      if (!currentTurn()) return;
      const targetInstanceId = agentRuntime.currentSidecarInstanceId;
      if (
        targetInstanceId === null ||
        isSidecarInstanceExited(targetInstanceId)
      ) {
        throw new Error(
          `[SIDECAR_INSTANCE_MISMATCH] Pi Sidecar 实例 #${targetInstanceId ?? 0} 不可用，已拒绝发送 prompt`
        );
      }
      const latestCfg = useAppStore.getState().providerConfig;
      const cfgRev = allocateNextConfigRevision();
      const cfgAck = await sendPiCommandWithAckMeta(
        buildConfigureCommand(latestCfg, cfgRev),
        15000,
        (data) =>
          validateConfigureAck(data, buildConfigureExpectation(latestCfg, cfgRev)),
        undefined,
        { expectedInstanceId: targetInstanceId }
      );
      if (!currentTurn()) return;
      const confirmedInstanceId = cfgAck.instanceId ?? targetInstanceId;
      const confirmedConfigRevision = cfgAck.data.configRevision;
      if (
        confirmedInstanceId === null ||
        isSidecarInstanceExited(confirmedInstanceId) ||
        agentRuntime.currentSidecarInstanceId !== confirmedInstanceId
      ) {
        throw new Error(
          `[SIDECAR_INSTANCE_MISMATCH] 已确认配置的 Sidecar 实例 #${confirmedInstanceId ?? 0} 已退出或变更，已拒绝向未配置的新实例发送 prompt`
        );
      }
      agentRuntime.toolBinding = { instanceId: confirmedInstanceId, documentKey };
      const promptAck = await sendPiCommandWithAckMeta(
        {
          type: "prompt",
          message: userPrompt,
          systemPrompt: buildSystemPrompt(),
          expectedConfigRevision: confirmedConfigRevision,
        },
        15000,
        (data) =>
          validatePromptAck(data, {
            configRevision: confirmedConfigRevision,
            mode: cfgAck.data.mode,
            model: cfgAck.data.model,
          }),
        undefined,
        {
          expectedInstanceId: confirmedInstanceId,
          onAckValidated: (_ackData, ackInstanceId) => {
            if (!currentTurn() || ackInstanceId !== confirmedInstanceId) {
              return;
            }
            promptStartedOnServer = true;
            agentRuntime.activeAssistantMsgId = assistantMsgId;
            agentRuntime.activeAssistantInstanceId = ackInstanceId;
            agentRuntime.needTurnParagraphBreak = false;
            agentRuntime.pendingNewAssistantBubble = false;
            const latestStore = useAppStore.getState();
            latestStore.updateMessage(assistantMsgId, { isStreaming: true });
            latestStore.setAgentRunning(true, `pi-${Date.now()}`);
          },
        }
      );
      if (!currentTurn()) return;
      const deliveredId = promptAck.instanceId ?? confirmedInstanceId;
      if (deliveredId !== confirmedInstanceId) {
        throw new Error(
          `[SIDECAR_INSTANCE_MISMATCH] prompt 投递目标实例 #${deliveredId} 与已确认配置的实例 #${confirmedInstanceId} 不一致`
        );
      }
      if (!promptStartedOnServer) {
        promptStartedOnServer = true;
        agentRuntime.activeAssistantMsgId = assistantMsgId;
        agentRuntime.activeAssistantInstanceId = deliveredId;
        agentRuntime.needTurnParagraphBreak = false;
        agentRuntime.pendingNewAssistantBubble = false;
        const latestStore = useAppStore.getState();
        latestStore.updateMessage(assistantMsgId, { isStreaming: true });
        latestStore.setAgentRunning(true, `pi-${Date.now()}`);
      }
    } catch (e) {
      if (!currentTurn()) return;
      const latestStore = useAppStore.getState();
      latestStore.updateMessage(assistantMsgId, {
        error: e instanceof Error ? e.message : String(e),
        isStreaming: false,
      });
      if (agentRuntime.activeAssistantMsgId === assistantMsgId) {
        agentRuntime.activeAssistantMsgId = null;
        agentRuntime.activeAssistantInstanceId = null;
      }
      if (promptStartedOnServer) {
        latestStore.setAgentRunning(false, null);
      }
    } finally {
      agentRuntime.promptStartInFlight = false;
    }
    return;
  }

  // Fallback path: browser preview mode (non-Tauri)
  const historyMsgs: ChatApiMessage[] = [
    { role: "system", content: buildSystemPrompt() },
    ...useAppStore
      .getState()
      .messages.filter((m) => m.id !== assistantMsgId && !m.error)
      .slice(-10)
      .map((m) => ({
        role: m.role as "user" | "assistant",
        content: m.content,
      })),
  ];

  const allToolLogs: ToolExecutionLog[] = [];
  let combinedText = "";

  try {
    for (let step = 0; step < 8; step++) {
      if (!currentTurn()) return;
      if (!useAppStore.getState().isAgentRunning && step > 0) break;

      const prefixText = combinedText ? `${combinedText}\n\n` : "";
      const turn = await runSingleLlmTurn(
        historyMsgs,
        (chunkText) => {
          if (!currentTurn()) return;
          useAppStore.getState().updateMessage(assistantMsgId, {
            content: `${prefixText}${chunkText}`,
          });
        },
        (partialTools) => {
          if (!currentTurn()) return;
          const liveLogs: ToolExecutionLog[] = partialTools.map((t) => ({
            id: t.id,
            name: t.name || "calling...",
            argsPreview: t.arguments.slice(0, 140),
            status: "running",
          }));
          useAppStore.getState().updateMessage(assistantMsgId, {
            tools: [...allToolLogs, ...liveLogs],
          });
        }
      );

      if (!currentTurn()) return;
      if (turn.content) {
        combinedText = `${prefixText}${turn.content}`;
      }

      if (turn.aborted) {
        useAppStore.getState().updateMessage(assistantMsgId, {
          content: combinedText || "（已停止生成）",
          isStreaming: false,
        });
        break;
      }

      if (turn.toolCalls.length === 0) {
        useAppStore.getState().updateMessage(assistantMsgId, {
          content: combinedText || "已完成处理。",
          tools: allToolLogs,
          isStreaming: false,
        });
        break;
      }

      historyMsgs.push({
        role: "assistant",
        content: turn.content || null,
        tool_calls: turn.toolCalls.map((tc) => ({
          id: tc.id,
          type: "function",
          function: { name: tc.name, arguments: tc.arguments },
        })),
      });

      for (const tc of turn.toolCalls) {
        if (!currentTurn() || !useAppStore.getState().isAgentRunning) return;
        const logIdx = allToolLogs.length;
        allToolLogs.push({
          id: tc.id,
          name: tc.name,
          argsPreview: tc.arguments.slice(0, 160),
          status: "running",
        });
        useAppStore.getState().updateMessage(assistantMsgId, {
          tools: [...allToolLogs],
        });

        const outcome = await executeTool(tc.name, tc.arguments);
        if (!currentTurn()) return;
        allToolLogs[logIdx] = {
          ...allToolLogs[logIdx],
          resultPreview: outcome.result.slice(0, 180),
          status: outcome.isError ? "error" : "done",
        };
        useAppStore.getState().updateMessage(assistantMsgId, {
          tools: [...allToolLogs],
        });

        historyMsgs.push({
          role: "tool",
          tool_call_id: tc.id,
          name: tc.name,
          content: outcome.result,
        });
      }

      historyMsgs[0] = { role: "system", content: buildSystemPrompt() };
    }
  } catch (e) {
    if (!currentTurn()) return;
    useAppStore.getState().updateMessage(assistantMsgId, {
      content: combinedText,
      tools: allToolLogs,
      isStreaming: false,
      error: String(e),
    });
  } finally {
    if (currentTurn()) {
      useAppStore.getState().setAgentRunning(false, null);
      useAppStore.getState().updateMessage(assistantMsgId, { isStreaming: false });
    }
  }
}
