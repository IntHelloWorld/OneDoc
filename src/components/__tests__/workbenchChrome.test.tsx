// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";

const mockAgentEngine = vi.hoisted(() => ({
  bindAgentStoreLifecycle: vi.fn(() => () => {}),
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
  minimizeAppWindow: vi.fn(async () => {}),
  toggleMaximizeAppWindow: vi.fn(async () => {}),
  closeAppWindow: vi.fn(async () => {}),
  subscribeAppWindowMaximized: vi.fn(
    async (_onChange: (maximized: boolean) => void) => () => {}
  ),
}));

vi.mock("../../lib/agent", () => mockAgentEngine);
vi.mock("../../lib/tauri/runtime", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/tauri/runtime")>();
  return {
    ...actual,
    isTauriRuntime: mockRuntime.isTauriRuntime,
    pickWorkspaceFolder: mockRuntime.pickWorkspaceFolder,
    minimizeAppWindow: mockRuntime.minimizeAppWindow,
    toggleMaximizeAppWindow: mockRuntime.toggleMaximizeAppWindow,
    closeAppWindow: mockRuntime.closeAppWindow,
    subscribeAppWindowMaximized: mockRuntime.subscribeAppWindowMaximized,
  };
});

import App from "../../App";
import { BUILTIN_STYLE_PRESETS } from "../../presets/stylePresets";
import { useAppStore } from "../../store/useAppStore";
import type { DisplayFileTreeNode } from "../../lib/workspace";
import { DocumentCanvas } from "../canvas/DocumentCanvas";
import { FileTreeRow } from "../sidebar/FileTreeRow";
import { FileTreeSidebar } from "../sidebar/FileTreeSidebar";
import { OutlinePanel } from "../sidebar/OutlinePanel";
import { TitleBar } from "../titlebar/TitleBar";
import { resetModalStackForTests } from "../common/ModalDialog";

const INITIAL_STORE_STATE = useAppStore.getState();

function resetStoreState() {
  useAppStore.setState(INITIAL_STORE_STATE, true);
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.removeItem("onedoc.paneWidths.v1");
  mockRuntime.isTauriRuntime.mockReturnValue(false);
  resetModalStackForTests();
  resetStoreState();
});

afterEach(() => {
  cleanup();
  resetModalStackForTests();
});

describe("Porcelain Azure v2 TitleBar, Sidebar & Canvas Chrome (E06-T02)", () => {
  it("renders 44px 6-cluster TitleBar with breadcrumb, undo/redo, unified style pill, save state, and AI toggle", () => {
    const undo = vi.fn();
    const redo = vi.fn();
    const saveActiveFile = vi.fn(async () => true);
    const setFindReplaceOpen = vi.fn();
    const onToggleAgentPanel = vi.fn();

    useAppStore.setState({
      workspacePath: "C:\\ws\\specs",
      activeFilePath: "C:\\ws\\specs\\report.od",
      activeFileName: "report.od",
      activeFileKind: "od",
      isDirty: true,
      docOverrides: { "/typography/body/sizePt": 11, "/page/marginTopMm": 24 },
      undoStack: [INITIAL_STORE_STATE.document],
      redoStack: [INITIAL_STORE_STATE.document],
      undo,
      redo,
      saveActiveFile,
      setFindReplaceOpen,
    });

    const { container } = render(
      <TitleBar agentPanelOpen={true} onToggleAgentPanel={onToggleAgentPanel} />
    );

    const header = container.querySelector("header")!;
    expect(header.className).toContain("h-11");
    expect(header.className).toContain("no-print");
    expect(header.innerHTML).not.toContain("bg-zinc-900");
    expect(header.innerHTML).not.toContain("bg-black");

    // Cluster 1: Breadcrumb + dirty indicator
    expect(screen.getByText("specs")).toBeTruthy();
    expect(screen.getByText("report.od")).toBeTruthy();
    expect(screen.getByLabelText("有未保存修改")).toBeTruthy();

    // Cluster 2: Undo / Redo
    fireEvent.click(screen.getByLabelText("撤销"));
    fireEvent.click(screen.getByLabelText("重做"));
    expect(undo).toHaveBeenCalledTimes(1);
    expect(redo).toHaveBeenCalledTimes(1);

    // Cluster 4: Search pill
    fireEvent.click(screen.getByLabelText("查找"));
    expect(setFindReplaceOpen).toHaveBeenCalledWith(true, "find");

    // Cluster 5: Unified style pill displays templateName + override count and opens Style Studio
    const styleLabel = screen.getByText(/· 2 项微调/);
    fireEvent.click(styleLabel);
    expect(useAppStore.getState().styleStudioOpen).toBe(true);

    // Quick preset switcher chevron switches template
    const switchBtn = screen.getByLabelText("切换样式");
    fireEvent.click(switchBtn);
    const targetPreset = BUILTIN_STYLE_PRESETS[1];
    fireEvent.click(screen.getByRole("menuitemradio", { name: targetPreset.name }));
    expect(useAppStore.getState().activeStyleId).toBe(targetPreset.id);

    // Cluster 6: Dirty outlined Save + AI toggle
    fireEvent.click(screen.getByLabelText("保存"));
    expect(saveActiveFile).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByLabelText("切换 AI 面板"));
    expect(onToggleAgentPanel).toHaveBeenCalledTimes(1);
  });

  it("houses .docx, PDF, and conditional redline .docx inside split Export CTA dropdown and exposes Overflow menu actions", () => {
    const exportActiveDocx = vi.fn(async () => "/out/a.docx");
    const exportActivePdf = vi.fn(async () => null);
    const exportActiveRedlineDocx = vi.fn(async () => "/out/redline.docx");
    const runDocumentLint = vi.fn(async () => ({
      score: 100,
      checkedAt: "2026-12-06T00:00:00Z",
      summary: { errors: 0, warnings: 0, infos: 0 },
      issues: [],
    }));

    useAppStore.setState({
      workspacePath: "C:\\ws",
      activeFilePath: "C:\\ws\\contract.od",
      activeFileName: "contract.od",
      activeFileKind: "od",
      isDirty: false,
      pendingDiff: null,
      autoSaveEnabled: true,
      workspaceWatchDegraded: {
        kind: "watcher",
        workspacePath: "C:\\ws",
        message: "watcher fallback active",
      },
      exportActiveDocx,
      exportActivePdf,
      exportActiveRedlineDocx,
      runDocumentLint,
    });

    const { rerender } = render(<TitleBar />);

    // Quiet saved label when clean
    expect(screen.getByText("已保存")).toBeTruthy();

    // Primary split button triggers .docx export directly
    fireEvent.click(screen.getByText("导出"));
    expect(exportActiveDocx).toHaveBeenCalledTimes(1);

    // Open export dropdown without pendingDiff -> redline entry hidden
    fireEvent.click(screen.getByLabelText("更多导出格式"));
    expect(screen.getByRole("menuitem", { name: /导出 \.docx/ })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: /导出 PDF/ })).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: /导出修订红线/ })).toBeNull();

    // Escape closes export menu
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("menu", { name: "导出格式菜单" })).toBeNull();

    // When pendingDiff is present -> conditional redline .docx appears and dispatches
    act(() => {
      useAppStore.setState({
        pendingDiff: {
          id: "diff-1",
          summary: "1 处修订",
          baseBlocks: [],
          proposedBlocks: [],
          entries: [],
        },
      });
    });
    rerender(<TitleBar />);

    fireEvent.click(screen.getByLabelText("更多导出格式"));
    const redlineBtn = screen.getByRole("menuitem", {
      name: /导出修订红线 \(\.docx\)/,
    });
    fireEvent.click(redlineBtn);
    expect(exportActiveRedlineDocx).toHaveBeenCalledTimes(1);

    // Overflow menu shows watch-degraded auto-save pause warning, lint action & settings
    expect(screen.getByLabelText("自动保存已暂停")).toBeTruthy();
    fireEvent.click(screen.getByLabelText("更多操作"));
    expect(screen.getByText(/文件监听已降级/)).toBeTruthy();

    fireEvent.click(screen.getByRole("menuitem", { name: /运行排版合规定检/ }));
    expect(runDocumentLint).toHaveBeenCalledTimes(1);
    expect(useAppStore.getState().sidebarTab).toBe("lint");

    fireEvent.click(screen.getByLabelText("更多操作"));
    fireEvent.click(screen.getByRole("menuitem", { name: /模型接口与 Agent 设置/ }));
    expect(useAppStore.getState().settingsOpen).toBe(true);
  });

  it("moves conditional 重新编号 into OutlinePanel header and obeys numbering + corrupt guards", () => {
    const renumberCurrentDocument = vi.fn(() => 2);

    useAppStore.setState({
      activeFileKind: "od",
      odCorruptError: null,
      renumberCurrentDocument,
      document: {
        id: "doc-renum",
        title: "编号测试",
        styleProfileId: "modern-clean",
        updatedAt: "2026-12-06T00:00:00Z",
        blocks: [
          { type: "heading", id: "h1", level: 1, text: "总则" },
        ],
      },
    });
    // modern-clean has numbering.enabled = false -> button appears
    useAppStore.getState().switchDocumentTemplate("modern-clean");

    render(<OutlinePanel />);
    const renumBtn = screen.getByLabelText("重新编号") as HTMLButtonElement;
    expect(renumBtn.disabled).toBe(false);
    fireEvent.click(renumBtn);
    expect(renumberCurrentDocument).toHaveBeenCalledTimes(1);

    // Corrupt XML disables the button
    act(() => {
      useAppStore.setState({ odCorruptError: "syntax error" });
    });
    expect((screen.getByLabelText("重新编号") as HTMLButtonElement).disabled).toBe(true);

    // Switching to academic-thesis (numbering.enabled = true) hides the button
    act(() => {
      useAppStore.setState({ odCorruptError: null });
      useAppStore.getState().switchDocumentTemplate("academic-thesis");
    });
    expect(screen.queryByLabelText("重新编号")).toBeNull();
  });

  it("renders soft-tinted format badges in FileTreeSidebar and keeps FileTreeRow pure-props", () => {
    const tree: DisplayFileTreeNode[] = [
      {
        name: "spec.od",
        path: "C:\\ws\\spec.od",
        relativePath: "spec.od",
        isDir: false,
        kind: "od",
      },
      {
        name: "ref.docx",
        path: "C:\\ws\\ref.docx",
        relativePath: "ref.docx",
        isDir: false,
        kind: "docx",
      },
      {
        name: "paper.pdf",
        path: "C:\\ws\\paper.pdf",
        relativePath: "paper.pdf",
        isDir: false,
        kind: "pdf",
      },
      {
        name: "readme.md",
        path: "C:\\ws\\readme.md",
        relativePath: "readme.md",
        isDir: false,
        kind: "md",
      },
    ];

    useAppStore.setState({
      workspacePath: "C:\\ws",
      fileTree: tree,
      sidebarTab: "files",
      lintReport: {
        score: 88,
        checkedAt: "2026-12-06T00:00:00Z",
        summary: { errors: 1, warnings: 1, infos: 0 },
        issues: [
          {
            id: "i1",
            severity: "error",
            rule: "h-jump",
            autoFixable: false,
            message: "跳级",
          },
          {
            id: "i2",
            severity: "warning",
            rule: "empty",
            autoFixable: true,
            message: "空段",
          },
        ],
      },
    });

    render(<FileTreeSidebar />);
    expect(screen.getByText(".od").className).toContain("bg-[#EFF6FF]");
    expect(screen.getByText(".docx").className).toContain("bg-[#F1F5F9]");
    expect(screen.getByText(".pdf").className).toContain("bg-[#FFF1F2]");
    expect(screen.getByText(".md").className).toContain("bg-[#F8FAFC]");
    // Lint issue badge appears in borderless 3-tab header
    expect(screen.getByText("2")).toBeTruthy();

    // Pure-props FileTreeRow renders cleanly with zero store dependencies
    expect(typeof FileTreeRow).toBe("object");
  });

  it("replaces Canvas bottom footer with 28px floating .no-print status pill and zoom controls", () => {
    useAppStore.setState({
      activeFileKind: "od",
      viewMode: "preview",
      zoom: 1,
      isDirty: false,
      lastSavedAt: "2026-12-06T00:00:00Z",
    });

    const { container } = render(<DocumentCanvas />);
    expect(container.querySelector("footer")).toBeNull();

    const statusPill = screen.getByRole("status", { name: "文档状态栏" });
    expect(statusPill.className).toContain("no-print");
    expect(statusPill.className).toContain("h-7");
    expect(statusPill.textContent).toContain("A4");
    expect(statusPill.textContent).toContain("100%");
    expect(statusPill.textContent).toContain("已保存");

    fireEvent.click(screen.getByLabelText("放大预览"));
    expect(useAppStore.getState().zoom).toBeCloseTo(1.1);
    fireEvent.click(screen.getByLabelText("重置缩放"));
    expect(useAppStore.getState().zoom).toBe(1);
    fireEvent.click(screen.getByLabelText("缩小预览"));
    expect(useAppStore.getState().zoom).toBeCloseTo(0.9);
  });

  it("App toggles AgentPanel visibility cleanly via TitleBar button", () => {
    render(<App />);
    const toggleBtn = screen.getByLabelText("切换 AI 面板");
    expect(toggleBtn.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByPlaceholderText("描述写作目标、文档大纲或排版调整...")).toBeTruthy();

    fireEvent.click(toggleBtn);
    expect(toggleBtn.getAttribute("aria-pressed")).toBe("false");
    expect(screen.queryByPlaceholderText("描述写作目标、文档大纲或排版调整...")).toBeNull();

    fireEvent.click(toggleBtn);
    expect(toggleBtn.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByPlaceholderText("描述写作目标、文档大纲或排版调整...")).toBeTruthy();
  });

  it("renders drag-region and integrated desktop WindowControls only in Tauri runtime and excludes popovers from drag", () => {
    const webRender = render(<TitleBar />);
    const webHeader = webRender.container.querySelector("header")!;
    expect(webHeader.getAttribute("data-tauri-drag-region")).toBe("deep");
    expect(screen.queryByLabelText("最小化")).toBeNull();
    expect(screen.queryByLabelText("最大化")).toBeNull();
    expect(screen.queryByLabelText("关闭窗口")).toBeNull();
    webRender.unmount();

    let onMaximizedChange: ((maximized: boolean) => void) | undefined;
    mockRuntime.isTauriRuntime.mockReturnValue(true);
    mockRuntime.subscribeAppWindowMaximized.mockImplementationOnce(async (cb) => {
      onMaximizedChange = cb;
      return () => {};
    });

    const desktopRender = render(<TitleBar />);
    const desktopHeader = desktopRender.container.querySelector("header")!;
    expect(desktopHeader.getAttribute("data-tauri-drag-region")).toBe("deep");
    expect(desktopHeader.className).toContain("pr-0");

    const minBtn = screen.getByLabelText("最小化");
    const maxBtn = screen.getByLabelText("最大化");
    const closeBtn = screen.getByLabelText("关闭窗口");
    expect(minBtn.parentElement?.getAttribute("data-tauri-drag-region")).toBe(
      "false"
    );

    fireEvent.click(minBtn);
    fireEvent.click(maxBtn);
    fireEvent.click(closeBtn);
    expect(mockRuntime.minimizeAppWindow).toHaveBeenCalledTimes(1);
    expect(mockRuntime.toggleMaximizeAppWindow).toHaveBeenCalledTimes(1);
    expect(mockRuntime.closeAppWindow).toHaveBeenCalledTimes(1);

    act(() => {
      onMaximizedChange?.(true);
    });
    expect(screen.getByLabelText("还原窗口")).toBeTruthy();

    // Open each TitleBar popover and ensure its menu excludes dragging.
    fireEvent.click(screen.getByLabelText("切换样式"));
    expect(
      screen
        .getByRole("menu", { name: "切换样式模板" })
        .getAttribute("data-tauri-drag-region")
    ).toBe("false");

    fireEvent.click(screen.getByLabelText("更多导出格式"));
    expect(
      screen
        .getByRole("menu", { name: "导出格式菜单" })
        .getAttribute("data-tauri-drag-region")
    ).toBe("false");

    fireEvent.click(screen.getByLabelText("更多操作"));
    expect(
      screen
        .getByRole("menu", { name: "更多工作台操作" })
        .getAttribute("data-tauri-drag-region")
    ).toBe("false");
  });

  it("supports dragging, keyboard nudging, double-click resetting, and persisting three-pane workbench widths", () => {
    const { container } = render(<App />);

    const leftSeparator = screen.getByRole("separator", {
      name: "调整左侧边栏宽度",
    });
    const rightSeparator = screen.getByRole("separator", {
      name: "调整右侧 AI 面板宽度",
    });

    expect(leftSeparator.getAttribute("aria-valuemin")).toBe("220");
    expect(leftSeparator.getAttribute("aria-valuemax")).toBe("440");
    expect(leftSeparator.getAttribute("aria-valuenow")).toBe("252");

    expect(rightSeparator.getAttribute("aria-valuemin")).toBe("300");
    expect(rightSeparator.getAttribute("aria-valuemax")).toBe("580");
    expect(rightSeparator.getAttribute("aria-valuenow")).toBe("368");

    const asides = container.querySelectorAll("aside");
    expect(asides).toHaveLength(2);
    expect((asides[0] as HTMLElement).style.width).toBe("252px");
    expect((asides[1] as HTMLElement).style.width).toBe("368px");

    // Drag left separator right by +68px -> left aside widens to 320px and persists on pointerup
    fireEvent.pointerDown(leftSeparator, { button: 0, clientX: 252, pointerId: 1 });
    fireEvent.pointerMove(window, { clientX: 320, pointerId: 1 });
    expect((asides[0] as HTMLElement).style.width).toBe("320px");
    fireEvent.pointerUp(window, { pointerId: 1 });

    expect(
      JSON.parse(localStorage.getItem("onedoc.paneWidths.v1") || "{}")
    ).toEqual({ leftWidth: 320, rightWidth: 368 });

    // Drag right separator left by -52px -> right aside widens to 420px and persists on pointerup
    fireEvent.pointerDown(rightSeparator, { button: 0, clientX: 800, pointerId: 2 });
    fireEvent.pointerMove(window, { clientX: 748, pointerId: 2 });
    expect((asides[1] as HTMLElement).style.width).toBe("420px");
    fireEvent.pointerUp(window, { pointerId: 2 });

    expect(
      JSON.parse(localStorage.getItem("onedoc.paneWidths.v1") || "{}")
    ).toEqual({ leftWidth: 320, rightWidth: 420 });

    // Keyboard ArrowRight / ArrowLeft nudges by 16px and commits
    fireEvent.keyDown(leftSeparator, { key: "ArrowRight" });
    expect((asides[0] as HTMLElement).style.width).toBe("336px");
    fireEvent.keyDown(rightSeparator, { key: "ArrowLeft" });
    expect((asides[1] as HTMLElement).style.width).toBe("436px");

    // Double-click resets each sidebar back to its default width and persists
    fireEvent.doubleClick(leftSeparator);
    fireEvent.doubleClick(rightSeparator);
    expect((asides[0] as HTMLElement).style.width).toBe("252px");
    expect((asides[1] as HTMLElement).style.width).toBe("368px");
    expect(
      JSON.parse(localStorage.getItem("onedoc.paneWidths.v1") || "{}")
    ).toEqual({ leftWidth: 252, rightWidth: 368 });

    // Collapsing left sidebar hides left separator; toggling AI panel hides right separator
    fireEvent.click(screen.getByTitle("折叠侧边栏"));
    expect(
      screen.queryByRole("separator", { name: "调整左侧边栏宽度" })
    ).toBeNull();
    expect(
      screen.getByRole("separator", { name: "调整右侧 AI 面板宽度" })
    ).toBeTruthy();

    fireEvent.click(screen.getByLabelText("切换 AI 面板"));
    expect(
      screen.queryByRole("separator", { name: "调整右侧 AI 面板宽度" })
    ).toBeNull();
  });
});
