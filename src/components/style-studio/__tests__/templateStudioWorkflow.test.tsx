// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { BUILTIN_STYLE_PRESETS, cloneStyleProfile } from "../../../presets/stylePresets";
import {
  HEADING_ONLY_SKELETON_ERR,
  IMAGE_BLOCK_TEMPLATE_ERR,
  extractHeadingOnlySkeleton,
  validateBlocksForTemplatePayload,
  validateSkeletonHeadingBlocks,
} from "../../../lib/templatePayload";
import * as tauriApi from "../../../lib/tauri";
import { computeTemplateUpgradeBanner } from "../../../store/services/styleHelpers";
import { useAppStore } from "../../../store/useAppStore";
import type { DocBlock, DocDocument } from "../../../types/document";
import type { DotxTemplateEntry } from "../../../types/style";
import { useGlobalShortcuts } from "../../../hooks/useGlobalShortcuts";
import { AgentComposer } from "../../agent/AgentComposer";
import { useLiveOdTruthRender } from "../../canvas/useLiveOdTruthRender";
import { StyleRoleMappingModal } from "../../docx/StyleRoleMappingModal";
import { TitleBar } from "../../titlebar/TitleBar";
import { PageAndHeaderTab } from "../PageAndHeaderTab";
import { TemplateStudioOverlay } from "../TemplateStudioOverlay";
import { STRUCTURAL_LOCK_TOOLTIP } from "../TemplateStudioTopBar";

const INITIAL_AUDIT_ACTION = useAppStore.getState().auditStudioTemplateLeak;
const INITIAL_INIT_STYLES = useAppStore.getState().initInstalledStyles;
const INITIAL_COMMIT_STUDIO_SAVE = useAppStore.getState().commitStudioTemplateSave;

function makeSampleEntry(overrides: Partial<DotxTemplateEntry> = {}): DotxTemplateEntry {
  const base = cloneStyleProfile(BUILTIN_STYLE_PRESETS[0]);
  return {
    id: "tpl-custom-1",
    name: "部门标准汇报模板",
    description: "测试自定义模板",
    category: "custom",
    profile: {
      ...base,
      id: "tpl-custom-1",
      name: "部门标准汇报模板",
      category: "custom",
    },
    roleMap: { body: "Normal", h1: "Heading1" },
    fonts: ["仿宋_GB2312"],
    warnings: [],
    sourceKind: "dotx",
    shellHash: "hash-v1",
    templateRevision: "rev-1",
    skeleton: {
      version: 1,
      blocks: [
        { type: "heading", id: "sk-1", level: 1, text: "2026年XX客户项目汇报" },
      ],
    },
    snippets: [
      {
        id: "sn-1",
        title: "落款说明",
        blocks: [{ type: "paragraph", id: "sn-p1", runs: [{ text: "请阅示。" }] }],
      },
    ],
    ...overrides,
  };
}

function makeDoc(overrides: Partial<DocDocument> = {}): DocDocument {
  return {
    id: "doc-1",
    title: "客户交付报告",
    styleProfileId: "tpl-custom-1",
    updatedAt: "2026-12-07T00:00:00Z",
    fields: { customer_name: "华东电力" },
    blocks: [
      { type: "title", id: "b-title", text: "项目交付报告" },
      { type: "heading", id: "b-h1", level: 1, text: "项目背景" },
      { type: "paragraph", id: "b-p1", runs: [{ text: "客户保留正文内容。" }] },
    ],
    ...overrides,
  };
}

function ShortcutHarness() {
  useGlobalShortcuts();
  return <div data-testid="shortcut-harness" />;
}

function LiveTruthHarness(props: {
  suspended: boolean;
  doc: DocDocument;
}) {
  const state = useLiveOdTruthRender({
    visible: true,
    suspended: props.suspended,
    doc: props.doc,
    activeStyle: BUILTIN_STYLE_PRESETS[0],
    odPath: "C:\\ws\\doc.od",
    workspacePath: "C:\\ws",
    targetCacheKey: `k-${props.suspended ? "s" : "a"}`,
    docIdentityKey: "doc-1",
    docKey: "main-od-preview",
    renderEnginePreference: "auto",
    isAgentRunning: false,
    corruptError: null,
  });
  return <div data-testid="live-truth-loading">{String(state.truthLoading)}</div>;
}

describe("E08-T05 Template Studio Workflow & Isolation", () => {
  beforeEach(() => {
    useAppStore.setState({
      activeFileKind: "od",
      activeFileName: "report.od",
      activeFilePath: "C:\\ws\\report.od",
      workspacePath: "C:\\ws",
      styleStudioOpen: false,
      templateStudioContext: null,
      dotxTemplates: [makeSampleEntry()],
      activeStyleId: "tpl-custom-1",
      templateSnapshot: cloneStyleProfile(makeSampleEntry().profile),
      effectiveStyle: cloneStyleProfile(makeSampleEntry().profile),
      activeNativeTemplate: makeSampleEntry(),
      docOverrides: {},
      document: makeDoc(),
      findReplaceOpen: false,
      pendingStyleAnalysis: null,
      pendingDoubleNumbering: null,
      auditStudioTemplateLeak: INITIAL_AUDIT_ACTION,
      initInstalledStyles: INITIAL_INIT_STYLES,
      commitStudioTemplateSave: INITIAL_COMMIT_STUDIO_SAVE,
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
  });

  it("enforces U2 heading-only skeleton validation while keeping snippets multi-block", () => {
    const allowed: DocBlock[] = [
      { type: "heading", id: "h1", level: 1, text: "第一章" },
      { type: "heading", id: "h2", level: 2, text: "第一节" },
    ];
    expect(validateSkeletonHeadingBlocks(allowed)).toBeNull();

    expect(
      validateSkeletonHeadingBlocks([
        { type: "image", id: "img1", src: "assets/a.png", alt: "img" },
      ])
    ).toContain(IMAGE_BLOCK_TEMPLATE_ERR);

    const rejectedNonHeadings: DocBlock[] = [
      { type: "title", id: "t1", text: "Title" },
      { type: "subtitle", id: "s1", text: "Subtitle" },
      { type: "paragraph", id: "p1", runs: [{ text: "Para" }] },
      { type: "list", id: "l1", ordered: false, items: [[{ text: "A" }]] },
      { type: "quote", id: "q1", text: "Quote" },
      { type: "code_block", id: "c1", language: "ts", code: "x" },
      {
        type: "table",
        id: "tb1",
        headers: ["A"],
        rows: [["1"]],
      },
      { type: "toc", id: "toc1", title: "目录" },
      { type: "section_break", id: "sb1" },
      { type: "divider", id: "d1" },
      { type: "page_break", id: "pb1" },
    ];
    for (const blk of rejectedNonHeadings) {
      expect(validateSkeletonHeadingBlocks([blk])).toContain(
        HEADING_ONLY_SKELETON_ERR
      );
      expect(validateBlocksForTemplatePayload([blk], "常用内容")).toBeNull();
    }

    const extracted = extractHeadingOnlySkeleton(
      [
        { type: "title", id: "t", text: "T" },
        { type: "heading", id: "h", level: 1, text: "H" },
        { type: "paragraph", id: "p", runs: [{ text: "P" }] },
      ],
      "u2"
    );
    expect(extracted).toHaveLength(1);
    expect(extracted[0].type).toBe("heading");
    expect(extracted[0].id).toMatch(/^u2_/);
  });

  it("blocks Ctrl+S/F/H/Z/Y global shortcuts while styleStudioOpen is true", () => {
    const saveSpy = vi.fn(async () => true);
    const undoSpy = vi.fn();
    const redoSpy = vi.fn();
    const findSpy = vi.fn();
    act(() => {
      useAppStore.setState({
        saveActiveFile: saveSpy,
        undo: undoSpy,
        redo: redoSpy,
        setFindReplaceOpen: findSpy,
        styleStudioOpen: true,
      });
    });

    render(<ShortcutHarness />);
    for (const key of ["s", "f", "h", "z", "y"]) {
      fireEvent.keyDown(window, { key, ctrlKey: true });
    }
    expect(saveSpy).not.toHaveBeenCalled();
    expect(undoSpy).not.toHaveBeenCalled();
    expect(redoSpy).not.toHaveBeenCalled();
    expect(findSpy).not.toHaveBeenCalled();

    act(() => {
      useAppStore.setState({ styleStudioOpen: false });
    });
    fireEvent.keyDown(window, { key: "s", ctrlKey: true });
    expect(saveSpy).toHaveBeenCalledTimes(1);
  });

  it("suspends background LiveOdTruthRender and cancels active render when Studio opens", () => {
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
    const cancelSpy = vi
      .spyOn(tauriApi, "cancelRender")
      .mockImplementation(
        (() => Promise.resolve({ cancelled: true })) as unknown as typeof tauriApi.cancelRender
      );
    vi.spyOn(tauriApi, "getRenderEngines").mockResolvedValue({
      available: false,
      truthPreviewSupported: false,
      circuitBroken: false,
      engines: [],
    });
    vi.spyOn(tauriApi, "subscribeRenderProgress").mockResolvedValue(() => {});

    const doc = makeDoc();
    const { rerender } = render(
      <LiveTruthHarness suspended={false} doc={doc} />
    );
    rerender(<LiveTruthHarness suspended={true} doc={doc} />);
    expect(cancelSpy).toHaveBeenCalledWith("main-od-preview");
  });

  it("removes legacy sidebar and handles < 1120px drawer Escape without closing Studio while switcher opens cleanly", () => {
    const prevW = window.innerWidth;
    window.innerWidth = 1024;
    try {
      act(() => {
        useAppStore.getState().openTemplateStudio({ mode: "tune_active_doc" });
      });
      render(<TemplateStudioOverlay />);
      expect(screen.queryByLabelText("切换模板列表")).toBeNull();
      expect(screen.queryByText(/内置模板/)).toBeNull();
      expect(screen.getByTestId("template-studio-inspector")).toBeTruthy();

      fireEvent.keyDown(window, { key: "Escape" });
      expect(screen.queryByTestId("template-studio-inspector")).toBeNull();
      expect(useAppStore.getState().styleStudioOpen).toBe(true);

      fireEvent.click(screen.getByTestId("studio-template-switcher-btn"));
      expect(screen.getByTestId("studio-template-switcher-popover").textContent).toContain(
        "内置模板"
      );
    } finally {
      window.innerWidth = prevW;
    }
  });

  it("locks header/footer inputs in PageAndHeaderTab when headerFooterLock.locked is true", () => {
    const draft = cloneStyleProfile(BUILTIN_STYLE_PRESETS[0]);
    const editWordSpy = vi.fn();
    render(
      <PageAndHeaderTab
        draft={draft}
        onChangeDraft={vi.fn()}
        headerFooterLock={{
          locked: true,
          lockedParts: ["word/header1.xml"],
          reasons: ["包含浮动徽标图形"],
        }}
        onEditFixedZonesInWord={editWordSpy}
      />
    );
    expect(screen.getByTestId("studio-hf-lock-banner")).toBeTruthy();
    expect(screen.getByText(/包含浮动徽标图形/)).toBeTruthy();
    const checkboxes = screen.getAllByRole("checkbox") as HTMLInputElement[];
    for (const cb of checkboxes) {
      expect(cb.disabled).toBe(true);
    }
    fireEvent.click(screen.getByRole("button", { name: "在 Word 中编辑" }));
    expect(editWordSpy).toHaveBeenCalledTimes(1);
  });

  it("hides StudioOutlineSkeletonSection in tune_active_doc and preserves outline editing + STRUCTURAL_LOCK_TOOLTIP contract", () => {
    act(() => {
      useAppStore.getState().openTemplateStudio({ mode: "tune_active_doc" });
    });
    render(<TemplateStudioOverlay />);
    expect(screen.queryByRole("tab", { name: "初始与常用内容" })).toBeNull();
    fireEvent.click(screen.getByTestId("studio-accordion-page-btn"));
    expect(screen.queryByTestId("studio-outline-skeleton-section")).toBeNull();

    // Switching to library preset reveals collapsed outline skeleton section in PageAndHeaderTab
    fireEvent.click(screen.getByTestId("studio-switch-to-master-btn"));
    const pageBtn = screen.getByTestId("studio-accordion-page-btn");
    if (pageBtn.getAttribute("aria-expanded") !== "true") {
      fireEvent.click(pageBtn);
    }
    const skeletonSection = screen.getByTestId("studio-outline-skeleton-section");
    expect(skeletonSection).toBeTruthy();
    fireEvent.click(screen.getByTestId("studio-outline-skeleton-toggle"));
    fireEvent.click(screen.getByTestId("studio-outline-add-h1"));
    expect(screen.getByTestId("studio-outline-item-0")).toBeTruthy();

    // Return to current document clears switched structural outline unless modified
    fireEvent.click(screen.getByTestId("studio-template-switcher-btn"));
    fireEvent.click(screen.getByTestId("studio-switcher-current-doc-item"));
    fireEvent.click(screen.getByTestId("studio-switcher-dirty-confirm"));
    const applyBtn = screen.getByTestId("studio-apply-doc-btn") as HTMLButtonElement;
    expect(applyBtn.disabled).toBe(false);
    expect(STRUCTURAL_LOCK_TOOLTIP).toContain("结构性修改");
  });

  it("routes AgentComposer style chip and TitleBar pill to openTemplateStudio and scopes StyleRoleMappingModal strictly to convert mode", () => {
    const agentRender = render(<AgentComposer desktopMode={true} />);
    fireEvent.click(screen.getByTitle("点击打开模板工作室"));
    expect(useAppStore.getState().styleStudioOpen).toBe(true);
    expect(useAppStore.getState().templateStudioContext).toEqual({
      mode: "tune_active_doc",
    });
    agentRender.unmount();

    act(() => {
      useAppStore.setState({
        pendingStyleAnalysis: {
          mode: "extract",
          sourcePath: "C:\\sample.docx",
          analysis: {
            profile: cloneStyleProfile(BUILTIN_STYLE_PRESETS[0]),
            clusters: [],
            summary: [],
            warnings: [],
          },
        },
      });
    });
    const extractRender = render(<StyleRoleMappingModal />);
    expect(extractRender.container.firstChild).toBeNull();
    extractRender.unmount();

    act(() => {
      useAppStore.setState({
        styleStudioOpen: false,
        templateStudioContext: null,
        pendingStyleAnalysis: {
          mode: "convert",
          sourcePath: "C:\\sample.docx",
          analysis: {
            profile: cloneStyleProfile(BUILTIN_STYLE_PRESETS[0]),
            clusters: [],
            summary: [],
            warnings: [],
          },
        },
      });
    });
    const convertRender = render(<StyleRoleMappingModal />);
    expect(screen.getByText("确认样式角色映射 · 生成 .od 文档")).toBeTruthy();
    convertRender.unmount();

    render(<TitleBar />);
    fireEvent.click(screen.getByTitle(/点击打开模板工作室/));
    expect(useAppStore.getState().styleStudioOpen).toBe(true);
    expect(useAppStore.getState().templateStudioContext).toEqual({
      mode: "tune_active_doc",
      templateId: "tpl-custom-1",
    });
  });

  it("persists local non-Tauri save via commitStudioTemplateSave and clears stale upgrade banner", async () => {
    const v1 = makeSampleEntry({ shellHash: "hash-v1" });
    const v2 = makeSampleEntry({ shellHash: "hash-v2" });
    const banner = computeTemplateUpgradeBanner(
      v1.profile,
      {},
      [...BUILTIN_STYLE_PRESETS],
      [v2],
      v1
    );
    expect(banner).not.toBeNull();

    act(() => {
      useAppStore.setState({
        templateUpgradeBanner: banner,
      });
    });
    const out = await useAppStore.getState().commitStudioTemplateSave({
      templateId: v1.id,
      name: "部门标准汇报模板",
      category: "custom",
      effectiveProfile: v1.profile,
      skeleton: {
        version: 1,
        blocks: [{ type: "heading", id: "sk-new", level: 1, text: "新大纲" }],
      },
      sharedStyleConflictStrategy: "reject",
      applyToLibrary: true,
      upgradeCurrentDocument: true,
      activeOdPath: "C:\\ws\\report.od",
    });
    expect(out.error).toBeUndefined();
    expect(out.result?.upgradedCurrentDocument).toBe(true);
    expect(useAppStore.getState().templateUpgradeBanner).toBeNull();
    expect(useAppStore.getState().document.blocks[2]).toMatchObject({
      type: "paragraph",
      runs: [{ text: "客户保留正文内容。" }],
    });

    const invalid = await useAppStore.getState().commitStudioTemplateSave({
      name: "无效模板",
      category: "custom",
      effectiveProfile: v1.profile,
      skeleton: {
        version: 1,
        blocks: [{ type: "paragraph", id: "bad", runs: [{ text: "no" }] }],
      },
      sharedStyleConflictStrategy: "reject",
      applyToLibrary: true,
      upgradeCurrentDocument: false,
    });
    expect(invalid.result).toBeNull();
    expect(invalid.error).toContain(HEADING_ONLY_SKELETON_ERR);
  });
});
