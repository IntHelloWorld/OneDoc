import { ChevronLeft, ChevronRight } from "lucide-react";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import type { PageTransform, TargetKind } from "../../lib/studioPageMap/targets";
import type { PageHit, StudioWordPages, StudioWordPageState } from "./studioWordPages";

const names: Record<TargetKind, string> = {
  text: "文字", paragraph: "段落", table: "整表", cell: "单元格", picture: "图片", mark: "空格",
};

export function canvasTransform(el: HTMLElement, generation: number): PageTransform {
  const { left, top, width, height } = el.getBoundingClientRect();
  return { left, top, width, height, generation, deviceScale: window.devicePixelRatio };
}

function description(hit: PageHit) {
  const item = hit.fragment;
  const text = item.utf16;
  const cell = item.cell;
  return [
    "第 " + (item.owner.childIndex+1) + " 块",
    names[item.kind],
    cell && "第 " + cell.row + " 行第 " + cell.col + " 列",
    text && "第 " + (text.start+1) + " 个位置",
  ].filter(Boolean).join(" · ");
}

const pageButton = "inline-flex items-center rounded-md px-2 py-1.5 text-slate-700 hover:bg-slate-100 disabled:opacity-40";

export function WordPageControls({ state, show }: {
  state: StudioWordPageState;
  show(page: number): void;
}) {
  const identity = state.page?.identity;
  const page = identity?.pageNumber ?? 0;
  const count = identity?.pageCount ?? 0;
  return <>
    <button type="button" className={pageButton} aria-label="上一页"
      disabled={state.status !== "ready" || page <= 1} onClick={() => show(page - 1)}>
      <ChevronLeft size={16} />
    </button>
    <form onSubmit={event => {
      event.preventDefault();
      const input = event.currentTarget.elements.namedItem("page") as HTMLInputElement;
      if (input.checkValidity()) show(input.valueAsNumber);
    }}>
      <input key={identity?.outputId} className="w-14 rounded-md border border-slate-200 bg-white px-1 py-1 text-center tabular-nums"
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
  preview?: boolean;
  viewer: StudioWordPages;
  state: StudioWordPageState;
  locate(): void;
}

export function WordTargetInspector({ viewer, state, locate, controls, preview }: Props) {
  const raster = useRef<HTMLDivElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  const [zoom,setZoom] = useState(controls ? -1 : 100);
  const [mode,setMode] = useState<TargetKind>("text");
  const [hit,setHit] = useState<PageHit>();
  const [miss,setMiss] = useState(false);
  const { page, status } = state;
  const enabled = status === "ready";
  const targets = !preview && enabled && page?.targets;
  const selection = targets && hit && page.identity === hit.output && hit.fragment.kind === mode
    ? viewer.fragments(hit).filter(r => r.output === hit.output) : [];

  useLayoutEffect(() => {
    setHit(undefined);
    setMiss(false);
    if (!surface.current) return;
    if (!page) {
      surface.current.replaceChildren();
      return;
    }
    const { canvas, identity } = page;
    canvas.className = "block h-auto w-full bg-white shadow-md";
    const label = identity.mode === "reference" ? "参考范文" : "模板";
    canvas.setAttribute("aria-label", "Word " + label + "第 " + identity.pageNumber + " 页");
    surface.current.replaceChildren(canvas);
    if (raster.current) raster.current.scrollTop = 0;
  }, [page]);

  return <>
    <div className="flex min-h-10 flex-wrap items-center gap-2 border-b border-slate-200 bg-white px-4 py-1.5 text-xs text-slate-700">
      {controls}
      {controls && <div aria-hidden className="h-4 w-px bg-slate-200" />}
      <select value={zoom} aria-label="页面缩放" className="bg-transparent" onChange={event => {
        setZoom(Number(event.currentTarget.value)); setHit(undefined); setMiss(false);
      }}>
        {controls && <option value={-1}>自动缩放</option>}
        <option value={0}>适合宽度</option>
        {[75,100,125,150].map(z => <option key={z} value={z}>{z}%</option>)}
      </select>
      {!preview && (targets ? <>
        <select value={mode} aria-label="定位内容" className="bg-transparent" onChange={event => {
          setMode(event.currentTarget.value as TargetKind); setHit(undefined); setMiss(false);
        }}>
          {Object.entries(names).map(([key,label]) => <option key={key} value={key}>{label}</option>)}
        </select>
        <span role="status" data-testid="studio-word-location">
          {selection.length && hit ? description(hit)
            : miss ? "无法确定位置，请在内容内部重新选择。" : "点击页面查看对应位置"}
        </span>
      </> : <button type="button" className="rounded px-2 py-1 text-blue-700 hover:bg-blue-50 disabled:opacity-40"
        disabled={!enabled} onClick={locate} data-testid="studio-word-locate">定位本页内容</button>)}
    </div>
    <div data-testid="studio-word-raster" ref={raster} aria-busy={status === "loading"}
      className="min-h-0 flex-1 overflow-auto bg-slate-100 p-5">
      <div className="relative mx-auto" style={{
        width: zoom > 0 && page ? page.canvas.width / 1.5 * zoom / 100 : "100%",
        maxWidth: zoom === -1 && page ? page.canvas.width / 1.5 : undefined,
      }}>
        <div ref={surface} className={targets ? "cursor-crosshair" : undefined} onClick={event => {
          if (!targets || !page) return;
          const picked = viewer.inspect(page.identity,canvasTransform(page.canvas,zoom),
            { x: event.clientX, y: event.clientY },mode);
          setHit(picked);
          setMiss(!picked);
        }} />
        {targets && selection.map(({fragment: f},i) =>
          <div key={i} aria-hidden className="pointer-events-none absolute bg-blue-500/15 ring-1 ring-inset ring-blue-600"
            data-testid="studio-word-highlight" style={{
              left: (100*f.x/targets.width)+"%", top: (100*f.y/targets.height)+"%",
              width: (100*f.width/targets.width)+"%", height: (100*f.height/targets.height)+"%",
            }} />)}
      </div>
    </div>
  </>;
}
