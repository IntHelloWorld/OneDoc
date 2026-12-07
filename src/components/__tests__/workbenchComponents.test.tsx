// @vitest-environment happy-dom
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";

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

const mockRuntime = vi.hoisted(() => ({
  isTauriRuntime: vi.fn(() => false),
  pickWorkspaceFolder: vi.fn(async () => null as string | null),
}));

vi.mock("../../lib/agent", () => mockAgentEngine);
vi.mock("../../lib/tauri/runtime", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/tauri/runtime")>();
  return {
    ...actual,
    isTauriRuntime: mockRuntime.isTauriRuntime,
    pickWorkspaceFolder: mockRuntime.pickWorkspaceFolder,
  };
});

import * as providerUtils from "../../lib/providerUtils";
import { BUILTIN_STYLE_PRESETS, cloneStyleProfile } from "../../presets/stylePresets";
import { useAppStore } from "../../store/useAppStore";
import type { AgentMessage, ProviderCatalogItem } from "../../types/agent";
import type { DotxTemplateEntry } from "../../types/style";
import type { DisplayFileTreeNode } from "../../lib/workspace";
import { ModalDialog, resetModalStackForTests } from "../common/ModalDialog";
import { SettingsModal } from "../settings/SettingsModal";
import { AgentPanel } from "../agent/AgentPanel";
import { AgentMessageItem } from "../agent/AgentMessageItem";
import { FileTreeSidebar } from "../sidebar/FileTreeSidebar";
import { FileTreeRow } from "../sidebar/FileTreeRow";
import { LintPanel } from "../sidebar/LintPanel";
import { OutlinePanel } from "../sidebar/OutlinePanel";
import { PagedPreview } from "../preview/PagedPreview";
import { TitleBar } from "../titlebar/TitleBar";
import { FindReplaceBar } from "../FindReplaceBar";
import { UnsavedChangesModal } from "../UnsavedChangesModal";
import { useGlobalShortcuts } from "../../hooks/useGlobalShortcuts";
import { useJumpToBlock } from "../../hooks/useJumpToBlock";
import { useWorkspaceSync } from "../../hooks/useWorkspaceSync";

const INITIAL_STORE_STATE = useAppStore.getState();

function resetStoreState() {
  useAppStore.setState(INITIAL_STORE_STATE, true);
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRuntime.isTauriRuntime.mockReturnValue(false);
  resetModalStackForTests();
  resetStoreState();
});

afterEach(() => {
  cleanup();
  resetModalStackForTests();
});

describe("Wave 5A RTL component & hook verification", () => {
  it("ModalDialog nested stack isolates Escape key to top-most layer and respects closeDisabled", () => {
    const onCloseBase = vi.fn();
    const onCloseStacked = vi.fn();
    const onCloseConfirm = vi.fn();

    function StackHarness() {
      const [baseOpen, setBaseOpen] = useState(true);
      const [baseDisabled, setBaseDisabled] = useState(true);
      const [stackedOpen, setStackedOpen] = useState(true);
      const [confirmOpen, setConfirmOpen] = useState(true);

      return (
        <div>
          <button
            type="button"
            onClick={() => setBaseDisabled(false)}
          >
            enable-base-close
          </button>
          <ModalDialog
            open={baseOpen}
            onClose={() => {
              onCloseBase();
              setBaseOpen(false);
            }}
            layer="base"
            closeDisabled={baseDisabled}
            ariaLabel="base-modal"
          >
            <div>base-content</div>
          </ModalDialog>
          <ModalDialog
            open={stackedOpen}
            onClose={() => {
              onCloseStacked();
              setStackedOpen(false);
            }}
            layer="stacked"
            ariaLabel="stacked-modal"
          >
            <div>stacked-content</div>
          </ModalDialog>
          <ModalDialog
            open={confirmOpen}
            onClose={() => {
              onCloseConfirm();
              setConfirmOpen(false);
            }}
            layer="confirm"
            ariaLabel="confirm-modal"
          >
            <div>confirm-content</div>
          </ModalDialog>
        </div>
      );
    }

    render(<StackHarness />);
    expect(screen.getByText("confirm-content")).toBeTruthy();
    expect(screen.getByText("stacked-content")).toBeTruthy();
    expect(screen.getByText("base-content")).toBeTruthy();

    // First Escape closes only confirm modal
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onCloseConfirm).toHaveBeenCalledTimes(1);
    expect(onCloseStacked).toHaveBeenCalledTimes(0);
    expect(onCloseBase).toHaveBeenCalledTimes(0);
    expect(screen.queryByText("confirm-content")).toBeNull();
    expect(screen.getByText("stacked-content")).toBeTruthy();

    // Second Escape closes only stacked modal
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onCloseStacked).toHaveBeenCalledTimes(1);
    expect(onCloseBase).toHaveBeenCalledTimes(0);
    expect(screen.queryByText("stacked-content")).toBeNull();
    expect(screen.getByText("base-content")).toBeTruthy();

    // Third Escape while base has closeDisabled=true does NOT close base
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onCloseBase).toHaveBeenCalledTimes(0);
    expect(screen.getByText("base-content")).toBeTruthy();

    // Re-enable base close and press Escape
    fireEvent.click(screen.getByText("enable-base-close"));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onCloseBase).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("base-content")).toBeNull();
  });

  it("SettingsModal is Mount-Gated: closed state runs zero effects and opens/closes via ModalDialog", async () => {
    mockRuntime.isTauriRuntime.mockReturnValue(true);
    const sampleCatalog: ProviderCatalogItem[] = [
      {
        id: "anthropic",
        name: "Anthropic",
        hasOAuth: true,
        oauthName: "Claude Pro/Max",
        oauthAuthenticated: false,
        hasApiKey: true,
        apiKeyAuthenticated: false,
        hasStoredApiKey: false,
        hasStoredConfig: false,
        oauthModels: [
          {
            id: "claude-sonnet-4-5",
            name: "Claude Sonnet 4.5",
            api: "anthropic-messages",
            reasoning: true,
            contextWindow: 200000,
            maxTokens: 16384,
          },
        ],
        apiKeyModels: [
          {
            id: "claude-sonnet-4-5",
            name: "Claude Sonnet 4.5",
            api: "anthropic-messages",
            reasoning: true,
            contextWindow: 200000,
            maxTokens: 16384,
          },
        ],
      },
    ];

    useAppStore.setState({
      settingsOpen: false,
      providerCatalog: sampleCatalog,
      authFlow: null,
    });

    const { container } = render(<SettingsModal />);
    expect(container.firstChild).toBeNull();
    expect(mockAgentEngine.refreshPiProviders).not.toHaveBeenCalled();

    // Mutate catalog while closed: still zero mount effects
    useAppStore.setState({ providerCatalog: [...sampleCatalog] });
    expect(container.firstChild).toBeNull();
    expect(mockAgentEngine.refreshPiProviders).not.toHaveBeenCalled();

    // Open settings modal -> mounts body and refreshes providers once
    act(() => {
      useAppStore.getState().setSettingsOpen(true);
    });
    await waitFor(() => {
      expect(screen.getByRole("dialog")).toBeTruthy();
    });
    expect(mockAgentEngine.refreshPiProviders).toHaveBeenCalledTimes(1);

    // Switch to custom endpoint tab
    fireEvent.click(screen.getByText("私有端点 / Ollama"));
    expect(screen.getByText("私有端点与协议参数")).toBeTruthy();

    // While OAuth flow is running, Escape must NOT close modal
    act(() => {
      useAppStore.setState({
        authFlow: {
          loginId: "login-1",
          providerId: "anthropic",
          providerName: "Claude Pro/Max",
          status: "running",
          progressMessages: [],
        },
      });
    });
    fireEvent.keyDown(window, { key: "Escape" });
    expect(useAppStore.getState().settingsOpen).toBe(true);

    // Clear running authFlow -> Escape closes modal and unmounts body
    act(() => {
      useAppStore.setState({ authFlow: null });
    });
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => {
      expect(useAppStore.getState().settingsOpen).toBe(false);
    });
    expect(container.firstChild).toBeNull();
  });

  it("AgentPanel Composer input typing does NOT re-render AgentPanel or message list", () => {
    const messages: AgentMessage[] = [
      {
        id: "m1",
        role: "user",
        content: "请帮我起草项目方案",
        timestamp: "2026-01-01T00:00:00Z",
      },
      {
        id: "m2",
        role: "assistant",
        content: "好的，已为您起草项目方案大纲。",
        timestamp: "2026-01-01T00:00:01Z",
      },
    ];

    useAppStore.setState({
      messages,
      activeFileName: "proposal.od",
      isAgentRunning: false,
    });

    const describeSpy = vi.spyOn(providerUtils, "describeActiveProvider");

    render(<AgentPanel />);
    expect(screen.getByText("请帮我起草项目方案")).toBeTruthy();
    expect(screen.getByText("好的，已为您起草项目方案大纲。")).toBeTruthy();

    const rendersBeforeTyping = describeSpy.mock.calls.length;
    const textarea = screen.getByPlaceholderText(
      "描述写作目标、文档大纲或排版调整..."
    ) as HTMLTextAreaElement;

    for (const draft of ["请", "请优", "请优化", "请优化第", "请优化第二章"]) {
      fireEvent.change(textarea, { target: { value: draft } });
    }

    expect(textarea.value).toBe("请优化第二章");
    // AgentPanel calls describeActiveProvider on every render; 0 additional calls proves
    // typing in AgentComposer is completely isolated from AgentPanel & AgentMessageList.
    expect(describeSpy.mock.calls.length).toBe(rendersBeforeTyping);

    describeSpy.mockRestore();
  });

  it("AgentMessageItem React.memo skips re-rendering unchanged prior messages", () => {
    let firstRenderReads = 0;
    let secondRenderReads = 0;

    const firstMsg: AgentMessage = {
      id: "m1",
      role: "user",
      get content() {
        firstRenderReads += 1;
        return "第一条历史消息";
      },
      timestamp: "2026-01-01T00:00:00Z",
    };
    const secondMsgV1: AgentMessage = {
      id: "m2",
      role: "assistant",
      get content() {
        secondRenderReads += 1;
        return "生成中...";
      },
      isStreaming: true,
      timestamp: "2026-01-01T00:00:01Z",
    };
    const secondMsgV2: AgentMessage = {
      id: "m2",
      role: "assistant",
      get content() {
        secondRenderReads += 1;
        return "生成完成。";
      },
      isStreaming: false,
      timestamp: "2026-01-01T00:00:02Z",
    };

    function MemoHarness({ msgs }: { msgs: AgentMessage[] }) {
      return (
        <div>
          {msgs.map((msg) => (
            <AgentMessageItem key={msg.id} message={msg} />
          ))}
        </div>
      );
    }

    const { rerender } = render(<MemoHarness msgs={[firstMsg, secondMsgV1]} />);
    const firstAfterMount = firstRenderReads;
    const secondAfterMount = secondRenderReads;
    expect(firstAfterMount).toBeGreaterThan(0);
    expect(secondAfterMount).toBeGreaterThan(0);

    // Updating m2 while keeping m1 reference identical MUST NOT re-render m1
    rerender(<MemoHarness msgs={[firstMsg, secondMsgV2]} />);
    expect(firstRenderReads).toBe(firstAfterMount);
    expect(secondRenderReads).toBeGreaterThan(secondAfterMount);
    expect(screen.getByText("生成完成。")).toBeTruthy();
  });

  it("FileTreeSidebar filters/toggles folders/attaches context and FileTreeRow memo skips unaffected rows", () => {
    const tree: DisplayFileTreeNode[] = [
      {
        name: "docs",
        path: "C:\\ws\\docs",
        relativePath: "docs",
        isDir: true,
        kind: "dir",
        children: [
          {
            name: "alpha.od",
            path: "C:\\ws\\docs\\alpha.od",
            relativePath: "docs/alpha.od",
            isDir: false,
            kind: "od",
          },
          {
            name: "beta.md",
            path: "C:\\ws\\docs\\beta.md",
            relativePath: "docs/beta.md",
            isDir: false,
            kind: "md",
          },
        ],
      },
      {
        name: "gamma.od",
        path: "C:\\ws\\gamma.od",
        relativePath: "gamma.od",
        isDir: false,
        kind: "od",
      },
    ];

    useAppStore.setState({
      workspacePath: "C:\\ws",
      fileTree: tree,
      sidebarTab: "files",
      activeFilePath: "C:\\ws\\docs\\alpha.od",
      attachedFiles: [],
    });

    render(<FileTreeSidebar />);
    expect(screen.getByText("alpha.od")).toBeTruthy();
    expect(screen.getByText("beta.md")).toBeTruthy();
    expect(screen.getByText("gamma.od")).toBeTruthy();
    // Soft-tinted Porcelain Azure format badges
    expect(screen.getAllByText(".od").length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText(".md")).toBeTruthy();

    // Filter narrows visible tree
    const searchInput = screen.getByPlaceholderText("搜索工作区文件...");
    fireEvent.change(searchInput, { target: { value: "beta" } });
    expect(screen.getByText("beta.md")).toBeTruthy();
    expect(screen.queryByText("gamma.od")).toBeNull();

    // Clear filter restores all rows
    fireEvent.click(screen.getByLabelText("清除搜索"));
    expect(screen.getByText("gamma.od")).toBeTruthy();

    // Attach beta.md to Agent context
    const attachBtns = screen.getAllByTitle("附加为 Agent 参考资料 (@引用)");
    fireEvent.click(attachBtns[1]); // beta.md
    expect(
      useAppStore
        .getState()
        .attachedFiles.some((f) => f.path === "C:\\ws\\docs\\beta.md")
    ).toBe(true);

    // Collapse folder hides its children
    fireEvent.click(screen.getByText("docs"));
    expect(screen.queryByText("alpha.od")).toBeNull();
    fireEvent.click(screen.getByText("docs"));
    expect(screen.getByText("alpha.od")).toBeTruthy();

    cleanup();

    // Verify FileTreeRow custom React.memo comparator skips untouched leaf rows
    let alphaNameReads = 0;
    let gammaNameReads = 0;
    const alphaNode: DisplayFileTreeNode = {
      ...tree[0].children![0],
      get name() {
        alphaNameReads += 1;
        return "alpha.od";
      },
    };
    const gammaNode: DisplayFileTreeNode = {
      ...tree[1],
      get name() {
        gammaNameReads += 1;
        return "gamma.od";
      },
    };
    const onOpen = vi.fn();
    const onAttach = vi.fn();
    const onDetach = vi.fn();
    const emptyAttached = new Set<string>();

    function RowMemoHarness({
      activePath,
    }: {
      activePath: string | null;
    }) {
      return (
        <div>
          <FileTreeRow
            node={alphaNode}
            depth={0}
            filter=""
            activeFilePath={activePath}
            attachedPathSet={emptyAttached}
            onOpenFile={onOpen}
            onAttachFile={onAttach}
            onDetachFile={onDetach}
          />
          <FileTreeRow
            node={gammaNode}
            depth={0}
            filter=""
            activeFilePath={activePath}
            attachedPathSet={emptyAttached}
            onOpenFile={onOpen}
            onAttachFile={onAttach}
            onDetachFile={onDetach}
          />
        </div>
      );
    }

    const { rerender } = render(<RowMemoHarness activePath={null} />);
    const alphaAfterMount = alphaNameReads;
    const gammaAfterMount = gammaNameReads;
    expect(alphaAfterMount).toBeGreaterThan(0);
    expect(gammaAfterMount).toBeGreaterThan(0);

    // Activate alpha -> ONLY alpha re-renders; untouched gamma skips render completely
    rerender(<RowMemoHarness activePath={alphaNode.path} />);
    expect(alphaNameReads).toBeGreaterThan(alphaAfterMount);
    expect(gammaNameReads).toBe(gammaAfterMount);
  });

  it("useGlobalShortcuts, useJumpToBlock, and useWorkspaceSync wire lifecycle and shortcuts cleanly", () => {
    const unbindSpy = vi.fn();
    mockAgentEngine.bindAgentStoreLifecycle.mockReturnValue(unbindSpy);

    const saveSpy = vi.fn(async () => true);
    const undoSpy = vi.fn();
    const redoSpy = vi.fn();
    const initStylesSpy = vi.fn(async () => {});
    const scrollSpy = vi.fn();

    useAppStore.setState({
      activeFileKind: "od",
      saveActiveFile: saveSpy,
      undo: undoSpy,
      redo: redoSpy,
      initInstalledStyles: initStylesSpy,
      requestScrollToBlock: scrollSpy,
      selectedBlockIds: [],
      findReplaceOpen: false,
    });

    function HooksHarness() {
      useWorkspaceSync();
      useGlobalShortcuts();
      const jump = useJumpToBlock();
      return (
        <div>
          <input aria-label="editable-field" />
          <button type="button" onClick={() => jump("blk-42")}>
            jump-block
          </button>
        </div>
      );
    }

    const { unmount } = render(<HooksHarness />);
    expect(mockAgentEngine.bindAgentStoreLifecycle).toHaveBeenCalledTimes(1);
    expect(initStylesSpy).toHaveBeenCalledTimes(1);

    // Ctrl+S saves active file
    fireEvent.keyDown(window, { key: "s", ctrlKey: true });
    expect(saveSpy).toHaveBeenCalledTimes(1);

    // Ctrl+F / Ctrl+H opens find/replace bar
    fireEvent.keyDown(window, { key: "f", ctrlKey: true });
    expect(useAppStore.getState().findReplaceOpen).toBe(true);
    expect(useAppStore.getState().findReplaceMode).toBe("find");

    fireEvent.keyDown(window, { key: "h", ctrlKey: true });
    expect(useAppStore.getState().findReplaceMode).toBe("replace");

    // Ctrl+Z inside <input> is ignored by global undo
    const input = screen.getByLabelText("editable-field");
    fireEvent.keyDown(input, { key: "z", ctrlKey: true });
    expect(undoSpy).not.toHaveBeenCalled();

    // Ctrl+Z and Ctrl+Y on window trigger undo / redo
    fireEvent.keyDown(window, { key: "z", ctrlKey: true });
    expect(undoSpy).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(window, { key: "y", ctrlKey: true });
    expect(redoSpy).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(window, { key: "z", ctrlKey: true, shiftKey: true });
    expect(redoSpy).toHaveBeenCalledTimes(2);

    // useJumpToBlock selects block and requests scroll
    fireEvent.click(screen.getByText("jump-block"));
    expect(useAppStore.getState().selectedBlockIds).toEqual(["blk-42"]);
    expect(scrollSpy).toHaveBeenCalledWith("blk-42");

    // Unmount releases agent lifecycle listener
    unmount();
    expect(unbindSpy).toHaveBeenCalledTimes(1);
  });

  it("FindReplaceBar is mount-gated and UnsavedChangesModal closes via ModalDialog Escape", async () => {
    useAppStore.setState({ findReplaceOpen: false });
    const { container } = render(
      <FindReplaceBar
        caseSensitive={false}
        onCaseSensitiveChange={() => {}}
      />
    );
    expect(container.firstChild).toBeNull();

    const confirmSwitchSpy = vi.fn(async () => {});
    useAppStore.setState({
      activeFileName: "draft.od",
      pendingSwitchNode: {
        name: "next.od",
        path: "C:\\ws\\next.od",
        relativePath: "next.od",
        isDir: false,
        kind: "od",
      },
      confirmSwitchFile: confirmSwitchSpy,
    });

    render(<UnsavedChangesModal />);
    expect(screen.getByText("当前文档有未保存修改")).toBeTruthy();
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => {
      expect(confirmSwitchSpy).toHaveBeenCalledWith("cancel");
    });
  });

  it("PendingConvertOutputHint lives cleanly in styleSlice store instead of module global", () => {
    const store = useAppStore.getState();
    store.setPendingConvertOutputHint("C:\\ws\\source.docx", "converted.od");
    expect(useAppStore.getState().pendingConvertOutputHint).toEqual({
      sourcePath: "C:\\ws\\source.docx",
      outputName: "converted.od",
    });

    // Wrong source path does not consume
    expect(store.consumePendingConvertOutputHint("C:\\ws\\other.docx")).toBeNull();
    expect(useAppStore.getState().pendingConvertOutputHint).not.toBeNull();

    // Matching source path consumes once and clears
    expect(store.consumePendingConvertOutputHint("C:\\ws\\source.docx")).toBe(
      "converted.od"
    );
    expect(useAppStore.getState().pendingConvertOutputHint).toBeNull();
  });

  it("OutlinePanel updates rendered heading numbering live via useActiveStyle() without void hacks", () => {
    useAppStore.setState({
      activeFileKind: "od",
      document: {
        id: "doc-outline-test",
        title: "大纲测试",
        styleProfileId: "academic-thesis",
        updatedAt: "2026-01-01T00:00:00Z",
        blocks: [
          { type: "heading", id: "h1", level: 1, text: "引言" },
          { type: "heading", id: "h2", level: 2, text: "研究背景" },
        ],
      },
    });
    useAppStore.getState().switchDocumentTemplate("academic-thesis");

    render(<OutlinePanel />);
    expect(screen.getByText("引言")).toBeTruthy();
    expect(screen.getByText("研究背景")).toBeTruthy();
    // Academic preset uses decimal numbering ("1 " / "1.1 ")
    expect(screen.getByText("1.1")).toBeTruthy();

    // Switching to gov-gbt9704 preset updates OutlinePanel numbering live ("一、" / "（一）")
    act(() => {
      useAppStore.getState().switchDocumentTemplate("gov-gbt9704");
    });
    expect(screen.getByText("一、")).toBeTruthy();
    expect(screen.getByText("（一）")).toBeTruthy();
  });

  it("LintPanel distinguishes missing-font warnings from alias-font info notices", () => {
    useAppStore.setState({
      activeFileKind: "od",
      lintReport: {
        score: 92,
        checkedAt: "2026-12-05T00:00:00Z",
        summary: { errors: 0, warnings: 1, infos: 1 },
        issues: [
          {
            id: "missing-font-CustomFont",
            severity: "warning",
            rule: "missing-font",
            autoFixable: false,
            message: "样式引用的字体“CustomFont”未在当前操作系统安装，导出或渲染时可能发生字体回退",
            suggestion: "安装对应字体文件或在样式工作室更换为系统已安装字体",
          },
          {
            id: "alias-font-仿宋_GB2312",
            severity: "info",
            rule: "alias-font",
            autoFixable: false,
            message: "样式引用的字体“仿宋_GB2312”未精确安装，当前仅匹配到系统别名字体“仿宋”，导出或渲染时可能存在版式微小漂移风险",
            suggestion: "如需严格一致版式，请安装“仿宋_GB2312”原字库或在样式工作室切换为“仿宋”",
          },
        ],
      },
    });

    render(<LintPanel />);
    expect(screen.getByText("missing-font")).toBeTruthy();
    expect(screen.getByText("alias-font")).toBeTruthy();
    expect(screen.getByText(/CustomFont/)).toBeTruthy();
    expect(screen.getByText(/当前仅匹配到系统别名字体“仿宋”/)).toBeTruthy();
  });

  it("openWorkspaceDialog passes current workspacePath to pickWorkspaceFolder and TitleBar surfaces clear switch tooltip", async () => {
    mockRuntime.isTauriRuntime.mockReturnValue(true);
    useAppStore.setState({
      workspacePath: "C:\\Users\\Q\\Desktop\\ws",
    });

    render(<TitleBar />);
    const wsBtn = screen.getByTitle(
      "C:\\Users\\Q\\Desktop\\ws（点击切换工作区）"
    );
    expect(wsBtn).toBeTruthy();

    await act(async () => {
      await useAppStore.getState().openWorkspaceDialog();
    });
    expect(mockRuntime.pickWorkspaceFolder).toHaveBeenCalledWith(
      "C:\\Users\\Q\\Desktop\\ws"
    );
  });

  it("PagedPreview switches between fluid split layout and zoomed A4 print layout via compactFluid", () => {
    const { container, rerender } = render(<PagedPreview compactFluid />);
    const fluidSheet = container.querySelector(".onedoc-print-sheet") as HTMLElement;
    const fluidZoomWrap = container.querySelector(
      ".onedoc-print-zoom-wrap"
    ) as HTMLElement;
    expect(fluidSheet.style.width).toBe("100%");
    expect(fluidZoomWrap.style.transform).toBe("");

    rerender(<PagedPreview compactFluid={false} />);
    const printSheet = container.querySelector(".onedoc-print-sheet") as HTMLElement;
    const printZoomWrap = container.querySelector(
      ".onedoc-print-zoom-wrap"
    ) as HTMLElement;
    expect(printSheet.style.width).not.toBe("100%");
    expect(printZoomWrap.style.transform).toContain("scale(");
  });

  it("TitleBar style quick-select lists installed dotxTemplates alongside built-in presets", () => {
    const prof = cloneStyleProfile(BUILTIN_STYLE_PRESETS[0]);
    prof.id = "tpl-titlebar-1";
    prof.name = "公司正式红头";
    prof.category = "gov";
    const entry: DotxTemplateEntry = {
      id: prof.id,
      name: prof.name,
      description: "TitleBar test template",
      category: "gov",
      shellHash: "hash-tb-1",
      sourceKind: "external_dotx",
      profile: prof,
      roleMap: { body: "Normal" },
      fonts: ["仿宋"],
      warnings: [],
    };
    useAppStore.setState({
      dotxTemplates: [entry],
    });

    render(<TitleBar />);
    fireEvent.click(screen.getByRole("button", { name: "切换样式" }));
    expect(screen.getByRole("menuitemradio", { name: "公司正式红头" })).toBeTruthy();
    expect(
      screen.getByRole("menuitemradio", { name: BUILTIN_STYLE_PRESETS[0].name })
    ).toBeTruthy();
  });
});
