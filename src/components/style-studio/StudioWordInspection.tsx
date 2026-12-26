import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { RefreshCw, X } from "lucide-react";
import type { StudioDraftSessionInfo } from "../../types/studioCompare";
import { WordPageControls, WordTargetInspector } from "./WordTargetInspector";
import { ModalDialog } from "../common/ModalDialog";
import { nextStudioPageRevision, StudioWordPages, type StudioWordPageState } from "./studioWordPages";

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
      <Inspection key={JSON.stringify([props.session.sessionId, props.session.sourceDocKey])} {...props} close={() => setOpen(false)} />, document.body
    )}
  </>;
}

const button = "inline-flex items-center gap-1 rounded px-2 py-1.5 text-slate-700 hover:bg-slate-100 disabled:opacity-40";

function Inspection({ session, fieldRevision, initialPage, close }: InspectionProps & { close(): void }) {
  const [view, setView] = useState<StudioWordPageState>({ status: "empty", stale: false });
  const [viewer] = useState(() => new StudioWordPages(setView));
  const mapping = useRef(false);
  const target = useRef(Math.max(1, initialPage));
  const loading = view.status === "loading";

  function refresh() {
    if (view.status === "failed") mapping.current = false;
    void viewer.refresh({
      ...(mapping.current && { mapPages: [target.current], timeoutMs: 120_000 }),
      mode: "reference", sessionId: session.sessionId, documentId: session.sourceDocKey,
      revision: nextStudioPageRevision(), expectedFieldRevision: fieldRevision, engine: "word",
    }, target.current);
  }
  function show(n: number) {
    mapping.current = false;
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

  useLayoutEffect(() => viewer.afterCommit(view), [viewer,view]);
  useLayoutEffect(() => {
    if (view.page) target.current = view.page.identity.pageNumber;
  }, [view.page]);

  return (
    <ModalDialog open layer="stacked" size="xl" onClose={close} ariaLabel="Word 单页查看"
      panelClassName="flex h-[90vh] flex-col text-sm">
      <header className="flex flex-wrap items-center gap-1 border-b border-slate-200 px-4 py-2">
        <h3 className="mr-auto font-medium text-slate-900">Word 参考范文 · 只读</h3>
        <WordPageControls state={view} show={show} />
        <button type="button" className={button} disabled={loading} data-testid="studio-word-refresh" onClick={refresh}>
          <RefreshCw size={14} className={loading ? "animate-spin" : ""} />
          {view.error ? (mapping.current ? "重新查看页面" : "重试") : "重新排版"}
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
      <WordTargetInspector viewer={viewer} state={view} locate={() => {
        mapping.current = true;
        refresh();
      }} />
    </ModalDialog>
  );
}
