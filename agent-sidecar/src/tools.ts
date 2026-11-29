import type { AgentTool, AgentToolResult } from "@earendil-works/pi-agent-core";
import {
  ONEDOC_TOOL_DEFINITIONS,
  type OneDocToolDefinition,
} from "./protocol/index.js";
import { emitEvent, type RpcEventEmitter } from "./transport.js";

export interface HostToolOutcome {
  result: string;
  isError: boolean;
}

interface PendingToolCall {
  resolve: (outcome: HostToolOutcome) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

export class HostToolBridge {
  private pending = new Map<string, PendingToolCall>();

  constructor(private readonly emit: RpcEventEmitter = emitEvent) {}

  callHostTool(
    callId: string,
    name: string,
    args: unknown,
    signal?: AbortSignal,
    timeoutMs = 60000
  ): Promise<HostToolOutcome> {
    if (signal?.aborted) {
      return Promise.reject(new Error("工具调用已取消"));
    }

    return new Promise<HostToolOutcome>((resolve, reject) => {
      const cleanup = () => {
        const entry = this.pending.get(callId);
        if (entry) {
          clearTimeout(entry.timer);
          this.pending.delete(callId);
        }
        signal?.removeEventListener("abort", onAbort);
      };

      const onAbort = () => {
        cleanup();
        reject(new Error("工具执行被用户中断"));
      };

      const timer = setTimeout(() => {
        cleanup();
        reject(new Error(`宿主工具 ${name} 响应超时 (${timeoutMs}ms)`));
      }, timeoutMs);

      this.pending.set(callId, {
        resolve: (val) => {
          cleanup();
          resolve(val);
        },
        reject: (err) => {
          cleanup();
          reject(err);
        },
        timer,
      });

      signal?.addEventListener("abort", onAbort, { once: true });

      this.emit({
        type: "tool_call_request",
        callId,
        name,
        args: args ?? {},
      });
    });
  }

  resolveHostResult(callId: string, result: string, isError = false): void {
    const entry = this.pending.get(callId);
    if (!entry) return;
    entry.resolve({ result, isError: Boolean(isError) });
  }
}

function makeHostTool(
  bridge: HostToolBridge,
  def: OneDocToolDefinition
): AgentTool<any> {
  return {
    name: def.name,
    label: def.label,
    description: def.description,
    parameters: def.parameters as unknown as Record<string, unknown>,
    executionMode: "sequential",
    execute: async (
      toolCallId: string,
      params: unknown,
      signal?: AbortSignal
    ): Promise<AgentToolResult<unknown>> => {
      try {
        const outcome = await bridge.callHostTool(
          toolCallId,
          def.name,
          params,
          signal
        );
        return {
          content: [{ type: "text", text: outcome.result }],
          details: outcome.isError
            ? { toolName: def.name, error: outcome.result }
            : { toolName: def.name },
          isError: outcome.isError,
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return {
          content: [{ type: "text", text: JSON.stringify({ error: msg }) }],
          details: { toolName: def.name, error: msg },
          isError: true,
        };
      }
    },
  };
}

export function createOneDocTools(bridge: HostToolBridge): AgentTool<any>[] {
  return ONEDOC_TOOL_DEFINITIONS.map((def) => makeHostTool(bridge, def));
}
