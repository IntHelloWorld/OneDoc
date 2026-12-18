// @vitest-environment happy-dom
import { createRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const pdfHarness = vi.hoisted(() => ({
  layoutMap: null as import("../../../lib/pdf/layoutMap").LayoutMap | null,
  pageRects: new Map<number, DOMRect>(),
}));

vi.mock("pdfjs-dist/build/pdf.worker.min.mjs?url", () => ({
  default: "/assets/pdf.worker.min.mjs",
}));
vi.mock("pdfjs-dist/web/pdf_viewer.css", () => ({}));
vi.mock("@tauri-apps/api/core", () => ({
  convertFileSrc: (p: string) => p,
}));

vi.mock("pdfjs-dist", () => ({
  GlobalWorkerOptions: { workerSrc: "" },
  getDocument: vi.fn(() => ({
    promise: Promise.resolve({
      numPages: pdfHarness.layoutMap?.totalPages ?? 2,
      loadingTask: { destroy: vi.fn(async () => {}) },
    }),
  })),
}));

vi.mock("pdfjs-dist/web/pdf_viewer.mjs", () => ({
  EventBus: class MockEventBus {
    private handlers = new Map<string, Set<(arg: unknown) => void>>();
    on(evt: string, cb: (arg: unknown) => void, opts?: { once?: boolean }) {
      const set = this.handlers.get(evt) ?? new Set();
      if (opts?.once) {
        const wrapper = (arg: unknown) => {
          set.delete(wrapper);
          cb(arg);
        };
        set.add(wrapper);
      } else {
        set.add(cb);
      }
      this.handlers.set(evt, set);
    }
    off() {}
    dispatch(evt: string, arg?: unknown) {
      for (const cb of this.handlers.get(evt) ?? []) cb(arg);
    }
  },
  FindState: { NOT_FOUND: 1, WRAPPED: 2, FOUND: 0 },
  GenericL10n: class {},
  PDFFindController: class {},
  PDFLinkService: class {
    setViewer() {}
    setDocument() {}
  },
  PDFViewer: class MockPDFViewer {
    viewerEl: HTMLElement;
    eventBus: { dispatch: (evt: string, arg?: unknown) => void };
    currentPageNumber = 1;
    currentScale = 1;
    currentScaleValue = "auto";
    onePageRendered = Promise.resolve();
    constructor(opts: { viewer: HTMLElement; eventBus: { dispatch: (evt: string, arg?: unknown) => void } }) {
      this.viewerEl = opts.viewer;
      this.eventBus = opts.eventBus;
    }
    setDocument(doc: { numPages?: number } | null) {
      this.viewerEl.innerHTML = "";
      if (!doc) return;
      const count = doc.numPages ?? 2;
      for (let p = 1; p <= count; p++) {
        const page = document.createElement("div");
        page.className = "page";
        page.setAttribute("data-page-number", String(p));
        page.getBoundingClientRect = () =>
          pdfHarness.pageRects.get(p) ??
          ({ top: (p - 1) * 420, bottom: p * 420, height: 400, left: 0, right: 600, width: 600, x: 0, y: (p - 1) * 420, toJSON: () => ({}) } as DOMRect);
        this.viewerEl.appendChild(page);
      }
      queueMicrotask(() => {
        this.eventBus.dispatch("pagesinit", {});
        this.eventBus.dispatch("pagesloaded", { pagesCount: count });
      });
    }
  },
}));

vi.mock("../../../lib/pdf/layoutMap", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../lib/pdf/layoutMap")>();
  return {
    ...actual,
    extractLayoutMap: vi.fn(async () => pdfHarness.layoutMap),
  };
});

import type { LayoutMap } from "../../../lib/pdf/layoutMap";
import type { DocxBodyStructureReport } from "../../../types/studioCompare";
import type { PdfJsSurfaceHandle } from "../../pdf/PdfJsSurface";
import { StudioDualComparePane } from "../StudioDualComparePane";
import { StudioSourceZoningOverlay } from "../StudioSourceZoningOverlay";
import type { useStudioDualCompare } from "../useStudioDualCompare";
import { applyBodyRangeDirect, createInitialZoningState } from "../studioZoningModel";
import type { StudioZoningController } from "../useStudioZoning";

function rect(top: number, height: number): DOMRect {
  return {
    top,
    bottom: top + height,
    height,
    left: 0,
    right: 600,
    width: 600,
    x: 0,
    y: top,
    toJSON: () => ({}),
  } as DOMRect;
}

function makeLayoutMap(
  anchors: Array<{ blockId: string; page: number; yRatio: number }>,
  totalPages = 2
): LayoutMap {
  const full = anchors.map((a) => ({ ...a, interpolated: false }));
  return {
    mode: "external",
    totalPages,
    anchors: full,
    byBlockId: new Map(full.map((a) => [a.blockId, a])),
  };
}

function makeZoningFixture(): { report: DocxBodyStructureReport; zoning: StudioZoningController } {
  const report: DocxBodyStructureReport = {
    totalTopLevelChildren: 8,
    existingSlotChildIndices: [],
    groups: [
      {
        groupId: "g0",
        kind: "cover",
        title: "封面",
        previewText: "封面标题",
        range: { startChildIdx: 0, endChildIdxExclusive: 6 },
        childCount: 6,
        anchorBlockId: "odp0",
        containsToc: false,
        hasSectionBreak: false,
        hasPageBreak: false,
        sectionIndex: 1,
      },
      {
        groupId: "g1",
        kind: "heading_section",
        title: "正文",
        previewText: "论文题目论文题目",
        range: { startChildIdx: 6, endChildIdxExclusive: 8 },
        childCount: 2,
        anchorBlockId: "odp6",
        containsToc: false,
        hasSectionBreak: false,
        hasPageBreak: false,
        sectionIndex: 2,
      },
    ],
    cutBoundaries: [
      { cutIdx: 0, allowed: true, anchorBlockId: "odp0" },
      { cutIdx: 1, allowed: true, anchorBlockId: "odp1" },
      { cutIdx: 2, allowed: false, disabledReason: "表格需整体保留", nearestLegalCutIndex: 3 },
      { cutIdx: 3, allowed: false, sectionBreakAtBoundary: true, sectionIndexAfter: 2, sectionChangeSummary: "下一页" },
      { cutIdx: 4, allowed: true },
      { cutIdx: 5, allowed: true },
      { cutIdx: 6, allowed: true, anchorBlockId: "odp5" },
      { cutIdx: 7, allowed: true, anchorBlockId: "odp6" },
      { cutIdx: 8, allowed: true },
    ],
    tocNotices: [],
    fieldsSummary: { totalCount: 0, placeholderKeys: [], docpropertyKeys: [], corePropertyKeys: [], fields: [] },
    containsToc: false,
    warnings: [],
  };
  const selectedRange = { startChildIdx: 6, endChildIdxExclusive: 8 };
  const segments = applyBodyRangeDirect(createInitialZoningState(report), selectedRange).state.segments;
  const ok = { ok: true };
  const zoning: StudioZoningController = {
    report,
    loading: false,
    error: null,
    styleOnly: false,
    segments,
    selectedClipIds: [],
    primarySelectedClipId: null,
    selectedRange,
    excludedRanges: [],
    zoneSelection: { mode: "userTopLevelRange", startChildIdx: 6, endChildIdxExclusive: 8, excludedRanges: [] },
    boundaryNotice: null,
    sectionWarning: null,
    hasStaticTocWarning: false,
    staticTocWarningText: "",
    clearBoundaryNotice: vi.fn(),
    clearSectionWarning: vi.fn(),
    toggleStyleOnly: vi.fn(),
    applyRange: vi.fn(() => ok),
    setStartCut: vi.fn(() => ok),
    setEndCut: vi.fn(() => ok),
    includeTocRange: vi.fn(() => ok),
    preserveStaticToc: vi.fn(() => ok),
    isTocIncluded: vi.fn(() => false),
    selectClip: vi.fn(),
    setClipZoneState: vi.fn(() => ok),
    splitAtCut: vi.fn(() => ok),
    mergeWithNeighbor: vi.fn(() => ok),
    makeBodyFromClip: vi.fn(() => ok),
    restoreClip: vi.fn(() => ok),
    pendingStart: null,
    snapshot: { segments, styleOnly: false },
    restoreSnapshot: vi.fn(),
    resetToUnassigned: vi.fn(),
  };
  return { report, zoning };
}

describe("StudioSourceZoningOverlay & Pane A Pass-Through Targeting", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    pdfHarness.pageRects.clear();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("passes non-button clicks on cut strips, protected cuts, and sectPr dividers through while preserving button controls", () => {
    const { zoning } = makeZoningFixture();
    const layoutMap = makeLayoutMap([
      { blockId: "odp0", page: 1, yRatio: 0.1 },
      { blockId: "odp1", page: 1, yRatio: 0.25 },
      { blockId: "odp5", page: 2, yRatio: 0.05 },
      { blockId: "odp6", page: 2, yRatio: 0.2 },
    ]);
    const onPassThroughClick = vi.fn();

    render(
      <div className="relative h-[600px]">
        <StudioSourceZoningOverlay
          zoning={zoning}
          leftLayoutMap={layoutMap}
          getScrollContainer={() => null}
          onSelectSegment={vi.fn()}
          onPassThroughClick={onPassThroughClick}
        />
      </div>
    );

    const cutStrip1 = screen.getByTestId("studio-a-cut-strip-1");
    expect(cutStrip1.className).toContain("h-2.5");
    expect(cutStrip1.className).toContain("cursor-pointer");
    expect(cutStrip1.className).not.toContain("h-4");

    fireEvent.click(cutStrip1, { clientX: 120, clientY: 160 });
    expect(onPassThroughClick).toHaveBeenCalledWith(120, 160);
    onPassThroughClick.mockClear();
    fireEvent.click(cutStrip1.firstElementChild!, { clientX: 124, clientY: 162 });
    expect(onPassThroughClick).toHaveBeenCalledWith(124, 162);
    expect(zoning.splitAtCut).not.toHaveBeenCalled();
    expect(zoning.setStartCut).not.toHaveBeenCalled();

    onPassThroughClick.mockClear();
    fireEvent.click(screen.getByTestId("studio-a-split-cut-1"), { clientX: 120, clientY: 160 });
    expect(zoning.splitAtCut).toHaveBeenCalledWith(1);
    expect(onPassThroughClick).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("studio-a-start-cut-1"), { clientX: 150, clientY: 160 });
    expect(zoning.setStartCut).toHaveBeenCalledWith(1);
    expect(onPassThroughClick).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("studio-a-protected-cut-2"), { clientX: 110, clientY: 220 });
    expect(onPassThroughClick).toHaveBeenCalledWith(110, 220);

    onPassThroughClick.mockClear();
    fireEvent.click(screen.getByTestId("studio-a-snap-legal-2"), { clientX: 280, clientY: 220 });
    expect(zoning.splitAtCut).toHaveBeenCalledWith(2, { snapToNearestLegal: true });
    expect(onPassThroughClick).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("studio-a-sectpr-divider-3"), { clientX: 140, clientY: 260 });
    expect(onPassThroughClick).toHaveBeenCalledWith(140, 260);
  });

  it("aligns cutPositions to mounted multi-page .page DOM bounding rects rather than padded scrollHeight ratios", () => {
    const { zoning } = makeZoningFixture();
    const layoutMap = makeLayoutMap(
      [
        { blockId: "odp0", page: 1, yRatio: 0.1 },
        { blockId: "odp1", page: 1, yRatio: 0.35 },
        { blockId: "odp6", page: 2, yRatio: 0.1 },
      ],
      2
    );

    const sc = document.createElement("div");
    Object.defineProperty(sc, "clientHeight", { value: 800, configurable: true });
    Object.defineProperty(sc, "scrollHeight", { value: 2600, configurable: true });
    Object.defineProperty(sc, "scrollTop", { value: 900, configurable: true });
    sc.getBoundingClientRect = () => rect(100, 800);

    // Page 1 starts at docY=28 (top padding), height=1000; 22px gap; Page 2 starts at docY=1050, height=1200
    const page1 = document.createElement("div");
    page1.className = "page";
    page1.setAttribute("data-page-number", "1");
    page1.getBoundingClientRect = () => rect(100 + 28 - 900, 1000);

    const page2 = document.createElement("div");
    page2.className = "page";
    page2.setAttribute("data-page-number", "2");
    page2.getBoundingClientRect = () => rect(100 + 1050 - 900, 1200);

    sc.appendChild(page1);
    sc.appendChild(page2);

    const { rerender } = render(
      <StudioSourceZoningOverlay
        zoning={zoning}
        leftLayoutMap={layoutMap}
        getScrollContainer={() => sc}
        onSelectSegment={vi.fn()}
      />
    );

    // odp6 on page 2 at yRatio=0.1 -> docY = 1050 + 0.1 * 1200 = 1170 -> viewportTopPct = ((1170 - 900) / 800) * 100 = 33.75%
    const strip7Top = Number.parseFloat(
      screen.getByTestId("studio-a-cut-strip-7").style.top
    );
    expect(strip7Top).toBeCloseTo(33.75, 4);

    // Interpolated cuts 4..6 and handle boundaries stay strictly monotonic across page gap
    const bandBotTop = Number.parseFloat(
      screen.getByTestId("studio-a-cut-strip-6").style.top
    );
    expect(bandBotTop).toBeLessThanOrEqual(strip7Top);

    // Without mounted DOM pages or viewport metrics, falls back cleanly to ratio * 100
    const fallbackLayout = makeLayoutMap(
      [
        { blockId: "odp0", page: 1, yRatio: 0.1 },
        { blockId: "odp1", page: 1, yRatio: 0.35 },
        { blockId: "odp6", page: 2, yRatio: 0.1 },
      ],
      2
    );
    rerender(
      <StudioSourceZoningOverlay
        zoning={zoning}
        leftLayoutMap={fallbackLayout}
        getScrollContainer={() => null}
        onSelectSegment={vi.fn()}
      />
    );
    expect(
      Number.parseFloat(screen.getByTestId("studio-a-cut-strip-7").style.top)
    ).toBeCloseTo(55, 4);
  });

  it("wires StudioDualComparePane pass-through to real PdfJsSurface.selectTargetAtClientPoint", async () => {
    const { zoning } = makeZoningFixture();
    const layoutMap = makeLayoutMap([
      { blockId: "odp0", page: 1, yRatio: 0.1 },
      { blockId: "odp1", page: 1, yRatio: 0.35 },
      { blockId: "odp5", page: 2, yRatio: 0.08 },
      { blockId: "odp6", page: 2, yRatio: 0.4 },
    ]);
    pdfHarness.layoutMap = layoutMap;
    pdfHarness.pageRects.set(1, rect(100, 400));
    pdfHarness.pageRects.set(2, rect(522, 400));

    // Even if window selection has text from another pane, Pane A ignoreSelection allows targeting.
    vi.spyOn(window, "getSelection").mockReturnValue({
      toString: () => "other pane text",
    } as Selection);

    const leftSurfaceRef = createRef<PdfJsSurfaceHandle>();
    const rightSurfaceRef = createRef<PdfJsSurfaceHandle>();
    const onSelectTargetAnchor = vi.fn();

    const compare = {
      session: {
        sessionId: "sess-pass",
        sourceFilePath: "C:/tmp/thesis.docx",
        sourceRenderPath: "C:/tmp/thesis.docx",
        sourceDocKey: "src:sess-pass",
        draftDocKey: "draft:sess-pass",
        sourceKind: "docx" as const,
        dotxNormalizedInMemory: false,
        convertedFromLegacy: false,
        profile: {} as never,
        roleMap: { body: "Normal", h1: "Heading1", h2: "Heading2", h3: "Heading3", h4: "Heading4" },
        slotMeta: { kind: "userSelectedRange" as const, hasPrefix: true, hasSuffix: false, slotSectionIndex: 2 },
        importedDoc: { id: "doc-1", title: "thesis", blocks: [], styleProfileId: "p1", updatedAt: "" },
        conversionDiagnostics: [],
        anchorMappings: [],
        warnings: [],
      },
      openingSession: false,
      openError: null,
      sourceFilePath: "C:/tmp/thesis.docx",
      leftPdfPath: "C:/tmp/src.pdf",
      rightPdfPath: null,
      leftLoading: false,
      rightUpdating: false,
      leftPages: 2,
      leftCurrentPage: 1,
      rightPages: 0,
      rightCurrentPage: 1,
      scaleMode: "auto" as const,
      fitWidthNonce: 0,
      compactSingleMode: false,
      activeAbSide: "source" as const,
      setActiveAbSide: vi.fn(),
      leftLayoutMap: layoutMap,
      setLeftLayoutMap: vi.fn(),
      setLeftPages: vi.fn(),
      setLeftCurrentPage: vi.fn(),
      setRightLayoutMap: vi.fn(),
      setRightPages: vi.fn(),
      setRightCurrentPage: vi.fn(),
      leftSurfaceRef,
      rightSurfaceRef,
      leftBookmarkIds: ["odp0", "odp1", "odp5", "odp6"],
      activeSegment: null,
      excludedSegmentNotice: null,
      selectSegment: vi.fn(),
      jumpToSourceAnchor: vi.fn(),
      handleJumpToDiagnosticAnchor: vi.fn(),
      handleCloseCompare: vi.fn(),
      engineTierStatus: { tier: "word_truth" as const, isTruthGrade: true, badgeLabel: "Word 真渲染" },
    } as unknown as ReturnType<typeof useStudioDualCompare>;

    render(
      <div className="h-[960px] flex flex-col">
        <StudioDualComparePane
          compare={compare}
          zoning={zoning}
          onSelectTargetAnchor={onSelectTargetAnchor}
        />
      </div>
    );

    await waitFor(() =>
      expect(typeof leftSurfaceRef.current?.selectTargetAtClientPoint).toBe("function")
    );
    await waitFor(() =>
      expect(screen.getByTestId("studio-a-cut-strip-1")).toBeTruthy()
    );

    // Click non-button area of cut strip while clientY falls inside Page 2 at yRatio=0.45 -> resolves odp6
    fireEvent.click(screen.getByTestId("studio-a-cut-strip-1"), {
      clientX: 180,
      clientY: 702,
    });

    expect(onSelectTargetAnchor).toHaveBeenCalledWith(
      "odp6",
      expect.objectContaining({ page: 2 })
    );
  });
});
