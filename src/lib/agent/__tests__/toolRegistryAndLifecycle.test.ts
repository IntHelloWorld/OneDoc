import { ONEDOC_TOOL_NAMES } from "@onedoc/agent-protocol";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetMemoryStorage } from "../../../../tests/setup/memoryStorage";

const sendCommandMock = vi.fn(async () => 1);

vi.mock("../../tauri", () => ({
  isTauriRuntime: () => false,
  piStartSidecar: vi.fn(async () => ({ running: false, instanceId: 0 })),
  piSendCommand: sendCommandMock,
  subscribePiToolRequest: vi.fn(async () => () => {}),
  subscribePiAgentEvent: vi.fn(async () => () => {}),
  subscribePiSidecarExit: vi.fn(async () => () => {}),
  checkInstalledFonts: vi.fn(async () => []),
  extractDocxText: vi.fn(async () => ""),
  extractOdText: vi.fn(async () => ""),
  extractPdfText: vi.fn(async () => ""),
  openExternalUrl: vi.fn(async () => {}),
  readTextFile: vi.fn(async () => ""),
  searchWorkspace: vi.fn(async () => []),
}));

describe("src/lib/agent toolRegistry and storeEvents lifecycle (PR-4c)", () => {
  beforeEach(() => {
    vi.resetModules();
    resetMemoryStorage();
    sendCommandMock.mockClear();
  });

  it("locks TOOL_EXECUTORS 1:1 to ONEDOC_TOOL_NAMES (13 tools) and rejects unknown/malformed calls", async () => {
    const { TOOL_EXECUTORS, executeTool } = await import("../toolRegistry");

    const registeredNames = Object.keys(TOOL_EXECUTORS).sort();
    const expectedNames = [...ONEDOC_TOOL_NAMES].sort();
    expect(registeredNames).toHaveLength(13);
    expect(registeredNames).toEqual(expectedNames);

    const badJson = await executeTool("od_tree", "{not-json");
    expect(badJson.isError).toBe(true);
    expect(JSON.parse(badJson.result).error).toContain("JSON");

    for (const raw of ["null", "[]", "0"]) {
      const res = await executeTool("od_edit", raw);
      expect(res.isError).toBe(true);
      expect(JSON.parse(res.result).error).toContain("JSON");
    }

    const unknownTool = await executeTool("nonexistent_tool", "{}");
    expect(unknownTool.isError).toBe(true);
    expect(JSON.parse(unknownTool.result).error).toContain("未知工具");

    // Prototype keys must never be invoked as tool executors
    const protoTool = await executeTool("toString", "{}");
    expect(protoTool.isError).toBe(true);
    expect(JSON.parse(protoTool.result).error).toContain("未知工具");
  });

  it("requires an explicit od_edit batch and only stages deletion for an empty string", async () => {
    const { useAppStore } = await import("../../../store/useAppStore");
    const { executeTool } = await import("../toolRegistry");
    const document = {
      ...useAppStore.getState().document,
      title: "File name",
      blocks: [
        { type: "title" as const, id: "title1", text: "Displayed heading" },
        { type: "paragraph" as const, id: "p1", runs: [{ text: "Keep this draft" }] },
      ],
    };
    useAppStore.setState({ document, activeFileKind: "od", pendingDiff: null });
    const before = useAppStore.getState();
    const edit = (args: object) => executeTool("od_edit", JSON.stringify(args));
    const summary = "Remove draft";
    const oldText = " draft";
    const edits = [{ oldText, newText: "" }];
    const search = await executeTool("od_search", JSON.stringify({ query: "draft" }));
    const { docRevision, hits } = JSON.parse(search.result);
    const startLine: number = hits[0].line;

    for (const args of [
      { summary, oldText },
      { summary, oldText, newText: "" },
      { summary, edits: [] },
      { summary, edits: edits[0] },
      { edits },
      { summary: 1, edits },
      { summary, edits, sectionId: null },
      { summary, edits, sectionId: " " },
      { summary, edits, expectedRevision: false },
      { summary, edits, expectedRevision: "" },
      { summary, edits: [{ startLine: String(startLine), oldText, newText: "" }], expectedRevision: docRevision },
      { summary, edits: [{ oldText }] },
      { summary, edits: [{ oldText, newText: null }] },
      { summary, edits: [{ oldText, newText: 0 }] },
    ]) {
      const res = await edit(args);
      expect(res.isError, JSON.stringify(args)).toBe(true);
      expect(JSON.parse(res.result)).toMatchObject({ ok: false, error: expect.any(String) });
      expect(useAppStore.getState()).toBe(before);
    }

    const deletion = await edit({
      summary, edits: [{ startLine, oldText, newText: "" }], expectedRevision: docRevision,
    });
    expect(deletion.isError).toBe(false);
    const pending = useAppStore.getState();
    expect(pending.document).toBe(document);
    expect(pending.editRevision).toBe(before.editRevision);
    expect(pending.isDirty).toBe(before.isDirty);
    expect(pending.pendingDiff).toMatchObject({
      summary,
      proposedBlocks: [
        { type: "title", text: "Displayed heading" },
        { type: "paragraph", runs: [{ text: "Keep this" }] },
      ],
    });

    const rejected = await edit({ summary, edits: [
      { oldText: "Keep", newText: "Change" }, { oldText: " this" },
    ] });
    expect(rejected.isError).toBe(true);
    expect(JSON.parse(rejected.result)).toMatchObject({ failedIndex: 1, error: expect.stringContaining("newText") });
    expect(useAppStore.getState()).toBe(pending);
  });

  it("bindAgentStoreLifecycle wires and cleanly unsubscribes storeEvents without cycles", async () => {
    const { storeEvents } = await import("../../../store/services/storeEvents");
    const { bindAgentStoreLifecycle } = await import("../index");

    const workspaceCalls: string[] = [];
    const docCalls: (string | null)[] = [];

    const unbindAgent = bindAgentStoreLifecycle();
    const unsubProbeWs = storeEvents.on("workspace:loaded", ({ workspacePath }) => {
      workspaceCalls.push(workspacePath);
    });
    const unsubProbeDoc = storeEvents.on("document:switched", ({ docKey }) => {
      docCalls.push(docKey);
    });

    storeEvents.emit("workspace:loaded", { workspacePath: "C:\\ws\\demo" });
    storeEvents.emit("document:switched", { docKey: "C:\\ws\\demo\\a.od" });

    expect(workspaceCalls).toEqual(["C:\\ws\\demo"]);
    expect(docCalls).toEqual(["C:\\ws\\demo\\a.od"]);

    unbindAgent();
    unsubProbeWs();
    unsubProbeDoc();

    storeEvents.emit("workspace:loaded", { workspacePath: "C:\\ws\\after" });
    storeEvents.emit("document:switched", { docKey: "C:\\ws\\after\\b.od" });
    expect(workspaceCalls).toEqual(["C:\\ws\\demo"]);
    expect(docCalls).toEqual(["C:\\ws\\demo\\a.od"]);
  });
});
