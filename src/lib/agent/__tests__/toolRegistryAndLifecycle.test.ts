import { ONEDOC_TOOL_NAMES } from "@onedoc/agent-protocol";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetMemoryStorage } from "../../../../tests/setup/memoryStorage";

const sendCommandMock = vi.fn(async () => 1);

vi.mock("../../tauriBridge", () => ({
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
  inspectDocxParagraphs: vi.fn(async () => []),
  openExternalUrl: vi.fn(async () => {}),
  patchDocx: vi.fn(async () => ({})),
  readTextFile: vi.fn(async () => ""),
  searchWorkspace: vi.fn(async () => []),
}));

describe("src/lib/agent toolRegistry and storeEvents lifecycle (PR-4c)", () => {
  beforeEach(() => {
    vi.resetModules();
    resetMemoryStorage();
    sendCommandMock.mockClear();
  });

  it("locks TOOL_EXECUTORS 1:1 to ONEDOC_TOOL_NAMES (15 tools) and rejects unknown/malformed calls", async () => {
    const { TOOL_EXECUTORS, executeTool } = await import("../toolRegistry");

    const registeredNames = Object.keys(TOOL_EXECUTORS).sort();
    const expectedNames = [...ONEDOC_TOOL_NAMES].sort();
    expect(registeredNames).toHaveLength(15);
    expect(registeredNames).toEqual(expectedNames);

    const badJson = await executeTool("od_tree", "{not-json");
    expect(badJson.isError).toBe(true);
    expect(JSON.parse(badJson.result).error).toContain("JSON");

    const unknownTool = await executeTool("nonexistent_tool", "{}");
    expect(unknownTool.isError).toBe(true);
    expect(JSON.parse(unknownTool.result).error).toContain("未知工具");

    // Prototype keys must never be invoked as tool executors
    const protoTool = await executeTool("toString", "{}");
    expect(protoTool.isError).toBe(true);
    expect(JSON.parse(protoTool.result).error).toContain("未知工具");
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
