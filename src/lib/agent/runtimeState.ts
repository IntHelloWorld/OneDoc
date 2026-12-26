import {
  DEFAULT_PROVIDER_CONFIG,
  isLegacyProviderMigrationPending,
} from "../providerCatalog";
import { STORAGE_PROVIDER_KEY } from "../providerUtils";
import type { ProviderConfig } from "../../types/agent";
import type { AppState } from "../../store/types";
import type {
  ActiveLoginIntent,
  PendingUnknownDeleteRecord,
  ReconcileCategory,
  ReconcileMetadata,
  InFlightLoadSessionOp,
} from "./ackValidators";

export const MAX_TRACKED_EXITED_INSTANCES = 64;
export const recentExitedSidecarInstances = new Set<number>();

export interface PendingRpcWaiter {
  command: string;
  instanceId: number | null;
  deliveryState: "pending" | "delivered";
  isReconcile: boolean;
  meta?: ReconcileMetadata;
  validateData?: (data: unknown) => unknown;
  onAckValidated?: (data: unknown, instanceId: number) => void;
  resolve: (result: { data: unknown; instanceId: number | null }) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export const pendingReconcileCategories = new Set<ReconcileCategory>();
export const pendingUnknownDeleteSessions = new Map<
  string,
  PendingUnknownDeleteRecord
>();
export const inFlightLoadSessionOps = new Map<string, InFlightLoadSessionOp>();

export const pendingConnTests = new Map<
  string,
  {
    instanceId: number | null;
    deliveryState: "pending" | "delivered";
    resolve: (res: { ok: boolean; message: string }) => void;
    timer: ReturnType<typeof setTimeout>;
  }
>();

export const pendingRpcCommands = new Map<string, PendingRpcWaiter>();

export const timedOutRpcCommands = new Map<
  string,
  {
    command: string;
    instanceId: number | null;
    isReconcile: boolean;
    meta?: ReconcileMetadata;
    recordedAt: number;
  }
>();

/** A turn may edit its own working generation. Reopening even the same
 * file creates a different native session and must retire its old calls. */
export function toolDocumentKey(state: Pick<AppState, "activeFilePath" | "document" | "activeNativeTemplate">): string {
  return JSON.stringify([state.activeFilePath, state.document.id, state.activeNativeTemplate?.multiBody?.key.sessionId]);
}

export const agentRuntime = {
  toolBinding: null as { instanceId: number; documentKey: string } | null,
  evictedExitedInstanceWatermark: 0,
  listenersWiredPromise: null as Promise<void> | null,
  startSidecarPromise: null as Promise<void> | null,
  currentSidecarInstanceId: null as number | null,
  wiredRevisionAlignedInstanceId: null as number | null,
  activeAssistantMsgId: null as string | null,
  activeAssistantInstanceId: null as number | null,
  needTurnParagraphBreak: false,
  pendingNewAssistantBubble: false,
  lastTrackedDocKey: null as string | null,
  lastSessionDocOnly: false,
  rpcRequestCounter: 0,
  legacyMigrationInFlight: false,
  lastReportedAuthStoreError: null as string | null,
  activeLoginGeneration: 0,
  configActivationVersion: 0,
  userConfigIntentVersion: 0,
  activeManualConfigureCount: 0,
  configRevisionCounter: 0,
  sessionTransitionGeneration: 0,
  inFlightSessionTransitions: 0,
  promptStartInFlight: false,
  activeLoginIntent: null as ActiveLoginIntent | null,
  pendingUnknownConfigReconcile: false,
  reconcileDrainRunning: false,

  // Lifecycle hooks populated by upper layers to keep module DAG strictly acyclic.
  scheduleReconcile: null as
    | ((affectedCommands: Iterable<string>, meta?: ReconcileMetadata) => void)
    | null,
  ensureListenersWired: null as (() => Promise<void>) | null,
  refreshSessions: null as ((docOnly?: boolean) => Promise<void>) | null,
};

export function recordExitedSidecarInstance(instanceId: number): void {
  if (!Number.isInteger(instanceId) || instanceId <= 0) return;
  if (instanceId <= agentRuntime.evictedExitedInstanceWatermark) return;
  recentExitedSidecarInstances.add(instanceId);
  if (recentExitedSidecarInstances.size > MAX_TRACKED_EXITED_INSTANCES) {
    let minId = Infinity;
    for (const id of recentExitedSidecarInstances) {
      if (id < minId) minId = id;
    }
    if (Number.isFinite(minId)) {
      recentExitedSidecarInstances.delete(minId);
      agentRuntime.evictedExitedInstanceWatermark = Math.max(
        agentRuntime.evictedExitedInstanceWatermark,
        minId
      );
    }
  }
}

export function isSidecarInstanceExited(instanceId: number): boolean {
  if (!Number.isInteger(instanceId) || instanceId <= 0) return true;
  return (
    instanceId <= agentRuntime.evictedExitedInstanceWatermark ||
    recentExitedSidecarInstances.has(instanceId)
  );
}

export function extractValidInstanceId(ev: Record<string, unknown>): number | null {
  const raw =
    ev.instanceId !== undefined ? ev.instanceId : ev.sidecarInstanceId;
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw <= 0) {
    return null;
  }
  return raw;
}

export function acceptInboundSidecarInstance(
  ev: Record<string, unknown>
): number | null {
  const evInstanceId = extractValidInstanceId(ev);
  // Strictly reject missing, non-integer, or non-positive instanceId!
  if (evInstanceId === null) {
    return null;
  }
  // Strictly reject ANY event from an already-exited instance (including same ID)!
  if (isSidecarInstanceExited(evInstanceId)) {
    return null;
  }
  // Strictly drop every event emitted by a superseded/older sidecar instance!
  if (
    agentRuntime.currentSidecarInstanceId !== null &&
    evInstanceId < agentRuntime.currentSidecarInstanceId
  ) {
    return null;
  }
  if (
    agentRuntime.currentSidecarInstanceId === null ||
    evInstanceId > agentRuntime.currentSidecarInstanceId
  ) {
    agentRuntime.currentSidecarInstanceId = evInstanceId;
  }
  return evInstanceId;
}


export function alignConfigRevisionFromServer(serverRev: unknown): void {
  if (
    typeof serverRev === "number" &&
    Number.isInteger(serverRev) &&
    serverRev >= 0 &&
    serverRev > agentRuntime.configRevisionCounter
  ) {
    agentRuntime.configRevisionCounter = serverRev;
  }
}

export function allocateNextConfigRevision(): number {
  agentRuntime.configRevisionCounter += 1;
  return agentRuntime.configRevisionCounter;
}

// Accumulating reconciliation queue (never drops later categories while in-flight)

export function getProviderConfigSignature(cfg: ProviderConfig): string {
  return JSON.stringify([
    cfg.mode,
    cfg.id,
    cfg.api,
    cfg.baseUrl.trim(),
    cfg.apiKey,
    cfg.model.trim(),
    cfg.temperature,
    cfg.thinkingLevel,
  ]);
}

export function readRawSavedProviderConfig(): string | null {
  try {
    return localStorage.getItem(STORAGE_PROVIDER_KEY);
  } catch {
    return null;
  }
}

export function isStoredLegacyMigrationPending(): boolean {
  return isLegacyProviderMigrationPending(
    readRawSavedProviderConfig(),
    DEFAULT_PROVIDER_CONFIG
  );
}
