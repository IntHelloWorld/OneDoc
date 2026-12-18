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
import { buildSourceTargets, resolveSourceHit } from "../studioSourceGeometry";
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
    children: Array.from({ length: 8 }, (_, childIdx) => ({
      childIdx, kind: childIdx === 7 ? "table" : "paragraph", previewText: "重复内容____",
      ...(childIdx === 4 ? {} : { anchorBlockId: `odp${childIdx > 4 ? childIdx - 1 : childIdx}` }),
      sectionIndex: childIdx < 5 ? 1 : 2, containsToc: false, hasSectionBreak: childIdx === 4,
      ...(childIdx === 1 ? { fieldKeys: ["name"] } : {}),
    })),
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
        anchorBlockId: "odp5",
        containsToc: false,
        hasSectionBreak: false,
        hasPageBreak: false,
        sectionIndex: 2,
      },
    ],
    cutBoundaries: [
      { cutIdx: 0, allowed: true, anchorBlockId: "odp0" },
      { cutIdx: 1, allowed: true, anchorBlockId: "odp1" },
      { cutIdx: 2, allowed: false, disabledReason: "表格需整体保留", nearestLegalCutIndex: 1 },
      { cutIdx: 3, allowed: false, sectionBreakAtBoundary: true, sectionIndexAfter: 2, sectionChangeSummary: "下一页" },
      { cutIdx: 4, allowed: true },
      { cutIdx: 5, allowed: true, sectionBreakAtBoundary: true, sectionIndexAfter: 2 },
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
    pendingEnd: null,
    selectedChildIdx: null,
    selectChild: vi.fn(),
    setStartChild: vi.fn(() => ok),
    setEndChild: vi.fn(() => ok),
    setChildZoneState: vi.fn(() => ok),
    clearRange: vi.fn(() => ok),
    snapshot: { segments, styleOnly: false },
    restoreSnapshot: vi.fn(),
    resetToUnassigned: vi.fn(),
  };
  return { report, zoning };
}

function mountOverlay() {
  const { zoning, report } = makeZoningFixture();
  const map = makeLayoutMap([
    { blockId: "odp0", page: 1, yRatio: 0.1 },
    { blockId: "odp1", page: 1, yRatio: 0.25 },
    { blockId: "odp2", page: 1, yRatio: 0.42 },
    { blockId: "odp3", page: 1, yRatio: 0.62 },
    { blockId: "odp4", page: 1, yRatio: 0.86 },
    { blockId: "odp5", page: 2, yRatio: 0.3 },
    { blockId: "odp6", page: 2, yRatio: 0.6 },
  ]);
  const scroller = document.createElement("div");
  scroller.getBoundingClientRect = () => rect(100, 860);
  const mountPage = (page: number, top: number, height: number) => {
    const el = document.createElement("div");
    el.className = "page";
    el.dataset.pageNumber = String(page);
    el.getBoundingClientRect = () => rect(top, height);
    scroller.appendChild(el);
    return el;
  };
  mountPage(1, 102, 400);
  const second = mountPage(2, 520, 400);
  const targets = buildSourceTargets(report, map);
  const getScrollContainer = () => scroller;
  const view = render(<StudioSourceZoningOverlay zoning={zoning} targets={targets} getScrollContainer={getScrollContainer} />);
  const redraw = () => view.rerender(
    <StudioSourceZoningOverlay zoning={zoning} targets={buildSourceTargets(report, map)} getScrollContainer={getScrollContainer} />
  );
  return { scroller, second, mountPage, map, zoning, redraw };
}

const pointer = (clientY: number) => ({ button: 0, pointerId: 1, clientY, clientX: 60 });
const start = () => screen.getByTestId("studio-a-drag-handle-start");
const end = () => screen.getByTestId("studio-a-drag-handle-end");
const tooltip = () => screen.getByTestId("studio-a-drag-preview-tooltip");

describe("StudioSourceZoningOverlay & Pane A targeting", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    pdfHarness.pageRects.clear();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("rejects duplicate identities and same-position rows even when excerpts and group bookmarks match", () => {
    const { report } = makeZoningFixture();
    const map = makeLayoutMap([
      { blockId: "odp0", page: 1, yRatio: 0.1 },
      { blockId: "odp1", page: 1, yRatio: 0.2 },
      { blockId: "odp2", page: 1, yRatio: 0.2 },
      { blockId: "odp5", page: 2, yRatio: 0.3 },
      { blockId: "odp6", page: 2, yRatio: 0.6 },
    ]);
    report.children[4].anchorBlockId = "odp0";
    const targets = buildSourceTargets(report, map);
    expect(Array.from(targets.cuts.keys())).toEqual([6, 7, 8]);
    expect(resolveSourceHit(targets, "odp0", 1, 0.12)).toBeUndefined();
    expect(resolveSourceHit(targets, "odp1", 1, 0.22)).toBeUndefined();
    expect(resolveSourceHit(targets, "odp5", 1, 0.31)).toBeUndefined();
    expect(resolveSourceHit(targets, "odp5", 2, 0.29)).toBeUndefined();
    expect(resolveSourceHit(targets, "odp5", 2, 0.32)).toBe(report.children[6]);
  });

  it("keeps tint, hatching, field markers and protected cuts transparent to clicks", () => {
    const { zoning, redraw } = mountOverlay();
    zoning.segments[0].zoneState = "excluded";
    zoning.selectedChildIdx = 7;
    redraw();
    const layer = screen.getByTestId("studio-source-zoning-overlay");
    expect(layer.classList.contains("pointer-events-none")).toBe(true);
    expect(layer.querySelector(".pointer-events-auto:not(button)")).toBeNull();
    expect(screen.getByTestId("studio-a-protected-cut-2").textContent).toContain("表格需整体保留");
    expect(screen.getByTestId("studio-a-sectpr-divider-5").textContent).toContain("分节符");
    expect(screen.getByTestId("studio-a-fields-1").textContent).toContain("name");
    expect(screen.getByTestId("studio-a-focus-7")).toBeTruthy();
    expect(layer.querySelector('[style*="repeating-linear-gradient"]')).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "设为起点" }));
    expect(zoning.setStartChild).toHaveBeenCalledWith(7);
    fireEvent.click(screen.getByRole("button", { name: "设为终点" }));
    expect(zoning.setEndChild).toHaveBeenCalledWith(7);
    fireEvent.click(screen.getByTestId(`studio-a-restore-${zoning.segments[0].id}`));
    expect(zoning.restoreClip).toHaveBeenCalledWith([zoning.segments[0].id]);
  });

  it("follows scroll, independent page zoom and virtual remount without guessing missing coordinates", async () => {
    const { scroller, second, mountPage, map, redraw } = mountOverlay();
    const body = () => screen.getByTestId("studio-a-body-page-2");
    expect(body().style.top).toBe("540px");
    second.getBoundingClientRect = () => rect(260, 700);
    fireEvent.scroll(scroller);
    await waitFor(() => expect(body().style.top).toBe("370px"));
    second.remove();
    await waitFor(() => expect(screen.queryByTestId("studio-a-body-page-2")).toBeNull());
    mountPage(2, 180, 600);
    await waitFor(() => expect(body().style.top).toBe("260px"));
    map.anchors[5].interpolated = true;
    redraw();
    expect(screen.queryByTestId("studio-a-drag-handle-start")).toBeNull();
    map.anchors[5].interpolated = false;
    map.anchors[5].yRatio = 0.6;
    redraw();
    expect(screen.queryByTestId("studio-a-drag-handle-start")).toBeNull();
    expect(screen.queryByTestId("studio-a-drag-handle-end")).toBeNull();
  });

  it("captures a pointer and previews a cross-page range, committing only once on release", () => {
    const { zoning } = mountOverlay();
    const target = start();
    target.setPointerCapture = vi.fn();
    target.hasPointerCapture = () => true;
    target.releasePointerCapture = vi.fn();
    fireEvent.pointerDown(target, pointer(640));
    expect(target.setPointerCapture).toHaveBeenCalledWith(1);
    fireEvent.pointerMove(target, pointer(446));
    expect(tooltip().textContent).toContain("正文第 6–8 块");
    expect(tooltip().textContent).toContain("跨分节符");
    expect(screen.getByTestId("studio-a-body-page-1").style.height).toBe("56px");
    expect(zoning.setStartCut).not.toHaveBeenCalled();
    fireEvent.pointerUp(target, pointer(446));
    fireEvent.pointerUp(target, pointer(446));
    expect(target.releasePointerCapture).toHaveBeenCalledWith(1);
    expect(zoning.setStartCut).toHaveBeenCalledTimes(1);
    expect(zoning.setStartCut).toHaveBeenCalledWith(5);
    fireEvent.pointerDown(end(), pointer(920));
    fireEvent.pointerMove(end(), pointer(760));
    expect(tooltip().textContent).toContain("正文第 7–7 块");
    fireEvent.pointerUp(end(), pointer(760));
    expect(zoning.setEndCut).toHaveBeenCalledWith(7);
  });

  it("never commits a protected cut, an empty page gap, a cancellation or a lost pointer", () => {
    const { zoning } = mountOverlay();
    fireEvent.pointerDown(start(), pointer(640));
    fireEvent.pointerMove(start(), pointer(270));
    expect(tooltip().textContent).toContain("表格需整体保留");
    fireEvent.pointerUp(start(), pointer(270));
    fireEvent.pointerDown(start(), pointer(640));
    fireEvent.pointerMove(start(), pointer(510));
    expect(tooltip().textContent).toContain("文档结构");
    fireEvent.pointerUp(start(), pointer(510));
    for (const cancel of [
      () => fireEvent.keyDown(start(), { key: "Escape" }),
      () => fireEvent.pointerCancel(start(), pointer(446)),
      () => fireEvent.lostPointerCapture(start(), pointer(446)),
    ]) {
      fireEvent.pointerDown(start(), pointer(640));
      fireEvent.pointerMove(start(), pointer(446));
      cancel();
      expect(screen.queryByTestId("studio-a-drag-preview-tooltip")).toBeNull();
      fireEvent.pointerUp(start(), pointer(446));
    }
    expect(zoning.setStartCut).not.toHaveBeenCalled();
  });

  it("does not redirect a drop on an interpolated line to a nearby valid bookmark", () => {
    const { zoning, map, redraw } = mountOverlay();
    const estimate = { blockId: "odp999", page: 1, yRatio: 0.84, interpolated: true };
    map.anchors.push(estimate);
    map.byBlockId = new Map(map.anchors.map(anchor => [anchor.blockId, anchor]));
    redraw();
    fireEvent.pointerDown(start(), pointer(640));
    fireEvent.pointerMove(start(), pointer(438));
    expect(tooltip().textContent).toContain("文档结构");
    fireEvent.pointerUp(start(), pointer(438));
    expect(zoning.setStartCut).not.toHaveBeenCalled();
  });

  it("supports keyboard preview, escape and release without committing on auto-repeat", () => {
    const { zoning } = mountOverlay();
    fireEvent.keyDown(start(), { key: "ArrowUp" });
    expect(tooltip().textContent).toContain("起点 第 6 块");
    fireEvent.keyDown(start(), { key: "Escape" });
    fireEvent.keyUp(start(), { key: "ArrowUp" });
    fireEvent.keyDown(start(), { key: "ArrowUp" });
    fireEvent.keyDown(start(), { key: "ArrowUp", repeat: true });
    expect(tooltip().textContent).toContain("起点 第 2 块");
    expect(zoning.setStartCut).not.toHaveBeenCalled();
    fireEvent.keyUp(start(), { key: "ArrowUp" });
    expect(zoning.setStartCut).toHaveBeenCalledTimes(1);
    expect(zoning.setStartCut).toHaveBeenCalledWith(1);
    fireEvent.keyDown(start(), { key: "ArrowDown" });
    fireEvent.keyUp(start(), { key: "ArrowDown" });
    expect(zoning.setStartCut).toHaveBeenLastCalledWith(7);
  });

  it("routes clicks through the real surface to the exact table, keeps B stable and toggles marks without reloading", async () => {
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
      manual: true,
      openingSession: false,
      openError: null,
      sourceError: null,
      sourceRenderer: "word",
      renderer: "word",
      displayedVariant: "compact",
      error: null,
      refreshing: false,
      unassignedNotice: null,
      sourceFilePath: "C:/tmp/thesis.docx",
      leftPdfPath: "C:/tmp/src.pdf",
      rightPdfPath: "C:/tmp/draft.pdf",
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
      sourceTierStatus: { tier: "word_truth", isTruthGrade: true, badgeLabel: "Word 真渲染" },
      engineTierStatus: { tier: "word_truth" as const, isTruthGrade: true, badgeLabel: "Word 真渲染" },
    } as unknown as ReturnType<typeof useStudioDualCompare>;

    const view = render(
      <div className="h-[960px] flex flex-col">
        <StudioDualComparePane
          compare={compare}
          zoning={zoning}
          onSelectTargetAnchor={onSelectTargetAnchor}
        />
      </div>
    );

    await waitFor(() => expect(leftSurfaceRef.current?.getScrollContainer()?.querySelectorAll(".page")).toHaveLength(2));
    const scroller = leftSurfaceRef.current!.getScrollContainer()!;
    scroller.getBoundingClientRect = () => rect(90, 860);
    fireEvent.scroll(scroller);
    await waitFor(() => expect(screen.getByTestId("studio-a-body-page-2")).toBeTruthy());
    const page = scroller.querySelectorAll(".page")[1];
    const draft = rightSurfaceRef.current!.getScrollContainer()!.querySelector(".page");
    fireEvent.pointerDown(start(), pointer(554));
    fireEvent.pointerMove(start(), pointer(240));
    expect(tooltip().textContent).toContain("正文第 2–8 块");
    expect(zoning.setStartCut).not.toHaveBeenCalled();
    expect(compare.selectSegment).not.toHaveBeenCalled();
    expect(rightSurfaceRef.current!.getScrollContainer()!.querySelector(".page")).toBe(draft);
    fireEvent.pointerCancel(start(), pointer(240));
    expect(zoning.setStartCut).not.toHaveBeenCalled();
    fireEvent.click(page, { clientX: 180, clientY: 702 });
    expect(zoning.selectChild).toHaveBeenCalledWith(7);
    expect(compare.selectSegment).toHaveBeenCalledWith(
      expect.objectContaining({ sourceAnchorId: "odp6", id: zoning.segments[1].id }), { scroll: false }
    );
    expect(onSelectTargetAnchor).toHaveBeenCalledWith("odp6", expect.objectContaining({ page: 2 }));
    const toggle = screen.getByRole("checkbox", { name: "区域标记" });
    fireEvent.click(toggle);
    expect(screen.queryByTestId("studio-source-zoning-overlay")).toBeNull();
    fireEvent.click(toggle);
    expect(screen.getByTestId("studio-source-zoning-overlay")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("参考范文缩放"), { target: { value: "1.5" } });
    expect((screen.getByLabelText("模板预览缩放") as HTMLSelectElement).value).toBe("page-width");
    expect(leftSurfaceRef.current!.getScrollContainer()!.querySelectorAll(".page")[1]).toBe(page);
    expect(rightSurfaceRef.current!.getScrollContainer()!.querySelector(".page")).toBe(draft);
    const first = leftSurfaceRef.current!.getScrollContainer()!.querySelector(".page")!;
    fireEvent.click(first, { clientX: 180, clientY: 384 });
    expect(screen.getByTestId("studio-a-zoning-fallback-hint").textContent).toContain("文档结构");
    expect(zoning.selectChild).toHaveBeenCalledTimes(1);
    expect(onSelectTargetAnchor).toHaveBeenCalledTimes(1);
    expect(zoning.applyRange).not.toHaveBeenCalled();
    view.rerender(
      <div className="h-[960px] flex flex-col">
        <StudioDualComparePane
          compare={{ ...compare, leftLayoutMap: null }}
          zoning={zoning}
          onSelectTargetAnchor={onSelectTargetAnchor}
        />
      </div>
    );
    expect(screen.queryByTestId("studio-source-zoning-overlay")).toBeNull();
    expect(screen.getByTestId("studio-a-zoning-fallback-hint").textContent).toContain("文档结构");
    fireEvent.click(page, { clientX: 180, clientY: 702 });
    expect(zoning.selectChild).toHaveBeenCalledTimes(1);
    expect(onSelectTargetAnchor).toHaveBeenCalledTimes(1);
  });
});
