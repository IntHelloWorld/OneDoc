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
  return { ...createTauriAgentBridgeMock(actual, bridge), multiBodySession: vi.fn(async () => null) };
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

  it("answers a posted request during a session transition without invoking the next document's writer", async () => {
    const { useAppStore } = await import("../../src/store/useAppStore");
    const { ensurePiSidecarWired } = await import("../../src/lib/agent");
    const { agentRuntime } = await import("../../src/lib/agent/runtimeState");
    await ensurePiSidecarWired();
    const exportActiveDocx = vi.fn(async () => "should-not-exist.docx");
    useAppStore.setState({ exportActiveDocx });
    agentRuntime.inFlightSessionTransitions++;
    try {
      await bridge.toolRequestHandler!({ name: "export_docx", callId: "late", args: {}, instanceId: 1 });
      const reply = bridge.sentCommands.find(c => c.command.callId === "late");
      expect(reply?.command.isError).toBe(true);
      expect(JSON.parse(String(reply?.command.result)).code).toBe("OD_PROTECTED");
      expect(exportActiveDocx).not.toHaveBeenCalled();
    } finally {
      agentRuntime.inFlightSessionTransitions--;
    }
  });

  it("refuses calls from an earlier native session even after reopening at the same path", async () => {
    const { useAppStore } = await import("../../src/store/useAppStore");
    const { sendAgentPrompt } = await import("../../src/lib/agent");
    const store = useAppStore.getState();
    store.setProviderConfig({ ...store.providerConfig, mode: "custom", id: "custom",
      api: "openai-completions", baseUrl: "http://127.0.0.1:11434/v1", apiKey: "", model: "qwen2.5" });
    const exportActiveDocx = vi.fn(async () => "unexpected.docx");
    const reopen = (sessionId: string) => useAppStore.setState({
      activeFileKind: "od", activeFilePath: "C:/writing/file.od", exportActiveDocx,
      activeNativeTemplate: { multiBody: { key: { sessionId } } } as typeof store.activeNativeTemplate,
    });
    reopen("original");
    await sendAgentPrompt("Inspect");
    const { agentRuntime } = await import("../../src/lib/agent/runtimeState");
    expect(agentRuntime.toolBinding?.instanceId).toBe(1);
    reopen("reopened");
    await bridge.toolRequestHandler!({ name: "od_read", callId: "previous", args: {}, instanceId: 1 });
    const reply = bridge.sentCommands.find(c => c.command.callId === "previous");
    expect(reply?.command.isError).toBe(true);
    expect(JSON.parse(String(reply?.command.result)).error).toContain("文档或版本已变更");
    expect(exportActiveDocx).not.toHaveBeenCalled();
  });

  it("stops an old browser tool batch after switching and leaves a newer run active", async () => {
    bridge.isTauri = false;
    const { useAppStore } = await import("../../src/store/useAppStore");
    const { sendAgentPrompt, switchDocumentSession } = await import("../../src/lib/agent");
    const store = useAppStore.getState();
    store.setProviderConfig({ ...store.providerConfig, mode: "custom", id: "custom",
      api: "openai-completions", baseUrl: "http://127.0.0.1:11434/v1", apiKey: "", model: "qwen2.5" });
    const exportActiveDocx = vi.fn(async () => {
      await switchDocumentSession("next");
      useAppStore.getState().setAgentRunning(true, "new-run");
      return "first.docx";
    });
    useAppStore.setState({ exportActiveDocx });
    const delta = { tool_calls: [0, 1].map(index => ({
      index, id: "call-" + index, function: { name: "export_docx", arguments: "{}" },
    })) };
    globalThis.fetch = vi.fn(async () => new Response(makeSseStream([
      "data: " + JSON.stringify({ choices: [{ delta }] }) + "\n\n", "data: [DONE]\n\n",
    ]), { status: 200, headers: { "Content-Type": "text/event-stream" } }));
    await sendAgentPrompt("Export");
    expect(exportActiveDocx).toHaveBeenCalledTimes(1);
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    expect(useAppStore.getState().isAgentRunning).toBe(true);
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
