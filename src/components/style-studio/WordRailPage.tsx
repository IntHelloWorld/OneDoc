import { memo, useLayoutEffect, useMemo, useRef, type ReactNode } from "react";
import type { RailRange, RailUnit } from "../../lib/studioPageMap/selection";
import type { PageFragment, TargetMap } from "../../lib/studioPageMap/targets";
import type { PageRect, WordMarkKind } from "../../types/studioPageMap";
import type { RailWindow, StudioWordPage } from "./studioWordPages";

export function WordPaper({ page, zoom, mapped, children }: {
  page: StudioWordPage;
  zoom: number;
  mapped?: boolean;
  children?: ReactNode;
}) {
  const surface = useRef<HTMLDivElement>(null);
  const { canvas, identity } = page;
  useLayoutEffect(() => {
    const target = surface.current!;
    canvas.className = "block h-auto w-full bg-white shadow-md";
    const label = identity.mode === "reference" ? "参考范文" : "模板";
    canvas.setAttribute("aria-label", "Word " + label + "第 " + identity.pageNumber + " 页");
    canvas.dataset.pageNumber = String(identity.pageNumber);
    target.replaceChildren(canvas);
    return () => target.replaceChildren();
  }, [canvas, identity]);

  // 144 DPI raster at 96 CSS pixels per inch. Fit uses the actual scroll
  // viewport height and each sheet's own rotated aspect ratio.
  const width = canvas.width / 1.5;
  return <div className="relative mx-auto" data-page-number={identity.pageNumber}
    data-testid={mapped ? "studio-rail-page" : undefined}
    style={{
      width: zoom > 0 ? width * zoom / 100 : "100%",
      maxWidth: zoom === -1 ? width : zoom === -2 ? 100 * canvas.width / canvas.height + "cqh" : undefined,
    }}>
    <div ref={surface} />
    {children}
  </div>;
}

const markText: Record<WordMarkKind,string> = {
  paragraph: "¶", empty: "¶", line: "↵", tab: "→", cell: "¤",
  section: "§", page: "↡", before: "↥", space: "·",
};

export function pageRectangle(box: PageRect, map: TargetMap) {
  return {
    left: 100 * box.x / map.width + "%", top: 100 * box.y / map.height + "%",
    width: 100 * box.width / map.width + "%", height: 100 * box.height / map.height + "%",
  };
}

const Marks = memo(function Marks({ map }: { map: TargetMap }) {
  return <div aria-hidden data-testid="studio-rail-marks" className="pointer-events-none absolute inset-0 overflow-hidden">
    {map.fragments.map((f,i) => f.kind === "mark" && f.mark &&
      <span key={i} style={pageRectangle(f,map)}
        className="absolute flex items-center justify-center text-[11px] font-semibold leading-none text-fuchsia-800">
        {markText[f.mark]}
      </span>)}
  </div>;
});

function textBoxes(map: TargetMap, selected?: RailRange): PageRect[] {
  const from = selected?.anchor.fragment;
  const to = selected?.focus.fragment;
  if (from?.kind !== "text" || to?.kind !== "text") return [];
  const start = Math.min(from.start, to.start);
  const end = Math.max(from.end, to.end);
  const boxes: PageRect[] = [];
  // Merge adjacent glyph highlights on the same baseline, keeping gaps in
  // the evidence visible. The underlying character offsets remain untouched.
  for (const f of map.fragments) {
    if (f.kind !== "text" || f.start < start || f.end > end) continue;
    const last = boxes.at(-1);
    if (last && last.y === f.y && last.height === f.height && f.x >= last.x &&
        f.x <= last.x + last.width + 0.5) {
      last.width = Math.max(last.width, f.x + f.width - last.x);
    } else {
      boxes.push({ x: f.x, y: f.y, width: f.width, height: f.height });
    }
  }
  return boxes;
}

interface Props {
  page: RailWindow["pages"][number];
  units: readonly RailUnit[];
  zoom: number;
  marks: boolean;
  selected?: RailRange;
  hover?: RailUnit;
  fragment?: PageFragment;
}

export const WordRailPage = memo(function WordRailPage({
  page, units, zoom, marks, selected, hover, fragment,
}: Props) {
  const { targets: map } = page;
  const rows = useMemo(() => units.flatMap(unit =>
    unit.pieces.filter(p => p.pageNumber === map.pageNumber).map(piece => ({ unit, piece }))),
    [map,units]);
  const active = useMemo(() => new Set(selected?.units),[selected]);
  const text = useMemo(() => textBoxes(map,selected),[map,selected]);
  const cells = useMemo(() => {
    const from = selected?.anchor.fragment?.cell;
    const to = selected?.focus.fragment?.cell;
    if (!from || !to || selected?.units.length !== 1 ||
      from.table !== to.table || from.cell !== to.cell) return [];
    return map.fragments.filter(f => f.kind === "cell" && f.cell?.table === from.table &&
      f.cell.cell === from.cell && f.owner.blockId === selected.units[0].owner.blockId);
  }, [map,selected]);
  return <WordPaper page={page} zoom={zoom} mapped>
    <div data-testid="studio-rail-strip" data-page-number={map.pageNumber} aria-hidden
      className="absolute inset-y-0 -left-[18px] w-4 cursor-pointer">
      {rows.map(({ unit, piece },i) =>
        <div key={i} className="pointer-events-none absolute inset-x-0 flex justify-center py-px"
          data-child-index={unit.owner.childIndex} data-complete={unit.complete}
          data-highlighted={active.has(unit) ? "selected" : hover === unit ? "hover" : undefined}
          style={{ top: piece.top * 100 / map.height + "%", height: (piece.bottom-piece.top) * 100 / map.height + "%" }}>
          <div className={"rounded-full " + (active.has(unit) ? "w-2 bg-blue-600"
            : hover === unit ? "w-2 bg-sky-500"
            : unit.complete ? "w-1 bg-slate-300" : "w-1 border border-dashed border-slate-400")} />
        </div>)}
    </div>
    <div aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden">
      {rows.map(({ unit,piece },i) => {
        const chosen = active.has(unit);
        if (!chosen && hover !== unit) return null;
        const tint = chosen ? "bg-blue-500/15 ring-blue-500/40" : "bg-sky-400/15 ring-sky-500/50";
        return piece.boxes.map((box,j) =>
          <span data-testid="studio-word-highlight" key={i+"-"+j}
            className={"absolute ring-1 ring-inset " + tint} style={pageRectangle(box,map)} />);
      })}
      {text.map((box,i) => <span key={i} style={pageRectangle(box,map)} className="absolute bg-blue-600/20" />)}
      {cells.map((cell,i) => <span key={i} data-testid="studio-edit-cell-highlight" style={pageRectangle(cell,map)}
        className="absolute bg-blue-600/15 ring-2 ring-inset ring-blue-600" />)}
      {fragment && <span style={pageRectangle(fragment,map)} className="absolute bg-sky-500/25" />}
    </div>
    {marks && <Marks map={map} />}
  </WordPaper>;
});
