import { useAppStore } from "../../store/useAppStore";
import {
  completeLegacyBuiltinMigration,
  DEFAULT_PROVIDER_CONFIG,
  getCatalogModelsForMode,
  isLegacyProviderMigrationPending,
} from "../providerCatalog";
import { isProviderConfigReady } from "../providerUtils";
import type {
  AgentMessage,
  ProviderCatalogItem,
  ProviderConfig,
  ProviderMode,
  RestoredUiMessage,
} from "../../types/agent";
import {
  isPlainRecord,
  RpcCommandError,
  validateConfigureAck,
  validateGetStateAck,
  validateSessionSummaryList,
  type InFlightLoadSessionOp,
} from "./ackValidators";
import { handleAuthAndCompactionEvent } from "./authEventHandler";
import {
  applyReconciledStateSnapshot,
  applySessionsListToStore,
  scheduleStateReconcileAfterUnknownOutcome,
} from "./reconciler";
import {
  buildConfigureCommand,
  buildConfigureExpectation,
  sendPiCommandWithAck,
} from "./rpcTransport";
import {
  acceptInboundSidecarInstance,
  agentRuntime,
  alignConfigRevisionFromServer,
  allocateNextConfigRevision,
  getProviderConfigSignature,
  inFlightLoadSessionOps,
  pendingRpcCommands,
  readRawSavedProviderConfig,
  timedOutRpcCommands,
} from "./runtimeState";
import { handleStreamEvent } from "./streamHandler";

export function handlePiRpcEvent(ev: Record<string, unknown>): void {
  const evInstanceId = acceptInboundSidecarInstance(ev);
  if (evInstanceId === null) {
    return;
  }

  const store = useAppStore.getState();
  const evType = String(ev.type ?? "");

  if (evType === "ready" || evType === "state") {
    store.setPiSidecarStatus({
      ...store.piSidecarStatus,
      running: true,
      instanceId: evInstanceId,
      lastError: undefined,
    });
    if (evType === "state") {
      alignConfigRevisionFromServer(ev.configRevision);
      alignConfigRevisionFromServer(ev.maxSeenConfigRevision);
      if (
        agentRuntime.inFlightSessionTransitions === 0 &&
        typeof ev.sessionId === "string" &&
        ev.sessionId
      ) {
        store.setActiveSessionId(ev.sessionId);
      }
      if (agentRuntime.pendingUnknownConfigReconcile && isPlainRecord(ev.config)) {
        try {
          applyReconciledStateSnapshot(validateGetStateAck(ev));
        } catch {
          // Wait for explicit get_state ACK if partial state event lacked fields
        }
      }
    }
    return;
  }

  if (evType === "sessions_list") {
    try {
      const sessions = validateSessionSummaryList(ev.sessions, "sessions_list");
      applySessionsListToStore(sessions);
    } catch (err) {
      console.warn("[agentEngine] Ignored malformed sessions_list event:", err);
    }
    return;
  }

  if (evType === "session_loaded") {
    const sessionId =
      typeof ev.sessionId === "string" && ev.sessionId.trim()
        ? ev.sessionId
        : null;
    const evReqId =
      typeof ev.requestId === "string" && ev.requestId.trim()
        ? ev.requestId
        : null;
    let matchedOp: InFlightLoadSessionOp | undefined = evReqId
      ? inFlightLoadSessionOps.get(evReqId)
      : undefined;
    if (!matchedOp && sessionId) {
      for (const op of inFlightLoadSessionOps.values()) {
        if (
          op.sessionId === sessionId &&
          (op.instanceId === null || op.instanceId === evInstanceId)
        ) {
          if (!matchedOp || op.generation > matchedOp.generation) {
            matchedOp = op;
          }
        }
      }
    }
    // User-intent generation is ONLY incremented when a user initiates a session
    // transition — NEVER by a `session_loaded` notification. Drop stale loads!
    if (
      !sessionId ||
      !matchedOp ||
      matchedOp.generation !== agentRuntime.sessionTransitionGeneration
    ) {
      return;
    }
    const restored = Array.isArray(ev.messages)
      ? (ev.messages as RestoredUiMessage[])
      : [];
    const uiMessages: AgentMessage[] = restored.map((m) => ({
      id: m.id,
      role: m.role,
      content: m.content,
      ...(m.thinking ? { thinking: m.thinking } : {}),
      timestamp: m.timestamp,
      isStreaming: false,
    }));
    agentRuntime.activeAssistantMsgId = null;
    agentRuntime.activeAssistantInstanceId = null;
    agentRuntime.needTurnParagraphBreak = false;
    agentRuntime.pendingNewAssistantBubble = false;
    store.setAgentRunning(false, null);
    store.setQueuedSteerCount(0);
    store.setActiveSessionId(sessionId);
    store.setMessages(uiMessages);
    return;
  }

  if (evType === "command_result") {
    const reqId = typeof ev.requestId === "string" ? ev.requestId : "";
    const waiter = reqId ? pendingRpcCommands.get(reqId) : undefined;
    if (waiter) {
      // Strictly reject/ignore ACKs coming from a different sidecar instance!
      if (waiter.instanceId !== null && evInstanceId !== waiter.instanceId) {
        return;
      }
      globalThis.clearTimeout(waiter.timer);
      pendingRpcCommands.delete(reqId);
      if (typeof ev.ok !== "boolean") {
        if (!waiter.isReconcile) {
          scheduleStateReconcileAfterUnknownOutcome(
            [waiter.command],
            waiter.meta
          );
        }
        waiter.reject(
          new RpcCommandError(
            "unknown_invalid_ack",
            waiter.command,
            reqId,
            evInstanceId,
            `Pi Sidecar 返回了无效的 command_result ACK（缺少布尔 ok 字段）`
          )
        );
        return;
      }
      // Require `ev.command` to be present and EXACTLY match the expected command!
      if (typeof ev.command !== "string" || ev.command !== waiter.command) {
        if (!waiter.isReconcile) {
          scheduleStateReconcileAfterUnknownOutcome(
            [waiter.command],
            waiter.meta
          );
        }
        waiter.reject(
          new RpcCommandError(
            "unknown_invalid_ack",
            waiter.command,
            reqId,
            evInstanceId,
            `Pi Sidecar 返回的 command_result 指令名缺失或不匹配（期望 ${waiter.command}，收到 ${String(
              ev.command
            )}）`
          )
        );
        return;
      }
      if (ev.ok) {
        if (waiter.validateData) {
          try {
            const validated = waiter.validateData(ev.data);
            if (
              waiter.command === "configure" &&
              isPlainRecord(validated) &&
              typeof validated.configRevision === "number"
            ) {
              alignConfigRevisionFromServer(validated.configRevision);
            }
            waiter.onAckValidated?.(validated, evInstanceId);
            waiter.resolve({ data: validated, instanceId: evInstanceId });
          } catch (validationErr) {
            if (!waiter.isReconcile) {
              scheduleStateReconcileAfterUnknownOutcome(
                [waiter.command],
                waiter.meta
              );
            }
            waiter.reject(
              new RpcCommandError(
                "unknown_invalid_ack",
                waiter.command,
                reqId,
                evInstanceId,
                `Pi Sidecar 返回了不符合契约的 ${waiter.command} ACK 数据${
                  waiter.isReconcile ? "（重查中止）" : "（已触发状态重查）"
                }：${
                  validationErr instanceof Error
                    ? validationErr.message
                    : String(validationErr)
                }`
              )
            );
          }
        } else {
          waiter.resolve({ data: ev.data, instanceId: evInstanceId });
        }
      } else {
        waiter.reject(
          new RpcCommandError(
            "rejected",
            waiter.command,
            reqId,
            evInstanceId,
            String(ev.error || `Pi Sidecar 指令 ${waiter.command} 执行失败`)
          )
        );
      }
      return;
    }

    // Late ACK arriving after a timeout on the same instance -> re-reconcile
    // post-commit state so UI converges even if the first reconcile ran early!
    const lateEntry = reqId ? timedOutRpcCommands.get(reqId) : undefined;
    if (
      lateEntry &&
      (lateEntry.instanceId === null || lateEntry.instanceId === evInstanceId)
    ) {
      timedOutRpcCommands.delete(reqId);
      if (!lateEntry.isReconcile) {
        scheduleStateReconcileAfterUnknownOutcome(
          [lateEntry.command],
          lateEntry.meta
        );
      }
    }
    return;
  }

  if (evType === "providers_catalog") {
    const providers = (ev.providers as ProviderCatalogItem[]) ?? [];
    const authFilePath = String(ev.authFilePath ?? "");
    const authStoreError =
      typeof ev.authStoreError === "string" && ev.authStoreError.trim()
        ? ev.authStoreError.trim()
        : null;
    store.setProviderCatalog(providers, authFilePath);

    if (authStoreError && authStoreError !== agentRuntime.lastReportedAuthStoreError) {
      agentRuntime.lastReportedAuthStoreError = authStoreError;
      store.showToast(
        "error",
        `本地凭证文件 auth.json 读取失败（已禁止覆盖原文件）：${authStoreError}`
      );
    } else if (!authStoreError) {
      agentRuntime.lastReportedAuthStoreError = null;
    }

    const rawSaved = readRawSavedProviderConfig();

    // Complete deferred legacy "builtin" migration once provider catalog arrives
    if (rawSaved) {
      if (
        !agentRuntime.legacyMigrationInFlight &&
        agentRuntime.activeManualConfigureCount === 0 &&
        isLegacyProviderMigrationPending(rawSaved, DEFAULT_PROVIDER_CONFIG)
      ) {
        agentRuntime.legacyMigrationInFlight = true;
        const expectedActVer = agentRuntime.configActivationVersion;
        const expectedUserIntentVer = agentRuntime.userConfigIntentVersion;
        const expectedSig = getProviderConfigSignature(store.providerConfig);
        const migratedCfg = completeLegacyBuiltinMigration(
          store.providerConfig,
          providers
        );
        const migratedRev = allocateNextConfigRevision();
        void sendPiCommandWithAck(
          buildConfigureCommand(migratedCfg, migratedRev),
          15000,
          (data) =>
            validateConfigureAck(
              data,
              buildConfigureExpectation(migratedCfg, migratedRev)
            ),
          undefined,
          { expectedInstanceId: evInstanceId }
        )
          .then(() => {
            const latest = useAppStore.getState();
            if (
              agentRuntime.configActivationVersion !== expectedActVer ||
              agentRuntime.userConfigIntentVersion !== expectedUserIntentVer ||
              getProviderConfigSignature(latest.providerConfig) !== expectedSig
            ) {
              return;
            }
            latest.setProviderConfig(migratedCfg);
          })
          .catch((err) => {
            useAppStore
              .getState()
              .showToast(
                "error",
                `旧版模型配置迁移同步失败: ${
                  err instanceof Error ? err.message : String(err)
                }`
              );
          })
          .finally(() => {
            agentRuntime.legacyMigrationInFlight = false;
          });
      }
      return;
    }

    // First launch (no explicit config saved): auto-adopt ONLY already-logged-in
    // OAuth subscription, stored real API key, or genuine env API key (never ambient ADC/role or env-only stored config)
    if (
      agentRuntime.activeManualConfigureCount === 0 &&
      agentRuntime.userConfigIntentVersion === 0 &&
      !isProviderConfigReady(store.providerConfig, providers, true)
    ) {
      const firstOAuth = providers.find(
        (p) => p.oauthAuthenticated && p.oauthModels.length > 0
      );
      const firstApiKey = providers.find(
        (p) =>
          (p.hasStoredApiKey || Boolean(p.envApiKeySource)) &&
          p.apiKeyAuthenticated &&
          p.apiKeyModels.length > 0
      );
      const chosen = firstOAuth ?? firstApiKey;
      if (chosen) {
        const nextMode: ProviderMode = firstOAuth ? "oauth" : "apikey";
        const channelModels = getCatalogModelsForMode(chosen, nextMode);
        const m = channelModels[0];
        if (m) {
          const expectedActVer = agentRuntime.configActivationVersion;
          const expectedUserIntentVer = agentRuntime.userConfigIntentVersion;
          const expectedSig = getProviderConfigSignature(store.providerConfig);
          const nextCfg: ProviderConfig = {
            ...store.providerConfig,
            mode: nextMode,
            id: chosen.id,
            name:
              nextMode === "oauth"
                ? chosen.oauthName || chosen.name
                : chosen.name,
            api: m.api,
            baseUrl: "",
            apiKey: "",
            model: m.id,
          };
          const autoAdoptRev = allocateNextConfigRevision();
          void sendPiCommandWithAck(
            buildConfigureCommand(nextCfg, autoAdoptRev),
            15000,
            (data) =>
              validateConfigureAck(
                data,
                buildConfigureExpectation(nextCfg, autoAdoptRev)
              ),
            undefined,
            { expectedInstanceId: evInstanceId }
          )
            .then(() => {
              const latest = useAppStore.getState();
              if (
                agentRuntime.configActivationVersion !== expectedActVer ||
                agentRuntime.userConfigIntentVersion !== expectedUserIntentVer ||
                getProviderConfigSignature(latest.providerConfig) !== expectedSig
              ) {
                return;
              }
              latest.setProviderConfig(nextCfg);
            })
            .catch((err) => {
              console.warn(
                "[agentEngine] Auto-adopt provider configure rejected:",
                err
              );
            });
        }
      }
    }
    return;
  }


  if (handleAuthAndCompactionEvent(ev, evType, evInstanceId, store)) {
    return;
  }

  handleStreamEvent(ev, evType, store);
}
