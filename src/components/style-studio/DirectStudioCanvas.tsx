import { AlertCircle, LoaderCircle, RefreshCw } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import type { StudioDirectChanges, StudioDirectContent, StudioDirectOperation, StudioFieldOccurrence } from "../../types/studioPageMap";
import type { StyleProfile } from "../../types/style";
import { inspectStudioSourceFormat } from "../../lib/tauri";
import type { DirectStyleChange } from "./directStyleCapture";
import type { RenderStudioPagesRequest, StudioDirectDraft } from "../../types/studioCompare";
import { PAGE_LIMIT, selectionPages, StudioWordPages, type StudioWordPageState } from "./studioWordPages";
import { locateField, type FieldLocation } from "./directFieldLocation";
import type { RangeRestore } from "./useDirectStudioControls";
import type { DirectSession } from "./useDirectStudioSession";
import { WordPageControls, WordTargetInspector } from "./WordTargetInspector";

export interface DirectPageSource {
  content: StudioDirectContent;
  current(): boolean;
}

interface CanvasProps {
  onPageSource?(source?: DirectPageSource): void;
  session?: DirectSession;
  profile: StyleProfile;
  headingNumberingMode?: string;
  view: "authoring" | "preview" | "reference";
  onReadyChange?(ready: boolean): void;
  changes?: StudioDirectChanges;
  restoreId?: string;
  restoreRange?: RangeRestore;
  disabled?: boolean;
  onOpenChange?(open: boolean): void;
  onApplyStyle?(id: string, change: DirectStyleChange, inspected: StyleProfile): void;
  onCommit?(content: StudioDirectContent, operation: StudioDirectOperation, range?: RangeRestore): void;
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

function SessionCanvas({
  session, view, profile, headingNumberingMode, onReadyChange, onPageSource, onCommit, onApplyStyle, onOpenChange, changes, restoreId, restoreRange, disabled,
}: CanvasProps & { session: DirectSession }) {
  const [state, setState] = useState<StudioWordPageState>({ status: "empty", stale: false });
  const [location, setLocation] = useState<FieldLocation>();
  const [viewer] = useState(() => new StudioWordPages(setState));
  const revision = useRef(0);
  const mapping = useRef(false);
  const restoreRevision = useRef<number | undefined>(undefined);
  const lastChanges = useRef(changes);
  const lastLayout = useRef<string>(undefined);
  const printed = useRef<StudioDirectDraft>(undefined);
  const inspection = useRef<{ state: StudioWordPageState; id: string; profile?: StyleProfile }>(undefined);
  const active = useRef<StudioWordPageState | undefined>(undefined);
  const target = useRef(1);
  const [visible, setVisible] = useState(1);
  const reference = view === "reference";
  const preview = view === "preview";
  const previewing = useRef(preview);
  useLayoutEffect(() => { previewing.current = preview; }, [preview]);
  const authoredChanges = reference ? undefined : changes;
  const source = "sourceDocKey" in session ? session.sourceDocKey : undefined;
  // Library metadata never affects print layout. Typing a name or description
  // should not send a Word job for every keystroke.
  const { name: _name, description: _description, category: _category, ...layout } = profile;
  const layoutKey = reference ? source : JSON.stringify([layout,headingNumberingMode]);

  const directDraft: StudioDirectDraft = {
    effectiveProfile: profile, ...(headingNumberingMode && { headingNumberingMode }),
    ...(changes && { changes }),
  };

  async function render(map: boolean, start = target.current, count = state.page?.identity.pageCount, restore = false) {
    setLocation(undefined);
    if (map && !count) throw Error("需要先获取 Word 页数");
    const base = {
      sessionId: session.sessionId,
      revision: ++revision.current,
      expectedFieldRevision: session.fieldRevision,
      engine: "word" as const,
      timeoutMs: 120_000,
      ...(map ? { mapPages: selectionPages(start, count!) } : {}),
    };
    // Only an edit-triggered map may reselect a surviving ID. A later page
    // request can overlap that map and must still honor explicit navigation.
    restoreRevision.current = map && restore ? base.revision : undefined;
    mapping.current = map;
    let request: RenderStudioPagesRequest;
    if (reference) {
      if (!source) throw Error("已保存的模板没有关联原稿。");
      request = { ...base, mode: "reference", documentId: source };
    } else {
      request = {
        ...base, mode: "authoring", documentId: session.draftDocKey,
        directDraft,
      };
    }
    // Metadata can change without pagination. Inspect using the exact
    // request Word printed, then apply to the current metadata in history.
    printed.current = reference ? undefined : directDraft;
    await viewer.refresh(request, start, map);
    if (revision.current === base.revision && viewer.state.status === "ready") return viewer.state.page;
  }

  useLayoutEffect(() => () => viewer.close(), [viewer]);
  useLayoutEffect(() => {
    if (reference && !source) {
      viewer.close();
      return;
    }
    // Do not start a second print job for React's discarded strict mount.
    let retired = false;
    queueMicrotask(async () => {
      if (retired) return;
      const edited = lastChanges.current !== changes ||
        (lastLayout.current !== undefined && lastLayout.current !== layoutKey && !!restoreId);
      lastChanges.current = changes;
      lastLayout.current = layoutKey;
      if (!edited || view !== "authoring") {
        await render(false);
        return;
      }
      // The former page count may no longer exist. Page one is the only
      // safe speculative map. Re-measure a wider window after a page split.
      const single = state.page?.identity.pageCount === 1;
      // A forward drag can end on a later visible page. Start with the
      // previous window, then verify both endpoint IDs on the fresh map.
      const origin = restoreRange?.firstPage ?? target.current;
      const page = await render(single, single ? 1 : origin, undefined, true);
      if (retired || !page || (single && page.identity.pageCount === 1)
          || !viewer.state.directContent?.blocks.length || previewing.current) return;
      const { pageCount, pageNumber } = page.identity;
      const start = Math.max(1, Math.min(pageNumber, pageCount - PAGE_LIMIT + 1));
      await render(true, start, pageCount, true);
    });
    return () => { retired = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewer, session.sessionId, session.fieldRevision, reference, layoutKey, authoredChanges]);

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

  const content = state.directContent;
  const editable = current && !preview && !disabled && lastChanges.current === changes && lastLayout.current === layoutKey;
  useLayoutEffect(() => {
    active.current = editable ? state : undefined;
    return () => { active.current = undefined; };
  }, [editable, state, changes, layoutKey]);

  useLayoutEffect(() => {
    if (!editable || !content?.settings || !onPageSource) return;
    onPageSource({ content, current: () => active.current === state && viewer.state === state });
    return () => onPageSource(undefined);
  }, [editable, content, state, onPageSource, viewer]);

  function styleTarget(index: number, id: string) {
    const sheet = state.railWindow;
    const owner = sheet?.rail.units.find(u => u.complete && u.owner.blockId === id)?.owner;
    if (!onApplyStyle || !sheet || !content || !state.page || active.current !== state || viewer.state !== state
        || !viewer.isLive(sheet) || content.blocks[index]?.id !== id || owner?.zone !== "editable"
        || owner.unit?.ordinal !== index) throw Error("当前页面已更新，请重新选择。");
    return { childIdx: owner.childIndex, inputSha256: state.page.identity.inputSha256, baseHash: content.baseHash };
  }

  async function inspect(index: number, id: string, childIdx: number, runIndex?: number) {
    const target = styleTarget(index, id);
    if (!printed.current || target.childIdx !== childIdx) throw Error("当前选择已改变，请重新定位。");
    const pending: NonNullable<typeof inspection.current> = { id, state };
    inspection.current = pending;
    const report = await inspectStudioSourceFormat({
      sessionId: session.sessionId,
      target: { ...target, index, id, kind: "direct", draft: printed.current },
      ...(runIndex !== undefined && { runIndex }),
    });
    styleTarget(index, id);
    if (inspection.current !== pending || report.childIdx !== childIdx || report.runIndex !== runIndex ||
        !report.effectiveProfile) throw Error("格式检查结果已失效，请重新选择。");
    pending.profile = report.effectiveProfile;
    return report;
  }

  function apply(index: number, id: string, change: DirectStyleChange) {
    styleTarget(index, id);
    const reviewed = inspection.current;
    if (!onApplyStyle || !reviewed?.profile || reviewed.state !== state || reviewed.id !== id) {
      throw Error("请先检查当前段落或图片的格式。");
    }
    onApplyStyle(id, change, reviewed.profile);
    active.current = undefined;
  }

  function locate(at: StudioFieldOccurrence) {
    if (active.current !== state || viewer.state !== state || !state.railWindow || !viewer.isLive(state.railWindow)) {
      throw Error("当前页面已更新，请重新选择。");
    }
    // Wait for the field dialog to release its modal focus and gesture lock.
    requestAnimationFrame(async () => {
      if (active.current !== state || viewer.state !== state) return;
      const found = await locateField(state,at,async (start,count) => {
        if (await render(true,start,count)) return viewer.state;
      });
      if (found && found.state === viewer.state && !previewing.current) setLocation(found);
    });
  }

  function commit(operation: StudioDirectOperation, range?: readonly [string, string]) {
    if (!onCommit || !content || active.current !== state || viewer.state !== state
        || (operation.type !== "first" && (!state.railWindow || !viewer.isLive(state.railWindow)))) {
      throw Error("当前页面已更新，请重新选择。");
    }
    const firstPage = state.railWindow?.pages[0].identity.pageNumber;
    if ((operation.type === "setFixed" || operation.type === "setExamples") && (!range || !firstPage)) {
      throw Error("请重新选择完整范围。");
    }
    onCommit(content, operation, range && firstPage ? { ids: range, firstPage } : undefined);
    active.current = undefined;
  }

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
          location={location?.state === state ? location : undefined}
          editor={current && !preview && onCommit && content && (state.railWindow || !content.blocks.length)
            ? {
              content, commit, locate, onOpenChange, disabled: !editable,
              style: onApplyStyle ? { profile, headingMode: headingNumberingMode, inspect, apply } : undefined,
              ...(state.page?.identity.revision === restoreRevision.current && { restoreId, restoreRange: restoreRange?.ids }),
            } : undefined}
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
        {location?.state === state && !location.range && !preview && <p role="alert"
          className="border-t border-amber-200 bg-amber-50 px-3 py-2 text-center text-xs text-amber-900">
          当前排版无法确认完整位置，请从目标前一页重新定位。
        </p>}
        {view === "authoring" && state.status === "ready" && !state.railWindow && content?.blocks.length !== 0 &&
          <div className="border-t border-slate-200 bg-white px-2 py-1.5 text-center text-xs text-slate-500">
            点击「选择段落和文字」，在页边拖动可选中整段或整表
          </div>}
      </>}
  </section>;
}
