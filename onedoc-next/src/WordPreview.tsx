import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { PDFDocumentProxy, RenderTask } from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import {
  ArrowLeftRight, Check, ChevronLeft, ChevronRight, FileSearch, LoaderCircle, Maximize,
  RefreshCw, TriangleAlert,
} from "lucide-react";
import { renderWord, type WordPrint } from "./desktop";
import type { Document } from "./model";
import { useDelivery, type DeliveryTarget } from "./WordDelivery";
import "./word-preview.css";

type Snapshot = { source: Document; print: WordPrint; serial: number };
type Job =
  | { phase: "idle" }
  | { phase: "rendering"; source: Document; candidate?: Snapshot }
  | { phase: "failed" | "unavailable"; source: Document; message: string };

function describe(error: unknown): string {
  if (error instanceof Error) return error.message;
  return typeof error === "string" ? error : "无法生成预览，请检查文档和页面设置。";
}

// Sources are immutable. Invalidate even a late A result after switching A → B → A.
export function useWordPreview(source: Document) {
  const serial = useRef(0);
  const [prior, setSnapshot] = useState<Snapshot>();
  const snapshot = prior?.source.id === source.id ? prior : undefined;
  const [job, setJob] = useState<Job>({ phase: "idle" });

  useLayoutEffect(() => {
    setJob(current => current.phase === "idle" ? current : { phase: "idle" });
    return () => { serial.current++; };
  }, [source]);

  async function refresh() {
    const ticket = ++serial.current;
    setJob({ phase: "rendering", source });
    try {
      const print = await renderWord(source);
      if (ticket !== serial.current) return;
      setJob({ phase: "rendering", source, candidate: { source, print, serial: ticket } });
    } catch (error) {
      if (ticket !== serial.current) return;
      const message = describe(error);
      const unavailable = message.startsWith("[WORD_UNAVAILABLE]");
      setJob({
        phase: unavailable ? "unavailable" : "failed",
        source,
        message: unavailable ? message.slice("[WORD_UNAVAILABLE]".length).trim() : message,
      });
    }
  }

  // A valid response may still fail to paint. Keep the prior sheet mounted until then.
  const candidate = job.phase === "rendering" && job.source === source ? job.candidate : undefined;
  function complete(result: Snapshot, error?: string) {
    if (result !== candidate || result.serial !== serial.current) return;
    if (error !== undefined) {
      setJob({ phase: "failed", source, message: "页面显示失败，" + error });
    } else {
      setSnapshot(result);
      setJob({ phase: "idle" });
    }
  }

  const running = job.phase !== "idle" && job.source === source;
  const phase = running ? job.phase
    : !snapshot ? "empty" : snapshot.source === source ? "ready" : "stale";
  const message = running && "message" in job ? job.message : "";
  return { phase, message, snapshot, candidate, complete, refresh } as const;
}

type Preview = ReturnType<typeof useWordPreview>;

function PdfPage({ pdf, onResult }: { pdf: string; onResult: (error?: string) => void }) {
  const [file, setFile] = useState<PDFDocumentProxy>();
  const [error, setError] = useState("");
  const [page, setPage] = useState(1);
  const [visible, setVisible] = useState(0);
  const [zoom, setZoom] = useState<"fit" | "whole" | "actual">("fit");
  const surface = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let disposed = false;
    let task: ReturnType<typeof import("pdfjs-dist").getDocument> | undefined;
    async function load() {
      const reader = await import("pdfjs-dist");
      if (disposed) return;
      reader.GlobalWorkerOptions.workerSrc = workerUrl;
      const raw = atob(pdf);
      const bytes = new Uint8Array(raw.length);
      for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
      task = reader.getDocument({ data: bytes, useWasm: false, useSystemFonts: true });
      const document = await task.promise;
      if (!disposed) setFile(document);
    }
    load().catch(reason => { if (!disposed) setError(describe(reason)); });
    return () => {
      disposed = true;
      void task?.destroy().catch(reason => console.error("PDF cleanup failed", reason));
    };
  }, [pdf]);

  useEffect(() => {
    if (!file) return;
    let disposed = false;
    let paint: RenderTask | undefined;
    if (page === visible) return;
    setError("");
    async function draw(document: PDFDocumentProxy) {
      const sheet = await document.getPage(page);
      if (disposed) return;
      const canvas = window.document.createElement("canvas");
      const viewport = sheet.getViewport({ scale: 2.4 });
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      canvas.style.setProperty("--page-width", (viewport.width * 96 / (72 * 2.4)) + "px");
      canvas.setAttribute("aria-label", "Word 预览第 " + page + " 页");
      paint = sheet.render({ canvas, viewport });
      await paint.promise;
      if (disposed) return;
      const element = surface.current!;
      element.replaceChildren(canvas);
      element.scrollTop = 0;
      setVisible(page);
    }
    draw(file).catch(reason => {
      if (disposed) return;
      if (visible) setPage(visible);
      setError(describe(reason));
    });
    return () => {
      disposed = true;
      paint?.cancel();
    };
  }, [file, page, visible]);

  useLayoutEffect(() => {
    if (error) onResult(error);
    else if (visible) onResult();
  }, [error, visible, onResult]);

  if (error && !visible) return <div className="word-empty" role="alert">
    <TriangleAlert /><strong>页面显示失败</strong>{error}
  </div>;
  return <>
    <div className="word-surface" data-zoom={zoom} ref={surface}
      data-page={visible} aria-busy={page !== visible} />
    {error && <p role="alert" className="word-warning">翻页失败，仍在显示第 {visible} 页。{error}</p>}
    <div className="word-pages">
      {!error && page !== visible && <span role="status"><LoaderCircle className="spin" size={15} />正在显示页面</span>}
      {file && visible > 0 && <>
        <button aria-label="上一页" disabled={visible === 1 || page !== visible} onClick={() => setPage(visible - 1)}>
          <ChevronLeft size={17} />
        </button>
        <span aria-live="polite">第 {visible} 页 / 共 {file.numPages} 页</span>
        <button aria-label="下一页" disabled={visible === file.numPages || page !== visible}
          onClick={() => setPage(visible + 1)}>
          <ChevronRight size={17} />
        </button>
        <button aria-label="原始大小" title="按 100% 显示" aria-pressed={zoom === "actual"}
          onClick={() => setZoom(zoom === "actual" ? "fit" : "actual")}>100%</button>
        <button onClick={() => setZoom(zoom === "fit" ? "whole" : "fit")}>
          {zoom === "fit" ? <Maximize size={15} /> : <ArrowLeftRight size={15} />}
          {zoom === "fit" ? "整页" : "适合宽度"}
        </button>
      </>}
    </div>
  </>;
}

const notices = {
  empty: "尚未预览", rendering: "Word 正在排版", ready: "预览已更新",
  stale: "排版已过期", unavailable: "Word 不可用", failed: "刷新失败",
};

export function WordPreview({ preview, disabled = false, delivery }: {
  preview: Preview; disabled?: boolean; delivery?: DeliveryTarget;
}) {
  const { snapshot, candidate, refresh, message } = preview;
  const [broken, setBroken] = useState<number>();
  const [painted, setPainted] = useState<number>();
  const phase = snapshot && broken === snapshot.serial && preview.phase === "ready"
    ? "failed" : preview.phase;
  const emptyDraft = delivery?.document.blocks.length === 0;
  const busy = phase === "rendering";
  const warning = phase === "stale" || phase === "unavailable" || phase === "failed";
  const fonts = snapshot?.print.missingFonts;
  const { buttons, feedback } = useDelivery(delivery, snapshot,
    !emptyDraft && !disabled && phase === "ready" && painted === snapshot?.serial,
  );
  return <section className="word-preview" data-phase={phase} aria-label="Word 页面">
    <div className="word-status">
      <span role="status">
        {busy ? <LoaderCircle className="spin" size={16} /> :
          warning ? <TriangleAlert size={16} /> :
          phase === "ready" ? <Check size={16} /> : <FileSearch size={16} />}
        {notices[phase]}
      </span>
      {snapshot && <span className="print-source">
        {phase !== "ready" && "上次预览 · "}{snapshot.source.template.name}
      </span>}
      <button data-action="refresh" className={delivery ? "secondary" : "primary"} disabled={emptyDraft || busy || disabled}
        onClick={() => void refresh()}><RefreshCw size={15} />刷新预览</button>
      {buttons}
    </div>
    {feedback}
    {emptyDraft && <p className="word-warning" role="alert">正文为空，请返回「编辑正文」添加内容。</p>}
    {message && <p className="word-warning" role="alert">{message}</p>}
    {fonts && fonts.length > 0 && <p className="word-warning" role="alert">
      {phase === "ready" ? "缺少字体" : "上次预览缺少字体"} {fonts.join("、")}。Word 可能会替换字体，请安装或更换后刷新。
    </p>}
    {[snapshot, candidate].map(sheet => sheet && (
      <div key={sheet.serial} style={{ display: sheet === candidate ? "none" : "contents" }}>
        <PdfPage pdf={sheet.print.pdf} onResult={error => {
          if (!error) setPainted(sheet.serial);
          if (sheet === candidate) preview.complete(sheet, error);
          else if (error) setBroken(sheet.serial);
          else if (sheet.serial === broken) setBroken(undefined);
        }} />
      </div>
    ))}
    {!snapshot && !emptyDraft && <div className="word-empty">
          {busy ? <LoaderCircle className="spin" size={34} /> : <FileSearch size={36} />}
          <strong>{busy ? "正在生成 Word 页面…" : "在这里检查 Word 排版"}</strong>
          {!busy && <p>点击“刷新预览”，使用本机 Microsoft Word 查看分页与格式。</p>}
        </div>}
  </section>;
}
