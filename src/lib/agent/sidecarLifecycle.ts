import { useAppStore } from "../../store/useAppStore";
import {
  isTauriRuntime,
  piSendCommand,
  piStartSidecar,
  subscribePiAgentEvent,
  subscribePiSidecarExit,
  subscribePiToolRequest,
} from "../tauri";
import {
  validateConfigureAck,
  validateGetStateAck,
} from "./ackValidators";
import { handlePiSidecarExit } from "./reconciler";
import { handlePiRpcEvent } from "./rpcEventRouter";
import {
  buildConfigureCommand,
  buildConfigureExpectation,
  getCurrentDocKey,
  sendPiCommandWithAck,
} from "./rpcTransport";
import {
  acceptInboundSidecarInstance,
  agentRuntime,
  toolDocumentKey,
  alignConfigRevisionFromServer,
  allocateNextConfigRevision,
  isSidecarInstanceExited,
  isStoredLegacyMigrationPending,
} from "./runtimeState";
import { executeTool } from "./toolRegistry";
import { toolErr } from "./executors/shared";
import { STALE_WRITING_ERROR } from "../writingPolicy";

export async function ensurePiListenersWired(): Promise<void> {
  if (!isTauriRuntime()) return;
  if (agentRuntime.listenersWiredPromise) return agentRuntime.listenersWiredPromise;

  agentRuntime.listenersWiredPromise = (async () => {
    const unlisteners: Array<() => void> = [];
    try {
      unlisteners.push(
        await subscribePiToolRequest(async (req) => {
          const reqInstanceId = acceptInboundSidecarInstance(
            req as unknown as Record<string, unknown>
          );
          if (reqInstanceId === null) {
            return;
          }

          try {
            // A posted event can outlive the document even on the same
            // Sidecar instance. Resolve its host call without entering the
            // next document, including for tools without revision arguments.
            const generation = agentRuntime.sessionTransitionGeneration;
            const binding = agentRuntime.toolBinding;
            const current = () => agentRuntime.sessionTransitionGeneration === generation &&
              (!binding || (binding.instanceId === reqInstanceId &&
                binding.documentKey === toolDocumentKey(useAppStore.getState())));
            const stale = () => toolErr({ error: STALE_WRITING_ERROR });
            const result = agentRuntime.inFlightSessionTransitions > 0 || !current()
              ? stale()
              : await executeTool(req.name, JSON.stringify(req.args ?? {}));
            const outcome = current() ? result : stale();
            // Re-check instance before replying so a slow tool call from an exited
            // or superseded instance NEVER delivers a result to a restarted instance.
            if (
              isSidecarInstanceExited(reqInstanceId) ||
              agentRuntime.currentSidecarInstanceId !== reqInstanceId
            ) {
              return;
            }
            await piSendCommand(
              {
                type: "tool_call_result",
                callId: req.callId,
                result: outcome.result,
                isError: outcome.isError,
              },
              reqInstanceId
            );
          } catch (err) {
            if (
              isSidecarInstanceExited(reqInstanceId) ||
              agentRuntime.currentSidecarInstanceId !== reqInstanceId
            ) {
              return;
            }
            try {
              await piSendCommand(
                {
                  type: "tool_call_result",
                  callId: req.callId,
                  result: JSON.stringify({ error: String(err) }),
                  isError: true,
                },
                reqInstanceId
              );
            } catch (sendErr) {
              console.warn(
                `[agentEngine] Dropped tool_call_result for instance #${reqInstanceId}:`,
                sendErr
              );
            }
          }
        })
      );

      unlisteners.push(
        await subscribePiAgentEvent((ev) => {
          handlePiRpcEvent(ev as unknown as Record<string, unknown>);
        })
      );

      unlisteners.push(
        await subscribePiSidecarExit((ev) => {
          handlePiSidecarExit(ev);
        })
      );
    } catch (err) {
      // Roll back every already-registered listener if partial wiring fails
      for (const unlisten of unlisteners) {
        try {
          unlisten();
        } catch (cleanupErr) {
          console.warn(
            "[agentEngine] Failed to rollback Pi sidecar listener:",
            cleanupErr
          );
        }
      }
      throw err;
    }
  })().catch((err) => {
    agentRuntime.listenersWiredPromise = null;
    throw err;
  });

  return agentRuntime.listenersWiredPromise;
}

export async function ensurePiSidecarWired(opts?: {
  skipInitialConfigure?: boolean;
}): Promise<void> {
  if (!isTauriRuntime()) return;
  if (
    agentRuntime.listenersWiredPromise &&
    useAppStore.getState().piSidecarStatus.running &&
    agentRuntime.currentSidecarInstanceId !== null &&
    !isSidecarInstanceExited(agentRuntime.currentSidecarInstanceId)
  ) {
    await agentRuntime.listenersWiredPromise;
    if (agentRuntime.wiredRevisionAlignedInstanceId === agentRuntime.currentSidecarInstanceId) {
      return;
    }
    if (!agentRuntime.startSidecarPromise) {
      const targetId = agentRuntime.currentSidecarInstanceId;
      const stateSnap = await sendPiCommandWithAck(
        { type: "get_state" },
        15000,
        validateGetStateAck,
        undefined,
        {
          isReconcile: true,
          expectedInstanceId: targetId,
        }
      );
      alignConfigRevisionFromServer(
        Math.max(stateSnap.configRevision, stateSnap.maxSeenConfigRevision)
      );
      agentRuntime.wiredRevisionAlignedInstanceId = targetId;
      return;
    }
  }
  if (agentRuntime.startSidecarPromise) return agentRuntime.startSidecarPromise;

  const startupUserIntentVersion = agentRuntime.userConfigIntentVersion;
  agentRuntime.startSidecarPromise = (async () => {
    await ensurePiListenersWired();

    const status = await piStartSidecar();
    const startedInstanceId =
      typeof status.instanceId === "number" &&
      Number.isInteger(status.instanceId) &&
      status.instanceId > 0
        ? status.instanceId
        : null;
    if (
      startedInstanceId !== null &&
      (agentRuntime.currentSidecarInstanceId === null ||
        startedInstanceId > agentRuntime.currentSidecarInstanceId)
    ) {
      agentRuntime.currentSidecarInstanceId = startedInstanceId;
    }
    const targetInstanceId = startedInstanceId ?? agentRuntime.currentSidecarInstanceId;
    useAppStore.getState().setPiSidecarStatus(status);

    // Instance-level revision handshake: align local agentRuntime.configRevisionCounter with
    // backend's maxSeenConfigRevision BEFORE issuing any configure command
    // (handles frontend reload reconnecting to an already-running Sidecar,
    // including after prior failed configure attempts raised latestRequestedConfigRevision!).
    if (targetInstanceId !== null) {
      const stateSnap = await sendPiCommandWithAck(
        { type: "get_state" },
        15000,
        validateGetStateAck,
        undefined,
        {
          isReconcile: true,
          expectedInstanceId: targetInstanceId,
        }
      );
      alignConfigRevisionFromServer(
        Math.max(stateSnap.configRevision, stateSnap.maxSeenConfigRevision)
      );
      agentRuntime.wiredRevisionAlignedInstanceId = targetInstanceId;
      if (
        agentRuntime.inFlightSessionTransitions === 0 &&
        !useAppStore.getState().activeSessionId &&
        stateSnap.sessionId &&
        stateSnap.sessionId.trim()
      ) {
        useAppStore.getState().setActiveSessionId(stateSnap.sessionId);
      }
    }

    // Startup recovery MUST NEVER override an explicit manual user config intent
    // or send ambiguous legacy configs before catalog migration finishes.
    const shouldSkipInitialConfigure =
      Boolean(opts?.skipInitialConfigure) ||
      agentRuntime.activeManualConfigureCount > 0 ||
      agentRuntime.userConfigIntentVersion !== startupUserIntentVersion ||
      isStoredLegacyMigrationPending();

    if (!shouldSkipInitialConfigure) {
      try {
        const initCfg = useAppStore.getState().providerConfig;
        const initRev = allocateNextConfigRevision();
        await sendPiCommandWithAck(
          buildConfigureCommand(initCfg, initRev),
          15000,
          (data) =>
            validateConfigureAck(
              data,
              buildConfigureExpectation(initCfg, initRev)
            ),
          undefined,
          { expectedInstanceId: targetInstanceId }
        );
      } catch (err) {
        useAppStore
          .getState()
          .showToast(
            "error",
            `初始模型配置未能激活，请在设置中确认：${
              err instanceof Error ? err.message : String(err)
            }`
          );
      }
    }
    const ws = useAppStore.getState().workspacePath;
    if (ws) {
      await piSendCommand(
        {
          type: "list_sessions",
          workspacePath: ws,
          docKey: agentRuntime.lastSessionDocOnly ? getCurrentDocKey() : null,
        },
        targetInstanceId
      );
    }
  })()
    .catch((err) => {
      useAppStore.getState().setPiSidecarStatus({
        running: false,
        ...(agentRuntime.currentSidecarInstanceId !== null
          ? { instanceId: agentRuntime.currentSidecarInstanceId }
          : {}),
        lastError: String(err),
      });
      throw err;
    })
    .finally(() => {
      agentRuntime.startSidecarPromise = null;
    });

  return agentRuntime.startSidecarPromise;
}

export async function initPiSidecar(): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await ensurePiSidecarWired();
  } catch (err) {
    useAppStore
      .getState()
      .showToast("error", `Pi Agent 后端启动失败: ${String(err)}`);
  }
}


agentRuntime.ensureListenersWired = ensurePiListenersWired;
