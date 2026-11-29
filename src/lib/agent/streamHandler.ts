import { useAppStore } from "../../store/useAppStore";
import type { ToolExecutionLog } from "../../types/agent";
import { agentRuntime } from "./runtimeState";

export function handleStreamEvent(
  ev: Record<string, unknown>,
  evType: string,
  store: ReturnType<typeof useAppStore.getState>
): void {
  if (evType === "error") {
    const errText = String(ev.error ?? "Pi Sidecar 未知错误");
    if (agentRuntime.activeAssistantMsgId) {
      store.updateMessage(agentRuntime.activeAssistantMsgId, {
        error: errText,
        isStreaming: false,
      });
      agentRuntime.activeAssistantMsgId = null;
      agentRuntime.activeAssistantInstanceId = null;
      store.setAgentRunning(false, null);
    } else {
      store.showToast("error", errText);
    }
    return;
  }

  if (evType !== "agent_event") return;
  const inner = (ev.event ?? {}) as Record<string, unknown>;
  const innerType = String(inner.type ?? "");
  const msgId = agentRuntime.activeAssistantMsgId;
  if (!msgId) return;

  const currentMsg = store.messages.find((m) => m.id === msgId);
  if (!currentMsg) return;

  switch (innerType) {
    case "turn_start": {
      if (agentRuntime.pendingNewAssistantBubble && agentRuntime.activeAssistantMsgId) {
        store.updateMessage(agentRuntime.activeAssistantMsgId, { isStreaming: false });
        const nextId = `msg-a-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        store.addMessage({
          id: nextId,
          role: "assistant",
          content: "",
          tools: [],
          timestamp: new Date().toISOString(),
          isStreaming: true,
        });
        agentRuntime.activeAssistantMsgId = nextId;
        agentRuntime.pendingNewAssistantBubble = false;
        agentRuntime.needTurnParagraphBreak = false;
      }
      break;
    }

    case "text_delta": {
      const delta = String(inner.delta ?? "");
      const sep = agentRuntime.needTurnParagraphBreak && currentMsg.content ? "\n\n" : "";
      agentRuntime.needTurnParagraphBreak = false;
      store.updateMessage(msgId, {
        content: `${currentMsg.content}${sep}${delta}`,
      });
      break;
    }

    case "thinking_delta": {
      const delta = String(inner.delta ?? "");
      store.updateMessage(msgId, {
        thinking: `${currentMsg.thinking ?? ""}${delta}`,
      });
      break;
    }

    case "tool_execution_start": {
      const callId = String(inner.toolCallId ?? "");
      const toolName = String(inner.toolName ?? "");
      const argsPreview = JSON.stringify(inner.args ?? {}).slice(0, 160);
      const prevTools = currentMsg.tools ?? [];
      const nextTools: ToolExecutionLog[] = prevTools.some(
        (t) => t.id === callId
      )
        ? prevTools.map((t) =>
            t.id === callId
              ? { ...t, name: toolName, argsPreview, status: "running" }
              : t
          )
        : [
            ...prevTools,
            { id: callId, name: toolName, argsPreview, status: "running" },
          ];
      agentRuntime.needTurnParagraphBreak = true;
      store.updateMessage(msgId, { tools: nextTools });
      break;
    }

    case "tool_execution_end": {
      const callId = String(inner.toolCallId ?? "");
      const isError = Boolean(inner.isError);
      const preview = String(inner.resultPreview ?? "");
      const prevTools = currentMsg.tools ?? [];
      const nextTools: ToolExecutionLog[] = prevTools.map((t) =>
        t.id === callId
          ? {
              ...t,
              status: isError ? "error" : "done",
              resultPreview: preview,
            }
          : t
      );
      store.updateMessage(msgId, { tools: nextTools });
      break;
    }

    case "error": {
      store.updateMessage(msgId, {
        error: String(inner.error ?? "模型调用出错"),
        isStreaming: false,
      });
      break;
    }

    case "agent_end": {
      const latest = useAppStore
        .getState()
        .messages.find((m) => m.id === msgId);
      const errMsg = inner.errorMessage
        ? String(inner.errorMessage)
        : undefined;
      store.updateMessage(msgId, {
        content:
          latest?.content ||
          (errMsg || latest?.error ? "" : "已完成处理。"),
        error: latest?.error || errMsg,
        isStreaming: false,
      });
      agentRuntime.activeAssistantMsgId = null;
      agentRuntime.activeAssistantInstanceId = null;
      agentRuntime.needTurnParagraphBreak = false;
      agentRuntime.pendingNewAssistantBubble = false;
      store.setQueuedSteerCount(0);
      store.setAgentRunning(false, null);
      void (agentRuntime.refreshSessions ? agentRuntime.refreshSessions() : Promise.resolve()).catch((err) => {
        console.warn("[agentEngine] refreshAgentSessions after agent_end failed:", err);
      });
      break;
    }
  }
}
