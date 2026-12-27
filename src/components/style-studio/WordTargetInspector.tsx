import { ChevronLeft, ChevronRight, Pilcrow, Tags } from "lucide-react";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import type { TargetKind } from "../../lib/studioPageMap/targets";
import type { PageHit, StudioWordPages, StudioWordPageState } from "./studioWordPages";
import { UI_BTN_COBALT_CLS } from "../common/FormControls";
import { canvasTransform, useWordRailGesture, type RailFeedback } from "./useWordRailGesture";
import { pageRectangle, WordPaper, WordRailPage } from "./WordRailPage";
import type { FieldLocation } from "./directFieldLocation";
import { DirectContentEditor, type DirectEditorContext } from "./DirectContentEditor";
import { SourceRangeReview, type SourceDraft } from "./SourceRangeReview";

const names: Record<TargetKind, string> = {
  text: "文字", paragraph: "段落", table: "整表", cell: "单元格", picture: "图片", mark: "空格",
};

function description(hit: PageHit) {
  const item = hit.fragment;
  const text = item.utf16;
  const cell = item.cell;
  return [
    names[item.kind],
    cell && "第 " + cell.row + " 行第 " + cell.col + " 列",
    text && "第 " + (text.start+1) + " 个位置",
  ].filter(Boolean).join(" · ");
}

const pageButton = "inline-flex items-center rounded-md px-2 py-1.5 text-slate-700 hover:bg-slate-100 disabled:opacity-40";

export function WordPageControls({ state, show, visible }: {
  state: StudioWordPageState;
  visible?: number;
  show(page: number): void;
}) {
  const identity = state.page?.identity;
  const page = visible ?? identity?.pageNumber ?? 0;
  const count = identity?.pageCount ?? 0;
  return <>
    <button type="button" className={pageButton} aria-label="上一页"
      disabled={state.status !== "ready" || page <= 1} onClick={() => show(page - 1)}>
      <ChevronLeft size={16} />
    </button>
    <form onSubmit={event => {
      event.preventDefault();
      const input = event.currentTarget.elements.namedItem("page") as HTMLInputElement;
      if (state.status === "ready" && input.checkValidity()) show(input.valueAsNumber);
    }}>
      <input key={identity?.outputId + ":" + page} className="w-14 rounded-md border border-slate-200 bg-white px-1 py-1 text-center tabular-nums"
        data-testid="studio-word-current" aria-label="跳至页码" name="page" type="number" min={1} max={count}
        defaultValue={page || undefined} disabled={state.status !== "ready"} required />
      <span className="ml-2 tabular-nums">/ {count || "—"}</span>
    </form>
    <button type="button" className={pageButton} aria-label="下一页"
      disabled={state.status !== "ready" || page >= count} onClick={() => show(page + 1)}>
      <ChevronRight size={16} />
    </button>
  </>;
}

interface Props {
  controls?: ReactNode;
  placeholder?: ReactNode;
  editor?: DirectEditorContext;
  location?: FieldLocation;
  preview?: boolean;
  reviewSource?: SourceDraft;
  viewer: StudioWordPages;
  state: StudioWordPageState;
  locate(): void;
  onVisible?(pageNumber: number): void;
}

interface ViewAnchor {
  requested: number;
  visible: number;
  top: number;
  left: number;
}

function edgeLabel({ pending, selection, hover, dragging }: RailFeedback, content?: DirectEditorContext["content"]) {
  const policy = content?.protection;
  const units = (pending ?? selection)?.units ?? (!dragging && hover ? [hover.unit] : []);
  if (!policy || !units.length) return "";
  const suffixStart = content.blocks.length - policy.suffixIds.length;
  if (suffixStart < policy.prefixIds.length) return "";
  let label = "";
  for (const { complete, owner } of units) {
    const ordinal = owner.unit?.ordinal;
    if (!complete || owner.zone !== "editable" || ordinal === undefined || content.blocks[ordinal]?.id !== owner.blockId) return "";
    const edge = policy.prefixIds[ordinal] === owner.blockId ? "开头固定 · "
      : policy.suffixIds[ordinal - suffixStart] === owner.blockId ? "结尾固定 · " : "";
    if (!edge || (label && edge !== label)) return "";
    label = edge;
  }
  return label;
}

function railStatus({ selection, pending, dragging, reason, hover, editable, assignable, canBind }: RailFeedback, reviewing: boolean) {
  const range = pending ?? selection;
  if (range) {
    const first = range.units[0].pieces[0].pageNumber;
    const last = range.units.at(-1)!.pieces.at(-1)!.pageNumber;
    const pages = first === last ? "第 " + first + " 页" : "第 " + first + " 至 " + last + " 页";
    const tables = range.units.filter(u => u.kind === "table").length;
    const boundaries = range.units.filter(u => u.owner.unit?.kind === "boundary").length;
    const pictures = range.units.filter(u => u.owner.unit?.kind === "picture").length;
    const lines = range.units.length - tables - boundaries - pictures;
    const members = [lines && lines+" 个段落", tables && tables+" 个表格",
      pictures && pictures+" 张图片", boundaries && boundaries+" 个分隔符"].filter(Boolean).join("、");
    return pages + " · " + members + (dragging ? " · 拖选中" : reviewing ? " · 已选中"
      : canBind ? " · 固定内容" : !editable && !assignable ? " · 仅供查看" : "");
  }
  if (dragging) return "拖至完整段落或文字，按 Esc 取消";
  if (reason === "incomplete" || (hover && !hover.unit.complete)) return "范围不完整，请换页后重新定位";
  if (reason === "miss") return "位置不明确，请在页边或文字内重选";
  if (reason === "scale" || reason === "stale" || reason === "capture") return "页面或操作已改变，请重新选择";
  if (reviewing) return "点击选择 · 在左侧页边拖选多段";
  if (hover) return (hover.unit.kind === "table" ? "表格" : "段落") +
    (hover.unit.owner.zone === "source" ? " · 原稿仅供查看" : " · 拖动可扩展选择");
  return "拖动页边或按 ↑↓ 选段落 · Shift 扩选";
}

const markLegend = "¶ 段落或空段，→ 制表符，↵ 换行，· 空格，¤ 单元格结束，§ 分节，↡ 分页符，↥ 段前分页";

export function WordTargetInspector({ viewer, state, locate, controls, placeholder, preview, onVisible, editor, location, reviewSource }: Props) {
  const raster = useRef<HTMLDivElement>(null);
  const editTrigger = useRef<HTMLButtonElement>(null);
  const position = useRef<ViewAnchor | undefined>(undefined);
  const lastState = useRef<StudioWordPageState | undefined>(undefined);
  const visible = useRef<number | undefined>(undefined);
  const [zoom,setZoom] = useState(controls ? -1 : 100);
  const [editMode,setEditMode] = useState<TargetKind>("text");
  const [sourceMode,setSourceMode] = useState<TargetKind>("paragraph");
  const mode = reviewSource ? sourceMode : editMode;
  const [marks,setMarks] = useState(false);
  const [purposes,setPurposes] = useState(true);
  const [hit,setHit] = useState<PageHit>();
  const [miss,setMiss] = useState(false);
  const { page, status } = state;
  const enabled = status === "ready" && !state.stale;
  const sheet = controls && !preview && enabled && state.railWindow && viewer.isLive(state.railWindow)
    ? state.railWindow : undefined;
  const active = !preview && enabled && page?.identity.mode === "authoring" && editor &&
    (sheet || !editor.content.blocks.length) ? editor : undefined;
  const targets = !preview && enabled && page?.targets;
  const inspected = targets && !sheet && hit && page.identity === hit.output && hit.fragment.kind === mode
    ? viewer.fragments(hit).filter(r => r.output === hit.output) : [];

  function remember() {
    const port = raster.current;
    if (!port || !page) return;
    const top = port.getBoundingClientRect().top + 20;
    for (const item of sheet?.pages ?? [page]) {
      const r = item.canvas.getBoundingClientRect();
      if (r.width > 0 && r.height > 0 && r.bottom > top) {
        position.current = {
          requested: page.identity.pageNumber, visible: item.identity.pageNumber,
          top: (top-r.top)/r.height, left: port.scrollLeft/r.width,
        };
        if (sheet && visible.current !== item.identity.pageNumber) {
          visible.current = item.identity.pageNumber;
          onVisible?.(visible.current);
        }
        break;
      }
    }
  }

  useLayoutEffect(() => {
    setHit(undefined);
    setMiss(false);
    const port = raster.current;
    if (!port || !page) return;
    // Keep the physical page and normalized viewport origin on refresh and
    // zoom. An explicit page command starts at the requested sheet's top.
    const previous = position.current;
    const jump = sheet && lastState.current?.railWindow === sheet && lastState.current !== state;
    lastState.current = state;
    if (!sheet) visible.current = undefined;
    const same = !jump && previous && (previous.requested === page.identity.pageNumber
      || previous.visible === page.identity.pageNumber);
    const target = (same && sheet?.pages.find(p => p.identity.pageNumber === previous.visible)) || page;
    const box = target.canvas.getBoundingClientRect();
    const top = port.getBoundingClientRect().top + 20;
    const retain = same && previous.visible === target.identity.pageNumber;
    port.scrollTop += box.top - top + (retain ? previous.top * box.height : 0);
    port.scrollLeft = retain ? previous.left * box.width : 0;
    remember();
  }, [state,sheet,zoom]);

  const feedback = useWordRailGesture(raster, viewer, sheet, zoom, mode, active?.content, active?.restoreId, active?.restoreRange, location);
  const { hover, selection, pending, editable, dragging, reason } = sheet ? feedback : {};
  const purpose = purposes && sheet ? edgeLabel(feedback,active?.content) : "";
  const message = sheet ? purpose + railStatus(feedback,!!reviewSource) : inspected.length && hit ? description(hit)
    : miss ? "无法确定位置，请在内容内部重新选择。" : "点击页面查看对应位置";
  const native = state.directContent?.nativeFixed;
  const locateLabel = reviewSource ? "选择可写区" : native ? (state.directContent?.owners ? "选择正文和填写位置" : "选择正文")
    : controls ? "选择段落和文字" : "定位本页内容";

  return <>
    <div className="flex min-h-10 shrink-0 flex-wrap items-center gap-2 border-b border-slate-200 bg-white px-4 py-1.5 text-xs text-slate-700">
      {controls}
      {controls && <div aria-hidden className="h-4 w-px bg-slate-200" />}
      <select value={zoom} aria-label="页面缩放" className="bg-transparent"
        onChange={event => setZoom(Number(event.currentTarget.value))}>
        {controls && <option value={-1}>自动缩放</option>}
        <option value={-2}>适合整页</option>
        <option value={0}>适合宽度</option>
        {[75,100,125,150].map(z => <option key={z} value={z}>{z}%</option>)}
      </select>
      {!preview && (!active || active.content.blocks.length > 0) && (sheet || targets ? <>
        <label className={reviewSource || native ? "flex items-center gap-1 rounded border border-blue-200 bg-blue-50 px-2 py-1 text-blue-900" : ""}>
          {(reviewSource || native) && "定位"}
          <select value={mode} aria-label="定位内容" className="bg-transparent" onChange={event => {
            const next = event.currentTarget.value as TargetKind;
            if (reviewSource) setSourceMode(next);
            else setEditMode(next);
            setHit(undefined);
            setMiss(false);
          }}>
            {Object.entries(names).map(([key,label]) => (!reviewSource || key === "paragraph" || key === "table") &&
              <option key={key} value={key}>{label}</option>)}
          </select>
        </label>
        {sheet && <button type="button" data-testid="studio-rail-toggle-marks" aria-label="显示编辑标记"
          title={markLegend} aria-description={markLegend} aria-pressed={marks} onClick={() => setMarks(!marks)}
          className="inline-flex items-center gap-1 rounded-md px-2 py-1 hover:bg-slate-100 aria-pressed:bg-blue-50 aria-pressed:text-blue-700">
          <Pilcrow size={14} />标记
        </button>}
        {sheet && active && <button type="button" data-testid="studio-rail-toggle-purpose" aria-label="显示模板用途"
          title="显示固定范围和仅作示例的内容" aria-pressed={purposes} onClick={() => setPurposes(!purposes)}
          className="inline-flex items-center gap-1 rounded-md px-2 py-1 hover:bg-slate-100 aria-pressed:bg-blue-50 aria-pressed:text-blue-700">
          <Tags size={14} />用途
        </button>}
        <span role="status" data-testid="studio-word-location"
          title={message + (sheet ? "。上下键选择段落，按住 Shift 扩选，Esc 取消。" : "")}
          className="min-w-32 flex-1 truncate text-slate-600">{message}</span>
      </> : <button type="button" className={reviewSource || native ? UI_BTN_COBALT_CLS
          : "rounded px-2 py-1 text-blue-700 hover:bg-blue-50 disabled:opacity-40"}
        disabled={!enabled} onClick={locate} data-testid="studio-word-locate">
        {locateLabel}
      </button>)}
    </div>
    {reviewSource && !preview &&
      <SourceRangeReview available={enabled && page?.identity.mode === "reference"} sheet={sheet}
        live={window => viewer.isLive(window)} feedback={feedback} draft={reviewSource} />}
    {active && page && <DirectContentEditor editor={active} sheet={sheet} feedback={feedback} editTrigger={editTrigger} purposes={purposes}
      emptyCurrent={() => viewer.state === state && (!sheet || viewer.isLive(sheet)) && raster.current?.contains(page.canvas) === true} />}
    <div data-testid="studio-word-raster" ref={raster} aria-busy={status === "loading"}
      tabIndex={sheet ? 0 : undefined} role={sheet ? "group" : undefined}
      aria-label={sheet ? "页边选择，上下键切换段落，按住 Shift 扩选，Esc 取消" : undefined}
      data-hover-page={hover?.pageNumber} data-hover-child={hover?.unit.owner.childIndex}
      data-hover-cp={hover?.fragment?.kind === mode ? hover.fragment.start : undefined}
      data-hover-kind={hover && (hover.fragment?.kind ?? "rail")}
      data-anchor-page={selection?.anchor.pageNumber} data-anchor-child={selection?.anchor.unit.owner.childIndex}
      data-anchor-cp={selection?.anchor.fragment?.start} data-focus-page={selection?.focus.pageNumber}
      data-focus-child={selection?.focus.unit.owner.childIndex} data-focus-cp={selection?.focus.fragment?.start}
      data-members={selection?.units.map(unit => unit.owner.childIndex).join(",")}
      data-block-id={selection?.units.length === 1 ? selection.units[0].owner.blockId : undefined}
      data-assignable={feedback.assignable} data-editable={editable} data-dragging={!!dragging} data-cancel-reason={reason}
      onScroll={remember}
      onKeyDown={event => {
        if (event.key === "Enter" && !event.nativeEvent.isComposing && !event.defaultPrevented &&
          !event.altKey && !event.ctrlKey && !event.metaKey && editTrigger.current) {
          event.preventDefault();
          editTrigger.current.click();
        }
      }}
      onClick={event => {
        if (sheet || !targets || !page) return;
        const picked = viewer.inspect(page.identity,canvasTransform(page.canvas,zoom),
          { x: event.clientX, y: event.clientY },mode);
        setHit(picked);
        setMiss(!picked);
      }}
      style={{ containerType: "size", overflowAnchor: "none" }}
      className={"min-h-0 flex-1 space-y-5 overflow-auto bg-slate-100 px-6 py-5 outline-offset-[-2px] focus-visible:outline-blue-500 " +
        (sheet ? "touch-none select-none cursor-text" : targets ? "cursor-crosshair" : state.stale ? "opacity-70" : "")}>
      {!page && placeholder}
      {sheet ? sheet.pages.map(item =>
        <WordRailPage key={item.identity.outputId} page={item} zoom={zoom} marks={marks} content={purposes ? active?.content : undefined}
          units={sheet.rail.units} selected={pending ?? selection}
          hover={hover?.unit.pieces.some(p => p.pageNumber === item.identity.pageNumber) ? hover.unit : undefined}
          fragment={hover?.pageNumber === item.identity.pageNumber ? hover.fragment : undefined} />)
        : page && <WordPaper page={page} zoom={zoom}>
          {targets && inspected.map(({fragment: f},i) =>
            <div key={i} aria-hidden className="pointer-events-none absolute bg-blue-500/15 ring-1 ring-inset ring-blue-600"
              data-testid="studio-word-highlight" style={pageRectangle(f,targets)} />)}
        </WordPaper>}
    </div>
  </>;
}
