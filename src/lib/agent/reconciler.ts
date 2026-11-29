import { useAppStore } from "../../store/useAppStore";
import { isModelApiProtocol } from "../providerUtils";
import { isTauriRuntime, piStartSidecar } from "../tauriBridge";
import type {
  ModelApiProtocol,
  PiSidecarExitEvent,
  ProviderMode,
  SessionSummary,
  ThinkingLevel,
} from "../../types/agent";
import {
  RpcCommandError,
  validateGetStateAck,
  validateListProvidersAck,
  validateListSessionsAck,
  type GetStateAckData,
  type PendingUnknownDeleteRecord,
  type ReconcileMetadata,
} from "./ackValidators";
import {
  agentRuntime,
  alignConfigRevisionFromServer,
  extractValidInstanceId,
  isSidecarInstanceExited,
  pendingConnTests,
  pendingReconcileCategories,
  pendingRpcCommands,
  pendingUnknownDeleteSessions,
  recordExitedSidecarInstance,
  timedOutRpcCommands,
} from "./runtimeState";
import { getCurrentDocKey, sendPiCommandWithAck } from "./rpcTransport";

export function applySessionsListToStore(sessions: SessionSummary[]): void {
  const store = useAppStore.getState();
  const curKey = getCurrentDocKey();
  const filtered = agentRuntime.lastSessionDocOnly
    ? sessions.filter((s) => s.docKey === curKey)
    : sessions;
  store.setSessions(filtered);
}

export function applyReconciledStateSnapshot(snap: GetStateAckData): void {
  alignConfigRevisionFromServer(
    Math.max(snap.configRevision, snap.maxSeenConfigRevision)
  );
  const store = useAppStore.getState();
  if (
    agentRuntime.inFlightSessionTransitions === 0 &&
    snap.sessionId &&
    snap.sessionId.trim()
  ) {
    store.setActiveSessionId(snap.sessionId);
  }
  if (
    !snap.isStreaming &&
    agentRuntime.activeAssistantMsgId !== null &&
    (agentRuntime.activeAssistantInstanceId === null ||
      agentRuntime.currentSidecarInstanceId === null ||
      agentRuntime.activeAssistantInstanceId === agentRuntime.currentSidecarInstanceId)
  ) {
    store.updateMessage(agentRuntime.activeAssistantMsgId, { isStreaming: false });
    agentRuntime.activeAssistantMsgId = null;
    agentRuntime.activeAssistantInstanceId = null;
    agentRuntime.needTurnParagraphBreak = false;
    agentRuntime.pendingNewAssistantBubble = false;
    store.setQueuedSteerCount(0);
    store.setAgentRunning(false, null);
  }

  if (agentRuntime.pendingUnknownConfigReconcile && snap.config) {
    const rawCfg = snap.config;
    const mode: ProviderMode | null =
      rawCfg.mode === "oauth" ||
      rawCfg.mode === "apikey" ||
      rawCfg.mode === "custom"
        ? rawCfg.mode
        : null;
    if (mode) {
      const prev = store.providerConfig;
      const cat = store.providerCatalog.find((p) => p.id === rawCfg.provider);
      const nextApi: ModelApiProtocol = isModelApiProtocol(rawCfg.api)
        ? rawCfg.api
        : prev.api;
      const nextThinking: ThinkingLevel =
        rawCfg.thinkingLevel === "off" ||
        rawCfg.thinkingLevel === "low" ||
        rawCfg.thinkingLevel === "medium" ||
        rawCfg.thinkingLevel === "high"
          ? rawCfg.thinkingLevel
          : prev.thinkingLevel;
      const preserveCustomKey =
        mode === "custom" &&
        prev.mode === "custom" &&
        prev.baseUrl.trim() === rawCfg.baseUrl.trim()
          ? prev.apiKey
          : "";
      const nextName =
        mode === "oauth"
          ? cat?.oauthName || cat?.name || prev.name
          : mode === "apikey"
          ? cat?.name || prev.name
          : prev.mode === "custom"
          ? prev.name
          : rawCfg.provider || "私有端点";

      store.setProviderConfig({
        ...prev,
        mode,
        id: rawCfg.provider || prev.id,
        name: nextName,
        api: nextApi,
        baseUrl: mode === "custom" ? rawCfg.baseUrl : "",
        apiKey: preserveCustomKey,
        model: rawCfg.model || prev.model,
        temperature: Number.isFinite(rawCfg.temperature)
          ? rawCfg.temperature
          : prev.temperature,
        thinkingLevel: nextThinking,
      });
    }
    agentRuntime.pendingUnknownConfigReconcile = false;
  }
}

export function scheduleStateReconcileAfterUnknownOutcome(
  affectedCommands: Iterable<string>,
  meta?: ReconcileMetadata
): void {
  if (!isTauriRuntime()) return;
  const cmds = new Set(affectedCommands);
  if (
    cmds.has("set_api_key") ||
    cmds.has("clear_api_key") ||
    cmds.has("logout") ||
    cmds.has("list_providers")
  ) {
    pendingReconcileCategories.add("providers");
  }
  if (
    cmds.has("configure") ||
    cmds.has("prompt") ||
    cmds.has("reset") ||
    cmds.has("load_session") ||
    cmds.has("delete_session")
  ) {
    pendingReconcileCategories.add("state");
    if (cmds.has("configure")) {
      agentRuntime.pendingUnknownConfigReconcile = true;
    }
  }
  if (
    cmds.has("delete_session") ||
    cmds.has("load_session") ||
    cmds.has("reset") ||
    cmds.has("list_sessions")
  ) {
    pendingReconcileCategories.add("sessions");
    if (meta?.pendingDelete) {
      pendingUnknownDeleteSessions.set(
        meta.pendingDelete.deletedSessionId,
        meta.pendingDelete
      );
    }
  }

  if (pendingReconcileCategories.size === 0 || agentRuntime.reconcileDrainRunning) {
    return;
  }

  agentRuntime.reconcileDrainRunning = true;
  let hadFatalError = false;
  void (async () => {
    try {
      while (pendingReconcileCategories.size > 0) {
        const batch = new Set(pendingReconcileCategories);
        pendingReconcileCategories.clear();

        if (agentRuntime.ensureListenersWired) { await agentRuntime.ensureListenersWired(); }
        let reconcileInstanceId = agentRuntime.currentSidecarInstanceId;
        if (
          reconcileInstanceId === null ||
          isSidecarInstanceExited(reconcileInstanceId) ||
          !useAppStore.getState().piSidecarStatus.running
        ) {
          const status = await piStartSidecar();
          if (
            typeof status.instanceId === "number" &&
            Number.isInteger(status.instanceId) &&
            status.instanceId > 0 &&
            (agentRuntime.currentSidecarInstanceId === null ||
              status.instanceId > agentRuntime.currentSidecarInstanceId)
          ) {
            agentRuntime.currentSidecarInstanceId = status.instanceId;
          }
          reconcileInstanceId = agentRuntime.currentSidecarInstanceId;
          useAppStore.getState().setPiSidecarStatus(status);
        }

        if (batch.has("providers")) {
          try {
            await sendPiCommandWithAck(
              { type: "list_providers" },
              15000,
              validateListProvidersAck,
              undefined,
              {
                isReconcile: true,
                expectedInstanceId: reconcileInstanceId,
              }
            );
          } catch (err) {
            console.warn(
              "[agentEngine] Reconcile list_providers failed (bounded, no self-loop):",
              err
            );
          }
        }

        let reconciledStateSnap: GetStateAckData | null = null;
        if (batch.has("state") || pendingUnknownDeleteSessions.size > 0) {
          try {
            reconciledStateSnap = await sendPiCommandWithAck(
              { type: "get_state" },
              15000,
              validateGetStateAck,
              undefined,
              {
                isReconcile: true,
                expectedInstanceId: reconcileInstanceId,
              }
            );
            applyReconciledStateSnapshot(reconciledStateSnap);
            if (reconcileInstanceId !== null) {
              agentRuntime.wiredRevisionAlignedInstanceId = reconcileInstanceId;
            }
          } catch (err) {
            console.warn(
              "[agentEngine] Reconcile get_state failed (bounded, no self-loop):",
              err
            );
          }
        }

        if (batch.has("sessions") || pendingUnknownDeleteSessions.size > 0) {
          const st = useAppStore.getState();
          const workspacesToQuery = new Set<string>();
          if (st.workspacePath) {
            workspacesToQuery.add(st.workspacePath);
          }
          for (const rec of pendingUnknownDeleteSessions.values()) {
            if (rec.workspacePath) {
              workspacesToQuery.add(rec.workspacePath);
            }
          }

          if (workspacesToQuery.size === 0 && reconciledStateSnap !== null) {
            pendingUnknownDeleteSessions.clear();
          }

          for (const wsPath of workspacesToQuery) {
            const pendingForWs = Array.from(
              pendingUnknownDeleteSessions.values()
            ).filter((r) => r.workspacePath === wsPath);
            const requireUnfiltered = pendingForWs.length > 0;
            try {
              const listSnap = await sendPiCommandWithAck(
                {
                  type: "list_sessions",
                  workspacePath: wsPath,
                  docKey: requireUnfiltered
                    ? null
                    : agentRuntime.lastSessionDocOnly
                    ? getCurrentDocKey()
                    : null,
                  ...(requireUnfiltered ? { unfiltered: true } : {}),
                },
                15000,
                (data) => validateListSessionsAck(data, { requireUnfiltered }),
                undefined,
                {
                  isReconcile: true,
                  expectedInstanceId: reconcileInstanceId,
                }
              );

              if (wsPath === useAppStore.getState().workspacePath) {
                applySessionsListToStore(listSnap.sessions);
              }

              // Authoritatively reconcile pending deletes ONLY when BOTH
              // get_state succeeded (`reconciledStateSnap !== null`) AND
              // authoritative unfiltered list_sessions succeeded!
              if (pendingForWs.length > 0 && reconciledStateSnap !== null) {
                for (const record of pendingForWs) {
                  pendingUnknownDeleteSessions.delete(record.deletedSessionId);
                  const stillExists = listSnap.sessions.some(
                    (s) => s.sessionId === record.deletedSessionId
                  );
                  if (!stillExists) {
                    const latest = useAppStore.getState();
                    const wasActiveDeleted =
                      record.previousActiveSessionId ===
                        record.deletedSessionId ||
                      latest.activeSessionId === record.deletedSessionId;
                    if (
                      wasActiveDeleted &&
                      agentRuntime.sessionTransitionGeneration === record.generation
                    ) {
                      agentRuntime.activeAssistantMsgId = null;
                      agentRuntime.activeAssistantInstanceId = null;
                      agentRuntime.needTurnParagraphBreak = false;
                      agentRuntime.pendingNewAssistantBubble = false;
                      latest.setQueuedSteerCount(0);
                      latest.setAgentRunning(false, null);
                      const nextActiveId =
                        reconciledStateSnap.sessionId &&
                        reconciledStateSnap.sessionId !==
                          record.deletedSessionId
                          ? reconciledStateSnap.sessionId
                          : latest.activeSessionId === record.deletedSessionId
                          ? null
                          : latest.activeSessionId;
                      latest.setActiveSessionId(nextActiveId);
                      latest.setMessages([]);
                    }
                  }
                }
              } else if (
                pendingForWs.length > 0 &&
                reconciledStateSnap === null
              ) {
                console.warn(
                  "[agentEngine] Reconcile get_state unavailable; preserving pendingUnknownDeleteSessions until both get_state and unfiltered list_sessions succeed"
                );
              }
            } catch (err) {
              // Preserve pendingUnknownDeleteSessions when list_sessions fails!
              console.warn(
                "[agentEngine] Reconcile list_sessions failed (preserving pending deletes):",
                err
              );
            }
          }
        }
      }
    } catch (err) {
      hadFatalError = true;
      console.warn(
        "[agentEngine] Failed to reconcile real state after sidecar disconnect/timeout:",
        err
      );
    } finally {
      agentRuntime.reconcileDrainRunning = false;
      // If another category arrived right before exit, re-enter drain immediately
      if (!hadFatalError && pendingReconcileCategories.size > 0) {
        scheduleStateReconcileAfterUnknownOutcome([]);
      }
    }
  })();
}

export function handlePiSidecarExit(ev: PiSidecarExitEvent): void {
  const exitedInstanceId = extractValidInstanceId(
    ev as unknown as Record<string, unknown>
  );
  if (exitedInstanceId !== null) {
    recordExitedSidecarInstance(exitedInstanceId);
    if (
      agentRuntime.wiredRevisionAlignedInstanceId !== null &&
      agentRuntime.wiredRevisionAlignedInstanceId <= exitedInstanceId
    ) {
      agentRuntime.wiredRevisionAlignedInstanceId = null;
    }
  }
  const reason = ev.reason || "Sidecar 连接已断开";
  const store = useAppStore.getState();

  const isCurrentOrNewer =
    exitedInstanceId === null ||
    agentRuntime.currentSidecarInstanceId === null ||
    exitedInstanceId >= agentRuntime.currentSidecarInstanceId;

  if (isCurrentOrNewer) {
    store.setPiSidecarStatus({
      ...store.piSidecarStatus,
      running: false,
      instanceId: exitedInstanceId ?? store.piSidecarStatus.instanceId,
      lastError: ev.lastError || reason,
    });
  }

  // Only abort the active assistant stream if it belonged to the exited (or
  // older) instance; a late exit from instance #1 MUST NEVER abort instance #2!
  const activeStreamBelongsToExitedInstance =
    agentRuntime.activeAssistantMsgId !== null &&
    (exitedInstanceId === null ||
      agentRuntime.activeAssistantInstanceId === null ||
      agentRuntime.activeAssistantInstanceId <= exitedInstanceId);

  if (activeStreamBelongsToExitedInstance && agentRuntime.activeAssistantMsgId) {
    store.updateMessage(agentRuntime.activeAssistantMsgId, {
      error: `Pi Sidecar 连接已断开 (${reason})`,
      isStreaming: false,
    });
    agentRuntime.activeAssistantMsgId = null;
    agentRuntime.activeAssistantInstanceId = null;
    agentRuntime.needTurnParagraphBreak = false;
    agentRuntime.pendingNewAssistantBubble = false;
    store.setQueuedSteerCount(0);
    store.setAgentRunning(false, null);
  }

  // Prune stale timed-out trackers belonging to the exited instance
  for (const [reqId, entry] of Array.from(timedOutRpcCommands.entries())) {
    if (
      exitedInstanceId === null ||
      entry.instanceId === null ||
      entry.instanceId <= exitedInstanceId
    ) {
      timedOutRpcCommands.delete(reqId);
    }
  }

  const affectedCommands = new Set<string>();
  const affectedDeletes: PendingUnknownDeleteRecord[] = [];
  for (const [reqId, waiter] of Array.from(pendingRpcCommands.entries())) {
    if (waiter.deliveryState !== "delivered") {
      // Command hasn't resolved its delivered instanceId from Rust yet;
      // its post-delivery check against `isSidecarInstanceExited` will handle it.
      continue;
    }
    if (
      exitedInstanceId === null ||
      waiter.instanceId === null ||
      waiter.instanceId <= exitedInstanceId
    ) {
      globalThis.clearTimeout(waiter.timer);
      pendingRpcCommands.delete(reqId);
      if (!waiter.isReconcile) {
        affectedCommands.add(waiter.command);
        if (waiter.meta?.pendingDelete) {
          affectedDeletes.push(waiter.meta.pendingDelete);
        }
      }
      waiter.reject(
        new RpcCommandError(
          "unknown_disconnected",
          waiter.command,
          reqId,
          exitedInstanceId ?? waiter.instanceId,
          `Pi Sidecar 实例 #${exitedInstanceId ?? waiter.instanceId ?? 0} 已断开 (${reason})，指令 ${waiter.command} 的真实提交状态未知，已触发状态核对`
        )
      );
    }
  }

  for (const [reqId, waiter] of Array.from(pendingConnTests.entries())) {
    if (waiter.deliveryState !== "delivered") {
      continue;
    }
    if (
      exitedInstanceId === null ||
      waiter.instanceId === null ||
      waiter.instanceId <= exitedInstanceId
    ) {
      globalThis.clearTimeout(waiter.timer);
      pendingConnTests.delete(reqId);
      waiter.resolve({
        ok: false,
        message: `Pi Sidecar 连接已断开 (${reason})`,
      });
    }
  }

  for (const pendingDel of affectedDeletes) {
    pendingUnknownDeleteSessions.set(pendingDel.deletedSessionId, pendingDel);
  }
  if (affectedCommands.size > 0) {
    scheduleStateReconcileAfterUnknownOutcome(affectedCommands);
  }
}


agentRuntime.scheduleReconcile = scheduleStateReconcileAfterUnknownOutcome;
