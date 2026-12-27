import { BookOpen, LockKeyhole } from "lucide-react";
import { memo, useLayoutEffect, useMemo, useRef, type ReactNode } from "react";
import type { RailPiece, RailRange, RailUnit } from "../../lib/studioPageMap/selection";
import type { PageFragment, TargetMap } from "../../lib/studioPageMap/targets";
import type { PageRect, StudioDirectContent, WordMarkKind } from "../../types/studioPageMap";
import type { RailWindow, StudioWordPage } from "./studioWordPages";

export const wordPageLabels = {
  authoring: "模板", complete: "完整示例", starting: "新建文档效果", reference: "参考范文",
};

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
    const label = wordPageLabels[identity.mode];
    canvas.dataset.mode = identity.mode;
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

function textPath(map: TargetMap, selected?: RailRange): string {
  const from = selected?.anchor.fragment;
  const to = selected?.focus.fragment;
  if (from?.kind !== "text" || to?.kind !== "text") return "";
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
  // One overlay per page. Separate subpaths keep the measured gaps and
  // fractional glyph boundaries without laying out a DOM node for each.
  return boxes.map(b => `M${b.x} ${b.y}h${b.width}v${b.height}h-${b.width}Z`).join("");
}

interface Props {
  page: RailWindow["pages"][number];
  units: readonly RailUnit[];
  content?: StudioDirectContent;
  zoom: number;
  marks: boolean;
  selected?: RailRange;
  hover?: RailUnit;
  fragment?: PageFragment;
}

function purpose(unit: RailUnit, content?: StudioDirectContent) {
  const policy = content?.protection;
  const { blockId,zone,unit: member } = unit.owner;
  if (!content || !member || zone !== "editable" || content.blocks[member.ordinal]?.id !== blockId) return;
  const owner = content.owners?.find(o => o.fixed && o.blockIds.includes(blockId));
  if (owner && owner !== content.owners![0] && owner !== content.owners!.at(-1)) return "interior";
  if (!policy) return;
  const suffix = member.ordinal - (content.blocks.length - policy.suffixIds.length);
  if (policy.prefixIds[member.ordinal] === blockId) return "prefix";
  if (policy.suffixIds[suffix] === blockId) return "suffix";
}

// Pointer updates only change a subset of the printed strips. Keep the
// geometry, fixed boundaries and example markers of all other rows intact.
const StripRow = memo(function StripRow({ rows, i, examples, height, highlight }: {
  rows: readonly { unit: RailUnit; piece: RailPiece; fixed: ReturnType<typeof purpose> }[];
  i: number;
  examples: ReadonlySet<string>;
  height: number;
  highlight?: "selected" | "hover";
}) {
  const { unit, piece, fixed } = rows[i];
  const start = fixed && rows[i-1]?.fixed !== fixed;
  const end = fixed && rows[i+1]?.fixed !== fixed;
  const example = examples.has(unit.owner.blockId);
  const label = example ? "仅作示例" : fixed && (fixed === "prefix" ? "开头固定" : fixed === "interior" ? "中间固定" : "结尾固定");
  return <div className="absolute inset-x-0 flex justify-center py-px"
    role={label ? "img" : undefined} data-example={example || undefined} aria-label={label} title={label}
    data-fixed-side={fixed}
    data-child-index={unit.owner.childIndex} data-complete={unit.complete}
    data-highlighted={highlight}
    style={{ top: piece.top * 100 / height + "%", height: (piece.bottom-piece.top) * 100 / height + "%" }}>
    {example && !examples.has(rows[i-1]?.unit.owner.blockId) &&
      <BookOpen aria-hidden size={14} className="absolute left-px top-0 z-10 rounded bg-teal-50 p-px text-teal-800" />}
    {fixed && <span aria-hidden className={"absolute inset-y-0 left-0 w-1 border-l-2 border-amber-600/70 "+
      (start ? "rounded-tl border-t-2 " : "")+(end ? "rounded-bl border-b-2" : "")} />}
    {start && <LockKeyhole aria-hidden data-testid="studio-rail-lock" size={14}
      className="absolute left-px top-0 z-10 rounded bg-amber-50 p-px text-amber-800" />}
    <div className={"rounded-full " + (highlight === "selected" ? "w-2 bg-blue-600"
      : highlight === "hover" ? "w-2 bg-sky-500"
      : example ? "w-1 bg-teal-600/75"
      : fixed && unit.complete ? "w-1 bg-amber-500/75"
      : unit.complete ? "w-1 bg-slate-300" : "w-1 border border-dashed border-slate-400")} />
  </div>;
});

export const WordRailPage = memo(function WordRailPage({
  page, units, content, zoom, marks, selected, hover, fragment,
}: Props) {
  const { targets: map } = page;
  const rows = useMemo(() => units.flatMap(unit =>
    unit.pieces.filter(p => p.pageNumber === map.pageNumber).map(piece => ({
      unit, piece, fixed: page.identity.mode === "authoring" ? purpose(unit,content) : undefined,
    } as const))), [map,units,content,page.identity.mode]);
  const active = useMemo(() => new Set(selected?.units),[selected]);
  const examples = useMemo(() => new Set(page.identity.mode === "authoring" ? content?.exampleIds : undefined),
    [content,page.identity.mode]);
  const fillable = useMemo(() => {
    if (!content?.form || page.identity.mode !== "authoring") return [];
    const ids = new Set(content.form.occurrences.flatMap(o => o.cell
      ? [JSON.stringify([o.blockId,o.cell.row+1,o.cell.col+1])] : []));
    return map.fragments.filter(f => f.kind === "cell" && !f.hint && f.cell &&
      ids.has(JSON.stringify([f.owner.blockId,f.cell.row,f.cell.col])));
  }, [content, page.identity.mode, map]);
  const text = useMemo(() => textPath(map,selected),[map,selected]);
  const cells = useMemo(() => {
    const from = selected?.anchor.fragment?.cell;
    const to = selected?.focus.fragment?.cell;
    if (!from || !to || selected?.units.length !== 1 ||
      from.table !== to.table || from.cell !== to.cell) return [];
    return map.fragments.filter(f => f.kind === "cell" && f.cell?.table === from.table &&
      f.cell.cell === from.cell && f.owner.blockId === selected.units[0].owner.blockId);
  }, [map,selected]);
  return <WordPaper page={page} zoom={zoom} mapped>
    <div data-testid="studio-rail-strip" data-page-number={map.pageNumber}
      className="absolute inset-y-0 -left-[18px] w-4 cursor-pointer">
      {rows.map(({ unit },i) => <StripRow key={i} rows={rows} i={i} examples={examples} height={map.height}
        highlight={active.has(unit) ? "selected" : hover === unit ? "hover" : undefined} />)}
    </div>
    <div aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden" style={{ contain: "layout" }}>
      {rows.map(({ unit,piece,fixed },i) => {
        const chosen = active.has(unit);
        if (!chosen && hover !== unit) return fixed && piece.boxes.map((box,j) =>
          box.kind === "picture" && <span key={i+"-"+j} data-testid="studio-rail-fixed-picture"
            className="absolute ring-1 ring-inset ring-amber-600/60" style={pageRectangle(box,map)} />);
        const tint = chosen ? "bg-blue-500/15 ring-blue-500/40" : "bg-sky-400/15 ring-sky-500/50";
        return piece.boxes.map((box,j) =>
          <span data-testid="studio-word-highlight" key={i+"-"+j}
            className={"absolute ring-1 ring-inset " + tint} style={pageRectangle(box,map)} />);
      })}
      {fillable.map((box,i) => <span key={i} data-testid="studio-cells-permission" style={pageRectangle(box,map)}
        className="absolute rounded-sm bg-emerald-400/10 ring-1 ring-inset ring-emerald-600/70" />)}
      {text && <svg data-testid="studio-rail-text" viewBox={"0 0 " + map.width + " " + map.height}
        preserveAspectRatio="none" className="absolute inset-0 h-full w-full text-blue-600">
        <path d={text} fill="currentColor" fillOpacity={.2} />
      </svg>}
      {cells.map((cell,i) => <span key={i} data-testid="studio-edit-cell-highlight" style={pageRectangle(cell,map)}
        className="absolute bg-blue-600/15 ring-2 ring-inset ring-blue-600" />)}
      {fragment && <span style={pageRectangle(fragment,map)} className="absolute bg-sky-500/25" />}
    </div>
    {marks && <Marks map={map} />}
  </WordPaper>;
});
