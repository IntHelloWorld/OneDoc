import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BUILTIN_API_PROTOCOLS,
  CUSTOM_API_PROTOCOLS,
  isModelApiProtocol,
  ONEDOC_TOOL_DEFINITIONS,
  ONEDOC_TOOL_NAMES,
  toOpenAiToolSchemas,
  type AssertKnownApiExhaustive,
  type OneDocToolName,
} from "@onedoc/agent-protocol";
import {
  BUILTIN_API_PROTOCOLS as FE_BUILTIN_API_PROTOCOLS,
  CUSTOM_API_PROTOCOLS as FE_CUSTOM_API_PROTOCOLS,
} from "../../src/lib/providerUtils";
import {
  resetMockBridgeController,
  type MockBridgeController,
} from "../setup/agentBridgeMock";
import { resetMemoryStorage } from "../setup/memoryStorage";
import { readRepoTextFile } from "../setup/fixtureIo.mjs";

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

describe("agentProtocolAndTools: tool registry parity & Pi Sidecar tool execution", () => {
  beforeEach(() => {
    vi.resetModules();
    resetMemoryStorage();
    resetMockBridgeController(bridge);
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("locks all 13 unified tool schemas and API protocol SSOT (incl. openai-codex-responses)", () => {
    const _exhaustiveKnownApi: AssertKnownApiExhaustive = true;
    expect(_exhaustiveKnownApi).toBe(true);

    // 1. Zero duplicate inline AGENT_TOOLS definition in src/lib/agent/
    const browserFallbackSource = readRepoTextFile(
      "src",
      "lib",
      "agent",
      "browserFallback.ts"
    );
    expect(browserFallbackSource).toContain(
      "const AGENT_TOOLS = toOpenAiToolSchemas();"
    );
    expect(browserFallbackSource).not.toContain("const AGENT_TOOLS = [");
    const toolRegistrySource = readRepoTextFile(
      "src",
      "lib",
      "agent",
      "toolRegistry.ts"
    );
    expect(toolRegistrySource).toContain(
      "Record<OneDocToolName, ToolExecutor>"
    );

    // 2. Exact 13 tool contract snapshot (names, labels, parameter keys, required keys)
    const openAiTools = toOpenAiToolSchemas();
    expect(ONEDOC_TOOL_DEFINITIONS).toHaveLength(13);
    expect(ONEDOC_TOOL_NAMES).toHaveLength(13);
    expect(openAiTools).toHaveLength(13);

    const expectedContract: Record<
      OneDocToolName,
      { label: string; props: string[]; required: string[] }
    > = {
      od_tree: { label: "读取文档章节大纲", props: [], required: [] },
      od_read: {
        label: "读取文档 XML 切片",
        props: ["sectionId", "startLine", "endLine"],
        required: [],
      },
      od_search: {
        label: "搜索当前文档内容",
        props: ["query", "regex", "caseSensitive", "maxResults"],
        required: ["query"],
      },
      od_edit: {
        label: "精准批量编辑文档 XML",
        props: ["summary", "edits", "sectionId", "expectedRevision"],
        required: ["summary", "edits"],
      },
      od_write: {
        label: "起草或整章重写 XML",
        props: ["summary", "ownerId", "xml", "sectionId", "expectedRevision"],
        required: ["summary", "xml"],
      },
      inspect_style_profile: { label: "查看样式规范", props: [], required: [] },
      list_workspace_files: { label: "列出工作区文件", props: [], required: [] },
      read_workspace_file: {
        label: "读取参考文件",
        props: ["path", "offset", "limit"],
        required: ["path"],
      },
      search_workspace: {
        label: "搜索工作区",
        props: ["query", "maxResults"],
        required: ["query"],
      },
      update_style_profile: {
        label: "调整文档样式",
        props: [
          "styleId",
          "bodyFontZh",
          "bodySizePt",
          "bodyLineSpacingValue",
          "bodyFirstLineIndentChars",
          "tableStyle",
          "numberingEnabled",
        ],
        required: [],
      },
      lint_document: {
        label: "文档排版质检",
        props: ["autoFix", "checkFonts"],
        required: [],
      },
      export_docx: {
        label: "编译导出 DOCX",
        props: ["filename"],
        required: [],
      },
      export_pdf: {
        label: "导出 PDF",
        props: ["filename"],
        required: [],
      },
    };

    const actualContract = Object.fromEntries(
      ONEDOC_TOOL_DEFINITIONS.map((def, idx) => {
        const oa = openAiTools[idx];
        expect(oa.type).toBe("function");
        expect(oa.function.name).toBe(def.name);
        expect(oa.function.description).toBe(def.description);
        expect(oa.function.parameters).toEqual(def.parameters);
        const params = def.parameters as {
          properties?: Record<string, unknown>;
          required?: readonly string[];
        };
        return [
          def.name,
          {
            label: def.label,
            props: Object.keys(params.properties ?? {}),
            required: [...(params.required ?? [])],
          },
        ];
      })
    );
    expect(actualContract).toEqual(expectedContract);

    // 3. API protocols SSOT parity including openai-codex-responses
    expect(BUILTIN_API_PROTOCOLS).toContain("openai-codex-responses");
    expect(isModelApiProtocol("openai-codex-responses")).toBe(true);
    expect(isModelApiProtocol("unknown-proto")).toBe(false);
    expect([...BUILTIN_API_PROTOCOLS]).toEqual([...FE_BUILTIN_API_PROTOCOLS]);
    expect([...CUSTOM_API_PROTOCOLS]).toEqual([...FE_CUSTOM_API_PROTOCOLS]);
  });

  it("reserves writing.revision for action batches even when the document also allows XML edits", () => {
    const edit = ONEDOC_TOOL_DEFINITIONS.find(def => def.name === "od_edit")!;
    for (const hint of [edit.description, edit.parameters.properties.expectedRevision.description]) {
      expect(hint).toMatch(/od_tree 含 writing 且 edits 使用 action.*才用 writing\.revision/);
      expect(hint).toMatch(/正文 XML.*sectionId.*od_read 的 revision.*docRevision/);
      expect(hint).toContain("多正文禁止传 action");
    }
  });

  it("wires Sidecar listeners and executes pi-tool-request -> od_tree / od_read / od_search / od_edit -> tool_call_result", async () => {
    const { useAppStore } = await import("../../src/store/useAppStore");
    const { ensurePiSidecarWired } = await import("../../src/lib/agent");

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
        c.command.type === "tool_call_result" &&
        c.command.callId === "call-tree-1"
    );
    expect(treeReply).toBeDefined();
    expect(treeReply!.expectedInstanceId).toBe(1);
    const treeData = JSON.parse(String(treeReply!.command.result));
    expect(treeData.title).toBe("智能编排测试");
    expect(treeData.assets).toEqual(["assets/deadbeef12345678.png"]);
    expect(String(treeReply!.command.result)).not.toContain(
      "SECRET_BASE64_DATA"
    );
    expect(
      treeData.sections.map((s: { sectionId: string }) => s.sectionId)
    ).toContain("s1");

    // 2. od_read on section s1 -> returns numbered lines + section-scoped revision
    await bridge.toolRequestHandler!({
      callId: "call-read-1",
      name: "od_read",
      args: { sectionId: "s1" },
      instanceId: 1,
    });
    const readReply = bridge.sentCommands.find(
      (c) =>
        c.command.type === "tool_call_result" &&
        c.command.callId === "call-read-1"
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
    expect(useAppStore.getState().pendingDiff?.summary).toBe(
      "更新性能指标为 20ms"
    );
  });

  it("blocks od_* edits on read-only .docx / .pdf files and drops stale instanceId tool requests", async () => {
    const { useAppStore } = await import("../../src/store/useAppStore");
    const { ensurePiSidecarWired } = await import("../../src/lib/agent");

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

  it("propagates real boolean isError in Sidecar tool_call_result (true on tool failure, false when content contains '\"error\"') (B2)", async () => {
    const { useAppStore } = await import("../../src/store/useAppStore");
    const { ensurePiSidecarWired } = await import("../../src/lib/agent");

    await ensurePiSidecarWired();

    // 1. Failure on read-only PDF -> isError MUST be true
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
    const errReply = bridge.sentCommands.find(
      (c) =>
        c.command.type === "tool_call_result" &&
        c.command.callId === "call-b2-err"
    );
    expect(errReply).toBeDefined();
    expect(errReply!.command.isError).toBe(true);
    expect(JSON.parse(String(errReply!.command.result)).error).toContain(
      "只读"
    );

    // 2. Successful od_search matching literal "error" -> isError MUST be false
    const store = useAppStore.getState();
    store.updateDocument(
      {
        ...store.document,
        blocks: [
          {
            type: "paragraph",
            id: "p1",
            runs: [{ text: '日志说明：出现 "error" 时请重试。' }],
          },
        ],
      },
      false
    );
    useAppStore.setState({
      activeFileKind: "od",
      activeFilePath: "C:\\ws\\doc.od",
      activeFileName: "doc.od",
    });
    await bridge.toolRequestHandler!({
      callId: "call-b2-ok-literal-error",
      name: "od_search",
      args: { query: "error" },
      instanceId: 1,
    });
    const okReply = bridge.sentCommands.find(
      (c) =>
        c.command.type === "tool_call_result" &&
        c.command.callId === "call-b2-ok-literal-error"
    );
    expect(okReply).toBeDefined();
    expect(okReply!.command.isError).toBe(false);
    expect(String(okReply!.command.result)).toContain('"error"');
    expect(JSON.parse(String(okReply!.command.result)).totalHits).toBe(1);
  });
});
