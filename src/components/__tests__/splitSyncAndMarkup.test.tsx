// @vitest-environment happy-dom
import { createRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";

vi.mock("@tauri-apps/api/core", async () => {
  const { pdfViewerMocks } = await import("./helpers/pdfViewerMocks");
  return { convertFileSrc: pdfViewerMocks.convertFileSrc };
});

vi.mock("pdfjs-dist/build/pdf.worker.min.mjs?url", () => ({
  default: "/assets/pdf.worker.min.mjs",
}));

vi.mock("pdfjs-dist/web/pdf_viewer.css", () => ({}));

vi.mock("pdfjs-dist", async () => {
  const { pdfViewerMocks } = await import("./helpers/pdfViewerMocks");
  return {
    GlobalWorkerOptions: pdfViewerMocks.globalWorkerOptions,
    getDocument: pdfViewerMocks.getDocument,
  };
});

vi.mock("pdfjs-dist/web/pdf_viewer.mjs", async () => {
  const { createPdfJsViewerModuleMock } = await import(
    "./helpers/pdfViewerMocks"
  );
  return createPdfJsViewerModuleMock();
});

vi.mock("docx-preview", async () => {
  const { pdfViewerMocks } = await import("./helpers/pdfViewerMocks");
  return { renderAsync: pdfViewerMocks.approxMocks.renderAsync };
});

vi.mock("../../lib/paginator", async () => {
  const { pdfViewerMocks } = await import("./helpers/pdfViewerMocks");
  return {
    waitForDocxResources: pdfViewerMocks.approxMocks.waitForDocxResources,
    paginateDocxContainer: pdfViewerMocks.approxMocks.paginateDocxContainer,
  };
});

vi.mock("../../lib/tauri", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/tauri")>();
  const { createTauriModuleMock } = await import("./helpers/pdfViewerMocks");
  return createTauriModuleMock(actual);
});

vi.mock("../../lib/tauri/runtime", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/tauri/runtime")>();
  const { pdfViewerMocks } = await import("./helpers/pdfViewerMocks");
  return {
    ...actual,
    isTauriRuntime: pdfViewerMocks.tauriMocks.isTauriRuntime,
  };
});

import { blockBookmarkName } from "../../lib/pdf/layoutMap";
import { BUILTIN_STYLE_PRESETS } from "../../presets/stylePresets";
import { useAppStore } from "../../store/useAppStore";
import type { DocDocument } from "../../types/document";
import { useSplitSync } from "../canvas/useSplitSync";
import { DocumentCanvas } from "../canvas/DocumentCanvas";
import { LiveOdDocxPreview } from "../canvas/LiveOdDocxPreview";
import { DocxPreviewPane } from "../docx/DocxPreviewPane";
import {
  PdfJsSurface,
  type PdfJsSurfaceHandle,
} from "../pdf/PdfJsSurface";
import { PagedPreview } from "../preview/PagedPreview";
import { pdfViewerMocks, resetPdfViewerMocks } from "./helpers/pdfViewerMocks";

const INITIAL_STORE_STATE = useAppStore.getState();

function makeDoc(blocks: DocDocument["blocks"], id = "doc-e03-t02"): DocDocument {
  return {
    id,
    title: "分屏联动测试文档",
    styleProfileId: BUILTIN_STYLE_PRESETS[0].id,
    updatedAt: "2026-12-07T00:00:00Z",
    blocks,
  };
}

function makeBookmarkedPdfDoc(entries: Array<{ blockId: string; pageIdx: number; pdfY: number }>, numPages = 2) {
  const pageRefs = Array.from({ length: numPages }, (_, i) => ({ num: i + 1, gen: 0 }));
  const dests = new Map<string, unknown[]>();
  for (const e of entries) {
    dests.set(blockBookmarkName(e.blockId), [
      pageRefs[e.pageIdx],
      { name: "XYZ" },
      0,
      e.pdfY,
      null,
    ]);
  }
  return {
    numPages,
    loadingTask: { destroy: vi.fn(async () => {}) },
    getOutline: vi.fn(async () => []),
    getDestinations: vi.fn(async () => dests),
    getPageIndex: vi.fn(async (ref: unknown) => {
      const rec = ref as { num?: number };
      return typeof rec?.num === "number" ? rec.num - 1 : -1;
    }),
    getPage: vi.fn(async () => ({ view: [0, 0, 600, 800] })),
  };
}

function configureSlotPageMetrics(container: HTMLElement, slotIndex: 0 | 1) {
  const slots = container.querySelectorAll<HTMLDivElement>(".onedoc-pdf-slot");
  const slot = slots[slotIndex];
  if (!slot) throw new Error(`Missing slot ${slotIndex}`);
  Object.defineProperty(slot, "clientHeight", { configurable: true, value: 400 });
  Object.defineProperty(slot, "scrollHeight", { configurable: true, value: 1620 });
  const scrollToSpy = vi.fn((opts?: ScrollToOptions | number, y?: number) => {
    if (typeof opts === "object" && opts && typeof opts.top === "number") {
      slot.scrollTop = opts.top;
    } else if (typeof y === "number") {
      slot.scrollTop = y;
    }
  });
  slot.scrollTo = scrollToSpy as typeof slot.scrollTo;
  const pages = Array.from(slot.querySelectorAll<HTMLElement>(".page"));
  pages.forEach((p, idx) => {
    p.setAttribute("data-page-number", String(idx + 1));
    vi.spyOn(p, "getBoundingClientRect").mockImplementation(() => ({
      top: idx * 820 - slot.scrollTop,
      left: 0,
      right: 600,
      bottom: idx * 820 + 800 - slot.scrollTop,
      width: 600,
      height: 800,
      x: 0,
      y: idx * 820 - slot.scrollTop,
      toJSON: () => ({}),
    }));
  });
  vi.spyOn(slot, "getBoundingClientRect").mockReturnValue({
    top: 0,
    left: 0,
    right: 600,
    bottom: 400,
    width: 600,
    height: 400,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  });
  return { slot, pages };
}

beforeEach(() => {
  resetPdfViewerMocks();
  useAppStore.setState(
    { ...INITIAL_STORE_STATE, renderEnginePreference: "auto" },
    true
  );
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("PdfJsSurface ref API, click hit-testing, standby anchor restore & ResizeObserver (E03-T02)", () => {
  it("exposes handle methods, resolves page clicks when no text selected, and restores viewport blockId on standby swap", async () => {
    const v1Doc = makeBookmarkedPdfDoc(
      [
        { blockId: "b1", pageIdx: 0, pdfY: 700 }, // yRatio = 0.125 -> y = 100
        { blockId: "b2", pageIdx: 1, pdfY: 600 }, // yRatio = 0.25 -> y = 820 + 200 = 1020
      ],
      2
    );
    const v2Doc = makeBookmarkedPdfDoc(
      [
        { blockId: "b1", pageIdx: 0, pdfY: 540 }, // moved to yRatio = 0.325 -> y = 260
        { blockId: "b2", pageIdx: 1, pdfY: 400 },
      ],
      2
    );
    const noLayoutDoc = {
      numPages: 2,
      loadingTask: { destroy: vi.fn(async () => {}) },
      getOutline: vi.fn(async () => []),
      getDestinations: vi.fn(async () => new Map()),
    };

    pdfViewerMocks.docLoadQueue.push(
      { promise: Promise.resolve(v1Doc) },
      { promise: Promise.resolve(v2Doc) },
      { promise: Promise.resolve(noLayoutDoc) }
    );

    const surfaceRef = createRef<PdfJsSurfaceHandle>();
    const onPdfBlockClick = vi.fn();
    const onFirstVisualReady = vi.fn();

    const { container, rerender } = render(
      <div style={{ position: "relative", height: 400 }}>
        <PdfJsSurface
          ref={surfaceRef}
          pdfPath="C:\\docs\\a1.pdf"
          resetKey="doc-sync"
          layoutMapBlockIds={["b1", "b2"]}
          onPdfBlockClick={onPdfBlockClick}
          onLayoutMapChange={vi.fn()}
          onFirstVisualReady={onFirstVisualReady}
        />
      </div>
    );

    await waitFor(() => {
      expect(onFirstVisualReady).toHaveBeenCalledTimes(1);
    });

    const { slot: slot0, pages: pages0 } = configureSlotPageMetrics(container, 0);
    expect(pages0).toHaveLength(2);
    expect(surfaceRef.current?.getScrollContainer()).toBe(slot0);
    const measured = surfaceRef.current!.measureAnchors();
    expect(measured.maxScrollY).toBe(1220);
    expect(measured.anchors.map((a) => ({ id: a.blockId, y: a.y }))).toEqual([
      { id: "b1", y: 100 },
      { id: "b2", y: 1020 },
    ]);

    expect(surfaceRef.current?.scrollToBlock("b2")).toBe(true);
    expect(slot0.scrollTop).toBe(1004);
    expect(surfaceRef.current?.scrollToPage(2)).toBe(true);
    expect(slot0.scrollTop).toBe(808);

    // Click inside page 2 -> maps to b2; ignore if selection is non-empty.
    fireEvent.click(pages0[1], { clientY: 1120 - slot0.scrollTop });
    expect(onPdfBlockClick).toHaveBeenCalledTimes(1);
    expect(onPdfBlockClick).toHaveBeenLastCalledWith("b2", 2);

    const getSelSpy = vi
      .spyOn(window, "getSelection")
      .mockReturnValue({ toString: () => "highlighted text" } as Selection);
    fireEvent.click(pages0[1], { clientY: 1120 - slot0.scrollTop });
    expect(onPdfBlockClick).toHaveBeenCalledTimes(1);
    getSelSpy.mockRestore();

    // Standby swap preserves top visible blockId ("b1" at y=100) + offset (+40 -> scrollTop=140)
    // and lands at b1's new y (260) + 40 = 300 on slot 1.
    slot0.scrollTop = 140;
    pdfViewerMocks.viewerControl.holdPagesLoaded = true;

    rerender(
      <div style={{ position: "relative", height: 400 }}>
        <PdfJsSurface
          ref={surfaceRef}
          pdfPath="C:\\docs\\a2.pdf"
          resetKey="doc-sync"
          layoutMapBlockIds={["b1", "b2"]}
          onPdfBlockClick={onPdfBlockClick}
          onLayoutMapChange={vi.fn()}
          onFirstVisualReady={onFirstVisualReady}
        />
      </div>
    );

    const slots = container.querySelectorAll<HTMLDivElement>(".onedoc-pdf-slot");
    await waitFor(() => {
      expect(pdfViewerMocks.pendingPagesLoaded).toHaveLength(1);
    });
    configureSlotPageMetrics(container, 1);
    pdfViewerMocks.viewerControl.holdPagesLoaded = false;
    await act(async () => {
      pdfViewerMocks.pendingPagesLoaded.shift()?.();
    });
    await waitFor(() => {
      expect(slots[1].style.opacity).toBe("1");
    });
    expect(slots[1].scrollTop).toBeCloseTo(300, 3);

    // Swap to PDF with no bookmarks/LayoutMap -> falls back to raw savedScrollTop (300).
    slots[1].scrollTop = 275;
    rerender(
      <div style={{ position: "relative", height: 400 }}>
        <PdfJsSurface
          ref={surfaceRef}
          pdfPath="C:\\docs\\a3.pdf"
          resetKey="doc-sync"
          layoutMapBlockIds={["b1", "b2"]}
          onPdfBlockClick={onPdfBlockClick}
          onLayoutMapChange={vi.fn()}
        />
      </div>
    );
    await waitFor(() => {
      expect(slots[0].style.opacity).toBe("1");
    });
    expect(slots[0].scrollTop).toBe(275);
  });

  it("debounces ResizeObserver to re-fit page-width when viewer width changes", async () => {
    vi.useFakeTimers();
    let roCallback: ResizeObserverCallback | null = null;
    class MockRO {
      constructor(cb: ResizeObserverCallback) {
        roCallback = cb;
      }
      observe() {}
      disconnect() {}
      unobserve() {}
    }
    vi.stubGlobal("ResizeObserver", MockRO);

    try {
      const { container } = render(
        <div style={{ position: "relative", height: 400 }}>
          <PdfJsSurface
            pdfPath="C:\\docs\\resize.pdf"
            resetKey="doc-ro"
            scaleMode="page-width"
          />
        </div>
      );

      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });

      const surfaceRoot = container.querySelector(".onedoc-pdf-surface")!;
      expect(roCallback).not.toBeNull();
      const viewer0 = pdfViewerMocks.viewerInstances[0].viewer;
      viewer0.currentScaleValue = "custom-before";

      act(() => {
        roCallback!(
          [{ target: surfaceRoot, contentRect: { width: 460 } } as unknown as ResizeObserverEntry],
          {} as ResizeObserver
        );
      });
      expect(viewer0.currentScaleValue).toBe("custom-before");

      await act(async () => {
        await vi.advanceTimersByTimeAsync(110);
      });
      expect(viewer0.currentScaleValue).toBe("page-width");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("DocumentCanvas split upgrade, bidirectional sync, page lines, stale badge & markup toggle (E03-T02)", () => {
  it("keeps a single LiveOdDocxPreview mounted across preview <-> split <-> docx_preview, supports source toggle, dashed page breaks, and stale indicators", async () => {
    const blocks: DocDocument["blocks"] = [
      { id: "b1", type: "heading", level: 1, text: "第一章" },
      { id: "b2", type: "paragraph", runs: [{ text: "第一页内容" }] },
      { id: "b3", type: "paragraph", runs: [{ text: "第二页内容" }] },
    ];
    const pdf1 = makeBookmarkedPdfDoc(
      [
        { blockId: "b1", pageIdx: 0, pdfY: 720 },
        { blockId: "b2", pageIdx: 0, pdfY: 500 },
        { blockId: "b3", pageIdx: 1, pdfY: 720 },
      ],
      2
    );
    const pdf2 = makeBookmarkedPdfDoc(
      [
        { blockId: "b1", pageIdx: 0, pdfY: 720 },
        { blockId: "b2", pageIdx: 0, pdfY: 500 },
        { blockId: "b3", pageIdx: 1, pdfY: 720 },
      ],
      2
    );
    pdfViewerMocks.docLoadQueue.push(
      { promise: Promise.resolve(pdf1) },
      { promise: Promise.resolve(pdf2) }
    );

    useAppStore.setState({
      activeFileKind: "od",
      activeFilePath: "C:\\ws\\report.od",
      activeFileName: "report.od",
      viewMode: "preview",
      document: makeDoc(blocks),
      odDocXml: "<document/>",
      docContentVersion: 1,
      styleVersion: 1,
      isAgentRunning: false,
      pendingDiff: null,
      selectedBlockIds: [],
    });

    const { container } = render(<DocumentCanvas />);

    // Wait for background truth render (1500ms debounce) + LayoutMap extraction.
    await waitFor(
      () => {
        expect(screen.getByTestId("word-page-break-line")).toBeTruthy();
      },
      { timeout: 3500 }
    );
    const livePreviewEl = screen.getByTestId("live-od-docx-preview");
    expect(livePreviewEl.getAttribute("data-layout-mode")).toBe("background");
    expect(screen.getByTestId("word-page-break-line").textContent).toContain(
      "Word 第 2 页"
    );
    expect(screen.queryByTestId("block-truth-stale-badge")).toBeNull();
    const initialGetDocs = pdfViewerMocks.getDocumentCalls.length;

    // Switch to split -> SAME DOM instance transitions to split-right.
    act(() => {
      useAppStore.getState().setViewMode("split");
    });
    expect(screen.getByTestId("live-od-docx-preview")).toBe(livePreviewEl);
    expect(livePreviewEl.getAttribute("data-layout-mode")).toBe("split-right");
    expect(pdfViewerMocks.getDocumentCalls).toHaveLength(initialGetDocs);

    // Toggle right pane to "源码" and back to "页面" -> SAME LiveOdDocxPreview stays mounted.
    fireEvent.click(screen.getByTestId("split-right-tab-source"));
    expect(screen.getByTestId("live-od-docx-preview")).toBe(livePreviewEl);
    expect(livePreviewEl.getAttribute("data-layout-mode")).toBe("background");
    expect(container.querySelector(".cm-editor")).toBeTruthy();

    fireEvent.click(screen.getByTestId("split-right-tab-truth"));
    expect(livePreviewEl.getAttribute("data-layout-mode")).toBe("split-right");

    // Switch to docx_preview -> SAME LiveOdDocxPreview switches to full.
    act(() => {
      useAppStore.getState().setViewMode("docx_preview");
    });
    expect(screen.getByTestId("live-od-docx-preview")).toBe(livePreviewEl);
    expect(livePreviewEl.getAttribute("data-layout-mode")).toBe("full");
    expect(pdfViewerMocks.getDocumentCalls).toHaveLength(initialGetDocs);

    // Back to split and test edit -> stale badge appears on modified block & clears after refresh!
    act(() => {
      useAppStore.getState().setViewMode("split");
      useAppStore.getState().updateDocument(
        makeDoc([
          blocks[0],
          { id: "b2", type: "paragraph", runs: [{ text: "第一页已编辑" }] },
          blocks[2],
        ]),
        true
      );
    });

    const staleBadges = screen.getAllByTestId("block-truth-stale-badge");
    expect(staleBadges).toHaveLength(1);
    expect(staleBadges[0].textContent).toBe("待同步");
    expect(
      container
        .querySelector('[data-block-id="b2"]')
        ?.querySelector('[data-testid="block-truth-stale-badge"]')
    ).toBeTruthy();
    expect(
      container
        .querySelector('[data-block-id="b1"]')
        ?.querySelector('[data-testid="block-truth-stale-badge"]')
    ).toBeNull();

    // Wait for truth re-render to swap -> stale badge disappears.
    await waitFor(
      () => {
        expect(screen.queryByTestId("block-truth-stale-badge")).toBeNull();
      },
      { timeout: 3000 }
    );
  });

  it("ignores queued scroll events from a retired PDF slot without rewinding the editor", () => {
    const editor = document.createElement("div");
    editor.scrollTop = 146;
    const previous = document.createElement("div");
    const current = document.createElement("div");
    const surface: PdfJsSurfaceHandle = {
      getScrollContainer: () => previous,
      measureAnchors: vi.fn(() => ({ anchors: [], maxScrollY: 4000 })),
      scrollToBlock: vi.fn(), scrollToPage: vi.fn(), scrollToPageRatio: vi.fn(),
      getViewportPagePosition: vi.fn(),
    };
    const frames: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation(fn => frames.push(fn));
    renderHook(() => useSplitSync({
      viewMode: "split", splitRightTab: "truth", isTruthMode: true,
      syncScrollEnabled: true, editorScrollEl: editor, pdfScrollEl: previous,
      pdfSurfaceRef: { current: surface }, selectedBlockIds: [],
      scrollToBlockId: null, toggleBlockSelection: vi.fn(), requestScrollToBlock: vi.fn(),
    }));

    fireEvent.scroll(previous);
    expect(frames).toHaveLength(1);
    // The slot is cleared before the parent has rebound the scroll listeners.
    surface.getScrollContainer = () => current;
    act(() => frames.shift()!(100));
    fireEvent.scroll(previous);
    act(() => frames.splice(0).forEach(fn => fn(120)));
    expect(editor.scrollTop).toBe(146);
    expect(surface.measureAnchors).not.toHaveBeenCalled();
  });

  it("drives bidirectional rAF scroll sync with 140ms anti-loop lock, sync toggle, PDF click-to-editor, and page-break jump", async () => {
    vi.useFakeTimers();
    const rafSpy = vi
      .spyOn(window, "requestAnimationFrame")
      .mockImplementation((cb) => {
        return window.setTimeout(() => cb(performance.now()), 0) as unknown as number;
      });
    const cafSpy = vi
      .spyOn(window, "cancelAnimationFrame")
      .mockImplementation((id) => window.clearTimeout(id));

    try {
      const blocks: DocDocument["blocks"] = [
        { id: "b1", type: "paragraph", runs: [{ text: "段一" }] },
        { id: "b2", type: "paragraph", runs: [{ text: "段二" }] },
      ];
      pdfViewerMocks.docLoadQueue.push({
        promise: Promise.resolve(
          makeBookmarkedPdfDoc(
            [
              { blockId: "b1", pageIdx: 0, pdfY: 720 }, // yRatio=0.1 -> y=80
              { blockId: "b2", pageIdx: 1, pdfY: 600 }, // yRatio=0.25 -> y=1020
            ],
            2
          )
        ),
      });

      useAppStore.setState({
        activeFileKind: "od",
        activeFilePath: "C:\\ws\\sync.od",
        activeFileName: "sync.od",
        viewMode: "split",
        document: makeDoc(blocks, "doc-sync-bidir"),
        odDocXml: "<document/>",
        docContentVersion: 1,
        styleVersion: 1,
        isAgentRunning: false,
        selectedBlockIds: [],
      });

      const { container } = render(<DocumentCanvas />);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(600);
        await Promise.resolve();
        await Promise.resolve();
      });

      const editorEl = container.querySelector<HTMLDivElement>(".onedoc-print-desk")!;
      expect(editorEl).toBeTruthy();
      Object.defineProperty(editorEl, "clientHeight", { configurable: true, value: 400 });
      Object.defineProperty(editorEl, "scrollHeight", { configurable: true, value: 1200 });
      vi.spyOn(editorEl, "getBoundingClientRect").mockReturnValue({
        top: 0,
        left: 0,
        right: 500,
        bottom: 400,
        width: 500,
        height: 400,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });
      const b1El = container.querySelector<HTMLElement>('[data-block-id="b1"]')!;
      const b2El = container.querySelector<HTMLElement>('[data-block-id="b2"]')!;
      vi.spyOn(b1El, "getBoundingClientRect").mockImplementation(() => ({
        top: 100 - editorEl.scrollTop,
        left: 0,
        right: 400,
        bottom: 140 - editorEl.scrollTop,
        width: 400,
        height: 40,
        x: 0,
        y: 100 - editorEl.scrollTop,
        toJSON: () => ({}),
      }));
      vi.spyOn(b2El, "getBoundingClientRect").mockImplementation(() => ({
        top: 600 - editorEl.scrollTop,
        left: 0,
        right: 400,
        bottom: 640 - editorEl.scrollTop,
        width: 400,
        height: 40,
        x: 0,
        y: 600 - editorEl.scrollTop,
        toJSON: () => ({}),
      }));
      const { slot: pdfSlot, pages } = configureSlotPageMetrics(container, 0);

      // Editor scroll to 350 (midpoint between b1@100 and b2@600 -> pdf midpoint between 80 and 1020 = 550)
      editorEl.scrollTop = 350;
      fireEvent.scroll(editorEl);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(pdfSlot.scrollTop).toBeCloseTo(550, 2);

      // Anti-loop lock (< 140ms): PDF scroll event immediately after must NOT snap editor back.
      pdfSlot.scrollTop = 80;
      fireEvent.scroll(pdfSlot);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(20);
      });
      expect(editorEl.scrollTop).toBe(350);

      // After 140ms lock expires, PDF scroll to 80 syncs editor back to b1@100.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(140);
      });
      fireEvent.scroll(pdfSlot);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(editorEl.scrollTop).toBeCloseTo(100, 2);

      // Clicking "Word 第 2 页" jumps PDF to page 2 (820 - 12 = 808).
      fireEvent.click(screen.getByTestId("word-page-break-line"));
      expect(pdfSlot.scrollTop).toBe(808);

      // Pause sync -> editor scroll no longer drives PDF.
      fireEvent.click(screen.getByTestId("split-sync-toggle"));
      editorEl.scrollTop = 500;
      fireEvent.scroll(editorEl);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(20);
      });
      expect(pdfSlot.scrollTop).toBe(808);

      // Click PDF page 2 -> selects b2 and fires scrollToBlockId.
      const scrollSpy = vi.fn();
      b2El.scrollIntoView = scrollSpy;
      fireEvent.click(pages[1], { clientY: 1120 - pdfSlot.scrollTop });
      expect(useAppStore.getState().selectedBlockIds).toEqual(["b2"]);
      expect(useAppStore.getState().scrollToBlockId?.id).toBe("b2");
      expect(scrollSpy).toHaveBeenCalled();

      // Outline / requestScrollToBlock jump for b1 scrolls PDF to b1 (80 - 16 = 64).
      act(() => {
        useAppStore.getState().requestScrollToBlock("b1");
      });
      expect(pdfSlot.scrollTop).toBe(64);

      // Switch to docx_preview mode -> Outline / requestScrollToBlock jump for b2 still scrolls PDF to b2!
      act(() => {
        useAppStore.getState().setViewMode("docx_preview");
      });
      act(() => {
        useAppStore.getState().requestScrollToBlock("b2");
      });
      expect(pdfSlot.scrollTop).toBe(1004);
    } finally {
      rafSpy.mockRestore();
      cafSpy.mockRestore();
    }
  });

  it("hides word-page-break-line and block-truth-stale-badge while pendingDiff review is active", () => {
    const b1 = { id: "b1", type: "paragraph" as const, runs: [{ text: "原段" }] };
    const b2 = { id: "b2", type: "paragraph" as const, runs: [{ text: "第二页段" }] };
    useAppStore.setState({
      activeFileKind: "od",
      document: makeDoc([b1, b2]),
      pendingDiff: {
        id: "diff-1",
        summary: "修改",
        baseBlocks: [b1, b2],
        proposedBlocks: [b1, b2],
        entries: [
          { key: "eq-b1", kind: "unchanged", oldBlock: b1, newBlock: b1 },
          { key: "eq-b2", kind: "unchanged", oldBlock: b2, newBlock: b2 },
        ],
      },
    });

    render(
      <PagedPreview
        pageBreakBeforeBlock={new Map([["b2", 2]])}
        staleTruthBlockIds={new Set(["b1"])}
      />
    );
    expect(screen.queryByTestId("word-page-break-line")).toBeNull();
    expect(screen.queryByTestId("block-truth-stale-badge")).toBeNull();
  });

  it("toggles '最终状态 / 全部标记' in both LiveOdDocxPreview and read-only DocxPreviewPane", async () => {
    const doc = makeDoc([{ id: "p1", type: "paragraph", runs: [{ text: "正文" }] }]);
    const liveRender = render(
      <LiveOdDocxPreview
        visible={true}
        layoutMode="full"
        doc={doc}
        odDocXml="<document/>"
        activeStyle={BUILTIN_STYLE_PRESETS[0]}
        odPath="C:\\ws\\markup.od"
        workspacePath="C:\\ws"
        fileName="markup.od"
        docContentVersion={1}
        styleVersion={1}
        odAssets={{}}
        isAgentRunning={false}
        corruptError={null}
        onSwitchToSource={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(pdfViewerMocks.tauriMocks.renderDocxPdf).toHaveBeenCalledWith(
        expect.objectContaining({ markup: "final" })
      );
    });
    const liveToggle = screen.getByTestId("markup-mode-toggle");
    expect(liveToggle.textContent).toContain("最终状态");

    fireEvent.click(liveToggle);
    await waitFor(() => {
      expect(pdfViewerMocks.tauriMocks.renderDocxPdf).toHaveBeenLastCalledWith(
        expect.objectContaining({ markup: "all" })
      );
    });
    expect(liveToggle.textContent).toContain("全部标记");
    liveRender.unmount();

    pdfViewerMocks.tauriMocks.renderDocxPdf.mockClear();
    render(
      <DocxPreviewPane
        filePath={"C:\\ws\\external-markup.docx"}
        fileName="external-markup.docx"
      />
    );
    await waitFor(() => {
      expect(pdfViewerMocks.tauriMocks.renderDocxPdf).toHaveBeenCalledWith(
        expect.objectContaining({
          docxPath: "C:\\ws\\external-markup.docx",
          markup: "final",
          fields: "none",
        })
      );
    });
    expect(screen.getByLabelText("外部 DOCX 只读")).toBeTruthy();

    const extToggle = screen.getByTestId("markup-mode-toggle");
    expect(extToggle.textContent).toContain("最终状态");
    fireEvent.click(extToggle);
    await waitFor(() => {
      expect(pdfViewerMocks.tauriMocks.renderDocxPdf).toHaveBeenLastCalledWith(
        expect.objectContaining({
          docxPath: "C:\\ws\\external-markup.docx",
          markup: "all",
          fields: "none",
        })
      );
    });
    expect(extToggle.textContent).toContain("全部标记");
  });
});
