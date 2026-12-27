import { getDocument } from "pdfjs-dist";
import type { OutputSurface } from "../../store/services/multiBodyOutput";

function active(signal: AbortSignal, current: () => boolean) {
  if (signal.aborted || !current()) throw new Error("打印已取消，文档版本或当前窗口已变化。");
}

/** The parent WebView contains the editor, navigation and possibly a review.
 * Print only a new same-origin document populated with the approved pages. */
export async function printWordPages(
  surface: OutputSurface, signal: AbortSignal, current: () => boolean, confirm: () => Promise<void>
): Promise<void> {
  active(signal, current);
  const frame = document.createElement("iframe");
  frame.dataset.testid = "multi-body-print-frame";
  frame.setAttribute("title", "Word 打印页面");
  frame.setAttribute("aria-hidden", "true");
  frame.setAttribute("sandbox", "allow-same-origin allow-modals");
  frame.style.cssText = "position:fixed;top:0;left:-200vw;width:100vw;height:100vh;border:0;pointer-events:none";
  frame.tabIndex = -1;
  document.body.appendChild(frame);
  const target = frame.contentWindow;
  const doc = frame.contentDocument;
  let loading: ReturnType<typeof getDocument> | undefined;
  const close = () => frame.remove();
  signal.addEventListener("abort", close, { once: true });
  const check = () => {
    active(signal, current);
    if (!frame.isConnected || frame.contentWindow !== target || frame.contentDocument !== doc) {
      throw new Error("打印页面已关闭或更改。");
    }
  };
  try {
    if (!target || !doc || typeof target.print !== "function") throw new Error("当前窗口不支持打印。");
    const style = doc.createElement("style");
    style.textContent = [
      "@page { margin:0 }",
      "html,body { margin:0; padding:0; line-height:0; print-color-adjust:exact }",
      "canvas { display:block; break-inside:avoid }",
      "canvas:not(:last-child) { break-after:page }",
    ].join("\n");
    doc.head.appendChild(style);
    loading = getDocument({ data: surface.bytes, stopAtErrors: true });
    const pdf = await loading.promise;
    check();
    if (pdf.numPages !== surface.pages) throw new Error("打印页数与 Word 输出不一致。");

    for (let n = 1; n <= pdf.numPages; n++) {
      const page = await pdf.getPage(n);
      check();
      const size = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: 2 });
      if (!(size.width > 0 && size.height > 0)) throw new Error("打印页面尺寸无效。");
      // PDF.js registers embedded fonts in the main document. Paint there
      // offscreen, then let the print frame adopt the completed canvas.
      const canvas = document.createElement("canvas");
      canvas.dataset.pageNumber = String(n);
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      const dimensions = size.width + "pt " + size.height + "pt";
      style.append("\n@page word" + n + " { size:" + dimensions + "; margin:0 }");
      canvas.style.cssText = "page:word" + n + ";width:" + size.width + "pt;height:" + size.height + "pt";
      const render = page.render({ canvas, viewport, intent: "print" });
      const cancel = () => render.cancel();
      signal.addEventListener("abort", cancel, { once: true });
      try {
        await render.promise;
        check();
        doc.body.appendChild(canvas);
      } finally {
        signal.removeEventListener("abort", cancel);
        page.cleanup();
      }
    }

    // Let the isolated layout settle before the native pin check. There is
    // deliberately no yield between the last identity check and print().
    frame.dataset.printReady = "true";
    await new Promise<void>(resolve => window.setTimeout(resolve, 60));
    check();
    await confirm();
    check();
    if (doc.body.children.length !== surface.pages ||
        Array.from(doc.body.children).some((page, i) => page.tagName !== "CANVAS" ||
          page.getAttribute("data-page-number") !== String(i + 1))) {
      throw new Error("打印页面不完整，已取消打印。");
    }
    target.print();
  } finally {
    signal.removeEventListener("abort", close);
    close();
    await loading?.destroy();
  }
}
