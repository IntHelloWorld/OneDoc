// @vitest-environment happy-dom
import { forwardRef, useImperativeHandle, useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const testState = vi.hoisted(() => ({
  isTauri: true,
  scrollToBlockCalls: [] as Array<{ resetKey: string; blockId: string }>,
  layoutMapByKey: new Map<string, unknown>(),
}));

vi.mock("../../pdf/PdfJsSurface", async () => {
  const React = await import("react");
  return {
    PdfJsSurface: forwardRef(function MockPdfJsSurface(
      props: {
        pdfPath: string | null;
        resetKey?: string;
        onLayoutMapChange?: (m: unknown) => void;
      },
      ref: React.ForwardedRef<{
        getScrollContainer: () => HTMLDivElement | null;
        scrollToBlock: (blockId: string) => boolean;
        scrollToPage: () => boolean;
        scrollToPageRatio: () => boolean;
        getViewportPagePosition: () => { page: number; yRatio: number } | null;
        measureAnchors: () => { anchors: []; maxScrollY: number };
      }>
    ) {
      const containerRef = useRef<HTMLDivElement | null>(null);
      const resetKey = props.resetKey ?? "default";
      React.useEffect(() => {
        if (!props.pdfPath) return;
        const lm = testState.layoutMapByKey.get(resetKey);
        if (lm && props.onLayoutMapChange) props.onLayoutMapChange(lm);
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [props.pdfPath, resetKey]);
      useImperativeHandle(ref, () => ({
        getScrollContainer: () => containerRef.current,
        scrollToBlock: (blockId: string) => {
          testState.scrollToBlockCalls.push({ resetKey, blockId });
          return true;
        },
        scrollToPage: () => true,
        scrollToPageRatio: () => true,
        getViewportPagePosition: () => ({ page: 1, yRatio: 0.25 }),
        measureAnchors: () => ({ anchors: [], maxScrollY: 0 }),
      }));
      return <div ref={containerRef} data-testid={`mock-pdf-${resetKey}`} data-pdf-path={props.pdfPath ?? ""} />;
    }),
  };
});

const tauriMocks = vi.hoisted(() => ({
  inspectDocxBodyStructure: vi.fn(),
  openStudioDraftSession: vi.fn(),
  renderStudioDraftPdf: vi.fn(),
  closeStudioDraftSession: vi.fn(async () => true),
  auditDotxTemplateLeak: vi.fn(),
  inspectFixedZoneTextView: vi.fn(),
  saveStudioTemplate: vi.fn(),
  renderDocxPdf: vi.fn(async () => ({
    ok: true,
    pdfPath: "C:\\ws\\truth.pdf",
    cached: true,
    durationMs: 6,
    pages: 2,
    engine: "word",
    isTruthGrade: true,
    warnings: [],
  })),
  subscribeRenderProgress: vi.fn(async () => () => {}),
  getRenderEngines: vi.fn(async () => ({
    available: true,
    engines: [{ kind: "word" as const, displayName: "Microsoft Word", version: "16.0", isTruthGrade: true, isDefaultDocxHost: true }],
    truthPreviewSupported: true,
    circuitBroken: false,
  })),
  cancelRenderJob: vi.fn(async () => ({ docKey: "studio-preview", cancelledQueued: false, cancelledActive: false })),
  checkInstalledFonts: vi.fn(async () => []),
  compileOdPreviewBase64: vi.fn(async () => ({ pdfBase64: "", warnings: [] })),
}));

vi.mock("../../../lib/tauri", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../lib/tauri")>();
  return {
    ...actual,
    isTauriRuntime: () => testState.isTauri,
    inspectDocxBodyStructure: tauriMocks.inspectDocxBodyStructure,
    openStudioDraftSession: tauriMocks.openStudioDraftSession,
    renderStudioDraftPdf: tauriMocks.renderStudioDraftPdf,
    closeStudioDraftSession: tauriMocks.closeStudioDraftSession,
    auditDotxTemplateLeak: tauriMocks.auditDotxTemplateLeak,
    inspectFixedZoneTextView: tauriMocks.inspectFixedZoneTextView,
    saveStudioTemplate: tauriMocks.saveStudioTemplate,
    renderDocxPdf: tauriMocks.renderDocxPdf,
    subscribeRenderProgress: tauriMocks.subscribeRenderProgress,
    getRenderEngines: tauriMocks.getRenderEngines,
    cancelRenderJob: tauriMocks.cancelRenderJob,
    checkInstalledFonts: tauriMocks.checkInstalledFonts,
    compileOdPreviewBase64: tauriMocks.compileOdPreviewBase64,
    pickStudioCompareSourceFile: vi.fn(async () => null),
    pickWorkspaceFolder: vi.fn(async () => null),
    saveRecoveryDraft: vi.fn(async () => true),
    deleteRecoveryDraft: vi.fn(async () => true),
    listRecoveryDrafts: vi.fn(async () => []),
    sendAgentPrompt: vi.fn(async () => {}),
  };
});

import { BUILTIN_STYLE_PRESETS, cloneStyleProfile } from "../../../presets/stylePresets";
import { useAppStore } from "../../../store/useAppStore";
import type { DocxBodyStructureReport, StudioDraftSessionInfo } from "../../../types/studioCompare";
import type { DotxTemplateEntry, ExemplarStylePool, FixedZoneTextView } from "../../../types/style";
import { resetModalStackForTests } from "../../common/ModalDialog";
import { TemplateStudioOverlay } from "../TemplateStudioOverlay";

const INITIAL_STORE_STATE = useAppStore.getState();

function setViewportWidth(width: number) {
  Object.defineProperty(window, "innerWidth", { value: width, configurable: true, writable: true });
  fireEvent(window, new Event("resize"));
}

function makeRichReport(): DocxBodyStructureReport {
  return {
    totalTopLevelChildren: 6,
    existingSlotChildIndices: [],
    groups: [
      { groupId: "g-cover", kind: "cover", title: "红头与标题", previewText: "专项工作通知", range: { startChildIdx: 0, endChildIdxExclusive: 1 }, childCount: 1, anchorBlockId: "odp1", containsToc: false, hasSectionBreak: true, hasPageBreak: false },
      { groupId: "g-toc", kind: "toc", title: "目录", previewText: "目录 TOC", range: { startChildIdx: 1, endChildIdxExclusive: 2 }, childCount: 1, anchorBlockId: "odp2", containsToc: true, hasSectionBreak: false, hasPageBreak: false },
      { groupId: "g-ch1", kind: "heading_section", title: "第1章 绪论", previewText: "总则与实施范围", range: { startChildIdx: 2, endChildIdxExclusive: 4 }, childCount: 2, anchorBlockId: "odp3", headingLevel: 1, containsToc: false, hasSectionBreak: false, hasPageBreak: false },
      { groupId: "g-ch1-sub", kind: "heading_section", title: "1.1 子标题规范", previewText: "子章节细节", range: { startChildIdx: 4, endChildIdxExclusive: 5 }, childCount: 1, anchorBlockId: "odp4", headingLevel: 2, containsToc: false, hasSectionBreak: false, hasPageBreak: false },
      { groupId: "g-ch2", kind: "heading_section", title: "第2章 技术方案", previewText: "整体技术路线", range: { startChildIdx: 5, endChildIdxExclusive: 6 }, childCount: 1, anchorBlockId: "odp5", headingLevel: 1, containsToc: false, hasSectionBreak: false, hasPageBreak: false },
    ],
    cutBoundaries: [
      { cutIdx: 0, allowed: true, anchorBlockId: "odp1" },
      { cutIdx: 1, allowed: true, anchorBlockId: "odp2" },
      { cutIdx: 2, allowed: true, anchorBlockId: "odp3" },
      { cutIdx: 5, allowed: true, anchorBlockId: "odp5" },
      { cutIdx: 6, allowed: true },
    ],
    tocNotices: [{ code: "StaleToc", message: "检测到 Word 原文包含目录域 (TOC)。", range: { startChildIdx: 1, endChildIdxExclusive: 2 }, anchorBlockId: "odp2" }],
    fieldsSummary: { totalCount: 2, placeholderKeys: ["dept"], docpropertyKeys: ["author"], corePropertyKeys: [], fields: [] },
    recommendedRange: { startChildIdx: 2, endChildIdxExclusive: 6 },
    warnings: [],
  };
}

function makeFixedZoneView(): FixedZoneTextView {
  return {
    targetKind: "session",
    sessionId: "studio-sess-e10",
    canEdit: true,
    paragraphs: [
      {
        part: "word/document.xml",
        zone: "prefix",
        paraIndex: 0,
        text: "签发单位：{{dept}}",
        inTableCell: false,
        lockedSpans: [],
        existingTokens: [{ charStart: 5, charEnd: 13, rawToken: "{{dept}}", fieldKey: "dept" }],
      },
    ],
    candidates: [
      {
        candidateId: "cand-author-1",
        part: "word/header2.xml",
        zone: "header",
        paraIndex: 0,
        charStart: 3,
        charEnd: 7,
        occurrenceIndex: 0,
        matchedText: "张三",
        patternKind: "name",
        suggestedKey: "author",
        defaultSelected: true,
        canAutoRewrite: true,
      },
    ],
    fields: [{ key: "dept", label: "部门", sourceKind: "placeholder", locations: ["prefixBody"], required: false }],
    diagnostics: [],
  };
}

function makePool(): ExemplarStylePool {
  const baseH1 = cloneStyleProfile(BUILTIN_STYLE_PRESETS[0]).typography.h1;
  return {
    cards: [
      {
        sourceStyleId: "src-h1-default",
        displayName: "仿宋三号一级标题",
        sourceKind: "namedStyle",
        wordStyleId: "Heading1",
        previewSpec: { ...baseH1, fontZh: "仿宋", sizePt: 16, bold: true },
        sampleExcerpt: "第一章 绪论",
        occurrenceCount: 3,
        autoAssignedRoles: ["h1"],
      },
      {
        sourceStyleId: "src-h1-alt",
        displayName: "黑体二号标题",
        sourceKind: "namedStyle",
        wordStyleId: "Heading1Alt",
        previewSpec: { ...baseH1, fontZh: "黑体", sizePt: 22, bold: true, color: "#1D4ED8" },
        sampleExcerpt: "第二章 方案",
        occurrenceCount: 2,
        autoAssignedRoles: [],
      },
    ],
    roleSlots: [
      { role: "h1", assignedSourceStyleIds: ["src-h1-default"], primarySourceStyleId: "src-h1-default", presetFallback: false, needsConfirmation: false },
      { role: "h2", assignedSourceStyleIds: [], presetFallback: true, needsConfirmation: true },
    ],
    matchedRoleCount: 1,
    pendingConfirmCount: 1,
  };
}

function makeSessionInfo(pool = makePool()): StudioDraftSessionInfo {
  const profile = cloneStyleProfile(BUILTIN_STYLE_PRESETS[0]);
  return {
    sessionId: "studio-sess-e10",
    sourceFilePath: "C:\\ws\\source.docx",
    sourceRenderPath: "C:\\ws\\source.pdf",
    sourceDocKey: "src:e10",
    draftDocKey: "od:e10",
    sourceKind: "docx",
    dotxNormalizedInMemory: false,
    convertedFromLegacy: false,
    profile,
    roleMap: { body: "Normal", h1: "Heading1" },
    slotMeta: { kind: "userSelectedRange", prefixFlow: "inlineFlow", suffixFlow: "inlineFlow", hasPrefix: true, hasSuffix: false, slotSectionIndex: 0 },
    importedDoc: { id: "imp-1", title: "imported", styleProfileId: profile.id, blocks: [{ type: "heading", id: "h1", level: 1, text: "第1章 绪论" }, { type: "paragraph", id: "p1", runs: [{ text: "正文段落" }] }], updatedAt: "2026-01-01T00:00:00Z" },
    conversionDiagnostics: [],
    anchorMappings: [],
    warnings: [],
    exemplarStylePool: pool,
  };
}

function makeNativeEntry(): DotxTemplateEntry {
  const profile = cloneStyleProfile(BUILTIN_STYLE_PRESETS[0]);
  profile.id = "tpl-saved-1";
  profile.name = "公文规范模板";
  return {
    id: "tpl-saved-1",
    name: "公文规范模板",
    description: "含固定区公文模板",
    category: "gov",
    shellHash: "hash-saved-1",
    templateRevision: "rev-1",
    sourceKind: "external_dotx",
    profile,
    roleMap: { body: "Normal", h1: "Heading1" },
    fonts: ["仿宋"],
    warnings: [],
    slotMeta: { kind: "userSelectedRange", prefixFlow: "inlineFlow", suffixFlow: "inlineFlow", hasPrefix: true, hasSuffix: true, slotSectionIndex: 0 },
    fields: [{ key: "dept", label: "部门", sourceKind: "placeholder", locations: ["prefixBody"], required: false }],
  };
}

describe("E10-T02 Dual-State Vertical NLE Rail, 2-Tab Inspector & Contextual Specimen", () => {
  beforeEach(() => {
    resetModalStackForTests();
    testState.isTauri = true;
    testState.scrollToBlockCalls = [];
    testState.layoutMapByKey.clear();
    vi.clearAllMocks();
    setViewportWidth(1440);

    testState.layoutMapByKey.set("src:e10", {
      engine: "mock",
      pageCount: 3,
      anchors: [{ blockId: "odp1", page: 1, yRatio: 0.1 }, { blockId: "odp2", page: 2, yRatio: 0.1 }, { blockId: "odp3", page: 2, yRatio: 0.45 }, { blockId: "odp5", page: 3, yRatio: 0.3 }],
    });
    testState.layoutMapByKey.set("od:e10", { engine: "mock", pageCount: 2, anchors: [{ blockId: "h1", page: 1, yRatio: 0.2 }] });

    tauriMocks.inspectDocxBodyStructure.mockResolvedValue(makeRichReport());
    tauriMocks.openStudioDraftSession.mockResolvedValue(makeSessionInfo());
    tauriMocks.renderStudioDraftPdf.mockImplementation(async (req) => ({
      sessionId: req.sessionId, revision: req.revision, docKey: "od:e10", ok: true, cached: false, durationMs: 8, scoped: false,
      pdfPath: `C:\\ws\\draft-${req.revision}.pdf`, engine: "word", isTruthGrade: true, pages: 2, warnings: [],
    }));
    tauriMocks.auditDotxTemplateLeak.mockResolvedValue({
      fixedZoneTexts: [], embeddedImages: [], outlineHeadings: [], customProperties: [], sanitizationNotices: [],
      headerFooterLock: { locked: true, lockedParts: ["word/header1.xml", "word/header2.xml"], reasons: ["含独立节页眉"] },
    });
    tauriMocks.inspectFixedZoneTextView.mockResolvedValue(makeFixedZoneView());

    useAppStore.setState({
      ...INITIAL_STORE_STATE,
      workspacePath: "C:\\ws",
      dotxTemplates: [],
      styleStudioOpen: false,
    });
  });

  afterEach(() => {
    cleanup();
  });

  it("defaults rail collapsed at 1440px (drawer/pin/collapse), expanded at 1680px & in edit_saved_template, and hidden in tune_active_doc", async () => {
    setViewportWidth(1440);
    await act(async () => {
      useAppStore.getState().openTemplateStudio({
        mode: "create_from_word",
        intent: "from_exemplar",
        sourceDocxPath: "C:\\ws\\source.docx",
      });
    });
    render(<TemplateStudioOverlay />);
    await waitFor(() => expect(screen.getByTestId("studio-track-collapsed-bar")).toBeTruthy());
    expect(screen.getByTestId("studio-track-collapsed-bar").className).toContain("w-[28px]");
    expect(screen.queryByTestId("studio-vertical-track-rail")).toBeNull();
    expect(screen.getByTestId("studio-rail-collapsed-hf-btn")).toBeTruthy();

    fireEvent.click(screen.getByTestId("studio-rail-expand-btn"));
    expect(screen.getByTestId("studio-vertical-track-rail").getAttribute("data-rail-mode")).toBe("drawer");
    fireEvent.click(screen.getByTestId("studio-rail-pin-btn"));
    expect(screen.getByTestId("studio-vertical-track-rail").getAttribute("data-rail-mode")).toBe("pinned");
    fireEvent.click(screen.getByTestId("studio-rail-pin-btn"));
    expect(screen.getByTestId("studio-vertical-track-rail").getAttribute("data-rail-mode")).toBe("drawer");
    fireEvent.click(screen.getByTestId("studio-rail-collapse-btn"));
    expect(screen.getByTestId("studio-track-collapsed-bar")).toBeTruthy();

    cleanup();
    setViewportWidth(1680);
    render(<TemplateStudioOverlay />);
    await waitFor(() => expect(screen.getByTestId("studio-vertical-track-rail")).toBeTruthy());
    expect(screen.getByTestId("studio-vertical-track-rail").getAttribute("data-rail-mode")).toBe("inline");
    expect(screen.getByTestId("studio-vertical-track-rail").className).toContain("w-[236px]");

    cleanup();
    const saved = makeNativeEntry();
    useAppStore.setState({ dotxTemplates: [saved] });
    await act(async () => {
      useAppStore.getState().openTemplateStudio({
        mode: "edit_library",
        intent: "edit_saved_template",
        templateId: saved.id,
      });
    });
    render(<TemplateStudioOverlay />);
    await waitFor(() => expect(screen.getByTestId("studio-vertical-track-rail")).toBeTruthy());
    expect(screen.getByTestId("studio-rail-hf-section")).toBeTruthy();
    expect(screen.getByTestId("studio-track-clip-saved-prefix")).toBeTruthy();
    expect(screen.getByTestId("studio-track-clip-saved-body-slot")).toBeTruthy();

    cleanup();
    await act(async () => {
      useAppStore.getState().openTemplateStudio({
        mode: "tune_active_doc",
        intent: "tune_active_doc",
      });
    });
    render(<TemplateStudioOverlay />);
    expect(screen.queryByTestId("studio-vertical-track-rail")).toBeNull();
    expect(screen.queryByTestId("studio-track-collapsed-bar")).toBeNull();
  });

  it("renders expanded NLE features (search, chapter collapse, HF sections, seams, <od-toc/>, progress, Option 1 B canvas) and enforces Context Guard", async () => {
    setViewportWidth(1680);
    await act(async () => {
      useAppStore.getState().openTemplateStudio({
        mode: "create_from_word",
        intent: "from_exemplar",
        sourceDocxPath: "C:\\ws\\source.docx",
      });
    });
    const { container } = render(<TemplateStudioOverlay />);

    await waitFor(() => expect(screen.getByTestId("studio-track-clip-g-ch1")).toBeTruthy());
    expect(screen.getByTestId("studio-rail-page-ruler")).toBeTruthy();
    expect(screen.getByTestId("studio-rail-playhead-marker")).toBeTruthy();
    expect(screen.getByTestId("studio-rail-playhead-line")).toBeTruthy();
    expect(screen.getByTestId("studio-section-seam-2")).toBeTruthy();
    expect(screen.getByTestId("studio-rail-hf-sec-1")).toBeTruthy();
    expect(screen.getByTestId("studio-rail-hf-sec-2")).toBeTruthy();
    expect(screen.getByTestId("studio-track-clip-g-cover").getAttribute("data-zone-state")).toBe("fixed");
    expect(screen.getByTestId("studio-track-clip-g-toc").getAttribute("data-zone-state")).toBe("excluded");
    expect(screen.getByTestId("studio-track-clip-g-ch1").getAttribute("data-zone-state")).toBe("body");
    const rail = screen.getByTestId("studio-vertical-track-rail");
    expect(within(rail).getByTestId("studio-stale-toc-notice")).toBeTruthy();
    expect(within(screen.getByTestId("studio-track-clip-g-toc")).getByText("纳入动态目录")).toBeTruthy();
    await waitFor(() => expect(screen.getByTestId("studio-rail-progress-badge").textContent).toContain("已标 1 / 待核 1"));

    // Selected clip shows trim handles & chapter collapse toggles nested subheadings
    const ch1Clip = screen.getByTestId("studio-track-clip-g-ch1");
    fireEvent.click(within(ch1Clip).getByRole("button", { name: /第1章 绪论/ }));
    expect(ch1Clip.getAttribute("data-selected")).toBe("true");
    expect(within(ch1Clip).getByTestId("studio-clip-trim-top")).toBeTruthy();
    expect(within(ch1Clip).getByTestId("studio-clip-trim-bottom")).toBeTruthy();
    expect(within(ch1Clip).getByText("1.1 子标题规范")).toBeTruthy();
    fireEvent.click(screen.getByTestId("studio-clip-collapse-g-ch1"));
    expect(within(ch1Clip).queryByText("1.1 子标题规范")).toBeNull();
    expect(within(ch1Clip).getByText("1 个小节")).toBeTruthy();
    fireEvent.click(screen.getByTestId("studio-clip-collapse-g-ch1"));
    expect(within(ch1Clip).getByText("1.1 子标题规范")).toBeTruthy();

    // Search filters clips
    fireEvent.change(screen.getByTestId("studio-rail-search-input"), { target: { value: "第2章" } });
    expect(screen.getByTestId("studio-track-clip-g-ch2")).toBeTruthy();
    expect(screen.queryByTestId("studio-track-clip-g-cover")).toBeNull();
    fireEvent.change(screen.getByTestId("studio-rail-search-input"), { target: { value: "" } });

    // Option 1 clean B canvas strictly keeps 1 child inside studio-b-pdf-container
    const bContainer = screen.getByTestId("studio-b-pdf-container");
    expect(bContainer.children.length).toBe(1);

    // 2-tab 320px inspector & accordions
    const inspector = screen.getByTestId("template-studio-inspector");
    expect(inspector.className).toContain("w-[320px]");
    expect(screen.getByTestId("studio-tab-segment").getAttribute("aria-selected")).toBe("true");
    expect(screen.getByTestId("studio-global-pending-badge").textContent).toBe("1");

    // Context Guard: switch to 全局样式, then click fixed/excluded/HF/collapsed clips — NEVER switches back to 当前片段
    fireEvent.click(screen.getByTestId("studio-tab-global"));
    expect(screen.getByTestId("studio-tab-global").getAttribute("aria-selected")).toBe("true");
    expect(screen.getByTestId("studio-accordion-typography-btn").getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByTestId("studio-accordion-page-btn").getAttribute("aria-expanded")).toBe("false");
    expect(screen.getByTestId("studio-accordion-numbering-btn").getAttribute("aria-expanded")).toBe("false");
    expect(screen.getByTestId("studio-b-specimen-watermark").textContent).toContain("仅预览，绝不写入");

    fireEvent.click(within(screen.getByTestId("studio-track-clip-g-cover")).getByRole("button", { name: /红头与标题/ }));
    expect(screen.getByTestId("studio-tab-global").getAttribute("aria-selected")).toBe("true");

    fireEvent.click(within(screen.getByTestId("studio-track-clip-g-toc")).getByTitle(/点击定位片段/));
    expect(screen.getByTestId("studio-tab-global").getAttribute("aria-selected")).toBe("true");
    expect(screen.getByTestId("studio-b-excluded-segment-notice")).toBeTruthy();
    expect(bContainer.children.length).toBe(1);

    fireEvent.click(screen.getByTestId("studio-include-toc-btn"));
    expect(within(screen.getByTestId("studio-track-clip-g-toc")).getByText(/<od-toc\/>/)).toBeTruthy();
    expect(screen.getByTestId("studio-track-clip-g-toc").getAttribute("data-zone-state")).toBe("body");
    expect(screen.getByTestId("studio-tab-global").getAttribute("aria-selected")).toBe("true");

    fireEvent.click(screen.getByTestId("studio-rail-hf-sec-1"));
    expect(screen.getByTestId("studio-tab-global").getAttribute("aria-selected")).toBe("true");

    fireEvent.click(screen.getByTestId("studio-rail-collapse-btn"));
    fireEvent.click(screen.getByTestId("studio-collapsed-seg-g-ch2"));
    expect(screen.getByTestId("studio-tab-global").getAttribute("aria-selected")).toBe("true");

    expect(container.textContent).not.toContain("·");
    expect(container.textContent).not.toContain("正文范围选择器");
    expect(container.textContent).not.toContain("真实模板内容");
    expect(container.textContent).not.toContain("合成样张");
  });

  it("switches contextual specimen watermark, role highlights, >=2 numbering headings, and restores compact slot on 当前片段", async () => {
    testState.isTauri = false;
    setViewportWidth(1680);
    const saved = makeNativeEntry();
    useAppStore.setState({ dotxTemplates: [saved] });
    await act(async () => {
      useAppStore.getState().openTemplateStudio({
        mode: "edit_library",
        intent: "edit_saved_template",
        templateId: saved.id,
      });
    });
    const { container } = render(<TemplateStudioOverlay />);

    // edit_saved_template opens on 全局样式 (specimen expanded with watermark & active role highlight)
    expect(screen.getByTestId("studio-tab-global").getAttribute("aria-selected")).toBe("true");
    expect(screen.getByTestId("studio-preview-specimen-badge").textContent).toContain("仅预览，绝不写入");
    expect(screen.getByTestId("studio-preview-specimen-watermark").textContent).toContain("仅预览，绝不写入");
    expect(container.querySelector("[data-block-id='studio-spec-p1']")?.getAttribute("data-studio-role-highlighted")).toBe("true");

    // Select H1 -> highlights H1 in specimen; expand 多级编号与表格 -> >= 2 consecutive headings
    fireEvent.click(within(screen.getByTestId("studio-role-row-h1")).getByRole("button", { name: /一级标题/ }));
    expect(container.querySelector("[data-block-id='studio-spec-h1-1']")?.getAttribute("data-studio-role-highlighted")).toBe("true");
    fireEvent.click(screen.getByTestId("studio-accordion-numbering-btn"));
    expect(container.querySelectorAll("[data-block-id^='studio-spec-h']").length).toBeGreaterThanOrEqual(2);

    // Switch to 当前片段 -> restores compact body slot and clears specimen watermark
    fireEvent.click(screen.getByTestId("studio-tab-segment"));
    expect(container.querySelector("[data-block-id='studio-compact-body-slot']")).not.toBeNull();
    expect(screen.queryByTestId("studio-preview-specimen-watermark")).toBeNull();
    expect(container.textContent).not.toContain("初始内容与常用内容");

    // Switch back to 全局样式 -> automatically expands specimen watermark again
    fireEvent.click(screen.getByTestId("studio-tab-global"));
    expect(screen.getByTestId("studio-preview-specimen-watermark").textContent).toContain("仅预览，绝不写入");
  });

  it("prioritizes real .od instances in tune_active_doc and appends 仅预览，不写入 micro-samples in-memory only when missing", async () => {
    testState.isTauri = false;
    const baseProfile = cloneStyleProfile(BUILTIN_STYLE_PRESETS[0]);
    useAppStore.setState({
      activeFileKind: "od",
      activeFilePath: "C:\\ws\\report.od",
      activeFileName: "report.od",
      document: {
        id: "od-real-1",
        title: "实际公文",
        styleProfileId: baseProfile.id,
        blocks: [
          { type: "heading", id: "real-h1", level: 1, text: "真实一级标题" },
          { type: "paragraph", id: "real-p1", runs: [{ text: "真实正文段落内容" }] },
        ],
        updatedAt: "2026-01-01T00:00:00Z",
      },
    });
    const beforeBlocksSnapshot = JSON.stringify(useAppStore.getState().document.blocks);

    await act(async () => {
      useAppStore.getState().openTemplateStudio({
        mode: "tune_active_doc",
        intent: "tune_active_doc",
      });
    });
    const { container } = render(<TemplateStudioOverlay />);

    // Default body role & H1 exist in real .od -> highlighted directly without micro-sample badge
    expect(screen.getByTestId("studio-tab-global").getAttribute("aria-selected")).toBe("true");
    expect(screen.queryAllByTestId("studio-micro-sample-badge")).toHaveLength(0);
    expect(container.querySelector("[data-block-id='real-p1']")?.getAttribute("data-studio-role-highlighted")).toBe("true");
    fireEvent.click(within(screen.getByTestId("studio-role-row-h1")).getByRole("button", { name: /一级标题/ }));
    expect(screen.queryAllByTestId("studio-micro-sample-badge")).toHaveLength(0);
    expect(container.querySelector("[data-block-id='real-h1']")?.getAttribute("data-studio-role-highlighted")).toBe("true");

    // Select H4 (missing in .od) -> appends "仅预览，不写入" micro-sample without mutating store document
    fireEvent.click(within(screen.getByTestId("studio-role-row-h4")).getByRole("button", { name: /四级标题/ }));
    expect(screen.queryAllByTestId("studio-micro-sample-badge").length).toBeGreaterThanOrEqual(1);
    expect(screen.queryAllByTestId("studio-micro-sample-badge")[0].textContent).toContain("仅预览，不写入");
    expect(container.querySelector("[data-block-id='studio-micro-h4']")).not.toBeNull();
    expect(JSON.stringify(useAppStore.getState().document.blocks)).toBe(beforeBlocksSnapshot);

    // Expand 多级编号与表格 when doc only has 1 heading -> appends micro heading so >= 2 headings appear
    fireEvent.click(screen.getByTestId("studio-accordion-numbering-btn"));
    expect(container.querySelector("[data-block-id='studio-micro-num-h2']")).not.toBeNull();
    expect(JSON.stringify(useAppStore.getState().document.blocks)).toBe(beforeBlocksSnapshot);
  });

  it("supports inline per-role 来源 quick-claim dropdown and exposes 批量匹配 / 认领范文样式 entry button", async () => {
    setViewportWidth(1680);
    await act(async () => {
      useAppStore.getState().openTemplateStudio({
        mode: "create_from_word",
        intent: "from_exemplar",
        sourceDocxPath: "C:\\ws\\source.docx",
      });
    });
    render(<TemplateStudioOverlay />);
    await waitFor(() => expect(screen.getByTestId("studio-vertical-track-rail")).toBeTruthy());

    fireEvent.click(screen.getByTestId("studio-tab-global"));
    const claimTrigger = screen.getByTestId("studio-role-claim-h1");
    expect(claimTrigger.textContent).toContain("来源：仿宋三号一级标题");

    fireEvent.click(claimTrigger);
    const menu = screen.getByTestId("studio-role-claim-menu-h1");
    fireEvent.click(within(menu).getByRole("menuitem", { name: /黑体二号标题/ }));
    expect(screen.getByTestId("studio-role-claim-h1").textContent).toContain("来源：黑体二号标题");
    expect(within(screen.getByTestId("studio-role-row-h1")).getByText(/22pt/)).toBeTruthy();

    expect(screen.getByTestId("studio-open-batch-claim-btn").textContent).toContain("批量匹配 / 认领范文样式");
    fireEvent.click(screen.getByTestId("studio-open-batch-claim-btn"));
    expect(screen.getByTestId("batch-style-claim-modal")).toBeTruthy();
  });
});
