// @vitest-environment happy-dom
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pdfViewerMocks, resetPdfViewerMocks } from "../../__tests__/helpers/pdfViewerMocks";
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

function queuePdf(numPages: number) {
  const doc = {
    numPages,
    loadingTask: { destroy: vi.fn(async () => {}) },
    getDestinations: vi.fn(async (): Promise<null> => null),
  };
  pdfViewerMocks.docLoadQueue.push({ promise: Promise.resolve(doc) });
  return doc;
}

describe("PdfJsSurface standby slot ownership", () => {
  beforeEach(resetPdfViewerMocks);
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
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
