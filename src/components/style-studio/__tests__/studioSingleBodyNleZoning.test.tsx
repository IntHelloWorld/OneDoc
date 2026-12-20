// @vitest-environment happy-dom
import { studioChildren, mountStudioPages } from "./helpers/studioChildren";
import { forwardRef, useImperativeHandle, useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";

const testState = vi.hoisted(() => ({
  isTauri: true,
  isTruthGrade: true,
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
        onActiveScrollContainerChange?: (el: HTMLDivElement | null) => void;
      },
      ref: React.ForwardedRef<{
        getScrollContainer: () => HTMLDivElement | null;
        scrollToBlock: () => boolean;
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
      React.useEffect(() => {
        if (containerRef.current) mountStudioPages(containerRef.current);
        props.onActiveScrollContainerChange?.(containerRef.current);
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, []);
      useImperativeHandle(ref, () => ({
        getScrollContainer: () => containerRef.current,
        scrollToBlock: () => true,
        scrollToPage: () => true,
        scrollToPageRatio: () => true,
        getViewportPagePosition: () => ({ page: 1, yRatio: 0.2 }),
        measureAnchors: () => ({ anchors: [], maxScrollY: 0 }),
      }));
      return (
        <div
          ref={containerRef}
          data-testid={`mock-pdf-${resetKey}`}
          data-pdf-path={props.pdfPath ?? ""}
        >
          <div className="page" data-page-number="1" />
          <div className="page" data-page-number="2" />
        </div>
      );
    }),
  };
});

const tauriMocks = vi.hoisted(() => ({
  inspectDocxBodyStructure: vi.fn(),
  openStudioDraftSession: vi.fn(),
  renderStudioDraftPdf: vi.fn(),
  closeStudioDraftSession: vi.fn(async () => true),
  scanWorkspace: vi.fn(async () => []),
  watchWorkspace: vi.fn(async () => 1),
  unwatchWorkspace: vi.fn(async () => true),
  getWatchStatus: vi.fn(async () => ({ watchId: 1, active: true, degraded: false })),
  pickWorkspaceFolder: vi.fn(),
  pickStudioCompareSourceFile: vi.fn(async () => "C:\\ws\\exemplar.docx" as string | null),
  saveRecoveryDraft: vi.fn(async () => true),
  deleteRecoveryDraft: vi.fn(async () => true),
  listRecoveryDrafts: vi.fn(async () => []),
  checkInstalledFonts: vi.fn(async () => []),
  compileOdPreviewBase64: vi.fn(async () => ({ pdfBase64: "", warnings: [] })),
  renderDocxPdf: vi.fn(async () => ({
    ok: true,
    engine: "word",
    pdfPath: "/tmp/source.pdf",
    cached: true,
    durationMs: 5,
    pages: 3,
    isTruthGrade: testState.isTruthGrade,
    warnings: [],
  })),
  subscribeRenderProgress: vi.fn(async () => () => {}),
  getRenderEngines: vi.fn(async () => ({
    available: true,
    engines: [
      {
        kind: "word" as const,
        displayName: "Microsoft Word",
        version: "16.0",
        isTruthGrade: testState.isTruthGrade,
        isDefaultDocxHost: true,
      },
    ],
    truthPreviewSupported: testState.isTruthGrade,
    circuitBroken: false,
  })),
  cancelRenderJob: vi.fn(async () => ({
    docKey: "od:studio-draft",
    cancelledQueued: false,
    cancelledActive: false,
  })),
  inspectFixedZoneFields: vi.fn(async () => ({
    revision: 1,
    readOnly: false,
    fields: [],
    paragraphs: [],
    diagnostics: [],
  })),
  estimateStudioNetBudget: vi.fn(async () => ({
    sourceKind: "docx",
    estimatedArchiveBytes: 42000,
    estimatedEntryCount: 14,
    maxArchiveBytes: 8 * 1024 * 1024,
    maxEntryCount: 64,
    byteRatio: 0.01,
    entryRatio: 0.2,
    status: "ok",
    excludedSourceMediaBytes: 0,
    warnings: [],
  })),
  auditDotxTemplateLeak: vi.fn(async () => ({
    ok: true,
    riskCount: 0,
    findings: [],
    metadataEntries: [],
    summary: "ok",
  })),
  saveStudioTemplate: vi.fn(async () => ({ entry: makeSavedEntry(), createdNew: true })),
  writeOdFile: vi.fn(),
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
    scanWorkspace: tauriMocks.scanWorkspace,
    watchWorkspace: tauriMocks.watchWorkspace,
    unwatchWorkspace: tauriMocks.unwatchWorkspace,
    getWatchStatus: tauriMocks.getWatchStatus,
    pickWorkspaceFolder: tauriMocks.pickWorkspaceFolder,
    pickStudioCompareSourceFile: tauriMocks.pickStudioCompareSourceFile,
    saveRecoveryDraft: tauriMocks.saveRecoveryDraft,
    deleteRecoveryDraft: tauriMocks.deleteRecoveryDraft,
    listRecoveryDrafts: tauriMocks.listRecoveryDrafts,
    checkInstalledFonts: tauriMocks.checkInstalledFonts,
    compileOdPreviewBase64: tauriMocks.compileOdPreviewBase64,
    renderDocxPdf: tauriMocks.renderDocxPdf,
    subscribeRenderProgress: tauriMocks.subscribeRenderProgress,
    getRenderEngines: tauriMocks.getRenderEngines,
    cancelRenderJob: tauriMocks.cancelRenderJob,
    inspectFixedZoneFields: tauriMocks.inspectFixedZoneFields,
    estimateStudioNetBudget: tauriMocks.estimateStudioNetBudget,
    auditDotxTemplateLeak: tauriMocks.auditDotxTemplateLeak,
    saveStudioTemplate: tauriMocks.saveStudioTemplate,
    writeOdFile: tauriMocks.writeOdFile,
  };
});

import { BUILTIN_STYLE_PRESETS, cloneStyleProfile } from "../../../presets/stylePresets";
import { useAppStore } from "../../../store/useAppStore";
import type { DotxTemplateEntry } from "../../../types/style";
import type {
  DocxBodyStructureReport,
  StudioDraftSessionInfo,
} from "../../../types/studioCompare";
import { resetModalStackForTests } from "../../common/ModalDialog";
import { TemplateStudioOverlay } from "../TemplateStudioOverlay";
import { chooseLegacyStudio } from "./helpers/legacyStudio";
import {
  SINGLE_BODY_DISCONTINUITY_MSG,
  STATIC_TOC_WARNING_MSG,
  assignSegmentsZoneState,
  createInitialZoningState,
  deriveZoneSelection,
  resolveDragCutPreview,
  restoreExcludedClip,
  splitSegmentAtCut,
} from "../studioZoningModel";

const INITIAL_STORE_STATE = useAppStore.getState();

function makeSavedEntry(): DotxTemplateEntry {
  const profile = cloneStyleProfile(BUILTIN_STYLE_PRESETS[0]);
  profile.id = "tpl-nle-1";
  profile.name = "测试母版";
  return {
    id: profile.id,
    name: profile.name,
    description: "单正文区切分",
    category: "report",
    shellHash: "hash-nle-1",
    templateRevision: "rev-nle-1",
    sourceKind: "external_dotx",
    profile,
    roleMap: { body: "Normal", h1: "Heading1" },
    fonts: ["仿宋"],
    warnings: [],
    slotMeta: {
      kind: "userSelectedRange",
      prefixFlow: "inlineFlow",
      suffixFlow: "inlineFlow",
      hasPrefix: true,
      hasSuffix: true,
      slotSectionIndex: 1,
    },
    fields: [],
  };
}

function makeNleReport(): DocxBodyStructureReport {
  return {
    totalTopLevelChildren: 7,
    children: studioChildren(["封面页", "目录", "第一章 总则", "表格", "附注", "编制单位", "日期"], { 0: { hasSectionBreak: true }, 1: { containsToc: true, hasSectionBreak: true }, 3: { kind: "table" } }).map(c => ({ ...c, sectionIndex: Math.min(3, c.childIdx + 1) })),
    existingSlotChildIndices: [],
    containsToc: true,
    groups: [
      {
        groupId: "g-cover",
        kind: "cover",
        title: "封面页",
        previewText: "项目验收报告封面",
        range: { startChildIdx: 0, endChildIdxExclusive: 1 },
        childCount: 1,
        anchorBlockId: "odp1",
        containsToc: false,
        hasSectionBreak: true,
        sectionIndex: 1,
        sectionBreakAfter: true,
        hasPageBreak: false,
      },
      {
        groupId: "g-toc",
        kind: "toc",
        title: "目录",
        previewText: "自动目录",
        range: { startChildIdx: 1, endChildIdxExclusive: 2 },
        childCount: 1,
        anchorBlockId: "odp2",
        containsToc: true,
        hasSectionBreak: true,
        sectionIndex: 2,
        sectionBreakAfter: true,
        pageNumberFormat: "upperRoman",
        headerFooterChanged: true,
        sectionChangeSummary: "页码格式 upperRoman 独立页眉页脚",
        hasPageBreak: false,
      },
      {
        groupId: "g-ch1",
        kind: "heading_section",
        title: "第一章 总则",
        previewText: "第一章 总则与范围",
        range: { startChildIdx: 2, endChildIdxExclusive: 5 },
        childCount: 3,
        anchorBlockId: "odp3",
        headingLevel: 1,
        containsToc: false,
        hasSectionBreak: false,
        sectionIndex: 3,
        pageNumberFormat: "decimal",
        pageNumberRestart: 1,
        headerFooterChanged: true,
        sectionChangeSummary: "第 1 页重编页码 独立页眉页脚",
        hasPageBreak: false,
      },
      {
        groupId: "g-ack",
        kind: "content",
        title: "落款与致谢",
        previewText: "编制单位与日期",
        range: { startChildIdx: 5, endChildIdxExclusive: 7 },
        childCount: 2,
        anchorBlockId: "odp6",
        containsToc: false,
        hasSectionBreak: false,
        sectionIndex: 3,
        hasPageBreak: false,
      },
    ],
    cutBoundaries: [
      { cutIdx: 0, allowed: true, anchorBlockId: "odp1" },
      {
        cutIdx: 1,
        allowed: true,
        anchorBlockId: "odp2",
        sectionBreakAtBoundary: true,
        sectionIndexAfter: 2,
        pageNumberFormat: "upperRoman",
        headerFooterChanged: true,
        sectionChangeSummary: "页码格式 upperRoman 独立页眉页脚",
      },
      {
        cutIdx: 2,
        allowed: true,
        anchorBlockId: "odp3",
        sectionBreakAtBoundary: true,
        sectionIndexAfter: 3,
        pageNumberFormat: "decimal",
        pageNumberRestart: 1,
        headerFooterChanged: true,
        sectionChangeSummary: "第 1 页重编页码 独立页眉页脚",
      },
      { cutIdx: 3, allowed: true, anchorBlockId: "odp4" },
      {
        cutIdx: 4,
        allowed: false,
        anchorBlockId: "odp5",
        disabledReason: "表格需整体保留，不可在表内拆分",
        nearestLegalCutIndex: 3,
      },
      { cutIdx: 5, allowed: true, anchorBlockId: "odp6" },
      { cutIdx: 6, allowed: true, anchorBlockId: "odp7" },
      { cutIdx: 7, allowed: true },
    ],
    tocNotices: [
      {
        code: "StaleToc",
        message: "检测到 Word 目录，建议转为 <od-toc/> 动态目录",
        range: { startChildIdx: 1, endChildIdxExclusive: 2 },
        anchorBlockId: "odp2",
        defaultAction: "convert_dynamic",
        staticWarning: STATIC_TOC_WARNING_MSG,
      },
    ],
    fieldsSummary: {
      totalCount: 0,
      placeholderKeys: [],
      docpropertyKeys: [],
      corePropertyKeys: [],
      fields: [],
    },
    warnings: [],
  };
}

function makeSessionInfo(): StudioDraftSessionInfo {
  const profile = cloneStyleProfile(BUILTIN_STYLE_PRESETS[0]);
  return {
    fieldRevision: 0, sessionId: "nle-sess-1",
    sourceFilePath: "C:\\ws\\exemplar.docx",
    sourceRenderPath: "C:\\ws\\exemplar.docx",
    sourceDocKey: "src:nle-1",
    draftDocKey: "od:nle-draft-1",
    sourceKind: "docx",
    dotxNormalizedInMemory: false,
    convertedFromLegacy: false,
    profile,
    roleMap: { body: "Normal", h1: "Heading1" },
    slotMeta: {
      kind: "userSelectedRange",
      prefixFlow: "inlineFlow",
      suffixFlow: "inlineFlow",
      hasPrefix: true,
      hasSuffix: false,
      slotSectionIndex: 1,
    },
    importedDoc: {
      id: "nle-doc",
      title: "测试范文",
      styleProfileId: profile.id,
      updatedAt: "2026-01-01T00:00:00Z",
      blocks: [
        { type: "title", id: "t1", text: "封面页" },
        { type: "heading", id: "h1", level: 1, text: "第一章 总则" },
        { type: "paragraph", id: "p1", runs: [{ text: "正文内容" }] },
      ],
    },
    conversionDiagnostics: [],
    anchorMappings: [
      {
        sourceAnchorId: "odp2",
        draftBlockId: "odp2",
        blockType: "toc",
        label: "目录",
        sourceTopLevelIndex: 1,
        isPrefixFixed: false,
      },
      {
        sourceAnchorId: "odp3",
        draftBlockId: "odp3",
        blockType: "heading",
        label: "第一章 总则",
        sourceTopLevelIndex: 2,
        isPrefixFixed: false,
      },
    ],
    warnings: [],
  };
}

function seedLayoutMap() {
  const anchors = [
    { blockId: "odp1", page: 1, yRatio: 0.05, interpolated: false },
    { blockId: "odp2", page: 1, yRatio: 0.25, interpolated: false },
    { blockId: "odp3", page: 1, yRatio: 0.45, interpolated: false },
    { blockId: "odp4", page: 1, yRatio: 0.65, interpolated: false },
    { blockId: "odp5", page: 1, yRatio: 0.78, interpolated: false },
    { blockId: "odp6", page: 2, yRatio: 0.15, interpolated: false },
    { blockId: "odp7", page: 2, yRatio: 0.55, interpolated: false },
  ];
  testState.layoutMapByKey.set("src:nle-1", {
    mode: "external",
    totalPages: 2,
    anchors,
    byBlockId: new Map(anchors.map((a) => [a.blockId, a])),
  });
}

describe("Manual single-body zoning, sections, TOC and style-only drafts", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetModalStackForTests();
    testState.isTauri = true;
    testState.isTruthGrade = true;
    testState.layoutMapByKey.clear();
    seedLayoutMap();
    window.innerWidth = 1680;
    useAppStore.setState({ ...INITIAL_STORE_STATE });
    tauriMocks.inspectDocxBodyStructure.mockResolvedValue(makeNleReport());
    tauriMocks.openStudioDraftSession.mockResolvedValue(makeSessionInfo());
    tauriMocks.renderStudioDraftPdf.mockResolvedValue({
      fieldRevision: 0, sessionId: "nle-sess-1",
      revision: 1,
      docKey: "od:nle-draft-1",
      ok: true,
      pdfPath: "/tmp/draft-v1.pdf",
      cached: false,
      durationMs: 12,
      pages: 2,
      engine: "word",
      isTruthGrade: true,
      degradedToApprox: false,
      warnings: [],
    });
  });

  afterEach(() => {
    cleanup();
    resetModalStackForTests();
  });

  it("enforces selection-vs-mutation separation, inspector/dropdown/keyboard/multi-select tri-state, excludedRanges without StyleOnly, and single-body continuity", async () => {
    useAppStore.getState().openTemplateStudio({
      mode: "create_from_word",
      sourceDocxPath: "C:\\ws\\exemplar.docx",
    });
    const { container } = render(<TemplateStudioOverlay />);
    chooseLegacyStudio();

    await screen.findByTestId("studio-track-clip-g-cover");
    expect(screen.queryByTestId("studio-cutter-mode-toggle")).toBeNull();
    expect(container.textContent).toContain("尚未划分正文范围");
    expect(screen.queryByTestId("studio-segment-focus-card")).toBeNull();

    const coverClip = screen.getByTestId("studio-track-clip-g-cover");
    const ackClip = screen.getByTestId("studio-track-clip-g-ack");
    expect(coverClip.getAttribute("data-zone-state")).toBe("fixed");
    expect(ackClip.getAttribute("data-zone-state")).toBe("fixed");

    // 1. Clicking a clip ONLY selects/focuses — NEVER mutates tri-state
    fireEvent.click(within(ackClip).getByRole("button", { name: /落款与致谢/ }));
    expect(ackClip.getAttribute("data-selected")).toBe("true");
    expect(ackClip.getAttribute("data-zone-state")).toBe("fixed");

    // 2. Inspector segmented buttons set g-ack to 剔除 -> excludes ONLY g-ack without toggling StyleOnly
    const segControl = screen.getByTestId("studio-segment-zone-control");
    fireEvent.click(within(segControl).getByRole("button", { name: "剔除" }));
    expect(ackClip.getAttribute("data-zone-state")).toBe("excluded");
    expect(screen.getByTestId("studio-style-only-toggle").getAttribute("aria-pressed")).toBe("false");

    // Author both endpoints explicitly; the prior exclusion survives assignment.
    fireEvent.change(screen.getByLabelText("正文插槽起点边界"), { target: { value: "2" } });
    fireEvent.change(screen.getByLabelText("正文插槽终点边界"), { target: { value: "5" } });
    expect(ackClip.getAttribute("data-zone-state")).toBe("excluded");

    // 3. Single continuous body guard blocks making cover=body when toc/ch1 gap sits between, or Ctrl non-adjacent batch
    fireEvent.click(within(coverClip).getByRole("button", { name: /封面页/ }));
    fireEvent.click(within(segControl).getByRole("button", { name: "正文" }));
    expect(screen.getByTestId("studio-boundary-notice").textContent).toContain(
      SINGLE_BODY_DISCONTINUITY_MSG
    );
    expect(coverClip.getAttribute("data-zone-state")).toBe("fixed");

    // 4. Shift contiguous multi-select selects intermediate clips; Ctrl non-adjacent batch 正文 across excluded g-toc -> blocked
    fireEvent.click(within(coverClip).getByRole("button", { name: /封面页/ }));
    const ch1Clip = screen.getByTestId("studio-track-clip-g-ch1");
    fireEvent.click(within(ch1Clip).getByTitle(/点击定位片段/), {
      shiftKey: true,
    });
    expect(screen.getByTestId("studio-multi-select-bar").textContent).toContain(
      "已选 3 个片段"
    );

    fireEvent.click(within(coverClip).getByRole("button", { name: /封面页/ }));
    fireEvent.click(within(ch1Clip).getByTitle(/点击定位片段/), {
      ctrlKey: true,
    });
    expect(screen.getByTestId("studio-multi-select-bar").textContent).toContain(
      "已选 2 个片段"
    );
    fireEvent.click(screen.getByTestId("studio-batch-zone-body"));
    expect(screen.getByTestId("studio-boundary-notice").textContent).toContain(
      SINGLE_BODY_DISCONTINUITY_MSG
    );

    // 5. Clip badge dropdown & keyboard shortcuts 1 / 2 / 3 (ignored when typing in input)
    fireEvent.click(within(ackClip).getByRole("button", { name: /落款与致谢/ }));
    fireEvent.keyDown(window, { key: "1" });
    expect(ackClip.getAttribute("data-zone-state")).toBe("fixed");

    fireEvent.click(screen.getByLabelText("搜索文档结构"));
    const searchInput = screen.getByTestId("studio-rail-search-input");
    fireEvent.keyDown(searchInput, { key: "3" });
    expect(ackClip.getAttribute("data-zone-state")).toBe("fixed");

    fireEvent.change(screen.getByTestId("studio-clip-zone-select-g-ack"), {
      target: { value: "excluded" },
    });
    expect(ackClip.getAttribute("data-zone-state")).toBe("excluded");
  });

  it("supports tree split, right-click merge, drag preview, manual recompile, and lossless restore across rail/Pane A/Pane B", async () => {
    let resolveDelayedRender!: (v: unknown) => void;
    tauriMocks.renderStudioDraftPdf
      .mockImplementationOnce(async req => ({
        fieldRevision: req.expectedFieldRevision, sessionId: req.sessionId,
        revision: req.revision,
        docKey: "od:nle-draft-1",
        ok: true,
        pdfPath: "/tmp/draft-v1.pdf",
        cached: false,
        durationMs: 10,
        pages: 2,
        engine: "word",
        isTruthGrade: true,
        degradedToApprox: false,
        warnings: [],
      }))
      .mockImplementation(
        () =>
          new Promise((resolve) => {
            resolveDelayedRender = resolve;
          })
      );

    useAppStore.getState().openTemplateStudio({
      mode: "create_from_word",
      sourceDocxPath: "C:\\ws\\exemplar.docx",
    });
    render(<TemplateStudioOverlay />);
    chooseLegacyStudio();

    await waitFor(() =>
      expect(screen.getByTestId("studio-source-zoning-overlay")).toBeTruthy()
    );
    expect(screen.getByTestId("studio-a-sectpr-divider-2").textContent).toContain(
      "第 1 页重编页码"
    );

    expect(screen.queryByTestId("studio-a-drag-handle-start")).toBeNull();
    expect(tauriMocks.renderStudioDraftPdf).not.toHaveBeenCalled();
    fireEvent.click(within(screen.getByTestId("studio-track-clip-g-toc")).getByTitle(/点击定位片段/));
    fireEvent.change(screen.getByTestId("studio-clip-zone-select-g-toc"), { target: { value: "excluded" } });
    fireEvent.change(screen.getByLabelText("正文插槽起点边界"), { target: { value: "2" } });
    fireEvent.change(screen.getByLabelText("正文插槽终点边界"), { target: { value: "5" } });
    fireEvent.click(screen.getByTestId("studio-refresh-preview"));
    await screen.findByTestId("mock-pdf-od:nle-draft-1");

    fireEvent.contextMenu(screen.getByTestId("studio-track-clip-g-ch1"));
    fireEvent.click(screen.getByTestId("studio-menu-split"));
    await waitFor(() =>
      expect(screen.getByTestId("studio-track-clip-g-ch1__split_3")).toBeTruthy()
    );

    // Right-click menu merge prev merges g-ch1__split_3 back into g-ch1
    const splitClip = screen.getByTestId("studio-track-clip-g-ch1__split_3");
    fireEvent.contextMenu(splitClip, { clientX: 120, clientY: 180 });
    expect(screen.getByTestId("studio-clip-context-menu")).toBeTruthy();
    fireEvent.click(screen.getByTestId("studio-menu-merge-prev"));
    await waitFor(() =>
      expect(screen.queryByTestId("studio-track-clip-g-ch1__split_3")).toBeNull()
    );

    const renderCountBeforeDrag = tauriMocks.renderStudioDraftPdf.mock.calls.length;
    const startHandle = screen.getByTestId("studio-a-drag-handle-start");
    const ptr = { pointerId: 1, clientX: 40, button: 0 };
    fireEvent.pointerDown(startHandle, { ...ptr, clientY: 90 });
    fireEvent.pointerMove(startHandle, { ...ptr, clientY: 50 });
    expect(screen.getByTestId("studio-a-drag-preview-tooltip").textContent).toContain("剔除");
    fireEvent.pointerMove(startHandle, { ...ptr, clientY: 156 });
    expect(screen.getByTestId("studio-a-drag-preview-line")).toBeTruthy();
    expect(screen.getByTestId("studio-a-drag-preview-tooltip").textContent).toContain("表格需整体保留");
    expect(tauriMocks.renderStudioDraftPdf.mock.calls.length).toBe(renderCountBeforeDrag);
    fireEvent.pointerUp(startHandle, { ...ptr, clientY: 156 });
    expect(startHandle.getAttribute("aria-valuenow")).toBe("2");
    fireEvent.pointerDown(startHandle, { ...ptr, clientY: 90 });
    fireEvent.pointerMove(startHandle, { ...ptr, clientY: 130 });
    fireEvent.pointerUp(startHandle, { ...ptr, clientY: 130 });
    expect(startHandle.getAttribute("aria-valuenow")).toBe("3");
    expect(screen.queryByTestId("studio-a-drag-preview-line")).toBeNull();
    // A drag commits once. Rendering waits for an explicit refresh.
    expect(tauriMocks.renderStudioDraftPdf).toHaveBeenCalledTimes(renderCountBeforeDrag);
    fireEvent.click(screen.getByTestId("studio-refresh-preview"));
    expect(screen.getByTestId("studio-b-updating-indicator").textContent).toContain(
      "正在更新"
    );
    expect(
      screen.getByTestId("mock-pdf-od:nle-draft-1").getAttribute("data-pdf-path")
    ).toBe("/tmp/draft-v1.pdf");

    // Flush delayed render promise cleanly if scheduled
    await act(async () => {
      await new Promise((r) => setTimeout(r, 260));
      resolveDelayedRender?.({
        fieldRevision: 0, sessionId: "nle-sess-1",
        revision: tauriMocks.renderStudioDraftPdf.mock.calls.at(-1)?.[0].revision,
        docKey: "od:nle-draft-1",
        ok: true,
        pdfPath: "/tmp/draft-v2.pdf",
        cached: false,
        durationMs: 12,
        pages: 2,
        engine: "word",
        isTruthGrade: true,
        degradedToApprox: false,
        warnings: [],
      });
    });

    expect(screen.getByTestId("mock-pdf-od:nle-draft-1").getAttribute("data-pdf-path")).toBe("/tmp/draft-v2.pdf");
    // Lossless restore from Pane A hatched excluded TOC and Pane B notice bar
    const paneARestore = screen.getByTestId("studio-a-restore-g-toc");
    fireEvent.click(paneARestore);
    expect(
      screen.getByTestId("studio-track-clip-g-toc").getAttribute("data-zone-state")
    ).toBe("fixed");
    expect(screen.getByTestId("studio-static-toc-warning").textContent).toContain(
      STATIC_TOC_WARNING_MSG
    );

    // Exclude TOC again -> click in rail -> Pane B notice bar has 恢复片段 without altering notice text
    fireEvent.click(within(screen.getByTestId("studio-track-clip-g-toc")).getByTitle(/点击定位片段/));
    fireEvent.change(screen.getByTestId("studio-clip-zone-select-g-toc"), {
      target: { value: "excluded" },
    });
    const tocClip = screen.getByTestId("studio-track-clip-g-toc");
    fireEvent.click(within(tocClip).getByRole("button", { name: /^目录$/ }));
    expect(screen.getByTestId("studio-b-excluded-segment-notice").textContent).toBe(
      "「目录（原第 1 页）」已剔除，不会进入模板"
    );
    fireEvent.click(screen.getByTestId("studio-b-restore-segment-btn"));
    expect(
      screen.getByTestId("studio-track-clip-g-toc").getAttribute("data-zone-state")
    ).toBe("fixed");
  });

  it("hides Pane A cut overlay cleanly when truth engine/coordinates unavailable and supports StyleOnly from Empty pane, TopBar & Inspector", async () => {
    testState.isTruthGrade = false;
    testState.layoutMapByKey.clear();

    useAppStore.getState().openTemplateStudio({
      mode: "create_from_word",
      intent: "from_exemplar",
    });
    render(<TemplateStudioOverlay />);
    chooseLegacyStudio();

    // 1. Empty Exemplar pane checkbox for StyleOnly before importing
    const importChk = screen.getByTestId("studio-import-style-only-checkbox");
    fireEvent.click(importChk);
    fireEvent.click(screen.getByTestId("studio-empty-exemplar-pick-btn"));

    await screen.findByTestId("studio-track-clip-g-cover");
    expect((screen.getByTestId("studio-topbar-style-only-btn") as HTMLSelectElement).value).toBe("style");
    expect(screen.queryByTestId("studio-source-zoning-overlay")).toBeNull();
    expect(screen.getByTestId("studio-a-zoning-fallback-hint")).toBeTruthy();

    // Toggle StyleOnly OFF via TopBar and back ON via Inspector one-click CTA
    fireEvent.change(screen.getByTestId("studio-topbar-style-only-btn"), { target: { value: "full" } });
    fireEvent.click(within(screen.getByTestId("studio-track-clip-g-cover")).getByTitle(/点击定位片段/));
    expect(screen.getByTestId("studio-style-only-toggle").getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(screen.getByTestId("studio-inspector-style-only-btn"));
    expect((screen.getByTestId("studio-topbar-style-only-btn") as HTMLSelectElement).value).toBe("style");

    // Closing compare source resets pendingStyleOnlyImport back to unchecked
    fireEvent.click(screen.getByRole("button", { name: "退出参考范文对照" }));
    await waitFor(() =>
      expect(screen.getByTestId("studio-import-style-only-checkbox")).toBeTruthy()
    );
    expect(
      (screen.getByTestId("studio-import-style-only-checkbox") as HTMLInputElement).checked
    ).toBe(false);
  });

  it("blocks interior body exclusion in sync with Rust, clamps drag bounds, and rejects a protected section break without snapping", async () => {
    // 1. Pure model: interior body segment exclusion MUST reject cleanly without corrupting excludedRanges
    const baseReport = makeNleReport();
    baseReport.cutBoundaries[4] = { cutIdx: 4, allowed: true, anchorBlockId: "odp5" };
    let z = createInitialZoningState(baseReport);
    expect(deriveZoneSelection(z)).toBeUndefined();
    z = assignSegmentsZoneState(z, ["g-toc"], "excluded").state;
    expect(deriveZoneSelection(z)).toBeUndefined();
    z = assignSegmentsZoneState(z, ["g-ch1"], "body").state;
    z = splitSegmentAtCut(z, 3).state;
    z = splitSegmentAtCut(z, 4).state; // body is now [2,3), [3,4), [4,5)
    const midExclude = assignSegmentsZoneState(z, ["g-ch1__split_3"], "excluded");
    expect(midExclude.ok).toBe(false);
    expect(midExclude.reason).toBe(SINGLE_BODY_DISCONTINUITY_MSG);
    expect(deriveZoneSelection(midExclude.state)).toEqual({
      mode: "userTopLevelRange",
      startChildIdx: 2,
      endChildIdxExclusive: 5,
      excludedRanges: [{ startChildIdx: 1, endChildIdxExclusive: 2 }],
    });
    // Edge exclusion & restore still work cleanly
    const edgeId = z.segments.find((seg) => seg.range.startChildIdx === 4)!.id;
    const edgeExclude = assignSegmentsZoneState(z, [edgeId], "excluded");
    expect(edgeExclude.ok).toBe(true);
    expect(deriveZoneSelection(edgeExclude.state)).toMatchObject({ endChildIdxExclusive: 4 });
    expect(restoreExcludedClip(edgeExclude.state, [edgeId]).ok).toBe(true);
    expect(resolveDragCutPreview(baseReport, 7, 2, { minCut: 0, maxCut: 4 }).effectiveCutIdx).toBe(4);
    expect(resolveDragCutPreview(baseReport, 0, 5, { minCut: 3, maxCut: 7 }).effectiveCutIdx).toBe(3);

    // 2. UI: protected <w:sectPr> boundary shows lock/snap & drag-to-edge clamps cleanly without invalid-range notice
    const secReport = makeNleReport();
    secReport.cutBoundaries[1] = {
      cutIdx: 1,
      allowed: false,
      anchorBlockId: "odp2",
      sectionBreakAtBoundary: true,
      sectionIndexAfter: 2,
      disabledReason: "跨复杂域不可拆",
      nearestLegalCutIndex: 0,
    };
    tauriMocks.inspectDocxBodyStructure.mockResolvedValueOnce(secReport);
    useAppStore.getState().openTemplateStudio({
      mode: "create_from_word",
      sourceDocxPath: "C:\\ws\\exemplar.docx",
    });
    render(<TemplateStudioOverlay />);
    chooseLegacyStudio();
    await waitFor(() =>
      expect(screen.getByTestId("studio-source-zoning-overlay")).toBeTruthy()
    );
    fireEvent.change(screen.getByLabelText("正文插槽起点边界"), { target: { value: "2" } });
    fireEvent.change(screen.getByLabelText("正文插槽终点边界"), { target: { value: "5" } });
    expect(screen.getByTestId("studio-a-sectpr-divider-1").textContent).toContain("跨复杂域不可拆");
    expect(screen.queryByTestId("studio-a-snap-legal-1")).toBeNull();
    const start = screen.getByTestId("studio-a-drag-handle-start");
    const end = screen.getByTestId("studio-a-drag-handle-end");
    const ptr = { pointerId: 3, clientX: 40, button: 0 };
    fireEvent.pointerDown(start, { ...ptr, clientY: 90 });
    fireEvent.pointerMove(start, { ...ptr, clientY: 50 });
    expect(screen.getByTestId("studio-a-drag-preview-tooltip").textContent).toContain("跨复杂域不可拆");
    fireEvent.pointerUp(start, { ...ptr, clientY: 50 });
    expect(start.getAttribute("aria-valuenow")).toBe("2");
    fireEvent.pointerDown(end, { ...ptr, clientY: 230 });
    fireEvent.pointerMove(end, { ...ptr, clientY: 156 });
    expect(screen.getByTestId("studio-a-drag-preview-tooltip").textContent).toContain("表格需整体保留");
    fireEvent.pointerUp(end, { ...ptr, clientY: 156 });
    expect(end.getAttribute("aria-valuenow")).toBe("5");
  });
});
