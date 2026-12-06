import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  flushMicrotasks,
  makeSseStream,
  resetMockBridgeController,
  type MockBridgeController,
} from "../setup/agentBridgeMock";
import { resetMemoryStorage } from "../setup/memoryStorage";

const bridge = vi.hoisted(
  (): MockBridgeController => ({
    isTauri: true,
    instanceId: 1,
    sentCommands: [],
    toolRequestHandler: null,
    agentEventHandler: null,
    sidecarExitHandler: null,
    autoAckCommands: true,
  })
);

vi.mock("../../src/lib/tauri", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/lib/tauri")>();
  const { createTauriAgentBridgeMock } = await import(
    "../setup/agentBridgeMock"
  );
  return createTauriAgentBridgeMock(actual, bridge);
});

const originalFetch = globalThis.fetch;

describe("agentRpcProtocol: Sidecar agent_event lifecycle & browser SSE / abort", () => {
  beforeEach(() => {
    vi.resetModules();
    resetMemoryStorage();
    resetMockBridgeController(bridge);
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    globalThis.fetch = originalFetch;
  });

  it("handles full Pi Sidecar agent_event streaming lifecycle (thinking -> tool -> text -> agent_end)", async () => {
    const { useAppStore } = await import("../../src/store/useAppStore");
    const { sendAgentPrompt } = await import("../../src/lib/agent");

    const store = useAppStore.getState();
    store.setProviderConfig({
      ...store.providerConfig,
      mode: "custom",
      id: "custom",
      api: "openai-completions",
      baseUrl: "http://127.0.0.1:11434/v1",
      apiKey: "",
      model: "qwen2.5",
    });

    await sendAgentPrompt("帮我梳理文档大纲");
    expect(useAppStore.getState().isAgentRunning).toBe(true);

    bridge.agentEventHandler!({
      type: "agent_event",
      instanceId: 1,
      event: { type: "thinking_delta", delta: "先读取章节结构。" },
    });
    bridge.agentEventHandler!({
      type: "agent_event",
      instanceId: 1,
      event: {
        type: "tool_execution_start",
        toolCallId: "tc-1",
        toolName: "od_tree",
        args: {},
      },
    });
    bridge.agentEventHandler!({
      type: "agent_event",
      instanceId: 1,
      event: {
        type: "tool_execution_end",
        toolCallId: "tc-1",
        isError: false,
        resultPreview: '{"sections":[]}',
      },
    });
    bridge.agentEventHandler!({
      type: "agent_event",
      instanceId: 1,
      event: { type: "text_delta", delta: "已完成大纲分析。" },
    });
    bridge.agentEventHandler!({
      type: "agent_event",
      instanceId: 1,
      event: { type: "agent_end" },
    });

    const latest = useAppStore.getState();
    expect(latest.isAgentRunning).toBe(false);
    const assistantMsg = [...latest.messages]
      .reverse()
      .find((m) => m.role === "assistant");
    expect(assistantMsg?.thinking).toBe("先读取章节结构。");
    expect(assistantMsg?.content).toBe("已完成大纲分析。");
    expect(assistantMsg?.isStreaming).toBe(false);
    expect(assistantMsg?.tools).toEqual([
      {
        id: "tc-1",
        name: "od_tree",
        argsPreview: "{}",
        status: "done",
        resultPreview: '{"sections":[]}',
      },
    ]);
  });

  it("accumulates first-chunk SSE tool_calls.function.name once and does not misclassify successful od_search(query='error') as error (B2)", async () => {
    bridge.isTauri = false;
    const { useAppStore } = await import("../../src/store/useAppStore");
    const { sendAgentPrompt } = await import("../../src/lib/agent");

    const store = useAppStore.getState();
    store.setProviderConfig({
      ...store.providerConfig,
      mode: "custom",
      id: "custom",
      api: "openai-completions",
      baseUrl: "http://127.0.0.1:11434/v1",
      apiKey: "",
      model: "qwen2.5",
    });
    store.updateDocument(
      {
        ...store.document,
        blocks: [
          {
            type: "paragraph",
            id: "p1",
            runs: [{ text: "日志说明：出现 error 时请重试。" }],
          },
        ],
      },
      false
    );

    let fetchCall = 0;
    globalThis.fetch = vi.fn(async () => {
      fetchCall += 1;
      if (fetchCall === 1) {
        // Send id + function.name in the FIRST SSE chunk (standard OpenAI format)
        // to verify function.name is NOT doubled to "od_searchod_search".
        return new Response(
          makeSseStream([
            `data: ${JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: "tc-search-literal-error",
                        function: {
                          name: "od_search",
                          arguments: JSON.stringify({ query: "error" }),
                        },
                      },
                    ],
                  },
                },
              ],
            })}\n\n`,
            "data: [DONE]\n\n",
          ]),
          { status: 200, headers: { "Content-Type": "text/event-stream" } }
        );
      }
      return new Response(
        makeSseStream([
          `data: ${JSON.stringify({
            choices: [{ delta: { content: "检索完成。" } }],
          })}\n\n`,
          "data: [DONE]\n\n",
        ]),
        { status: 200, headers: { "Content-Type": "text/event-stream" } }
      );
    }) as typeof fetch;

    await sendAgentPrompt("检索 error 关键字");
    await flushMicrotasks();

    const assistantMsg = [...useAppStore.getState().messages]
      .reverse()
      .find((m) => m.role === "assistant");
    expect(fetchCall).toBe(2);
    expect(assistantMsg?.error).toBeUndefined();
    const searchLog = assistantMsg?.tools?.find((t) => t.name === "od_search");
    expect(searchLog).toBeDefined();
    expect(searchLog?.resultPreview).toContain('"totalHits":1');
    expect(searchLog?.status).toBe("done");
  });

  it("aborts in-flight browser fetch via AbortController when stopAgentExecution() is called in non-Tauri mode (B3)", async () => {
    bridge.isTauri = false;
    const { useAppStore } = await import("../../src/store/useAppStore");
    const { sendAgentPrompt, stopAgentExecution } = await import(
      "../../src/lib/agent"
    );

    const store = useAppStore.getState();
    store.setProviderConfig({
      ...store.providerConfig,
      mode: "custom",
      id: "custom",
      api: "openai-completions",
      baseUrl: "http://127.0.0.1:11434/v1",
      apiKey: "",
      model: "qwen2.5",
    });

    let capturedSignal: AbortSignal | undefined;
    globalThis.fetch = vi.fn(
      (_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          capturedSignal = init?.signal ?? undefined;
          capturedSignal?.addEventListener("abort", () => {
            const abortErr = new Error("The operation was aborted");
            abortErr.name = "AbortError";
            reject(abortErr);
          });
        })
    ) as typeof fetch;

    const promptPromise = sendAgentPrompt("请长文生成");
    await flushMicrotasks();

    expect(capturedSignal).toBeDefined();
    expect(capturedSignal!.aborted).toBe(false);
    expect(useAppStore.getState().isAgentRunning).toBe(true);

    await stopAgentExecution();
    await promptPromise;

    expect(capturedSignal!.aborted).toBe(true);
    expect(useAppStore.getState().isAgentRunning).toBe(false);
    const assistantMsg = [...useAppStore.getState().messages]
      .reverse()
      .find((m) => m.role === "assistant");
    expect(assistantMsg?.isStreaming).toBe(false);
    expect(assistantMsg?.error).toBeUndefined();
  });
});
