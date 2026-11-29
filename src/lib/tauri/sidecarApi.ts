import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type {
  PiSidecarExitEvent,
  PiSidecarStatus,
  PiToolRequestEvent,
  RpcCommand,
  SidecarRpcEvent,
} from "../../types/agent";

export async function piSidecarStatus(): Promise<PiSidecarStatus> {
  return invoke<PiSidecarStatus>("pi_sidecar_status");
}

export async function piStartSidecar(): Promise<PiSidecarStatus> {
  return invoke<PiSidecarStatus>("pi_start_sidecar");
}

export async function piSendCommand(
  command: RpcCommand,
  expectedInstanceId?: number | null
): Promise<number> {
  let validExpected: number | null = null;
  if (expectedInstanceId !== undefined && expectedInstanceId !== null) {
    if (
      typeof expectedInstanceId !== "number" ||
      !Number.isInteger(expectedInstanceId) ||
      expectedInstanceId <= 0
    ) {
      throw new Error(
        `[INVALID_EXPECTED_INSTANCE_ID] expectedInstanceId 必须是正整数，收到: ${String(
          expectedInstanceId
        )}`
      );
    }
    validExpected = expectedInstanceId;
  }
  return invoke<number>("pi_send_command", {
    commandJson: JSON.stringify(command),
    expectedInstanceId: validExpected,
  });
}

export async function piStopSidecar(): Promise<void> {
  return invoke<void>("pi_stop_sidecar");
}

export async function subscribePiAgentEvent(
  handler: (event: SidecarRpcEvent) => void
): Promise<UnlistenFn> {
  return listen<SidecarRpcEvent>("pi-agent-event", (ev) => {
    handler(ev.payload);
  });
}

export async function subscribePiToolRequest(
  handler: (req: PiToolRequestEvent) => void
): Promise<UnlistenFn> {
  return listen<PiToolRequestEvent>("pi-tool-request", (ev) => {
    handler(ev.payload);
  });
}

export async function subscribePiSidecarExit(
  handler: (ev: PiSidecarExitEvent) => void
): Promise<UnlistenFn> {
  return listen<PiSidecarExitEvent>("pi-sidecar-exit", (ev) => {
    handler(ev.payload);
  });
}
