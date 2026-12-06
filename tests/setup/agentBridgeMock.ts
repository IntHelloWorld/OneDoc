import { vi } from "vitest";
import type { PiSidecarExitEvent, PiSidecarStatus } from "../../src/types/agent";

export type ToolRequestPayload = {
  callId: string;
  name: string;
  args: unknown;
  instanceId?: number;
  sidecarInstanceId?: number;
};

export interface MockBridgeController {
  isTauri: boolean;
  instanceId: number;
  sentCommands: Array<{
    command: Record<string, unknown>;
    expectedInstanceId?: number | null;
  }>;
  toolRequestHandler: ((req: ToolRequestPayload) => void | Promise<void>) | null;
  agentEventHandler: ((ev: Record<string, unknown>) => void) | null;
  sidecarExitHandler: ((ev: PiSidecarExitEvent) => void) | null;
  autoAckCommands: boolean;
}

export function resetMockBridgeController(bridge: MockBridgeController): void {
  bridge.isTauri = true;
  bridge.instanceId = 1;
  bridge.sentCommands = [];
  bridge.toolRequestHandler = null;
  bridge.agentEventHandler = null;
  bridge.sidecarExitHandler = null;
  bridge.autoAckCommands = true;
}

export function createTauriAgentBridgeMock<T extends object>(
  actual: T,
  bridge: MockBridgeController
) {
  return {
    ...actual,
    isTauriRuntime: () => bridge.isTauri,
    piStartSidecar: vi.fn(async (): Promise<PiSidecarStatus> => ({
      running: true,
      instanceId: bridge.instanceId,
    })),
    piSidecarStatus: vi.fn(async (): Promise<PiSidecarStatus> => ({
      running: true,
      instanceId: bridge.instanceId,
    })),
    piSendCommand: vi.fn(
      async (
        command: Record<string, unknown>,
        expectedInstanceId?: number | null
      ): Promise<number> => {
        bridge.sentCommands.push({ command, expectedInstanceId });
        const targetId = expectedInstanceId ?? bridge.instanceId;

        if (bridge.autoAckCommands && bridge.agentEventHandler) {
          const reqId =
            typeof command.requestId === "string" ? command.requestId : "";
          const cmdType = String(command.type ?? "");

          if (cmdType === "get_state" && reqId) {
            queueMicrotask(() => {
              bridge.agentEventHandler?.({
                type: "command_result",
                requestId: reqId,
                command: "get_state",
                ok: true,
                instanceId: targetId,
                data: {
                  sessionId: "sess-init-1",
                  isStreaming: false,
                  messageCount: 0,
                  tools: [],
                  configRevision: 0,
                  maxSeenConfigRevision: 0,
                  config: {
                    mode: "custom",
                    provider: "custom",
                    api: "openai-completions",
                    baseUrl: "http://127.0.0.1:11434/v1",
                    model: "qwen2.5",
                    temperature: 0.3,
                    thinkingLevel: "off",
                    workspacePath: null,
                  },
                },
              });
            });
          } else if (cmdType === "configure" && reqId) {
            queueMicrotask(() => {
              bridge.agentEventHandler?.({
                type: "command_result",
                requestId: reqId,
                command: "configure",
                ok: true,
                instanceId: targetId,
                data: {
                  mode: String(command.mode ?? "custom"),
                  provider: String(command.provider ?? "custom"),
                  model: String(command.model ?? "qwen2.5"),
                  api: String(command.api ?? "openai-completions"),
                  configRevision: Number(command.configRevision ?? 1),
                },
              });
            });
          } else if (cmdType === "list_sessions" && reqId) {
            queueMicrotask(() => {
              bridge.agentEventHandler?.({
                type: "command_result",
                requestId: reqId,
                command: "list_sessions",
                ok: true,
                instanceId: targetId,
                data: { sessions: [] },
              });
            });
          } else if (cmdType === "prompt" && reqId) {
            queueMicrotask(() => {
              const lastConfigure = [...bridge.sentCommands]
                .reverse()
                .find((c) => c.command.type === "configure")?.command;
              bridge.agentEventHandler?.({
                type: "command_result",
                requestId: reqId,
                command: "prompt",
                ok: true,
                instanceId: targetId,
                data: {
                  started: true,
                  configRevision: Number(
                    command.expectedConfigRevision ??
                      lastConfigure?.configRevision ??
                      1
                  ),
                  mode: String(lastConfigure?.mode ?? "custom"),
                  model: String(lastConfigure?.model ?? "qwen2.5"),
                },
              });
            });
          }
        }
        return targetId;
      }
    ),
    subscribePiToolRequest: vi.fn(
      async (handler: (req: ToolRequestPayload) => void | Promise<void>) => {
        bridge.toolRequestHandler = handler;
        return () => {
          bridge.toolRequestHandler = null;
        };
      }
    ),
    subscribePiAgentEvent: vi.fn(
      async (handler: (ev: Record<string, unknown>) => void) => {
        bridge.agentEventHandler = handler;
        return () => {
          bridge.agentEventHandler = null;
        };
      }
    ),
    subscribePiSidecarExit: vi.fn(
      async (handler: (ev: PiSidecarExitEvent) => void) => {
        bridge.sidecarExitHandler = handler;
        return () => {
          bridge.sidecarExitHandler = null;
        };
      }
    ),
    openExternalUrl: vi.fn(async () => {}),
    checkInstalledFonts: vi.fn(async (fonts: string[]) =>
      fonts.map((font) => ({
        font,
        installed: true,
        status: "exact" as const,
        resolvedFamily: font,
      }))
    ),
    readWorkspaceFile: vi.fn(async (path: string) => ({
      path,
      name: "note.md",
      kind: "md",
      content: "Workspace note content",
    })),
    searchWorkspace: vi.fn(async () => []),
  };
}

export function makeSseStream(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
}

export async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 10; i++) {
    await Promise.resolve();
  }
}
