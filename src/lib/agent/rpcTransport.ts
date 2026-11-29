import { useAppStore } from "../../store/useAppStore";
import { piSendCommand } from "../tauriBridge";
import type { ProviderConfig, RpcCommand } from "../../types/agent";
import {
  RpcCommandError,
  type ConfigureAckExpectation,
  type ReconcileMetadata,
} from "./ackValidators";
import {
  agentRuntime,
  allocateNextConfigRevision,
  isSidecarInstanceExited,
  pendingRpcCommands,
  timedOutRpcCommands,
} from "./runtimeState";

export interface SendPiCommandAckOptions<T = unknown> {
  isReconcile?: boolean;
  expectedInstanceId?: number | null;
  onRequestCreated?: (requestId: string) => void;
  onAckValidated?: (data: T, instanceId: number) => void;
}

export function sendPiCommandWithAckMeta<T = unknown>(
  cmd: RpcCommand,
  timeoutMs = 15000,
  validateData?: (data: unknown) => T,
  meta?: ReconcileMetadata,
  opts?: SendPiCommandAckOptions<T>
): Promise<{ data: T; instanceId: number | null }> {
  const requestId = `rpc-${cmd.type}-${Date.now()}-${++agentRuntime.rpcRequestCounter}`;
  const isReconcile = Boolean(opts?.isReconcile);
  const targetExpectedInstanceId =
    opts && "expectedInstanceId" in opts
      ? opts.expectedInstanceId ?? null
      : agentRuntime.currentSidecarInstanceId;
  opts?.onRequestCreated?.(requestId);

  return new Promise<{ data: T; instanceId: number | null }>((resolve, reject) => {
    const waiter = {
      command: cmd.type,
      instanceId: targetExpectedInstanceId as number | null,
      deliveryState: "pending" as "pending" | "delivered",
      isReconcile,
      meta,
      validateData: validateData as ((data: unknown) => unknown) | undefined,
      onAckValidated: opts?.onAckValidated as
        | ((data: unknown, instanceId: number) => void)
        | undefined,
      resolve: (res: { data: unknown; instanceId: number | null }) =>
        resolve({ data: res.data as T, instanceId: res.instanceId }),
      reject,
      timer: globalThis.setTimeout(() => {
        pendingRpcCommands.delete(requestId);
        // Track timed-out command so a late ACK on the same instance can
        // trigger post-commit reconciliation instead of being silently dropped.
        const now = Date.now();
        for (const [k, v] of Array.from(timedOutRpcCommands.entries())) {
          if (now - v.recordedAt > 60_000) timedOutRpcCommands.delete(k);
        }
        timedOutRpcCommands.set(requestId, {
          command: cmd.type,
          instanceId: waiter.instanceId,
          isReconcile,
          meta,
          recordedAt: now,
        });
        if (!isReconcile) {
          agentRuntime.scheduleReconcile?.([cmd.type], meta);
        }
        reject(
          new RpcCommandError(
            "unknown_timeout",
            cmd.type,
            requestId,
            waiter.instanceId,
            `Pi Sidecar 指令 ${cmd.type} 等待确认超时 (${timeoutMs}ms)，操作可能已在后台提交，正在重新核对真实状态`
          )
        );
      }, timeoutMs),
    };

    pendingRpcCommands.set(requestId, waiter);

    void piSendCommand(
      { ...cmd, requestId } as RpcCommand,
      targetExpectedInstanceId
    ).then(
      (deliveredId) => {
        const resolvedId =
          typeof deliveredId === "number" &&
          Number.isInteger(deliveredId) &&
          deliveredId > 0
            ? deliveredId
            : targetExpectedInstanceId ?? agentRuntime.currentSidecarInstanceId;
        if (
          resolvedId !== null &&
          !isSidecarInstanceExited(resolvedId) &&
          (agentRuntime.currentSidecarInstanceId === null ||
            resolvedId > agentRuntime.currentSidecarInstanceId)
        ) {
          agentRuntime.currentSidecarInstanceId = resolvedId;
        }
        // Waiter may already have been settled by a fast command_result ACK!
        if (!pendingRpcCommands.has(requestId)) {
          return;
        }
        waiter.instanceId = resolvedId;
        waiter.deliveryState = "delivered";

        // If the exact instance this command was written to ALREADY exited
        // before invoke resolved, reject immediately with unknown_disconnected!
        if (resolvedId !== null && isSidecarInstanceExited(resolvedId)) {
          globalThis.clearTimeout(waiter.timer);
          pendingRpcCommands.delete(requestId);
          if (!isReconcile) {
            agentRuntime.scheduleReconcile?.([cmd.type], meta);
          }
          reject(
            new RpcCommandError(
              "unknown_disconnected",
              cmd.type,
              requestId,
              resolvedId,
              `Pi Sidecar 实例 #${resolvedId} 已断开，指令 ${cmd.type} 的真实提交状态未知，已触发状态核对`
            )
          );
        }
      },
      (err) => {
        if (!pendingRpcCommands.has(requestId)) {
          return;
        }
        globalThis.clearTimeout(waiter.timer);
        pendingRpcCommands.delete(requestId);
        reject(
          new RpcCommandError(
            "transport_error",
            cmd.type,
            requestId,
            waiter.instanceId,
            err instanceof Error ? err.message : String(err)
          )
        );
      }
    );
  });
}

export function sendPiCommandWithAck<T = unknown>(
  cmd: RpcCommand,
  timeoutMs = 15000,
  validateData?: (data: unknown) => T,
  meta?: ReconcileMetadata,
  opts?: SendPiCommandAckOptions<T>
): Promise<T> {
  return sendPiCommandWithAckMeta(cmd, timeoutMs, validateData, meta, opts).then(
    (res) => res.data
  );
}

export function getCurrentDocKey(): string {
  const st = useAppStore.getState();
  return st.activeFilePath ?? st.document.id;
}

export function buildConfigureCommand(
  cfg: ProviderConfig,
  configRevision = allocateNextConfigRevision()
): Extract<RpcCommand, { type: "configure" }> {
  const st = useAppStore.getState();
  return {
    type: "configure",
    configRevision,
    mode: cfg.mode,
    provider: cfg.id || "anthropic",
    api: cfg.api || "openai-completions",
    baseUrl: cfg.mode === "custom" ? cfg.baseUrl : "",
    apiKey: cfg.mode === "custom" ? cfg.apiKey : "",
    model: cfg.model.trim(),
    temperature: cfg.temperature,
    thinkingLevel: cfg.thinkingLevel || "off",
    workspacePath: st.workspacePath,
  };
}

export function buildConfigureExpectation(
  cfg: ProviderConfig,
  configRevision: number
): ConfigureAckExpectation {
  return {
    configRevision,
    mode: cfg.mode,
    provider: cfg.id || "anthropic",
    model: cfg.model.trim(),
  };
}
