import { RenderingStates, type PDFPageView } from "pdfjs-dist/web/pdf_viewer.mjs";
import type { ViewerSlot } from "./pdfSurfaceHelpers";

interface PagePaint {
  source: PDFPageView;
  cssTransform?: boolean;
  isDetailView?: boolean;
  error?: unknown;
}

// PDF.js marks a failed draw FINISHED as well. Watch from setDocument, since
// the restored location can reuse a page drawn during layout extraction.
export function trackStandbyPaint(slot: ViewerSlot, signal: AbortSignal) {
  const failures = new WeakMap<PDFPageView, Error>();
  const { eventBus, viewer } = slot;
  const onPaint = ({ source, cssTransform, isDetailView, error }: PagePaint) => {
    if (cssTransform || isDetailView) return;
    if (error) {
      failures.set(source, error instanceof Error ? error : new Error(String(error)));
    } else {
      failures.delete(source);
    }
  };
  eventBus.on("pagerendered", onPaint);
  const stop = () => {
    eventBus.off("pagerendered", onPaint);
    signal.removeEventListener("abort", stop);
  };
  signal.addEventListener("abort", stop, { once: true });

  // Use the same visibility calculation as the PDF.js rendering queue.
  // The viewer declares _getVisiblePages() as object in its public typings.
  const ready = () => {
    const { views } = viewer._getVisiblePages() as {
      views: Array<{ view: PDFPageView }>;
    };
    if (!views.length) return false;
    let finished = true;
    for (const { view } of views) {
      const failure = failures.get(view);
      if (failure) throw failure;
      if (view.renderingState !== RenderingStates.FINISHED ||
          !view.div.querySelector("canvas")) {
        finished = false;
      }
    }
    return finished;
  };

  let reset: (() => void) | undefined;

  function wait(visible: boolean, restore: () => void) {
    signal.throwIfAborted();
    // The bootstrap timeout can expire before PDF.js has built its pages.
    // A hidden comparison pane has no measurable viewport until it reopens.
    const measurable = visible && Boolean(viewer.getPageView(0));
    if (measurable) {
      restore();
      viewer.update();
      if (ready()) return Promise.resolve(true);
    }

    return new Promise<boolean>((resolve, reject) => {
      let timer: number | undefined;
      const dispose = () => {
        reset = undefined;
        window.clearTimeout(timer);
        eventBus.off("pagesinit", retry);
        eventBus.off("pagerendered", painted);
        eventBus.off("updateviewarea", check);
        signal.removeEventListener("abort", cancel);
      };
      const fail = (reason: unknown) => {
        dispose();
        reject(reason);
      };
      const retry = () => {
        dispose();
        resolve(false);
      };
      const cancel = () => fail(signal.reason);
      const check = () => {
        try {
          if (!ready()) return;
          dispose();
          resolve(true);
        } catch (error) {
          fail(error);
        }
      };
      const painted = (event: PagePaint) => {
        if (!event.cssTransform && !event.isDetailView) check();
      };
      reset = retry;
      signal.addEventListener("abort", cancel, { once: true });
      if (!visible) return;
      timer = window.setTimeout(
        () => fail(new Error("等待 PDF 可见页面绘制超时")),
        15000
      );
      if (!measurable) {
        eventBus.on("pagesinit", retry);
        return;
      }
      eventBus.on("pagerendered", painted);
      eventBus.on("updateviewarea", check);
    });
  }

  return { wait, stop, invalidate: () => reset?.() };
}
