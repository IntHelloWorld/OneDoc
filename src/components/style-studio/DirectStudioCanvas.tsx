import { AlertCircle, LoaderCircle, RefreshCw } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import type { StyleProfile } from "../../types/style";
import type { RenderStudioPagesRequest } from "../../types/studioCompare";
import { selectionPages, StudioWordPages, type StudioWordPageState } from "./studioWordPages";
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
  const [visible, setVisible] = useState(1);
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
      ...(map ? { mapPages: selectionPages(target.current, state.page!.identity.pageCount) } : {}),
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
    void viewer.refresh(request, target.current, map);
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
    if (state.page) {
      target.current = state.page.identity.pageNumber;
      setVisible(target.current);
    }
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
          onVisible={n => {
            target.current = n;
            setVisible(n);
          }}
          controls={<>
            <span className="mr-auto font-medium text-slate-600">{label}</span>
            {waiting && <span role="status" className="text-amber-800">正在更新，暂时显示上次排版</span>}
            <WordPageControls state={state} visible={state.railWindow && visible} show={n => {
              target.current = n;
              if (state.railWindow && !state.railWindow.pages.some(p => p.identity.pageNumber === n)) {
                render(true);
              } else {
                void viewer.show(n);
              }
            }} />
            {state.railWindow
              && state.railWindow.pages.at(-1)!.identity.pageNumber < state.page!.identity.pageCount &&
              <button type="button" data-testid="studio-word-remap" onClick={() => render(true)}
                disabled={visible === state.railWindow.pages[0].identity.pageNumber}
                className="rounded px-2 py-1 text-blue-700 hover:bg-blue-50 disabled:text-slate-400">
                从本页起重新定位
              </button>}
            <button type="button" data-testid="studio-word-refresh" aria-label="重新排版"
              title="重新排版" disabled={waiting}
              onClick={() => render(false)}
              className="rounded-md p-1.5 hover:bg-slate-100 disabled:opacity-40">
              <RefreshCw size={14} className={waiting ? "animate-spin" : ""} />
            </button>
          </>}
        />
        {view === "authoring" && state.status === "ready" &&
          <div className="border-t border-slate-200 bg-white px-2 py-1.5 text-center text-xs text-slate-500">
            {state.railWindow
              ? "在页边拖动选择整段或整表，按住 Shift 单击可扩选，按 Esc 取消"
              : "点击「选择段落和文字」，在页边拖动可选中整段或整表"}
          </div>}
      </>}
  </section>;
}
