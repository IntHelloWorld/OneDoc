import { AlertCircle, LoaderCircle, RefreshCw } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import type { StyleProfile } from "../../types/style";
import type { RenderStudioPagesRequest } from "../../types/studioCompare";
import { StudioWordPages, type StudioWordPageState } from "./studioWordPages";
import type { DirectSession } from "./useDirectStudioSession";
import { WordPageControls, WordTargetInspector } from "./WordTargetInspector";

interface CanvasProps {
  session?: DirectSession;
  profile: StyleProfile;
  headingNumberingMode?: string;
  view: "authoring" | "preview" | "reference";
  onReadyChange?(ready: boolean): void;
}

function Waiting({ message }: { message: string }) {
  return <div role="status" className="flex min-h-40 flex-1 items-center justify-center gap-2 bg-slate-100 text-sm text-slate-600">
    <LoaderCircle aria-hidden size={18} className="animate-spin text-blue-600" />
    {message}
  </div>;
}

export function DirectStudioCanvas(props: CanvasProps) {
  const { session } = props;
  if (!session) return <Waiting message="正在打开模板…" />;
  return <SessionCanvas key={session.sessionId} {...props} session={session} />;
}

function SessionCanvas({ session, view, profile, headingNumberingMode, onReadyChange }: CanvasProps & { session: DirectSession }) {
  const [state, setState] = useState<StudioWordPageState>({ status: "empty", stale: false });
  const [viewer] = useState(() => new StudioWordPages(setState));
  const revision = useRef(0);
  const mapping = useRef(false);
  const target = useRef(1);
  const reference = view === "reference";
  const preview = view === "preview";
  const source = "sourceDocKey" in session ? session.sourceDocKey : undefined;
  // Library metadata never affects print layout. Typing a name or description
  // should not send a Word job for every keystroke.
  const { name: _name, description: _description, category: _category, ...layout } = profile;
  const layoutKey = reference ? source : JSON.stringify([layout,headingNumberingMode]);

  function render(map: boolean) {
    const base = {
      sessionId: session.sessionId,
      revision: ++revision.current,
      expectedFieldRevision: session.fieldRevision,
      engine: "word" as const,
      timeoutMs: 120_000,
      ...(map ? { mapPages: [target.current] } : {}),
    };
    mapping.current = map;
    let request: RenderStudioPagesRequest;
    if (reference) {
      if (!source) throw Error("已保存的模板没有关联原稿。");
      request = { ...base, mode: "reference", documentId: source };
    } else {
      request = {
        ...base, mode: "authoring", documentId: session.draftDocKey,
        directDraft: { effectiveProfile: profile, ...(headingNumberingMode && { headingNumberingMode }) },
      };
    }
    void viewer.refresh(request, target.current);
  }

  useLayoutEffect(() => () => viewer.close(), [viewer]);
  useLayoutEffect(() => {
    if (reference && !source) {
      viewer.close();
      return;
    }
    // Do not start a second print job for React's discarded strict mount.
    let retired = false;
    queueMicrotask(() => {
      if (!retired) render(false);
    });
    return () => { retired = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewer, session.sessionId, session.fieldRevision, reference, layoutKey]);

  useLayoutEffect(() => {
    if (state.page) target.current = state.page.identity.pageNumber;
  }, [state.page]);

  useLayoutEffect(() => {
    // A preview normally shares the sheet already on screen. Retire a live
    // or pending hit map so its rectangles cannot outlive the editing view.
    if (preview && mapping.current) render(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preview]);

  const current = !reference && state.status === "ready" && !state.stale
    && state.page?.identity.mode === "authoring";
  useLayoutEffect(() => {
    onReadyChange?.(current);
    return () => onReadyChange?.(false);
  }, [current, onReadyChange]);

  if (reference && !source) return <div role="alert">已保存的模板没有关联原稿。</div>;
  const waiting = state.status === "empty" || state.status === "loading";
  const label = reference ? "Word 原稿" : preview ? "Word 模板预览" : "Word 模板页面";

  return <section data-testid="studio-direct-canvas" aria-label={label}
    className="flex min-h-0 min-w-0 flex-1 flex-col bg-slate-100">
    {waiting && !state.page
      ? <Waiting message={reference ? "正在读取 Word 原稿…" : "正在用 Word 排版模板…"} />
      : <>
        {state.error && <div role="alert" data-testid="studio-direct-render-error"
          className="flex max-h-40 items-start justify-center gap-2 overflow-auto border-b border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-950">
          <AlertCircle size={16} className="mt-0.5 shrink-0" aria-hidden />
          <span className="max-w-prose break-words">{state.stale && "当前显示的是上次排版。"}{state.error}</span>
          <button type="button" className="shrink-0 font-medium underline underline-offset-2" onClick={() => render(false)}>
            重试
          </button>
        </div>}
        <WordTargetInspector viewer={viewer} state={state} preview={preview}
          locate={() => render(true)}
          controls={<>
            <span className="mr-auto font-medium text-slate-600">{label}</span>
            {waiting && <span role="status" className="text-amber-800">正在更新，暂时显示上次排版</span>}
            <WordPageControls state={state} show={n => {
              target.current = n;
              void viewer.show(n);
            }} />
            <button type="button" data-testid="studio-word-refresh" aria-label="重新排版"
              title="重新排版" disabled={waiting}
              onClick={() => render(false)}
              className="rounded-md p-1.5 hover:bg-slate-100 disabled:opacity-40">
              <RefreshCw size={14} className={waiting ? "animate-spin" : ""} />
            </button>
          </>}
        />
      </>}
  </section>;
}
