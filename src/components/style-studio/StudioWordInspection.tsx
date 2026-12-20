import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ChevronLeft, ChevronRight, RefreshCw, X } from "lucide-react";
import type { StudioDraftSessionInfo } from "../../types/studioCompare";
import { ModalDialog } from "../common/ModalDialog";
import { StudioWordPages, type StudioWordPageState } from "./studioWordPages";

interface InspectionProps {
  session: StudioDraftSessionInfo;
  fieldRevision: number;
  initialPage: number;
}

export function StudioWordInspection(props: InspectionProps) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" data-testid="studio-word-inspect" onClick={() => setOpen(true)}
      className="shrink-0 cursor-pointer rounded px-1.5 py-1 text-blue-700 hover:bg-blue-50">
      Word 单页
    </button>
    {open && createPortal(
      <Inspection {...props} close={() => setOpen(false)} />, document.body
    )}
  </>;
}

const button = "inline-flex items-center gap-1 rounded px-2 py-1.5 text-slate-700 hover:bg-slate-100 disabled:opacity-40";

function Inspection({ session, fieldRevision, initialPage, close }: InspectionProps & { close(): void }) {
  const [view, setView] = useState<StudioWordPageState>({ status: "empty", stale: false });
  const [viewer] = useState(() => new StudioWordPages(setView));
  const raster = useRef<HTMLDivElement>(null);
  const target = useRef(Math.max(1, initialPage));
  const identity = view.page?.identity;
  const page = identity?.pageNumber ?? 0;
  const count = identity?.pageCount ?? 0;
  const loading = view.status === "loading";

  function refresh() {
    void viewer.refresh({
      mode: "reference", sessionId: session.sessionId, documentId: session.sourceDocKey,
      revision: fieldRevision, expectedFieldRevision: fieldRevision, engine: "word",
    }, target.current);
  }
  function show(n: number) {
    target.current = n;
    void viewer.show(n);
  }

  useEffect(() => {
    // Avoid launching a Word job for a mount immediately discarded by StrictMode.
    const timer = window.setTimeout(refresh, 0);
    return () => {
      window.clearTimeout(timer);
      viewer.close();
    };
  }, [viewer, session.sessionId, session.sourceDocKey, fieldRevision]);

  useLayoutEffect(() => {
    if (!raster.current || !view.page) return;
    const { canvas, identity } = view.page;
    canvas.className = "mx-auto block h-auto max-w-full bg-white shadow-md";
    canvas.style.width = canvas.width / 1.5 + "px";
    canvas.setAttribute("aria-label", "Word 参考范文第 " + identity.pageNumber + " 页");
    raster.current.replaceChildren(canvas);
    raster.current.scrollTop = 0;
    target.current = identity.pageNumber;
  }, [view.page]);

  return (
    <ModalDialog open layer="stacked" size="xl" onClose={close} ariaLabel="Word 单页查看"
      panelClassName="flex h-[90vh] flex-col text-sm">
      <header className="flex flex-wrap items-center gap-1 border-b border-slate-200 px-4 py-2">
        <h3 className="mr-auto font-medium text-slate-900">Word 参考范文 · 只读</h3>
        <button type="button" className={button} aria-label="上一页"
          disabled={view.status !== "ready" || page <= 1} onClick={() => show(page - 1)}>
          <ChevronLeft size={16} />
        </button>
        <form onSubmit={event => {
          event.preventDefault();
          const input = event.currentTarget.elements.namedItem("page") as HTMLInputElement;
          if (input.checkValidity()) show(input.valueAsNumber);
        }}>
          <input key={identity?.outputId} className="w-16 rounded border border-slate-200 px-1 py-1 text-center tabular-nums"
            data-testid="studio-word-current" aria-label="跳至页码" name="page" type="number" min={1} max={count}
            defaultValue={page || undefined} disabled={view.status !== "ready"} required />
          <span className="ml-2 tabular-nums">/ {count || "—"}</span>
        </form>
        <button type="button" className={button} aria-label="下一页"
          disabled={view.status !== "ready" || page >= count} onClick={() => show(page + 1)}>
          <ChevronRight size={16} />
        </button>
        <button type="button" className={button} disabled={loading} data-testid="studio-word-refresh" onClick={refresh}>
          <RefreshCw size={14} className={loading ? "animate-spin" : ""} />
          {view.error ? "重试" : "重新排版"}
        </button>
        <button type="button" className={button} aria-label="关闭单页查看" data-testid="studio-word-close" onClick={close}>
          <X size={17} />
        </button>
      </header>
      {(loading || view.error) && (
        <p role="status" className="border-b border-amber-100 bg-amber-50 px-4 py-2 text-xs text-amber-900">
          {view.stale && "当前显示的是上次排版的页面。"}
          {view.error ?? "正在生成 Word 页面…"}
        </p>
      )}
      <div data-testid="studio-word-raster" ref={raster} aria-busy={loading}
        className="min-h-0 flex-1 overflow-auto bg-slate-200 p-5" />
    </ModalDialog>
  );
}
