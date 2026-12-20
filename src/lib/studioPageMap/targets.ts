import type {
  PageRect, Point, PrintedPage, StudioWordCell, StudioWordOwner, WordMarkKind, WordSpan,
} from "../../types/studioPageMap";

export type TargetKind = "text" | "paragraph" | "table" | "cell" | "picture" | "mark";

export interface PageFragment extends PageRect {
  kind: TargetKind;
  owner: StudioWordOwner;
  story: number;
  start: number;
  end: number;
  /** Present only for verified, editable text boundaries within this owner. */
  utf16?: { start: number; end: number };
  mark?: WordMarkKind;
  hint?: boolean;
  cell?: Pick<StudioWordCell, "table" | "row" | "col" | "cell" | "span" | "rowSpan">;
}

export interface TargetMap {
  readonly pageNumber: number;
  readonly width: number;
  readonly height: number;
  readonly fragments: readonly PageFragment[];
  readonly images: readonly PageRect[];
  readonly owners: ReadonlyMap<string, readonly PageFragment[]>;
}

export function inside(rect: PageRect, point: Point, inset = 0) {
  return point.x >= rect.x + inset && point.x < rect.x + rect.width - inset
    && point.y >= rect.y + inset && point.y < rect.y + rect.height - inset;
}

export function middle(box: PageRect) {
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

export function onPage(a: PageRect, page: Pick<PrintedPage, "width" | "height">) {
  const x = Math.max(a.x, 0);
  const y = Math.max(a.y, 0);
  const width = Math.min(a.x + a.width, page.width) - x;
  const height = Math.min(a.y + a.height, page.height) - y;
  if ([x,y,width,height].every(Number.isFinite) && width > 0 && height > 0) return { x,y,width,height };
}

export function owns(span: WordSpan): span is WordSpan & { owner: StudioWordOwner } {
  const { start, end, owner } = span;
  return span.story === 1 && Number.isSafeInteger(start) && Number.isSafeInteger(end)
    && start >= 0 && end > start && !!owner?.blockId.trim()
    && Number.isSafeInteger(owner.childIndex) && owner.childIndex >= 0
    && Number.isSafeInteger(owner.paragraphStart) && owner.paragraphStart >= 0
    && Number.isSafeInteger(owner.paragraphEnd)
    && owner.paragraphStart <= start && owner.paragraphEnd >= end;
}

export function fragment(kind: TargetKind, span: WordSpan & { owner: StudioWordOwner }, box: PageRect): PageFragment {
  return {
    kind, owner: span.owner, start: span.start, end: span.end, story: span.story,
    x: box.x, y: box.y, width: box.width, height: box.height,
  };
}

export function origin(cell: StudioWordCell) {
  const { table, row, col, span, rowSpan } = cell;
  return { table, cell: cell.cell, row, col, span, rowSpan };
}

/** CSS dimensions are measured again on every event. Scrolling changes the
 * origin only. A resize, zoom or DPR change invalidates an active gesture. */
export interface PageTransform {
  left: number;
  top: number;
  width: number;
  height: number;
  deviceScale: number;
  generation: number;
}

export function sameScale(a: PageTransform, b: PageTransform) {
  return a.generation === b.generation && a.width === b.width && a.height === b.height
    && a.deviceScale === b.deviceScale;
}

export function pagePoint(map: TargetMap, view: PageTransform, client: Point) {
  if (![view.width,view.height,view.deviceScale,map.width,map.height].every(v => Number.isFinite(v) && v > 0)) return;
  const sx = map.width / view.width;
  const sy = map.height / view.height;
  const x = (client.x - view.left) * sx;
  const y = (client.y - view.top) * sy;
  if (x >= 0 && y >= 0 && x < map.width && y < map.height) {
    return { x, y, rounding: Math.max(sx, sy) / (2 * view.deviceScale) };
  }
}

/** A request identifies the intended surface. Table strip selection never
 * implicitly grants permission to write a cell or edit its contents. */
export function hitPage(map: TargetMap, kind: TargetKind, point: Point, rounding: number): PageFragment | undefined {
  if (![point.x,point.y,rounding].every(Number.isFinite) || rounding < 0) return;
  if ((kind === "text" || kind === "mark") && map.images.some(o => inside(o, point))) return;
  const inset = kind === "cell" ? Math.max(2.5, 2 + rounding)
    : kind === "picture" ? Math.max(1, 0.6 + rounding) : Math.max(0.5, rounding);
  let match: PageFragment | undefined;
  for (const item of map.fragments) {
    if (!inside(item, point)) continue;
    if (item.kind === "picture" && (kind === "text" || kind === "mark")) return;
    if (item.kind !== kind || item.hint) continue;
    // Overlapping *raw* boxes stay ambiguous even if only one survives
    // the inset. A candidate at the edge cannot redirect to its neighbor.
    if (match || !inside(item, point, inset)) return;
    match = item;
  }
  if (match?.cell && (kind === "text" || kind === "mark")) {
    const cell = hitPage(map,"cell",point,rounding)?.cell;
    if (cell?.table !== match.cell.table || cell.cell !== match.cell.cell) return;
  }
  return match;
}

export function findFragments(map: TargetMap, target: Pick<PageFragment, "kind" | "owner" | "start" | "end" | "story">) {
  const group = map.owners.get(target.owner.blockId);
  if (!group) return [];
  return group.filter(f => f.story === target.story && f.kind === target.kind
    && f.owner.zone === target.owner.zone && f.owner.childIndex === target.owner.childIndex
    && (f.kind === "paragraph" || f.kind === "table" || (f.start < target.end && f.end > target.start)));
}
