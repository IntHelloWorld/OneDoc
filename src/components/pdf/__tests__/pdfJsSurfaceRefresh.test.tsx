// @vitest-environment happy-dom
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { RenderingStates } from "pdfjs-dist/web/pdf_viewer.mjs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pdfViewerMocks, resetPdfViewerMocks, type MockViewerInstance } from "../../__tests__/helpers/pdfViewerMocks";
import { PdfJsSurface } from "../PdfJsSurface";

vi.mock("../../../lib/tauri", () => ({ isTauriRuntime: () => false }));
vi.mock("pdfjs-dist/build/pdf.worker.min.mjs?url", () => ({ default: "/assets/pdf.worker.min.mjs" }));
vi.mock("pdfjs-dist/web/pdf_viewer.css", () => ({}));
vi.mock("pdfjs-dist", async () => {
  const { pdfViewerMocks } = await import("../../__tests__/helpers/pdfViewerMocks");
  return {
    GlobalWorkerOptions: pdfViewerMocks.globalWorkerOptions,
    getDocument: pdfViewerMocks.getDocument,
  };
});
vi.mock("pdfjs-dist/web/pdf_viewer.mjs", async () => {
  const { createPdfJsViewerModuleMock } = await import("../../__tests__/helpers/pdfViewerMocks");
  return createPdfJsViewerModuleMock();
});

function queuePdf(numPages: number, pendingPages: number[] = []) {
  const doc = {
    numPages,
    pendingPages,
    loadingTask: { destroy: vi.fn(async () => {}) },
    getDestinations: vi.fn(async (): Promise<null> => null),
  };
  pdfViewerMocks.docLoadQueue.push({ promise: Promise.resolve(doc) });
  return doc;
}

type Page = ReturnType<MockViewerInstance["viewer"]["getPageView"]>;

async function pageEvent(slot: MockViewerInstance, source: Page, options: {
  error?: Error; cssTransform?: boolean; isDetailView?: boolean;
} = {}) {
  if (!options.cssTransform && !options.isDetailView) source.renderingState = RenderingStates.FINISHED;
  await act(async () => slot.eventBus.dispatch("pagerendered", {
    source, pageNumber: source.id, cssTransform: false, isDetailView: false, ...options,
  }));
}

async function scrolledPreview(pending: number[], beforeRestore?: (slot: MockViewerInstance) => Promise<void>) {
  const original = queuePdf(4);
  const replacement = queuePdf(5, pending);
  const onReady = vi.fn();
  const onLoad = vi.fn();
  const surface = (path: string, visible = true, scaleMode?: number) => (
    <PdfJsSurface pdfPath={path} visible={visible} scaleMode={scaleMode} resetKey="draft"
      onFirstVisualReady={onReady} onLoadStateChange={onLoad} />
  );
  const { rerender } = render(surface("original.pdf"));
  await waitFor(() => expect(onReady).toHaveBeenCalledTimes(1));
  const [active, standby] = pdfViewerMocks.viewerInstances;
  // The initial paint is page 1, but the restored viewport straddles pages 2 and 3.
  active.container.scrollTop = 1200;
  pdfViewerMocks.viewerControl.holdPagesLoaded = !!beforeRestore;
  await act(async () => rerender(surface("replacement.pdf")));
  if (beforeRestore) {
    await beforeRestore(standby);
    pdfViewerMocks.viewerControl.holdPagesLoaded = false;
    await act(async () => pdfViewerMocks.pendingPagesLoaded.shift()?.());
  }
  expect(standby.container.scrollTop).toBe(1200);
  const keepOriginal = () => {
    expect(active.container.getAttribute("aria-hidden")).toBe("false");
    expect(standby.container.getAttribute("aria-hidden")).toBe("true");
    expect(original.loadingTask.destroy).not.toHaveBeenCalled();
    expect(onReady).toHaveBeenCalledTimes(1);
  };
  return { active, standby, original, replacement, keepOriginal, onReady, onLoad, rerender, surface };
}

describe("PdfJsSurface standby slot ownership", () => {
  beforeEach(resetPdfViewerMocks);
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("keeps the current viewport until both restored pages finish their main canvas paint", async () => {
    const { standby, original, keepOriginal, onReady, onLoad } = await scrolledPreview([2, 3, 4]);
    keepOriginal();
    const second = standby.viewer.getPageView(1);
    const third = standby.viewer.getPageView(2);
    expect(third.div.querySelector("canvas")).toBeTruthy();
    await pageEvent(standby, standby.viewer.getPageView(3), { error: Error("offscreen") });
    await pageEvent(standby, second);
    await pageEvent(standby, third, { cssTransform: true, error: Error("transform only") });
    await pageEvent(standby, third, { isDetailView: true, error: Error("detail only") });
    keepOriginal();
    expect(onLoad).toHaveBeenLastCalledWith({ loading: false, updating: true, error: null });
    await pageEvent(standby, third);
    await waitFor(() => expect(onReady).toHaveBeenCalledTimes(2));
    expect(standby.container.getAttribute("aria-hidden")).toBe("false");
    expect(onLoad).toHaveBeenLastCalledWith({ loading: false, updating: false, error: null });
    await waitFor(() => expect(original.loadingTask.destroy).toHaveBeenCalledTimes(1));
  });

  it.each(["before", "after"])("retains the original on paint failure %s scroll restoration", async timing => {
    // PDF.js marks failed page renders FINISHED and can dispatch them during layout extraction.
    const fail = (slot: MockViewerInstance) => pageEvent(slot, slot.viewer.getPageView(2), {
      error: Error("paint failed"),
    });
    const { standby, keepOriginal, onLoad } = await scrolledPreview([3], timing === "before" ? fail : undefined);
    if (timing === "after") await fail(standby);
    keepOriginal();
    expect(onLoad).toHaveBeenLastCalledWith({
      loading: false, updating: false, error: expect.stringContaining("paint failed"),
    });
  });

  it("rechecks a changed scroll position and waits for the new visible canvas to be mounted", async () => {
    const { active, standby, keepOriginal, onReady } = await scrolledPreview([3]);
    const fourth = standby.viewer.getPageView(3);
    const canvas = fourth.div.querySelector("canvas")!;
    canvas.remove();
    active.container.scrollTop = 2400;
    await pageEvent(standby, standby.viewer.getPageView(2));
    expect(standby.container.scrollTop).toBe(2400);
    keepOriginal();
    fourth.div.appendChild(canvas);
    await act(async () => standby.viewer.update());
    await waitFor(() => expect(onReady).toHaveBeenCalledTimes(2));
    expect(standby.container.getAttribute("aria-hidden")).toBe("false");
  });

  it("defers a hidden swap and paints the current viewport when the preview returns", async () => {
    const { active, standby, keepOriginal, onReady, rerender, surface } = await scrolledPreview([3, 4]);
    const third = standby.viewer.getPageView(2);
    rerender(surface("replacement.pdf", false));
    await pageEvent(standby, third);
    keepOriginal();

    active.container.scrollTop = 2400;
    rerender(surface("replacement.pdf", true));
    await waitFor(() => expect(standby.container.scrollTop).toBe(2400));
    keepOriginal();
    await pageEvent(standby, standby.viewer.getPageView(3));
    await waitFor(() => expect(onReady).toHaveBeenCalledTimes(2));
    expect(standby.container.getAttribute("aria-hidden")).toBe("false");
    expect(standby.container.scrollTop).toBe(2400);
  });

  it("publishes a painted background layout when the offscreen editor still has a viewport", async () => {
    const { active, standby, keepOriginal, onReady, rerender, surface } = await scrolledPreview([3]);
    for (const { container } of [active, standby]) {
      Object.defineProperties(container, {
        clientWidth: { value: 600 },
        clientHeight: { value: 800 },
      });
    }
    rerender(surface("replacement.pdf", false));
    keepOriginal();
    await pageEvent(standby, standby.viewer.getPageView(2));
    await waitFor(() => expect(onReady).toHaveBeenCalledTimes(2));
    expect(standby.container.getAttribute("aria-hidden")).toBe("false");
    expect(standby.container.scrollTop).toBe(1200);
  });

  it("waits for pagesinit before restoring scroll if bootstrap expires without page views", async () => {
    queuePdf(4);
    queuePdf(5, [3]);
    const onReady = vi.fn();
    const view = (path: string) => <PdfJsSurface pdfPath={path} onFirstVisualReady={onReady} />;
    const { rerender } = render(view("first.pdf"));
    await waitFor(() => expect(onReady).toHaveBeenCalledTimes(1));
    const [active, standby] = pdfViewerMocks.viewerInstances;
    active.container.scrollTop = 1200;
    const uninitialized: Page[] = [];
    const lookup = vi.spyOn(standby.viewer, "getPageView").mockImplementation(index => uninitialized[index]);
    pdfViewerMocks.viewerControl.holdPagesLoaded = true;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      await act(async () => rerender(view("late.pdf")));
      await act(async () => { await vi.advanceTimersByTimeAsync(1501); });
      expect(lookup).toHaveBeenCalledWith(0);
      expect(standby.container.scrollTop).toBe(0);
      expect(onReady).toHaveBeenCalledTimes(1);
      lookup.mockRestore();
      await act(async () => standby.eventBus.dispatch("pagesinit", { source: standby.viewer }));
      expect(standby.container.scrollTop).toBe(1200);
      expect(onReady).toHaveBeenCalledTimes(1);
      await pageEvent(standby, standby.viewer.getPageView(2));
      expect(onReady).toHaveBeenCalledTimes(2);
      expect(standby.container.getAttribute("aria-hidden")).toBe("false");
    } finally {
      vi.useRealTimers();
    }
  });

  it("preserves a zoom change made while waiting for a replacement page", async () => {
    const { active, standby, keepOriginal, onReady, rerender, surface } = await scrolledPreview([3]);
    rerender(surface("replacement.pdf", true, 1.75));
    expect(active.viewer.currentScale).toBe(1.75);
    keepOriginal();
    await pageEvent(standby, standby.viewer.getPageView(2));
    await waitFor(() => expect(onReady).toHaveBeenCalledTimes(2));
    expect(standby.container.getAttribute("aria-hidden")).toBe("false");
    expect(standby.viewer.currentScale).toBe(1.75);
  });

  it.each(["throws", "rejects"])("releases the cancelled standby when the next load %s", async failure => {
    const { standby, replacement, keepOriginal, onLoad, rerender, surface } = await scrolledPreview([3]);
    const stale = standby.viewer.getPageView(2);
    pdfViewerMocks.getDocument.mockImplementationOnce(() => {
      const error = Error("cannot load the next PDF");
      if (failure === "throws") throw error;
      return { promise: Promise.reject(error), destroy: vi.fn(async () => {}) };
    });
    await act(async () => rerender(surface("broken.pdf")));
    await pageEvent(standby, stale);
    keepOriginal();
    expect(replacement.loadingTask.destroy).toHaveBeenCalledTimes(1);
    expect(standby.container.querySelector("canvas")).toBeNull();
    expect(onLoad).toHaveBeenLastCalledWith({
      loading: false, updating: false, error: expect.stringContaining("cannot load the next PDF"),
    });
  });

  it("retires the previous viewer only after React has hidden its DOM", async () => {
    const original = queuePdf(1);
    queuePdf(1);
    const onReady = vi.fn();
    const view = (path: string) => <PdfJsSurface pdfPath={path} onFirstVisualReady={onReady} />;
    const { rerender } = render(view("first.pdf"));
    await waitFor(() => expect(onReady).toHaveBeenCalledTimes(1));
    const [previous] = pdfViewerMocks.viewerInstances;
    let hiddenAtRelease: string | null = null;
    original.loadingTask.destroy.mockImplementation(async () => {
      hiddenAtRelease = previous.container.getAttribute("aria-hidden");
    });
    // The next frame can arrive before React commits a queued state update.
    vi.spyOn(window, "requestAnimationFrame").mockImplementation(callback => {
      callback(0);
      return 1;
    });
    await act(async () => rerender(view("second.pdf")));
    expect(hiddenAtRelease).toBe("true");
  });

  it("ignores late paint and error events when the standby slot is reused at the same page number", async () => {
    const { standby, replacement, keepOriginal, onLoad, onReady, rerender, surface } = await scrolledPreview([2, 3]);
    const oldSecond = standby.viewer.getPageView(1);
    const oldThird = standby.viewer.getPageView(2);
    const latest = queuePdf(6, [3]);
    await act(async () => rerender(surface("latest.pdf")));
    expect(replacement.loadingTask.destroy).toHaveBeenCalledTimes(1);
    await pageEvent(standby, oldSecond);
    await pageEvent(standby, oldThird, { error: Error("superseded") });
    keepOriginal();
    expect(standby.docs.at(-1)).toBe(latest);
    expect(onLoad).toHaveBeenLastCalledWith({ loading: false, updating: true, error: null });
    await pageEvent(standby, standby.viewer.getPageView(2));
    await waitFor(() => expect(onReady).toHaveBeenCalledTimes(2));
    expect(standby.container.getAttribute("aria-hidden")).toBe("false");
    expect(latest.loadingTask.destroy).not.toHaveBeenCalled();
  });

  it.each(["initial", "repeated"])(
    "retains the newest PDF when a superseded %s layout extraction resolves late",
    async (phase) => {
      const original = queuePdf(1);
      const slower = queuePdf(2);
      const latest = queuePdf(3);
      let release!: () => void;
      const delayed = new Promise<null>((resolve) => { release = () => resolve(null); });
      if (phase === "repeated") slower.getDestinations.mockResolvedValueOnce(null);
      slower.getDestinations.mockReturnValueOnce(delayed);

      const onPages = vi.fn();
      const onReady = vi.fn();
      const ids = ["sample"];
      const surface = (pdfPath: string, layoutMapBlockIds = ids) => (
        <PdfJsSurface
          pdfPath={pdfPath}
          resetKey="draft"
          layoutMapBlockIds={layoutMapBlockIds}
          onPagesCountChange={onPages}
          onFirstVisualReady={onReady}
        />
      );
      const { rerender, unmount } = render(surface("original.pdf"));
      await waitFor(() => expect(onReady).toHaveBeenCalledTimes(1));
      pdfViewerMocks.viewerControl.holdPagesLoaded = phase === "repeated";
      rerender(surface("slower.pdf"));
      await waitFor(() => expect(slower.getDestinations).toHaveBeenCalledTimes(1));
      if (phase === "repeated") {
        // Trigger an extra layout extraction on the standby PDF, after paint.
        rerender(surface("slower.pdf", ["sample", "later"]));
        pdfViewerMocks.viewerControl.holdPagesLoaded = false;
        await act(async () => pdfViewerMocks.pendingPagesLoaded.shift()?.());
        await waitFor(() => expect(slower.getDestinations).toHaveBeenCalledTimes(2));
      }

      rerender(surface("latest.pdf"));
      await waitFor(() => expect(onReady).toHaveBeenCalledTimes(2));
      expect(slower.loadingTask.destroy).toHaveBeenCalledTimes(1);
      const publishedCount = onPages.mock.calls.length;
      await act(async () => release());

      const standby = pdfViewerMocks.viewerInstances[1];
      expect(standby.docs.at(-1)).toBe(latest);
      expect(standby.container.querySelectorAll(".page")).toHaveLength(3);
      expect(latest.loadingTask.destroy).not.toHaveBeenCalled();
      expect(onPages).toHaveBeenCalledTimes(publishedCount);
      expect(onPages).toHaveBeenLastCalledWith(3);
      expect(onPages).not.toHaveBeenCalledWith(2);
      expect(onReady).toHaveBeenCalledTimes(2);
      await waitFor(() => expect(original.loadingTask.destroy).toHaveBeenCalledTimes(1));
      unmount();
      expect(latest.loadingTask.destroy).toHaveBeenCalledTimes(1);
    }
  );

  it("does not clear a reused slot when the previous animation frame cleanup runs", async () => {
    const frames: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => frames.push(callback));
    const first = queuePdf(1);
    const second = queuePdf(2);
    const third = queuePdf(3);
    const onReady = vi.fn();
    const surface = (path: string) => <PdfJsSurface pdfPath={path} onFirstVisualReady={onReady} />;

    const { rerender } = render(surface("first.pdf"));
    await waitFor(() => expect(onReady).toHaveBeenCalledTimes(1));
    rerender(surface("second.pdf"));
    await waitFor(() => expect(onReady).toHaveBeenCalledTimes(2));
    const delayed = frames.splice(0);
    expect(delayed.length).toBeGreaterThan(0);
    pdfViewerMocks.viewerControl.holdPagesLoaded = true;
    rerender(surface("third.pdf"));
    await waitFor(() => expect(pdfViewerMocks.pendingPagesLoaded).toHaveLength(1));

    act(() => delayed.forEach(callback => callback(100)));
    expect(pdfViewerMocks.viewerInstances[0].docs.at(-1)).toBe(third);
    expect(first.loadingTask.destroy).toHaveBeenCalledTimes(1);
    expect(third.loadingTask.destroy).not.toHaveBeenCalled();
    await act(async () => pdfViewerMocks.pendingPagesLoaded.shift()?.());
    expect(onReady).toHaveBeenCalledTimes(3);
    act(() => frames.forEach(callback => callback(200)));
    expect(second.loadingTask.destroy).toHaveBeenCalledTimes(1);
    expect(third.loadingTask.destroy).not.toHaveBeenCalled();
  });
});
