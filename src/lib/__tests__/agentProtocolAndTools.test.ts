import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetMemoryStorage } from "../../../tests/setup/memoryStorage";
import { readRepoTextFile } from "../../../tests/setup/fixtureIo.mjs";
import type { PiSidecarExitEvent, PiSidecarStatus } from "../../types/agent";

type ToolRequestPayload = {
  callId: string;
  name: string;
  args: unknown;
  instanceId?: number;
  sidecarInstanceId?: number;
};

interface MockBridgeController {
  isTauri: boolean;
  instanceId: number;
  sentCommands: Array<{
    command: Record<string, unknown>;
    expectedInstanceId?: number | null;
  }>;
  llmCancelCalls: string[];
  toolRequestHandler: ((req: ToolRequestPayload) => void | Promise<void>) | null;
  agentEventHandler: ((ev: Record<string, unknown>) => void) | null;
  sidecarExitHandler: ((ev: PiSidecarExitEvent) => void) | null;
  autoAckCommands: boolean;
}

const bridge: MockBridgeController = {
  isTauri: true,
  instanceId: 1,
  sentCommands: [],
  llmCancelCalls: [],
  toolRequestHandler: null,
  agentEventHandler: null,
  sidecarExitHandler: null,
  autoAckCommands: true,
};

function resetBridgeController(): void {
  bridge.isTauri = true;
  bridge.instanceId = 1;
  bridge.sentCommands = [];
  bridge.llmCancelCalls = [];
  bridge.toolRequestHandler = null;
  bridge.agentEventHandler = null;
  bridge.sidecarExitHandler = null;
  bridge.autoAckCommands = true;
}

vi.mock("../tauriBridge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../tauriBridge")>();
  return {
    ...actual,
    isTauriRuntime: () => bridge.isTauri,
    piStartSidecar: vi.fn(async (): Promise<PiSidecarStatus> => ({
      running: true,
      instanceId: bridge.instanceId,
      lastError: null,
    })),
    piSidecarStatus: vi.fn(async (): Promise<PiSidecarStatus> => ({
      running: true,
      instanceId: bridge.instanceId,
      lastError: null,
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
    llmCancelStream: vi.fn(async (requestId: string) => {
      bridge.llmCancelCalls.push(requestId);
    }),
    openExternalUrl: vi.fn(async () => {}),
    checkInstalledFonts: vi.fn(async (fonts: string[]) =>
      fonts.map((font) => ({ font, installed: true }))
    ),
    readWorkspaceFile: vi.fn(async (path: string) => ({
      path,
      name: "note.md",
      kind: "md",
      content: "Workspace note content",
    })),
    searchWorkspace: vi.fn(async () => []),
  };
});

function extractToolNames(source: string, pattern: RegExp): string[] {
  const names: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = pattern.exec(source)) !== null) {
    names.push(m[1]);
  }
  return names.sort();
}

function makeSseStream(chunks: string[]): ReadableStream<Uint8Array> {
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

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 10; i++) {
    await Promise.resolve();
  }
}

const originalFetch = globalThis.fetch;

describe("agentProtocolAndTools: tool registry parity & Pi Sidecar tool execution", () => {
  beforeEach(() => {
    vi.resetModules();
    resetMemoryStorage();
    resetBridgeController();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    globalThis.fetch = originalFetch;
  });

  it("keeps the 15 tool names identical between agentEngine.ts and agent-sidecar/src/tools.ts", () => {
    const feSource = readRepoTextFile("src", "lib", "agentEngine.ts");
    const sidecarSource = readRepoTextFile("agent-sidecar", "src", "tools.ts");

    const feToolsSection = feSource.slice(
      feSource.indexOf("const AGENT_TOOLS = ["),
      feSource.indexOf("];", feSource.indexOf("const AGENT_TOOLS = ["))
    );
    const feNames = extractToolNames(
      feToolsSection,
      /function:\s*\{\s*name:\s*"([a-z0-9_]+)"/g
    );
    const sidecarNames = extractToolNames(
      sidecarSource,
      /makeHostTool\(bridge,\s*\{\s*name:\s*"([a-z0-9_]+)"/g
    );

    expect(feNames).toHaveLength(15);
    expect(feNames).toEqual(sidecarNames);
  });

  it("wires Sidecar listeners and executes pi-tool-request -> od_tree / od_read / od_search / od_edit -> tool_call_result", async () => {
    const { useAppStore } = await import("../../store/useAppStore");
    const { ensurePiSidecarWired } = await import("../agentEngine");

    // Prepare an editable .od document with an embedded asset to verify asset URI hiding
    const store = useAppStore.getState();
    store.updateDocument(
      {
        ...store.document,
        id: "doc-agent-1",
        title: "智能编排测试",
        blocks: [
          { type: "title", id: "ttl1", text: "智能编排测试" },
          { type: "heading", id: "s1", level: 1, text: "方案概览" },
          {
            type: "paragraph",
            id: "p1",
            runs: [{ text: "旧版本性能指标为 100ms。" }],
          },
          { type: "heading", id: "s2", level: 1, text: "实施路径" },
          {
            type: "paragraph",
            id: "p2",
            runs: [{ text: "第二章正文保持稳定。" }],
          },
        ],
      },
      false
    );
    useAppStore.setState({
      activeFileKind: "od",
      activeFilePath: "C:\\ws\\plan.od",
      activeFileName: "plan.od",
      odAssets: {
        "assets/deadbeef12345678.png": "data:image/png;base64,SECRET_BASE64_DATA",
      },
    });

    await ensurePiSidecarWired();
    expect(bridge.toolRequestHandler).not.toBeNull();
    expect(bridge.agentEventHandler).not.toBeNull();

    // 1. od_tree: exposes sections & asset names ONLY (never base64 data URIs)
    await bridge.toolRequestHandler!({
      callId: "call-tree-1",
      name: "od_tree",
      args: {},
      instanceId: 1,
    });
    const treeReply = bridge.sentCommands.find(
      (c) =>
        c.command.type === "tool_call_result" && c.command.callId === "call-tree-1"
    );
    expect(treeReply).toBeDefined();
    expect(treeReply!.expectedInstanceId).toBe(1);
    const treeData = JSON.parse(String(treeReply!.command.result));
    expect(treeData.title).toBe("智能编排测试");
    expect(treeData.assets).toEqual(["assets/deadbeef12345678.png"]);
    expect(String(treeReply!.command.result)).not.toContain("SECRET_BASE64_DATA");
    expect(treeData.sections.map((s: { sectionId: string }) => s.sectionId)).toContain(
      "s1"
    );

    // 2. od_read on section s1 -> returns numbered lines + section-scoped revision
    await bridge.toolRequestHandler!({
      callId: "call-read-1",
      name: "od_read",
      args: { sectionId: "s1" },
      instanceId: 1,
    });
    const readReply = bridge.sentCommands.find(
      (c) =>
        c.command.type === "tool_call_result" && c.command.callId === "call-read-1"
    );
    const readData = JSON.parse(String(readReply!.command.result));
    expect(readData.sectionId).toBe("s1");
    expect(readData.content).toContain("旧版本性能指标为 100ms。");
    expect(typeof readData.revision).toBe("string");

    // 3. od_search -> finds matching line
    await bridge.toolRequestHandler!({
      callId: "call-search-1",
      name: "od_search",
      args: { query: "100ms" },
      instanceId: 1,
    });
    const searchReply = bridge.sentCommands.find(
      (c) =>
        c.command.type === "tool_call_result" &&
        c.command.callId === "call-search-1"
    );
    const searchData = JSON.parse(String(searchReply!.command.result));
    expect(searchData.totalHits).toBe(1);

    // 4. od_edit with stale expectedRevision -> rejected without creating pendingDiff
    await bridge.toolRequestHandler!({
      callId: "call-edit-stale",
      name: "od_edit",
      args: {
        sectionId: "s1",
        expectedRevision: "rev_stale_mismatch",
        summary: "stale edit",
        edits: [
          {
            oldText: "旧版本性能指标为 100ms。",
            newText: "新版本性能指标为 20ms。",
          },
        ],
      },
      instanceId: 1,
    });
    const staleEditReply = bridge.sentCommands.find(
      (c) =>
        c.command.type === "tool_call_result" &&
        c.command.callId === "call-edit-stale"
    );
    const staleEditData = JSON.parse(String(staleEditReply!.command.result));
    expect(staleEditData.error).toBeTruthy();
    expect(useAppStore.getState().pendingDiff).toBeNull();

    // 5. od_edit with valid section revision -> creates pendingDiff proposal
    await bridge.toolRequestHandler!({
      callId: "call-edit-ok",
      name: "od_edit",
      args: {
        sectionId: "s1",
        expectedRevision: readData.revision,
        summary: "更新性能指标为 20ms",
        edits: [
          {
            oldText: "旧版本性能指标为 100ms。",
            newText: "新版本性能指标为 20ms。",
          },
        ],
      },
      instanceId: 1,
    });
    const okEditReply = bridge.sentCommands.find(
      (c) =>
        c.command.type === "tool_call_result" &&
        c.command.callId === "call-edit-ok"
    );
    const okEditData = JSON.parse(String(okEditReply!.command.result));
    expect(okEditData.ok).toBe(true);
    expect(useAppStore.getState().pendingDiff).not.toBeNull();
    expect(useAppStore.getState().pendingDiff?.summary).toBe("更新性能指标为 20ms");
  });

  it("blocks od_* edits on read-only .docx / .pdf files and drops stale instanceId tool requests", async () => {
    const { useAppStore } = await import("../../store/useAppStore");
    const { ensurePiSidecarWired } = await import("../agentEngine");

    bridge.instanceId = 2;
    await ensurePiSidecarWired();

    useAppStore.setState({
      activeFileKind: "pdf",
      activeFilePath: "C:\\ws\\manual.pdf",
      activeFileName: "manual.pdf",
    });

    await bridge.toolRequestHandler!({
      callId: "call-readonly-pdf",
      name: "od_tree",
      args: {},
      instanceId: 2,
    });
    const readonlyReply = bridge.sentCommands.find(
      (c) =>
        c.command.type === "tool_call_result" &&
        c.command.callId === "call-readonly-pdf"
    );
    expect(readonlyReply).toBeDefined();
    const readonlyData = JSON.parse(String(readonlyReply!.command.result));
    expect(readonlyData.error).toContain("只读");

    // Stale instance #1 request must be strictly dropped
    await bridge.toolRequestHandler!({
      callId: "call-stale-instance",
      name: "od_tree",
      args: {},
      instanceId: 1,
    });
    expect(
      bridge.sentCommands.some(
        (c) => c.command.callId === "call-stale-instance"
      )
    ).toBe(false);
  });

  it("handles full Pi Sidecar agent_event streaming lifecycle (thinking -> tool -> text -> agent_end)", async () => {
    const { useAppStore } = await import("../../store/useAppStore");
    const { sendAgentPrompt } = await import("../agentEngine");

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

  // Known Phase 1 bug B2: agentEngine.ts:4656 hardcodes `isError: false` even when executeTool
  // returns a structured `{ error: "..." }` failure payload.
  it("characterizes B2 current Sidecar tool_call_result hardcoding isError: false on error payload", async () => {
    const { useAppStore } = await import("../../store/useAppStore");
    const { ensurePiSidecarWired } = await import("../agentEngine");

    await ensurePiSidecarWired();
    useAppStore.setState({
      activeFileKind: "pdf",
      activeFilePath: "C:\\ws\\manual.pdf",
      activeFileName: "manual.pdf",
    });

    await bridge.toolRequestHandler!({
      callId: "call-b2-char",
      name: "od_tree",
      args: {},
      instanceId: 1,
    });
    const reply = bridge.sentCommands.find(
      (c) =>
        c.command.type === "tool_call_result" &&
        c.command.callId === "call-b2-char"
    );
    expect(reply).toBeDefined();
    expect(JSON.parse(String(reply!.command.result)).error).toBeTruthy();
    expect(reply!.command.isError).toBe(false);
  });

  it.fails(
    "[B2 Phase 1] sends isError: true in tool_call_result when executeTool returns an error JSON payload",
    async () => {
      const { useAppStore } = await import("../../store/useAppStore");
      const { ensurePiSidecarWired } = await import("../agentEngine");

      await ensurePiSidecarWired();
      useAppStore.setState({
        activeFileKind: "pdf",
        activeFilePath: "C:\\ws\\manual.pdf",
        activeFileName: "manual.pdf",
      });

      await bridge.toolRequestHandler!({
        callId: "call-b2-err",
        name: "od_tree",
        args: {},
        instanceId: 1,
      });
      const reply = bridge.sentCommands.find(
        (c) =>
          c.command.type === "tool_call_result" &&
          c.command.callId === "call-b2-err"
      );
      expect(reply?.command.isError).toBe(true);
    }
  );

  // Known Phase 1 bug B2: browser fallback uses `resultStr.includes('"error"')` at agentEngine.ts:5961,
  // falsely flagging successful `od_search({ query: "error" })` as status="error" because JSON has `"query":"error"`.
  async function runBrowserSearchForLiteralError() {
    bridge.isTauri = false;
    const { useAppStore } = await import("../../store/useAppStore");
    const { sendAgentPrompt } = await import("../agentEngine");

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
        return new Response(
          makeSseStream([
            // Note: agentEngine.ts:2270+2277 doubles `name` if `name` is present in the first chunk;
            // send `id` first and `name`+`arguments` in the delta chunk to exercise real `od_search`.
            `data: ${JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: "tc-search-literal-error",
                        function: { arguments: "" },
                      },
                    ],
                  },
                },
              ],
            })}\n\n`,
            `data: ${JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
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
    return {
      fetchCall,
      toast: useAppStore.getState().toast,
      assistantMsg,
      searchLog: assistantMsg?.tools?.find((t) => t.name === "od_search"),
    };
  }

  it("characterizes B2 browser fallback false-positive error status on successful od_search(query='error')", async () => {
    const { fetchCall, toast, assistantMsg, searchLog } =
      await runBrowserSearchForLiteralError();
    expect(toast).toBeNull();
    expect(fetchCall).toBe(2);
    expect(assistantMsg?.error).toBeUndefined();
    expect(searchLog).toBeDefined();
    expect(searchLog?.resultPreview).toContain('"totalHits":1');
    expect(searchLog?.status).toBe("error");
  });

  it.fails(
    '[B2 Phase 1] does not misclassify successful od_search(query="error") as tool error in browser fallback',
    async () => {
      const { assistantMsg, searchLog } = await runBrowserSearchForLiteralError();
      expect(assistantMsg?.error).toBeUndefined();
      expect(searchLog).toBeDefined();
      expect(searchLog?.status).toBe("done");
    }
  );

  // Known Phase 1 bug B3: stopAgentExecution() calls Tauri `llmCancelStream` in browser (!isTauriRuntime) mode
  // instead of aborting the active browser fetch via AbortController.
  it("characterizes B3 current browser stopAgentExecution calling Tauri llmCancelStream", async () => {
    bridge.isTauri = false;
    const { useAppStore } = await import("../../store/useAppStore");
    const { stopAgentExecution } = await import("../agentEngine");

    useAppStore.getState().setAgentRunning(true, "browser-req-1");
    await stopAgentExecution();

    expect(useAppStore.getState().isAgentRunning).toBe(false);
    expect(bridge.llmCancelCalls).toEqual(["browser-req-1"]);
  });

  it.fails(
    "[B3 Phase 1] stopAgentExecution in browser mode does not invoke Tauri llmCancelStream",
    async () => {
      bridge.isTauri = false;
      const { useAppStore } = await import("../../store/useAppStore");
      const { stopAgentExecution } = await import("../agentEngine");

      useAppStore.getState().setAgentRunning(true, "browser-req-1");
      await stopAgentExecution();

      expect(useAppStore.getState().isAgentRunning).toBe(false);
      expect(bridge.llmCancelCalls).toEqual([]);
    }
  );
});
