import { AlertCircle, CheckCircle2, LoaderCircle, RefreshCw, X } from "lucide-react";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { StudioDirectChanges, StudioDirectContent, StudioDirectOperation, StudioFieldOccurrence } from "../../types/studioPageMap";
import type { StyleProfile } from "../../types/style";
import { inspectStudioSourceFormat } from "../../lib/tauri";
import type { CellOperation } from "./directCellPlan";
import type { DirectStyleChange } from "./directStyleCapture";
import type { RenderStudioPagesRequest, StudioDirectDraft, StudioPageMode } from "../../types/studioCompare";
import { nextStudioPageRevision, PAGE_LIMIT, StudioWordPages, type StudioWordPageState } from "./studioWordPages";
import { locateField, type FieldLocation } from "./directFieldLocation";
import type { RangeRestore } from "./useDirectStudioControls";
import type { DirectSession } from "./useDirectStudioSession";
import { wordPageLabels } from "./WordRailPage";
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
  view: StudioPageMode;
  onReadyChange?(ready: boolean): void;
  changes?: StudioDirectChanges;
  restoreId?: string;
  restoreRange?: RangeRestore;
  disabled?: boolean;
  onOpenChange?(open: boolean): void;
  onApplyStyle?(id: string, change: DirectStyleChange, inspected: StyleProfile): void;
  onCommitCells?(content: StudioDirectContent, operations: CellOperation[]): void;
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
  session, view, profile, headingNumberingMode, onReadyChange, onPageSource, onCommit, onCommitCells, onApplyStyle, onOpenChange, changes, restoreId, restoreRange, disabled,
}: CanvasProps & { session: DirectSession }) {
  const [result, setState] = useState<StudioWordPageState>({ status: "empty", stale: false });
  const [location, setLocation] = useState<FieldLocation>();
  const [viewer] = useState(() => new StudioWordPages(setState));
  const revision = useRef(0);
  const lastView = useRef(view);
  const restoreRevision = useRef<number | undefined>(undefined);
  const lastChanges = useRef(changes);
  const lastLayout = useRef<string>(undefined);
  const printed = useRef<StudioDirectDraft>(undefined);
  const inspection = useRef<{ state: StudioWordPageState; id: string; profile?: StyleProfile }>(undefined);
  const active = useRef<StudioWordPageState | undefined>(undefined);
  const target = useRef(1);
  const [visible, setVisible] = useState(1);
  const reference = view === "reference";
  const preview = view === "complete" || view === "starting";
  const previewing = useRef(preview);
  useLayoutEffect(() => { previewing.current = preview; }, [preview]);
  const authoredChanges = reference ? undefined : changes;
  const source = "sourceDocKey" in session ? session.sourceDocKey : undefined;
  // Library metadata never affects print layout. Typing a name or description
  // should not send a Word job for every keystroke.
  const { name: _name, description: _description, category: _category, ...layout } = profile;
  const layoutKey = reference ? source : JSON.stringify([layout,headingNumberingMode]);

  // Invalidate controls on the very first render of a new input, before
  // the queued native job can retire the previous map.
  const pending = result.status === "ready" && (result.page?.identity.mode !== view
    || result.page.identity.fieldRevision !== session.fieldRevision
    || (!reference && (lastChanges.current !== changes || lastLayout.current !== layoutKey)));
  const state = useMemo<StudioWordPageState>(() => {
    if (!pending) return result;
    if (reference || result.page?.identity.mode === "reference") return { status: "loading", stale: false };
    // A mapped window may have scrolled several pages past its first sheet.
    const page = result.railWindow?.pages.find(p => p.identity.pageNumber === visible) ?? result.page;
    return { status: "loading", stale: true, page };
  }, [pending, result, reference, visible]);

  const directDraft: StudioDirectDraft = {
    effectiveProfile: profile, ...(headingNumberingMode && { headingNumberingMode }),
    ...(changes && { changes }),
  };

  const navigating = useRef<{ page:number; revision:number }>(undefined);
  const wide = useRef(false);

  async function render(start = target.current, options: {
    expand?: boolean; restore?: boolean; refresh?: boolean; navigate?: boolean;
  } = {}) {
    if (options.navigate && navigating.current?.page === start &&
        navigating.current.revision === revision.current && viewer.state.status === "loading") return;
    setLocation(undefined);
    inspection.current = undefined;
    if (options.navigate && !wide.current && viewer.showVisit(start)) {
      restoreRevision.current = undefined;
      return viewer.state.page;
    }
    // Cold and edited views show a verified print while targets are being
    // measured. Expanding an already visible sheet needs just one print.
    const paintRevision = !preview && !options.expand ? nextStudioPageRevision() : undefined;
    const base = {
      sessionId: session.sessionId,
      revision: nextStudioPageRevision(),
      expectedFieldRevision: session.fieldRevision,
      engine: "word" as const,
      timeoutMs: 120_000,
    };
    revision.current = base.revision;
    navigating.current = options.navigate ? { page:start,revision:base.revision } : undefined;
    if (options.expand) wide.current = true;
    const window = { startPage:start, count:wide.current ? PAGE_LIMIT : 1, map:true,
      ...(options.refresh && { refresh:true }) };
    restoreRevision.current = options.restore ? base.revision : undefined;
    let request: RenderStudioPagesRequest;
    if (view === "reference") {
      if (!source) throw Error("已保存的模板没有关联原稿。");
      request = { ...base, window, mode: view, documentId: source };
    } else if (view === "authoring") {
      request = { ...base, window, mode: view, documentId: session.draftDocKey, directDraft };
    } else {
      request = { ...base, mode: view, documentId: session.draftDocKey, directDraft };
    }
    printed.current = view === "authoring" ? directDraft : undefined;
    await viewer.refresh(request, start, !preview, { paintRevision,navigate:options.navigate });
    if (revision.current === base.revision && viewer.state.status === "ready") return viewer.state.page;
  }

  useLayoutEffect(() => viewer.afterCommit(result), [viewer,result]);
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
      const edited = view === lastView.current && (lastChanges.current !== changes ||
        (lastLayout.current !== undefined && lastLayout.current !== layoutKey && !!restoreId));
      if (view !== lastView.current) wide.current = false;
      lastView.current = view;
      lastChanges.current = changes;
      lastLayout.current = layoutKey;
      // Word clamps the anchor against its new page count. Old pages,
      // including all downstream offsets, retire in the same operation.
      const restore = edited && view === "authoring";
      if (restore && restoreRange) wide.current = true;
      const fresh = await render(restore && restoreRange ? restoreRange.firstPage : target.current,{ restore });
      // A surviving host can split or move after an insertion. Retry once
      // with the surrounding physical sheets. Never use its former offset.
      if (retired || !fresh || !restore || !restoreId || restoreRange || previewing.current) return;
      const { directContent,railWindow,page } = viewer.state;
      if (fresh !== page || !railWindow || !directContent?.blocks.some(b => b.id === restoreId) ||
          railWindow.rail.units.some(u => u.owner.blockId === restoreId && u.complete)) return;
      const { pageCount,pageNumber } = fresh.identity;
      const from = Math.max(1,Math.min(pageNumber,pageCount-PAGE_LIMIT+1));
      if (from !== pageNumber || railWindow.pages.length < Math.min(pageCount,PAGE_LIMIT)) {
        await render(from,{ expand:true,restore:true });
      }
    });
    return () => { retired = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewer, session.sessionId, session.fieldRevision, view, layoutKey, authoredChanges]);

  useLayoutEffect(() => {
    if (state.status === "ready" && state.page) {
      target.current = state.page.identity.pageNumber;
      setVisible(target.current);
    }
  }, [state.page, state.status]);

  const current = !reference && state.status === "ready" && !state.stale;
  useLayoutEffect(() => {
    onReadyChange?.(current);
    return () => onReadyChange?.(false);
  }, [current, onReadyChange]);

  const content = state.directContent;
  const editable = current && !preview && !disabled;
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
    if ("tableLayouts" in change) {
      if (!onApplyStyle || content?.blocks[index]?.type !== "table") throw Error("请重新选择表格。");
      onApplyStyle(id, change, profile);
      active.current = undefined;
      return;
    }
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
      const found = await locateField(state,at,async start => {
        if (await render(start,{ expand:true })) return viewer.state;
      });
      if (found && found.state === viewer.state && !previewing.current) setLocation(found);
    });
  }

  function commitCells(operations: CellOperation[]) {
    if (!onCommitCells || !content || active.current !== state || viewer.state !== state ||
        !state.railWindow || !viewer.isLive(state.railWindow)) throw Error("当前页面已更新，请重新选择。");
    onCommitCells(content,operations);
    active.current = undefined;
  }

  // Interior decisions require the last native page ticket. A cached
  // visit retains its own generation even when its draft matches another
  // page's print. Refresh this sheet explicitly and start a new gesture.
  const needsRangeRefresh = state.cachedVisit && state.page?.identity.revision !== revision.current;
  function refreshRangePage() {
    if (!needsRangeRefresh || active.current !== state || viewer.state !== state || !state.page ||
        !state.railWindow || !viewer.isLive(state.railWindow)) return;
    active.current = undefined;
    wide.current = false;
    void render(state.page.identity.pageNumber,{ refresh:true });
  }

  function commit(operation: StudioDirectOperation, range?: readonly [string, string]) {
    if (!onCommit || !content || active.current !== state || viewer.state !== state
        || (operation.type === "applyRange" && needsRangeRefresh)
        || (operation.type !== "first" && (!state.railWindow || !viewer.isLive(state.railWindow)))) {
      throw Error("当前页面已更新，请重新选择。");
    }
    const firstPage = state.railWindow?.pages[0].identity.pageNumber;
    if ((operation.type === "setFixed" || operation.type === "setExamples" || operation.type === "applyRange") && (!range || !firstPage)) {
      throw Error("请重新选择完整范围。");
    }
    onCommit(content, operation, range && firstPage ? { ids: range, firstPage } : undefined);
    active.current = undefined;
  }

  if (reference && !source) return <div role="alert">已保存的模板没有关联原稿。</div>;
  const waiting = state.status === "empty" || state.status === "loading";
  const freshness = state.status === "ready" ? "current" : waiting ? (state.stale ? "stale" : "loading") : state.status;
  const label = reference ? "原稿" : wordPageLabels[view];
  const cancel = () => {
    restoreRevision.current = undefined;
    viewer.cancel();
  };

  return <section data-testid="studio-direct-canvas" aria-label={"Word " + label}
    data-mode={view} data-freshness={freshness} data-stale={state.stale}
    data-render-phase={state.page && !state.stale ? state.railWindow ? "mapped" : "paint" : undefined}
    data-render-page={state.page?.identity.pageNumber}
    className="flex min-h-0 min-w-0 flex-1 flex-col bg-slate-100">
    {state.error && <div role="alert" data-testid="studio-direct-render-error"
      className="flex max-h-40 items-start justify-center gap-2 overflow-auto border-b border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-950">
      <AlertCircle size={16} className="mt-0.5 shrink-0" aria-hidden />
      <span className="max-w-prose break-words">{state.error}</span>
    </div>}
    <WordTargetInspector viewer={viewer} state={state} preview={preview}
      placeholder={waiting && <Waiting message={"正在用 Word 排版" + label + "…"} />}
      location={location?.state === state ? location : undefined}
      editor={current && !preview && onCommit && content && (state.railWindow || !content.blocks.length)
        ? {
          refreshRangePage: needsRangeRefresh ? refreshRangePage : undefined,
          rangeSource: !needsRangeRefresh && state.railWindow && state.page && printed.current ? {
            sessionId:session.sessionId, revision:state.page.identity.revision,
            generation:state.page.identity.generation, inputSha256:state.page.identity.inputSha256,
            directDraft:printed.current,
          } : undefined,
          content, commit, commitCells: onCommitCells && commitCells, locate, onOpenChange, disabled: !editable,
          style: onApplyStyle ? { profile, headingMode: headingNumberingMode, inspect, apply } : undefined,
          ...(state.page?.identity.revision === restoreRevision.current && { restoreId, restoreRange: restoreRange?.ids }),
        } : undefined}
      locate={() => render(target.current,{ expand:true })}
      expand={!preview && !!state.railWindow && !wide.current}
      onVisible={n => {
        target.current = n;
        setVisible(n);
      }}
      controls={<>
        <span role="status" data-testid="studio-word-proof-status"
          className="mr-auto flex flex-wrap items-center gap-1.5 text-slate-600">
          {waiting ? <LoaderCircle size={14} aria-hidden className="animate-spin text-blue-600" />
            : state.status === "ready" ? <CheckCircle2 size={14} aria-hidden className="text-emerald-600" />
            : <AlertCircle size={14} aria-hidden className="text-amber-600" />}
          <span className="font-medium">Microsoft Word{state.status === "ready" && state.page?.identity.engineVersion
            ? " " + state.page.identity.engineVersion : ""}</span>
          <span>· {label} · {waiting ? state.page && !state.stale ? "定位中" : "排版中" : state.status === "ready" ? state.cachedVisit ? "已缓存" : "最新"
            : state.status === "cancelled" ? "已取消" : "未验证"}</span>
          {state.stale && state.page && <span className="rounded bg-amber-50 px-1.5 py-0.5 font-medium text-amber-900">
            当前显示上次「{wordPageLabels[state.page.identity.mode]}」排版
          </span>}
        </span>
        {state.page && <WordPageControls state={state} visible={state.railWindow && visible} show={n => {
          target.current = n;
          if (state.railWindow && !state.railWindow.pages.some(p => p.identity.pageNumber === n)) {
            void render(n,{ navigate:true });
          } else {
            void viewer.show(n);
          }
        }} />}
        {state.railWindow && wide.current
          && state.railWindow.pages.at(-1)!.identity.pageNumber < state.page!.identity.pageCount &&
          <button type="button" data-testid="studio-word-remap" onClick={() => render(target.current,{ expand:true })}
            disabled={visible === state.railWindow.pages[0].identity.pageNumber}
            className="rounded px-2 py-1 text-blue-700 hover:bg-blue-50 disabled:text-slate-400">
            从本页起重新定位
          </button>}
        {!waiting && state.status !== "ready" && !preview && wide.current &&
          <button type="button" data-testid="studio-word-retry-page" onClick={() => {
            wide.current = false;
            void render(target.current,{ refresh:true });
          }} className="rounded-md px-2 py-1.5 text-blue-700 hover:bg-blue-50">
            仅重试本页
          </button>}
        {waiting ? <button type="button" data-testid="studio-word-cancel" onClick={cancel}
          className="inline-flex items-center gap-1 rounded-md px-2 py-1.5 hover:bg-slate-100">
          <X size={14} />取消排版
        </button> : state.status !== "ready"
          ? <button type="button" data-testid="studio-word-retry" onClick={() => render(target.current,{ refresh:true })}
              className="inline-flex items-center gap-1 rounded-md bg-blue-50 px-2 py-1.5 text-blue-700 hover:bg-blue-100">
              <RefreshCw size={14} />重试
            </button>
          : <button type="button" data-testid="studio-word-refresh" aria-label="重新排版"
              title="重新排版" onClick={() => render(target.current,{ refresh:true })} className="rounded-md p-1.5 hover:bg-slate-100">
              <RefreshCw size={14} />
            </button>}
      </>}
    />
    {location?.state === state && !location.range && !preview && <p role="alert"
      className="border-t border-amber-200 bg-amber-50 px-3 py-2 text-center text-xs text-amber-900">
      当前排版无法确认完整位置，请从目标前一页重新定位。
    </p>}
  </section>;
}
