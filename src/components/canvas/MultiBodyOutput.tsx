import { useEffect, useRef, useState } from "react";
import { LoaderCircle, RefreshCw, X } from "lucide-react";
import {
  confirmSurface, currentOutput, outputError, prepareSurface, type OutputSurface, type OutputTicket,
} from "../../store/services/multiBodyOutput";
import { useAppStore } from "../../store/useAppStore";
import { ModalDialog } from "../common/ModalDialog";
import { PdfJsSurface } from "../pdf/PdfJsSurface";
import { printWordPages } from "./multiBodyPrint";

const state = useAppStore.getState;

/** Mounted by App so a change to an ordinary document also tears down the
 * print frame and prevents a deferred call from reaching the next window. */
export function MultiBodyOutput() {
  const ticket = useAppStore(s => s.multiBodyOutput);
  const active = useAppStore(currentOutput);
  useEffect(() => {
    if (ticket && !active) state().closeMultiBodyOutput(ticket);
  }, [ticket, active]);
  if (!active) return null;
  if (active.format === "preview") return <WordPreview key={active.id} ticket={active} />;
  return <OutputStatus key={active.id} ticket={active} />;
}

function OutputStatus({ ticket }: { ticket: OutputTicket }) {
  const print = ticket.format === "print";
  useEffect(() => {
    if (!print) return;
    const controller = new AbortController();
    const { signal } = controller;
    const current = () => !signal.aborted && currentOutput(state()) === ticket;
    async function run() {
      // React can retire this request during the initial effect cleanup.
      await Promise.resolve();
      if (!current()) return;
      try {
        const surface = await prepareSurface(state, ticket);
        if (!current()) return;
        await printWordPages(surface, signal, current, () => confirmSurface(state, ticket, surface.renderId));
      } catch (error) {
        if (current()) state().showToast("error", "无法打印，" + outputError(error));
      } finally {
        if (current()) state().closeMultiBodyOutput(ticket);
      }
    }
    void run();
    return () => controller.abort();
  }, [print, ticket]);
  return (
    <div role="status" className="fixed bottom-6 right-6 z-40 flex items-center gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm text-slate-700 shadow-lg">
      <LoaderCircle className="animate-spin text-blue-600" size={16} />
      {print ? "正在准备打印页面…" : ticket.format === "pdf" ? "正在导出 PDF…" : "正在导出 Word 文档…"}
      {print && <button type="button" className="text-blue-700" onClick={() => state().closeMultiBodyOutput(ticket)}>
        取消
      </button>}
    </div>
  );
}

function WordPreview({ ticket }: { ticket: OutputTicket }) {
  const [surface, setSurface] = useState<OutputSurface>();
  const [error, setError] = useState("");
  const [ready, setReady] = useState(false);
  const [page, setPage] = useState(1);
  const count = useRef(0);
  const live = useRef(false);
  const close = () => state().closeMultiBodyOutput(ticket);
  const current = () => live.current && currentOutput(state()) === ticket;

  useEffect(() => {
    let disposed = false;
    live.current = true;
    async function load() {
      await Promise.resolve();
      if (disposed || !live.current || currentOutput(state()) !== ticket) return;
      try {
        const result = await prepareSurface(state, ticket);
        if (!disposed && currentOutput(state()) === ticket) setSurface(result);
      } catch (problem) {
        if (!disposed && currentOutput(state()) === ticket) setError(outputError(problem));
      }
    }
    void load();
    return () => {
      disposed = true;
      live.current = false;
    };
  }, [ticket]);

  async function confirm() {
    if (!current() || !surface) return;
    if (count.current !== surface.pages) {
      setError("PDF 页数与 Word 输出不一致，请重新预览。");
      return;
    }
    try {
      await confirmSurface(state, ticket, surface.renderId);
      if (current()) setReady(true);
    } catch (problem) {
      if (current()) setError(outputError(problem));
    }
  }

  return (
    <ModalDialog open onClose={close} ariaLabel="Word 预览" size="full">
      <div data-testid="multi-body-preview" data-ready={ready && !error}
        data-pages={surface?.pages} data-render-id={surface?.renderId}
        className="flex h-[88vh] flex-col">
        <div className="flex items-center gap-4 border-b border-slate-200 px-5 py-3 text-sm">
          <span className="mr-auto font-medium">Word 预览</span>
          {surface && ready && !error &&
            <span className="tabular-nums text-slate-600">第 {page} 页，共 {surface.pages} 页</span>}
          <button type="button" aria-label="关闭预览" title="关闭预览" onClick={close}
            className="rounded p-1.5 text-slate-600 hover:bg-slate-100"><X size={17} /></button>
        </div>
        <div className="relative min-h-0 flex-1 bg-slate-100">
          {error ? (
            <div role="alert" className="mx-auto flex h-full max-w-lg flex-col items-center justify-center gap-3 p-6 text-sm">
              <p className="font-medium text-slate-900">无法显示 Word 预览</p>
              <p className="break-all text-slate-700">{error}</p>
              <button type="button" onClick={() => state().requestMultiBodyOutput("preview")}
                className="flex items-center gap-1 rounded-md bg-blue-600 px-4 py-2 text-white hover:bg-blue-700">
                <RefreshCw size={14} />重新预览
              </button>
            </div>
          ) : <>
            {!ready && <div role="status" className="absolute inset-0 flex items-center justify-center gap-2 text-sm text-slate-600">
              <LoaderCircle size={16} className="animate-spin text-blue-600" />正在准备 Word 预览…
            </div>}
            {surface && <div className="h-full" style={{ opacity: ready ? 1 : 0 }} inert={!ready}>
              <PdfJsSurface pdfPath={null} pdfData={surface.bytes} resetKey={surface.renderId}
                onCurrentPageChange={setPage} onPagesCountChange={n => { count.current = n; }}
                onLoadStateChange={({ error }) => { if (error && current()) setError(error); }}
                onFirstVisualReady={() => void confirm()} />
            </div>}
          </>}
        </div>
      </div>
    </ModalDialog>
  );
}
