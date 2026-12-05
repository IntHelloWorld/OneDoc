// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

const mockAgentEngine = vi.hoisted(() => ({
  bindAgentStoreLifecycle: vi.fn(),
  initPiSidecar: vi.fn(async () => {}),
  refreshPiProviders: vi.fn(async () => {}),
  syncPiProviderConfig: vi.fn(async () => {}),
  testPiProviderConnection: vi.fn(async () => ({ ok: true, message: "ok" })),
  startPiLogin: vi.fn(async () => {}),
  cancelPiLogin: vi.fn(async () => {}),
  respondPiLoginPrompt: vi.fn(async () => {}),
  logoutPiProvider: vi.fn(async () => {}),
  setPiProviderApiKey: vi.fn(async () => {}),
  clearPiProviderApiKey: vi.fn(async () => ({ cleared: true })),
  sendAgentPrompt: vi.fn(async () => {}),
  steerAgentPrompt: vi.fn(async () => {}),
  followUpAgentPrompt: vi.fn(async () => {}),
  stopAgentExecution: vi.fn(async () => {}),
  resetAgentSession: vi.fn(async () => true),
  compactAgentSession: vi.fn(async () => {}),
  refreshAgentSessions: vi.fn(async () => {}),
  loadAgentSession: vi.fn(async () => {}),
  deleteAgentSession: vi.fn(async () => true),
}));

vi.mock("../../../lib/agent", () => mockAgentEngine);
vi.mock("../../../lib/tauri/runtime", async (importOriginal) => {
  const actual = await importOriginal<
    typeof import("../../../lib/tauri/runtime")
  >();
  return {
    ...actual,
    isTauriRuntime: () => false,
  };
});

import { useAppStore } from "../../../store/useAppStore";
import type { AgentMessage } from "../../../types/agent";
import type { DocBlock, DocDocument } from "../../../types/document";
import { AgentPanel } from "../AgentPanel";

const INITIAL_STORE_STATE = useAppStore.getState();

function resetStoreState() {
  useAppStore.setState(INITIAL_STORE_STATE, true);
}

function makeDoc(blocks: DocBlock[]): DocDocument {
  return {
    id: "doc-agent-panel-test",
    title: "测试文档",
    styleProfileId: "academic-thesis",
    updatedAt: "2026-12-06T00:00:00.000Z",
    blocks,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  resetStoreState();
});

afterEach(() => {
  cleanup();
});

describe("Porcelain Azure v2 AgentPanel, Reasoning Chips, PendingDiffStrip & Composer", () => {
  it("renders open borderless AgentPanel on #FAFBFC without Sparkles, pitch-black fills, or purple/indigo gradients", () => {
    useAppStore.setState({
      messages: [],
      activeFileName: "架构设计规范.od",
      isAgentRunning: false,
      pendingDiff: null,
    });

    const { container } = render(<AgentPanel />);
    const aside = container.querySelector("aside") as HTMLElement;
    expect(aside).toBeTruthy();
    expect(aside.className).toContain("bg-[var(--surface-shell)]");
    expect(aside.className).toContain("border-[var(--border-hairline)]");

    // Empty state uses OneDocAiPrismIcon (SVG) and Cobalt login CTA
    expect(container.querySelectorAll("svg").length).toBeGreaterThan(0);
    const loginBtn = screen.getByRole("button", { name: "登录配置" });
    expect(loginBtn.className).toContain("onedoc-cobalt-cta");

    // Zero prohibited classes or Sparkles
    expect(container.innerHTML).not.toMatch(
      /bg-zinc-900|bg-black|indigo-|violet-|purple-|lucide-sparkles/
    );
  });

  it("renders borderless user bubbles, open-flow AI typography, and collapsible 24px reasoning mist chips", () => {
    const messages: AgentMessage[] = [
      {
        id: "u1",
        role: "user",
        content: "请优化 1.1 核心特性的架构表述。",
        timestamp: "2026-12-06T00:00:00Z",
      },
      {
        id: "a1",
        role: "assistant",
        thinking: "先读取 §1.1 段落内容并核对排版术语规范。",
        tools: [
          {
            id: "t1",
            name: "od_read",
            argsPreview: '{"section":"1.1"}',
            resultPreview: "读取成功",
            status: "done",
          },
        ],
        content: "已为您修订 **§1.1 核心特性** 中的引擎描述。",
        timestamp: "2026-12-06T00:00:02Z",
      },
    ];

    useAppStore.setState({
      messages,
      isAgentRunning: false,
    });

    const { container } = render(<AgentPanel />);

    // User bubble uses borderless #EEF1F5
    const userText = screen.getByText("请优化 1.1 核心特性的架构表述。");
    const userBubble = userText.closest("div") as HTMLElement;
    expect(userBubble.className).toContain("bg-[#EEF1F5]");
    expect(userBubble.className).not.toContain("border-zinc");

    // Thinking & Tool calls start collapsed as 24px (h-6) sky-tinted reasoning mist chips
    const thinkingChip = screen
      .getByText("思考过程")
      .closest("button") as HTMLButtonElement;
    const toolChip = screen
      .getByText("读取语义源码切片")
      .closest("button") as HTMLButtonElement;
    expect(thinkingChip.className).toContain("h-6");
    expect(thinkingChip.className).toContain("bg-[rgba(37,99,235,0.06)]");
    expect(thinkingChip.className).toContain("text-[#3B5BDB]");
    expect(toolChip.className).toContain("h-6");
    expect(toolChip.className).toContain("bg-[rgba(37,99,235,0.06)]");
    expect(toolChip.className).toContain("text-[#3B5BDB]");

    // Details remain collapsed initially and expand on click
    expect(screen.queryByText(/先读取 §1\.1/)).toBeNull();
    fireEvent.click(thinkingChip);
    expect(screen.getByText(/先读取 §1\.1/)).toBeTruthy();

    expect(screen.queryByText(/读取成功/)).toBeNull();
    fireEvent.click(toolChip);
    expect(screen.getByText(/读取成功/)).toBeTruthy();

    expect(container.innerHTML).not.toMatch(
      /bg-zinc-900|bg-black|indigo-|violet-|purple-/
    );
  });

  it("PendingDiffStrip displays section jump (§) chips and triggers scroll/accept/reject actions", () => {
    const scrollSpy = vi.fn();
    const h1: DocBlock = {
      type: "heading",
      id: "h-1",
      level: 1,
      text: "核心特性",
    };
    const p1: DocBlock = {
      type: "paragraph",
      id: "p-1",
      runs: [{ text: "原排版引擎" }],
    };
    const p1Proposed: DocBlock = {
      type: "paragraph",
      id: "p-1",
      runs: [{ text: "声明式排版引擎" }],
    };

    act(() => {
      useAppStore.getState().switchDocumentTemplate("academic-thesis");
      useAppStore.setState({
        activeFileKind: "od",
        document: makeDoc([h1, p1]),
        requestScrollToBlock: scrollSpy,
      });
      useAppStore.getState().applyAgentProposal("术语统一", [h1, p1Proposed]);
    });

    render(<AgentPanel />);

    expect(screen.getByText("1 处待审阅修订")).toBeTruthy();
    const jumpChip = screen.getByRole("button", { name: /^§/ });
    expect(jumpChip.textContent).toBe("§1");
    fireEvent.click(jumpChip);
    expect(scrollSpy).toHaveBeenCalledWith("p-1");

    const acceptAllBtn = screen.getByRole("button", { name: "全部接受" });
    expect(acceptAllBtn.className).toContain("onedoc-cobalt-cta");
    fireEvent.click(acceptAllBtn);
    expect(useAppStore.getState().pendingDiff).toBeNull();
  });

  it("AgentComposer shows @ context pills, luminous focus/streaming rim, and sends prompt via Cobalt ↑ button", () => {
    useAppStore.setState({
      activeFileName: "架构设计规范.od",
      attachedFiles: [
        { path: "C:\\ws\\参考资料.pdf", name: "参考资料.pdf", kind: "pdf" },
      ],
      isAgentRunning: false,
    });

    render(<AgentPanel />);

    expect(screen.getByText("@参考资料.pdf")).toBeTruthy();
    const textarea = screen.getByPlaceholderText(
      "描述写作目标、文档大纲或排版调整..."
    ) as HTMLTextAreaElement;
    const card = textarea.closest("div") as HTMLElement;
    expect(card.className).toContain("rounded-lg");
    expect(card.className).toContain("bg-white");

    // Focus adds luminous azure rim; blur clears it when idle
    fireEvent.focus(textarea);
    expect(card.className).toContain("ai-luminous-rim");
    expect(card.className).not.toContain("ai-streaming-rim");
    fireEvent.blur(textarea);
    expect(card.className).not.toContain("ai-luminous-rim");

    // Streaming enables 2.4s streaming rim sheen
    act(() => {
      useAppStore.setState({ isAgentRunning: true });
    });
    expect(card.className).toContain("ai-luminous-rim");
    expect(card.className).toContain("ai-streaming-rim");

    // Return to idle and send via Cobalt ↑ button
    act(() => {
      useAppStore.setState({ isAgentRunning: false });
    });
    fireEvent.change(textarea, { target: { value: "请润色第 1.1 节" } });
    const sendBtn = screen.getByRole("button", { name: "发送" });
    expect(sendBtn.className).toContain("onedoc-cobalt-cta");
    fireEvent.click(sendBtn);
    expect(mockAgentEngine.sendAgentPrompt).toHaveBeenCalledWith(
      "请润色第 1.1 节"
    );
    expect(textarea.value).toBe("");

    // Detach @ context pill
    fireEvent.click(screen.getByRole("button", { name: "移除 参考资料.pdf" }));
    expect(useAppStore.getState().attachedFiles).toEqual([]);
  });
});
