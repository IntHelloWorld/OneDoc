// @vitest-environment happy-dom
import { studioChildren, studioLayout } from "./helpers/studioChildren";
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
    inspectStudioSourceFormat: vi.fn((await import("./helpers/studioChildren")).inspectSourceFixture),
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

import { inspectStudioSourceFormat } from "../../../lib/tauri";
import { BUILTIN_STYLE_PRESETS, cloneStyleProfile } from "../../../presets/stylePresets";
import { useAppStore } from "../../../store/useAppStore";
import type { DocxBodyStructureReport, StudioDraftSessionInfo } from "../../../types/studioCompare";
import type { DotxTemplateEntry, FixedZoneTextView } from "../../../types/style";
import { resetModalStackForTests } from "../../common/ModalDialog";
import { TemplateStudioOverlay } from "../TemplateStudioOverlay";
import { chooseLegacyStudio } from "./helpers/legacyStudio";

const INITIAL_STORE_STATE = useAppStore.getState();

function setViewportWidth(width: number) {
  Object.defineProperty(window, "innerWidth", { value: width, configurable: true, writable: true });
  fireEvent(window, new Event("resize"));
}

function makeRichReport(): DocxBodyStructureReport {
  return {
    totalTopLevelChildren: 6,
    children: studioChildren(["红头与标题", "目录", "第1章 绪论", "第1章 绪论", "子章节细节", "第2章 技术方案"], { 0: { hasSectionBreak: true }, 1: { containsToc: true }, 3: { anchorBlockId: undefined }, 4: { anchorBlockId: "odp4" }, 5: { anchorBlockId: "odp5" } }),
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
      { cutIdx: 3, allowed: true },
      { cutIdx: 4, allowed: true },
      { cutIdx: 5, allowed: true, anchorBlockId: "odp5" },
      { cutIdx: 6, allowed: true },
    ],
    tocNotices: [{ code: "StaleToc", message: "检测到 Word 原文包含目录域 (TOC)。", range: { startChildIdx: 1, endChildIdxExclusive: 2 }, anchorBlockId: "odp2" }],
    fieldsSummary: { totalCount: 2, placeholderKeys: ["dept"], docpropertyKeys: ["author"], corePropertyKeys: [], fields: [] },
    warnings: [],
  };
}

function makeFixedZoneView(): FixedZoneTextView {
  return {
    targetKind: "session",
    fieldRevision: 0, sessionId: "studio-sess-e10",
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
    fields: [{ key: "dept", label: "部门", sourceKind: "placeholder", locations: ["prefixBody"], required: false }],
    diagnostics: [],
  };
}

function makeSessionInfo(): StudioDraftSessionInfo {
  const profile = cloneStyleProfile(BUILTIN_STYLE_PRESETS[0]);
  return {
    fieldRevision: 0, sessionId: "studio-sess-e10",
    sourceFilePath: "C:\\ws\\source.docx",
    sourceRenderPath: "C:\\sessions\\studio-1\\normalized-source.docx",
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

describe("Studio document tree, three-tab inspector and contextual specimen", () => {
  beforeEach(() => {
    resetModalStackForTests();
    testState.isTauri = true;
    testState.scrollToBlockCalls = [];
    testState.layoutMapByKey.clear();
    vi.clearAllMocks();
    setViewportWidth(1366);

    testState.layoutMapByKey.set("src:e10", studioLayout([
      ["odp1", 1, 0.1], ["odp2", 2, 0.1], ["odp3", 2, 0.45], ["odp5", 3, 0.3],
    ]));
    testState.layoutMapByKey.set("od:e10", studioLayout([["h1", 1, 0.2]]));
    tauriMocks.inspectDocxBodyStructure.mockResolvedValue(makeRichReport());
    tauriMocks.openStudioDraftSession.mockResolvedValue(makeSessionInfo());
    tauriMocks.renderStudioDraftPdf.mockImplementation(async (req) => ({
      fieldRevision: req.expectedFieldRevision, sessionId: req.sessionId, revision: req.revision, docKey: "od:e10", ok: true, cached: false, durationMs: 8,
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

  it("defaults the document tree to collapsed at 1366px (drawer/pin/collapse), expanded at 1600px & in edit_saved_template, and hidden in tune_active_doc", async () => {
    setViewportWidth(1366);
    await act(async () => {
      useAppStore.getState().openTemplateStudio({
        mode: "create_from_word",
        intent: "from_exemplar",
        sourceDocxPath: "C:\\ws\\source.docx",
      });
    });
    render(<TemplateStudioOverlay />);
    chooseLegacyStudio();
    await waitFor(() => expect(screen.getByTestId("studio-track-collapsed-bar")).toBeTruthy());
    expect(screen.getByTestId("studio-track-collapsed-bar").className).toContain("w-10");
    expect(screen.queryByTestId("studio-vertical-track-rail")).toBeNull();
    expect(screen.getByTestId("studio-rail-collapsed-hf-btn")).toBeTruthy();

    fireEvent.click(screen.getByTestId("studio-rail-expand-btn"));
    expect(screen.getByTestId("studio-vertical-track-rail").getAttribute("data-rail-mode")).toBe("drawer");
    expect(document.activeElement).toBe(screen.getByTestId("studio-rail-collapse-btn"));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(document.activeElement).toBe(screen.getByTestId("studio-rail-expand-btn"));
    expect(screen.queryByTestId("studio-vertical-track-rail")).toBeNull();
    fireEvent.click(screen.getByTestId("studio-rail-expand-btn"));
    fireEvent.click(screen.getByTestId("studio-rail-pin-btn"));
    expect(screen.getByTestId("studio-vertical-track-rail").getAttribute("data-rail-mode")).toBe("pinned");
    fireEvent.click(screen.getByTestId("studio-rail-pin-btn"));
    expect(screen.getByTestId("studio-vertical-track-rail").getAttribute("data-rail-mode")).toBe("drawer");
    fireEvent.click(screen.getByTestId("studio-rail-collapse-btn"));
    expect(screen.getByTestId("studio-track-collapsed-bar")).toBeTruthy();

    cleanup();
    setViewportWidth(1600);
    render(<TemplateStudioOverlay />);
    chooseLegacyStudio();
    await waitFor(() => expect(screen.getByTestId("studio-vertical-track-rail")).toBeTruthy());
    expect(screen.getByTestId("studio-vertical-track-rail").getAttribute("data-rail-mode")).toBe("inline");
    expect(screen.getByTestId("studio-vertical-track-rail").className).toContain("w-[240px]");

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
    expect(screen.queryByTestId("studio-reset-draft")).toBeNull();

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

  it("targets duplicate excerpts by child index and never borrows an adjacent PDF anchor", async () => {
    setViewportWidth(1600);
    useAppStore.getState().openTemplateStudio({
      mode: "create_from_word", intent: "from_exemplar", sourceDocxPath: "C:\\ws\\source.docx",
    });
    render(<TemplateStudioOverlay />);
    chooseLegacyStudio();
    fireEvent.click(await screen.findByTestId("studio-tree-child-2"));
    expect(testState.scrollToBlockCalls.at(-1)).toEqual({ resetKey: "src:e10", blockId: "odp3" });
    testState.scrollToBlockCalls.length = 0;
    fireEvent.click(screen.getByTestId("studio-tree-child-3"));
    expect(testState.scrollToBlockCalls).toEqual([]);
    expect(screen.getByTestId("studio-focused-child").textContent).toContain("没有独立的 PDF 定位点");
    expect(screen.getByTestId("studio-tree-range-status").textContent).toContain("尚未划分");
    const overlay = screen.getByTestId("template-studio-overlay");
    overlay.setAttribute("inert", "");
    fireEvent.keyDown(window, { key: "3" });
    overlay.removeAttribute("inert");
    overlay.setAttribute("aria-busy", "true");
    fireEvent.keyDown(window, { key: "2" });
    overlay.setAttribute("aria-busy", "false");
    expect(screen.getByTestId("studio-track-clip-g-ch1").getAttribute("data-zone-state")).toBe("fixed");
    expect(screen.queryByTestId("studio-track-clip-g-ch1__split_3")).toBeNull();
    fireEvent.click(screen.getByTestId("studio-child-end"));
    fireEvent.click(screen.getByTestId("studio-child-start"));
    const start = screen.getByLabelText("正文插槽起点边界") as HTMLSelectElement;
    const end = screen.getByLabelText("正文插槽终点边界") as HTMLSelectElement;
    expect(start.value).toBe("3");
    expect(end.value).toBe("4");
    expect(start.selectedOptions[0].textContent).toContain("第 4 块");
    expect(end.selectedOptions[0].textContent).toContain("第 4 块");
    fireEvent.click(screen.getByTestId("studio-rail-collapse-btn"));
    expect(screen.getByTestId("studio-collapsed-seg-g-ch1__split_3").title).toBe("第1章 绪论");
    fireEvent.click(screen.getByTestId("studio-rail-expand-btn"));
    fireEvent.click(screen.getByTestId("studio-clear-range"));
    expect(screen.getByTestId("studio-tree-range-status").textContent).toContain("尚未划分");
  });

  it("renders the expanded document tree (search, chapter collapse, HF sections, seams, <od-toc/>, progress, Option 1 B canvas) and enforces Context Guard", async () => {
    setViewportWidth(1600);
    await act(async () => {
      useAppStore.getState().openTemplateStudio({
        mode: "create_from_word",
        intent: "from_exemplar",
        sourceDocxPath: "C:\\ws\\source.docx",
      });
    });
    const { container } = render(<TemplateStudioOverlay />);
    chooseLegacyStudio();

    await waitFor(() => expect(screen.getByTestId("studio-track-clip-g-ch1")).toBeTruthy());
    expect(screen.getByTestId("studio-document-tree")).toBeTruthy();
    expect(screen.queryByTestId("studio-rail-page-ruler")).toBeNull();
    expect(screen.queryByTestId("studio-rail-playhead-marker")).toBeNull();
    expect(screen.queryByTestId("studio-rail-playhead-line")).toBeNull();
    expect(screen.getByTestId("studio-reset-draft").textContent).toContain("从零配置");
    expect(screen.getByTestId("studio-tree-range-status").textContent).toContain("尚未划分");
    expect(screen.getByTestId("studio-section-seam-2")).toBeTruthy();
    expect(screen.getByTestId("studio-rail-hf-sec-1")).toBeTruthy();
    expect(screen.getByTestId("studio-rail-hf-sec-2")).toBeTruthy();
    expect(screen.getByTestId("studio-track-clip-g-cover").getAttribute("data-zone-state")).toBe("fixed");
    expect(screen.getByTestId("studio-track-clip-g-toc").getAttribute("data-zone-state")).toBe("fixed");
    expect(screen.getByTestId("studio-track-clip-g-ch1").getAttribute("data-zone-state")).toBe("fixed");
    const rail = screen.getByTestId("studio-vertical-track-rail");
    expect(within(rail).getByTestId("studio-stale-toc-notice")).toBeTruthy();
    expect(within(rail).queryByText(/待核/)).toBeNull();
    expect((screen.getByLabelText("正文插槽终点边界") as HTMLSelectElement).value).toBe("");
    fireEvent.change(screen.getByLabelText("正文插槽起点边界"), { target: { value: "2" } });
    expect(screen.getByTestId("studio-track-clip-g-ch1").getAttribute("data-zone-state")).toBe("fixed");
    fireEvent.change(screen.getByLabelText("正文插槽终点边界"), { target: { value: "6" } });
    expect(screen.getByTestId("studio-track-clip-g-ch1").getAttribute("data-zone-state")).toBe("body");
    await waitFor(() => expect(screen.getByTestId("studio-rail-progress-badge").textContent).toContain("已标 1"));

    // Explicit body assignment groups chapters. Selection exposes controls.
    const ch1Clip = screen.getByTestId("studio-track-clip-g-ch1");
    fireEvent.click(within(ch1Clip).getByTitle(/点击定位片段/));
    expect(ch1Clip.getAttribute("data-selected")).toBe("true");
    expect(within(ch1Clip).getByTestId("studio-clip-zone-select-g-ch1")).toBeTruthy();
    expect(within(ch1Clip).queryByTestId("studio-clip-trim-bottom")).toBeNull();
    const trigger = within(ch1Clip).getByRole("button", { name: "片段操作" });
    trigger.focus();
    fireEvent.click(trigger);
    expect(document.activeElement).toBe(screen.getByTestId("studio-menu-split"));
    fireEvent.keyDown(window, { key: "ArrowDown" });
    expect(document.activeElement).toBe(screen.getByTestId("studio-menu-merge-prev"));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("studio-clip-context-menu")).toBeNull();
    expect(document.activeElement).toBe(trigger);
    expect(within(ch1Clip).getByText("1.1 子标题规范")).toBeTruthy();
    fireEvent.click(screen.getByTestId("studio-clip-collapse-g-ch1"));
    expect(within(ch1Clip).queryByText("1.1 子标题规范")).toBeNull();
    expect(screen.getByTestId("studio-clip-collapse-g-ch1").getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(screen.getByTestId("studio-clip-collapse-g-ch1"));
    expect(within(ch1Clip).getByText("1.1 子标题规范")).toBeTruthy();

    // Search filters clips
    fireEvent.click(screen.getByLabelText("搜索文档结构"));
    fireEvent.change(screen.getByTestId("studio-rail-search-input"), { target: { value: "第2章" } });
    expect(screen.getByTestId("studio-track-clip-g-ch2")).toBeTruthy();
    expect(screen.queryByTestId("studio-track-clip-g-cover")).toBeNull();
    fireEvent.change(screen.getByTestId("studio-rail-search-input"), { target: { value: "" } });

    // Option 1 clean B canvas strictly keeps 1 child inside studio-b-pdf-container
    const bContainer = screen.getByTestId("studio-b-pdf-container");
    expect(bContainer.children.length).toBe(1);

    // Three-tab 320px inspector & accordions
    const inspector = screen.getByTestId("template-studio-inspector");
    expect(inspector.className).toContain("w-[320px]");
    expect(screen.getByTestId("studio-tab-segment").getAttribute("aria-selected")).toBe("true");
    expect(screen.getByTestId("studio-tab-fields")).toBeTruthy();
    expect(screen.queryByTestId("studio-global-pending-badge")).toBeNull();

    // Context Guard: switch to 全局样式, then click fixed/excluded/HF/collapsed clips — NEVER switches back to 当前片段
    fireEvent.click(screen.getByTestId("studio-tab-global"));
    expect(screen.getByTestId("studio-tab-global").getAttribute("aria-selected")).toBe("true");
    expect(screen.getByTestId("studio-accordion-typography-btn").getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByTestId("studio-accordion-page-btn").getAttribute("aria-expanded")).toBe("false");
    expect(screen.getByTestId("studio-accordion-numbering-btn").getAttribute("aria-expanded")).toBe("false");
    expect(screen.getByTestId("studio-refresh-preview")).toBeTruthy();
    expect(screen.queryByTestId("studio-b-specimen-watermark")).toBeNull();

    fireEvent.click(within(screen.getByTestId("studio-track-clip-g-cover")).getByRole("button", { name: /红头与标题/ }));
    expect(screen.getByTestId("studio-tab-global").getAttribute("aria-selected")).toBe("true");

    fireEvent.click(within(screen.getByTestId("studio-track-clip-g-toc")).getByTitle(/点击定位片段/));
    expect(screen.getByTestId("studio-tab-global").getAttribute("aria-selected")).toBe("true");
    expect(within(screen.getByTestId("studio-track-clip-g-toc")).getByText("纳入动态目录")).toBeTruthy();
    fireEvent.change(screen.getByTestId("studio-clip-zone-select-g-toc"), { target: { value: "excluded" } });
    fireEvent.click(within(screen.getByTestId("studio-track-clip-g-toc")).getByTitle(/点击定位片段/));
    expect(screen.getByTestId("studio-b-excluded-segment-notice")).toBeTruthy();
    expect(bContainer.children.length).toBe(1);

    fireEvent.click(screen.getByTestId("studio-include-toc-btn"));
    expect(screen.getByTestId("studio-track-clip-g-toc").getAttribute("data-zone-state")).toBe("excluded");
    fireEvent.click(screen.getByTestId("studio-clip-restore-g-toc"));
    fireEvent.click(screen.getByTestId("studio-include-toc-btn"));
    expect(within(screen.getByTestId("studio-track-clip-g-toc")).getByText(/<od-toc\/>/)).toBeTruthy();
    expect(screen.getByTestId("studio-track-clip-g-toc").getAttribute("data-zone-state")).toBe("body");
    expect(screen.getByTestId("studio-tab-global").getAttribute("aria-selected")).toBe("true");

    fireEvent.click(screen.getByTestId("studio-rail-hf-sec-1"));
    fireEvent.keyDown(window, { key: "3" });
    expect(screen.getByTestId("studio-track-clip-g-toc").getAttribute("data-zone-state")).toBe("body");
    expect(screen.getByTestId("studio-tab-global").getAttribute("aria-selected")).toBe("true");

    fireEvent.click(screen.getByTestId("studio-rail-collapse-btn"));
    fireEvent.click(screen.getByTestId("studio-collapsed-seg-g-ch2"));
    expect(screen.getByTestId("studio-tab-global").getAttribute("aria-selected")).toBe("true");

    expect(container.textContent).not.toContain("批量匹配");
    expect(container.textContent).not.toContain("正文范围选择器");
    expect(container.textContent).not.toContain("真实模板内容");
    expect(container.textContent).not.toContain("合成样张");
  });

  it("keeps the selected result independent of inspector navigation and never overlays a watermark", async () => {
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

    const currentView = () => screen.getByTestId("studio-preview-specimen").getAttribute("aria-pressed");
    expect(screen.getByTestId("studio-tab-global").getAttribute("aria-selected")).toBe("true");
    expect(currentView()).toBe("false");
    expect(screen.getByTestId("studio-preview-compact").getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByTestId("studio-preview-specimen-watermark")).toBeNull();
    expect(container.querySelector("[data-block-id='studio-spec-p1']")).toBeNull();

    fireEvent.click(within(screen.getByTestId("studio-role-row-h1")).getByRole("button", { name: /一级标题/ }));
    fireEvent.click(screen.getByTestId("studio-accordion-numbering-btn"));
    expect(currentView()).toBe("false");
    fireEvent.click(screen.getByTestId("studio-refresh-specimen"));
    expect(currentView()).toBe("true");
    expect(screen.queryByTestId("studio-preview-specimen-watermark")).toBeNull();

    fireEvent.click(screen.getByTestId("studio-tab-segment"));
    expect(currentView()).toBe("true");
    expect(container.textContent).not.toContain("初始内容与常用内容");
    fireEvent.click(screen.getByTestId("studio-tab-global"));
    expect(currentView()).toBe("true");
    fireEvent.click(screen.getByTestId("studio-preview-compact"));
    expect(currentView()).toBe("false");
    expect(screen.queryByTestId("studio-preview-specimen-watermark")).toBeNull();
  });

  it("protects complex stories on a fresh manual source before an installed-template audit exists", async () => {
    setViewportWidth(1680);
    tauriMocks.inspectDocxBodyStructure.mockResolvedValue({
      ...makeRichReport(),
      headerFooterScopes: [{
        sectionIndex: 0, part: "word/header1.xml", zone: "header", headerFooterKind: "default",
        scopeLabel: "首页", linkToPrevious: false, syncSectionIndices: [0],
        locked: true, lockReasons: ["内含图形"],
      }],
    });
    useAppStore.getState().openTemplateStudio({
      mode: "create_from_word", intent: "from_exemplar", sourceDocxPath: "C:\\ws\\source.docx",
    });
    render(<TemplateStudioOverlay />);
    chooseLegacyStudio();
    fireEvent.change(await screen.findByLabelText("正文插槽起点边界"), { target: { value: "2" } });
    fireEvent.change(screen.getByLabelText("正文插槽终点边界"), { target: { value: "5" } });
    fireEvent.click(screen.getByTestId("studio-tab-global"));
    fireEvent.click(screen.getByLabelText("切换页面与页眉页脚面板"));
    const banner = await screen.findByTestId("studio-hf-lock-banner");
    expect(banner.textContent).toContain("word/header1.xml");
    expect(banner.textContent).toContain("内含图形");
    expect((screen.getByLabelText("显示页眉") as HTMLInputElement).disabled).toBe(true);
    expect(screen.queryByText("在 Word 中编辑")).toBeNull();
    expect(tauriMocks.renderStudioDraftPdf).not.toHaveBeenCalled();
  });

  it("compares an exact run while editing and returns to it without assigning a style or re-reading the source", async () => {
    setViewportWidth(1680);
    useAppStore.getState().openTemplateStudio({
      mode: "create_from_word", intent: "from_exemplar", sourceDocxPath: "C:\\ws\\source.docx",
    });
    render(<TemplateStudioOverlay />);
    chooseLegacyStudio();
    fireEvent.click(await screen.findByTestId("studio-tree-child-2"));
    const run = await screen.findByTestId("studio-source-format-run") as HTMLSelectElement;
    fireEvent.change(run, { target: { value: "0" } });
    const role = await screen.findByTestId("studio-source-format-role");
    expect(screen.queryByTestId("studio-edit-comparison-role")).toBeNull();
    fireEvent.change(role, { target: { value: "h2" } });
    const reads = vi.mocked(inspectStudioSourceFormat).mock.calls.length;
    fireEvent.click(screen.getByTestId("studio-edit-comparison-role"));
    expect(document.activeElement).toBe(screen.getByTestId("studio-global-group-typography"));
    expect(screen.getByTestId("studio-global-comparison").textContent).toContain("第 1 个片段");
    expect(screen.getByTestId("studio-global-comparison").textContent).toContain("二级标题");
    expect(screen.getByTestId("studio-compare-sizePt").textContent).toContain("22.5 磅");
    expect(screen.getByTestId("studio-compare-sizePt").dataset.different).toBe("true");
    expect(screen.queryByTestId("studio-dirty-badge")).toBeNull();
    expect((screen.getByTestId("studio-refresh-specimen") as HTMLButtonElement).disabled).toBe(true);

    const size = screen.getByLabelText("字号") as HTMLInputElement;
    const initial = size.value;
    expect(initial).not.toBe("22.5");
    fireEvent.change(size, { target: { value: "22.5" } });
    expect(screen.getByTestId("studio-compare-sizePt").dataset.different).toBe("false");
    fireEvent.click(screen.getByTestId("studio-reset-current-role"));
    expect(size.value).toBe(initial);
    await act(async () => { fireEvent.click(screen.getByLabelText("撤销")); });
    expect(size.value).toBe("22.5");
    fireEvent.click(screen.getByTestId("studio-return-to-source"));
    expect(document.activeElement).toBe(screen.getByTestId("studio-source-format").parentElement);
    expect((screen.getByTestId("studio-source-format-run") as HTMLSelectElement).value).toBe("0");
    expect((screen.getByTestId("studio-source-format-role") as HTMLSelectElement).value).toBe("h2");
    expect(screen.getByTestId("studio-source-format-sizePt").dataset.different).toBe("false");
    expect(inspectStudioSourceFormat).toHaveBeenCalledTimes(reads);
    fireEvent.click(screen.getByTestId("studio-edit-comparison-role"));
    fireEvent.click(screen.getByTestId("studio-tree-child-3"));
    expect(screen.queryByTestId("studio-global-comparison")).toBeNull();
    fireEvent.click(screen.getByTestId("studio-tree-child-2"));
    expect(screen.queryByTestId("studio-global-comparison")).toBeNull();
    expect(tauriMocks.renderStudioDraftPdf).not.toHaveBeenCalled();
  });

  it("edits and resets only the targeted role, retains spacing units, and keeps shared native peers unchanged", async () => {
    testState.isTauri = false;
    const saved = makeNativeEntry();
    saved.roleMap.h1 = saved.roleMap.body;
    saved.profile.typography.body.lineSpacingRule = "atLeast";
    saved.profile.typography.body.lineSpacingValue = 19.25;
    saved.profile.typography.body.sizePt = 14.5;
    const initial = structuredClone(saved);
    useAppStore.setState({ dotxTemplates: [saved] });
    useAppStore.getState().openTemplateStudio({
      mode: "edit_library", intent: "edit_saved_template", templateId: saved.id,
    });
    render(<TemplateStudioOverlay />);
    const quick = (name: string) => screen.getByTestId("studio-quick-" + name) as HTMLInputElement;
    expect(screen.getByTestId("template-studio-inspector").textContent).toContain("共用 Word 样式「Normal」");
    expect(quick("body-size").value).toBe("14.5");
    expect(quick("body-spacing").value).toBe("19.25");
    expect(quick("body-spacing").getAttribute("aria-label")).toBe("正文最小行距");
    const headingBefore = quick("h1-font").value;
    fireEvent.change(quick("body-font"), { target: { value: "手动指定的正文" } });
    fireEvent.change(quick("body-size"), { target: { value: "15" } });
    fireEvent.change(quick("body-spacing"), { target: { value: "20.75" } });
    expect(quick("h1-font").value).toBe(headingBefore);
    expect((screen.getByLabelText("行距模式") as HTMLSelectElement).value).toBe("atLeast");
    expect((screen.getByLabelText("行距值") as HTMLInputElement).value).toBe("20.75");
    fireEvent.change(quick("h1-font"), { target: { value: "手动指定的一级标题" } });
    fireEvent.click(quick("h1-bold"));
    expect(quick("h1-bold").checked).toBe(!initial.profile.typography.h1.bold);
    expect((screen.getByLabelText("中文字体") as HTMLInputElement).value).toBe("手动指定的正文");
    fireEvent.click(screen.getByTestId("studio-role-reset-body"));
    expect(quick("body-font").value).toBe(initial.profile.typography.body.fontZh);
    expect(quick("body-spacing").value).toBe("19.25");
    expect(quick("body-size").value).toBe("14.5");
    expect(quick("h1-font").value).toBe("手动指定的一级标题");
    expect(quick("h1-bold").checked).toBe(!initial.profile.typography.h1.bold);
    await act(async () => { fireEvent.click(screen.getByLabelText("撤销")); });
    expect(quick("body-size").value).toBe("15");
    expect(quick("body-spacing").value).toBe("20.75");
    expect(quick("body-font").value).toBe("手动指定的正文");
    expect(saved).toEqual(initial);
    expect(tauriMocks.saveStudioTemplate).not.toHaveBeenCalled();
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

  it("supports keyboard tab navigation and keeps manual role edits separate from the source", async () => {
    setViewportWidth(1680);
    useAppStore.getState().openTemplateStudio({
      mode: "create_from_word", intent: "from_exemplar", sourceDocxPath: "C:\\ws\\source.docx",
    });
    const original = structuredClone(useAppStore.getState().effectiveStyle);
    render(<TemplateStudioOverlay />);
    chooseLegacyStudio();
    await screen.findByTestId("studio-range-picker");
    const inspector = screen.getByTestId("template-studio-inspector");
    const tabs = within(inspector).getAllByRole("tab");
    expect(tabs).toHaveLength(3);
    expect(tabs[0].getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(tabs[0], { key: "ArrowRight" });
    expect(document.activeElement).toBe(tabs[1]);
    expect(tabs[1].getAttribute("aria-label")).toBe("填写项");
    expect(within(inspector).getByRole("tabpanel").textContent).toContain("先确定正文范围");
    fireEvent.keyDown(tabs[1], { key: "End" });
    expect(document.activeElement).toBe(tabs[2]);
    expect(inspector.textContent).not.toMatch(/认领|批量匹配|试填/);
    expect(screen.queryByTestId("studio-dirty-badge")).toBeNull();
    const selectHeading = () => fireEvent.click(within(screen.getByTestId("studio-role-row-h1"))
      .getByRole("button", { name: /一级标题/ }));
    selectHeading();
    fireEvent.change(within(inspector).getByLabelText("中文字体"), { target: { value: "手工选择字体" } });
    expect(screen.getByTestId("studio-dirty-badge")).toBeTruthy();
    fireEvent.keyDown(tabs[2], { key: "Home" });
    expect(document.activeElement).toBe(tabs[0]);
    fireEvent.click(tabs[2]);
    expect((within(inspector).getByLabelText("中文字体") as HTMLInputElement).value).toBe("手工选择字体");
    expect(useAppStore.getState().effectiveStyle).toEqual(original);
  });
});
