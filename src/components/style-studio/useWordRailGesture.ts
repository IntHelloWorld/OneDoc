import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { getModalStackDepth } from "../common/ModalDialog";
import { pagePoint, sameScale, type PageTransform, type TargetKind } from "../../lib/studioPageMap/targets";
import type { RailPoint, RailRange } from "../../lib/studioPageMap/selection";
import type { Point, StudioDirectContent } from "../../types/studioPageMap";
import type { FieldLocation } from "./directFieldLocation";
import type { RailWindow, StudioWordPages } from "./studioWordPages";

export function canvasTransform(el: HTMLElement, generation: number): PageTransform {
  const { left, top, width, height } = el.getBoundingClientRect();
  return { left, top, width, height, generation, deviceScale: window.devicePixelRatio };
}

type Kind = TargetKind | "rail";
type Drag = {
  id: number;
  anchor: RailPoint;
  kind: Kind;
  start: Point;
  client: Point;
};

export interface RailFeedback {
  hover?: RailPoint;
  pending?: RailRange;
  selection?: RailRange;
  editable?: boolean;
  assignable?: boolean;
  /** Bound to the committed gesture, its original transforms and its live viewer. */
  canEdit?(): boolean;
  canAssign?(): boolean;
  canReview?(): boolean;
  dragging?: boolean;
  reason?: "escape" | "capture" | "scale" | "stale" | "miss" | "incomplete";
}

function samePoint(a?: RailPoint, b?: RailPoint) {
  return a?.unit === b?.unit && a?.pageNumber === b?.pageNumber && a?.fragment === b?.fragment;
}

function clientPoint(event: PointerEvent): Point {
  return { x: event.clientX, y: event.clientY };
}

function resolvePoint(
  sheet: RailWindow, transforms: PageTransform[], client: Point, mode: TargetKind,
  required?: Kind, hoverOnly = false,
) {
  for (const [index, page] of sheet.pages.entries()) {
    const view = transforms[index];
    const dx = client.x - view.left;
    // The strip is a fixed 16 CSS pixels wide, separated from the page by 2px.
    const strip = dx >= -18 && dx < -2;
    const at = pagePoint(page.targets, view, strip ? { x: view.left, y: client.y } : client);
    if (!at) continue;
    const kind = strip ? "rail" : mode;
    if (required && kind !== required) return;
    const hit = (type: Kind) => sheet.rail.hit(page.identity.pageNumber, at, at.rounding, type);
    const result = hit(kind);
    if (result || !hoverOnly || strip) return result;
    // Blank ink may indicate its owning interval on hover, never on commit.
    const owners = [hit("paragraph"), hit("table"), hit("picture")].filter(p => !!p);
    if (owners.length && owners.every(p => p.unit === owners[0].unit)) return owners[0];
    return;
  }
}

/** Capture on the stationary viewport. No child needs to keep receiving
 * events when a drag crosses the gap between two printed pages. */
export function useWordRailGesture(
  raster: RefObject<HTMLDivElement | null>, viewer: StudioWordPages,
  sheet: RailWindow | undefined, zoom: number, mode: TargetKind,
  content?: StudioDirectContent, restoreId?: string,
  restoreRange?: readonly [string,string], location?: FieldLocation,
) {
  const [feedback, setFeedback] = useState<RailFeedback>({});
  const prior = useRef<RailWindow | undefined>(undefined);
  const located = useRef<FieldLocation | undefined>(undefined);
  const from = restoreRange?.[0];
  const to = restoreRange?.[1];

  useLayoutEffect(() => {
    const port = raster.current;
    setFeedback({});
    if (!sheet || !port) {
      prior.current = undefined;
      located.current = undefined;
      return;
    }
    const requested = located.current !== location ? location?.range : undefined;
    located.current = location;
    const restore = location || prior.current === sheet ? undefined :
      from !== undefined && to !== undefined ? [from,to] as const : restoreId;
    prior.current = sheet;
    return bind(port, viewer, sheet, zoom, mode, setFeedback, content, restore, requested);
  }, [raster, viewer, sheet, zoom, mode, content, restoreId, from, to, location]);
  return feedback;
}

function bind(
  port: HTMLDivElement, viewer: StudioWordPages, sheet: RailWindow, zoom: number,
  mode: TargetKind, publish: (value: RailFeedback) => void,
  content?: StudioDirectContent, restore?: string | readonly [string,string], requested?: RailRange,
) {
  let live = true;
  let drag: Drag | undefined;
  let baseline: PageTransform[] | undefined;
  let current: RailFeedback = {};
  let pointer: Point | undefined;
  let frame = 0;

  function show(next: RailFeedback) {
    current = next;
    publish(next);
  }

  function release() {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    const id = drag?.id;
    drag = undefined;
    if (id !== undefined && port.hasPointerCapture(id)) port.releasePointerCapture(id);
  }

  function cancel(reason: RailFeedback["reason"]) {
    release();
    pointer = undefined;
    baseline = undefined;
    show({ reason });
  }

  // A true viewport scroll moves the page by the inverse scroll delta.
  // A sidebar or toolbar can translate every page without changing its scale.
  function anchored(view: PageTransform) {
    return { ...view, left: view.left + port.scrollLeft, top: view.top + port.scrollTop };
  }

  function changed(view: PageTransform, index: number) {
    if (!baseline) return false;
    const before = baseline[index];
    const now = anchored(view);
    return !sameScale(before,now) || Math.abs(before.left-now.left) > 1/32 ||
      Math.abs(before.top-now.top) > 1/32;
  }

  function measure() {
    if (getModalStackDepth() && !drag) return;
    if (!viewer.isLive(sheet) || getModalStackDepth() ||
        sheet.pages.some(p => !port.contains(p.canvas))) {
      cancel("stale");
      return;
    }
    const views = sheet.pages.map(p => canvasTransform(p.canvas, zoom));
    if (views.some((v,i) => v.width <= 0 || v.height <= 0 || changed(v,i))) {
      cancel("scale");
      return;
    }
    return views;
  }

  function inside(client: Point) {
    const { left, top } = port.getBoundingClientRect();
    return client.x >= left && client.y >= top &&
      client.x < left + port.clientWidth && client.y < top + port.clientHeight;
  }

  function down(event: PointerEvent) {
    const client = clientPoint(event);
    if (event.button !== 0 || !event.isPrimary || drag || !inside(client)) return;
    const views = measure();
    if (!views) return;
    const point = resolvePoint(sheet, views, client, mode);
    if (!point) return cancel("miss");
    const anchor = event.shiftKey && current.selection ? current.selection.anchor : point;
    if (anchor.fragment?.kind !== point.fragment?.kind) return cancel("miss");
    event.preventDefault();
    port.focus({ preventScroll: true });
    port.setPointerCapture(event.pointerId);
    pointer = client;
    baseline = views.map(anchored);
    drag = {
      id: event.pointerId, anchor, kind: point.fragment?.kind ?? "rail",
      client, start: client,
    };
    show({ dragging: true, hover: point, pending: sheet.rail.range(anchor,point) });
  }

  function extend() {
    if (!drag) return;
    const views = measure();
    if (!views) return;
    const focus = inside(drag.client)
      ? resolvePoint(sheet, views, drag.client, mode, drag.kind) : undefined;
    if (samePoint(focus,current.hover)) return;
    const pending = focus && sheet.rail.range(drag.anchor,focus);
    show({ dragging: true, hover: focus, pending });
  }

  function scrollStep(from?: Point) {
    if (!drag) return;
    const { top,left } = port.getBoundingClientRect();
    const height = port.clientHeight;
    const y = drag.client.y - top;
    const edge = Math.min(56, height / 5);
    const delta = y < edge ? y - edge : Math.max(0, y - height + edge);
    if (!delta || !edge) return;
    const direction = Math.sign(delta);
    const depth = Math.min(1, Math.abs(delta) / edge);
    const normal = 4 + 68 * depth ** 2;
    const distance = direction * (drag.client.y - drag.start.y);
    // Keep short, lateral and shallow drags precise. Accelerate only a
    // deliberate vertical pull into the outer fifth of the scrolling band.
    if (depth <= .8 || distance < height / 3 || distance < Math.abs(drag.client.x - drag.start.x)
        || drag.client.x < left || drag.client.x >= left + port.clientWidth) {
      return { pixels: direction * Math.ceil(normal) };
    }
    const travel = from ? direction * (drag.client.y - from.y) : 0;
    const entry = Math.min(420, height / 3, travel * .65);
    const held = Math.min(136, height / 9);
    const extra = Math.max(normal,entry,held) - normal;
    const pixels = direction * Math.ceil(normal + extra * (depth - .8) * 5);
    // A single steep, fast crossing to the very edge can turn a page.
    // Slow approaches and stationary frames never accumulate a turn.
    const turn = from && depth >= .9 && travel >= height / 3 &&
      travel >= 2 * Math.abs(drag.client.x - from.x) && from.y >= top && from.y < top + height
      ? { y: from.y, top, height } : undefined;
    return { pixels, turn };
  }

  function tick(step: ReturnType<typeof scrollStep>) {
    frame = 0;
    if (!drag || !step) return;
    const views = measure();
    if (!views) return;
    const { pixels, turn } = step;
    const direction = Math.sign(pixels);
    let stride = 0;
    if (turn) {
      const { top, height, y } = turn;
      const index = views.findIndex(v => y >= v.top && y < v.top + v.height);
      const next = index >= 0 && views[index + direction];
      if (next && next.height >= height / 2) {
        const boundary = direction > 0 ? next.top - top : top + height - next.top - next.height;
        // Keep a tenth of the old view and at least that much context before
        // the adjacent sheet, including when its first line is already visible.
        if (boundary > height / 2) stride = Math.floor(Math.min(height,boundary) - height / 10);
      }
    }
    const before = port.scrollTop;
    port.scrollTop += stride ? direction * stride : pixels;
    if (port.scrollTop === before) return extend();
    // A stationary pointer changes its target when the viewport moves.
    extend();
    if (!drag) return;
    // Give a page turn a brief landing pause. Moving away stops scrolling
    // immediately and reversing never carries momentum across the viewport.
    const resume = stride ? performance.now() + 80 : 0;
    const nextFrame = (now: number) => {
      const next = scrollStep();
      if (next && now < resume && Math.sign(next.pixels) === direction) frame = requestAnimationFrame(nextFrame);
      else tick(next);
    };
    frame = requestAnimationFrame(nextFrame);
  }

  function move(event: PointerEvent) {
    if (!event.isPrimary) return;
    const client = clientPoint(event);
    if (drag) {
      if (event.pointerId !== drag.id) return;
      const from = drag.client;
      drag.client = client;
      // Start scrolling with this event. A stationary pointer continues
      // on subsequent frames. Validate the pre- and post-scroll geometry.
      const step = !frame && Math.hypot(client.x-drag.start.x,client.y-drag.start.y) > 2
        ? scrollStep(from) : undefined;
      if (step) tick(step);
      else extend();
      return;
    }
    pointer = client;
    hoverAt(client);
  }

  function hoverAt(client: Point) {
    const views = measure();
    if (!views) return;
    const hover = inside(client) ? resolvePoint(sheet, views, client, mode, undefined, true) : undefined;
    if (!samePoint(hover,current.hover)) show({ ...current, hover });
  }

  function commit(selection: RailRange | undefined) {
    if (!selection) return cancel("incomplete");
    if (!measure()) return;
    const authoring = sheet.pages.every(page => page.identity.mode === "authoring");
    const editable = authoring && selection.editable;
    if (editable && !viewer.canUse(sheet,selection)) return cancel("stale");
    const assignable = authoring && !!content && viewer.canAssign(sheet,selection,content);
    release();
    // A native picker can outlive the modal, current sheet or even session.
    // Recheck the *original* selection and scroll-adjusted origins on return.
    const unchanged = () => live && current.selection === selection && !!baseline && viewer.isLive(sheet) &&
      sheet.pages.every((p,i) => port.contains(p.canvas) && !changed(canvasTransform(p.canvas,zoom),i));
    const canEdit = () => editable && unchanged() && viewer.canUse(sheet,selection);
    const canAssign = () => assignable && unchanged() && viewer.canAssign(sheet,selection,content);
    const canReview = authoring && content && !assignable && viewer.canAssign(sheet,selection,content,true)
      ? () => unchanged() && viewer.canAssign(sheet,selection,content,true) : undefined;
    show({ selection, editable, assignable, hover: selection.focus, canEdit, canAssign, canReview });
  }

  function up(event: PointerEvent) {
    if (!drag || event.pointerId !== drag.id) return;
    if (!port.hasPointerCapture(event.pointerId)) return cancel("capture");
    const views = measure();
    if (!views) return;
    pointer = clientPoint(event);
    const point = inside(pointer) ? resolvePoint(sheet, views, pointer, mode, drag.kind) : undefined;
    if (!point) return cancel("miss");
    const range = sheet.rail.range(drag.anchor,point);
    // Recheck both endpoints on release. Keep the immutable highlight
    // identity if this exact range was already painted during the drag.
    const prior = current.pending;
    commit(range && prior?.anchor === range.anchor && samePoint(prior.focus,range.focus) ? prior : range);
  }

  function key(event: KeyboardEvent) {
    if (event.defaultPrevented || getModalStackDepth() || event.isComposing) return;
    if (event.key === "Escape" && (drag || current.selection)) {
      event.preventDefault();
      cancel("escape");
      return;
    }
    if (drag || event.target !== port || event.altKey || event.ctrlKey || event.metaKey ||
        (event.key !== "ArrowDown" && event.key !== "ArrowUp")) return;
    event.preventDefault();
    const views = measure();
    if (!views) return;
    const { units } = sheet.rail;
    const prior = current.selection;
    const forward = event.key === "ArrowDown";
    const step = forward ? 1 : -1;
    let index = prior ? units.indexOf(prior.focus.unit) + step : forward ? 0 : units.length - 1;
    // A window may begin or end inside a split paragraph. Ordinary
    // navigation can pass incomplete pieces, extension cannot cross them.
    if (!prior || !event.shiftKey) {
      while (units[index] && !units[index].complete) index += step;
    }
    if (!units[index]) return;
    const hit = stripWitness(index,views,forward);
    if (!hit) return cancel("miss");
    baseline = views.map(anchored);
    const anchor = event.shiftKey && prior ? prior.anchor : hit.point;
    commit(sheet.rail.range(anchor,hit.point));
    reveal(hit.local);
  }

  function stripWitness(index: number, views: PageTransform[], forward: boolean) {
    const unit = sheet.rail.units[index];
    const piece = forward ? unit.pieces[0] : unit.pieces.at(-1);
    if (!piece) return;
    const n = sheet.pages.findIndex(p => p.identity.pageNumber === piece.pageNumber);
    const view = views[n];
    const map = sheet.pages[n].targets;
    const y = (piece.top+piece.bottom)/2;
    const rounding = Math.max(map.width/view.width,map.height/view.height)/(2*view.deviceScale);
    const point = sheet.rail.hit(piece.pageNumber,{ x: 0,y },rounding,"rail");
    if (!point || point.unit !== unit) return;
    const local = view.top + y * view.height/map.height - port.getBoundingClientRect().top;
    return { point,local };
  }

  function reveal(local: number) {
    if (current.selection && (local < 12 || local > port.clientHeight-12)) port.scrollTop += local-port.clientHeight/2;
  }

  function lost(event: PointerEvent) {
    if (drag?.id === event.pointerId) cancel("capture");
  }
  function leave() {
    pointer = undefined;
    if (!drag && current.hover) show({ ...current, hover: undefined });
  }
  function scroll() {
    if (drag) extend();
    else if (pointer) hoverAt(pointer);
  }
  function resize() {
    if (baseline && getModalStackDepth() && !drag) {
      if (sheet.pages.some((page,i) => changed(canvasTransform(page.canvas,zoom),i))) cancel("scale");
      return;
    }
    if (baseline) measure();
    else if (pointer) hoverAt(pointer);
  }
  function blur() {
    if (drag) cancel("capture");
  }

  const observer = new ResizeObserver(resize);
  observer.observe(port);
  sheet.pages.forEach(p => observer.observe(p.canvas));
  port.addEventListener("pointerdown",down);
  port.addEventListener("pointermove",move);
  port.addEventListener("pointerup",up);
  port.addEventListener("pointerleave",leave);
  port.addEventListener("pointercancel",lost);
  port.addEventListener("lostpointercapture",lost);
  port.addEventListener("scroll",scroll);
  window.addEventListener("keydown",key,true);
  window.addEventListener("blur",blur);
  window.addEventListener("resize",resize);
  if (requested && content && viewer.canUse(sheet,requested)) {
    const views = measure();
    const n = sheet.pages.findIndex(p => p.identity.pageNumber === requested.anchor.pageNumber);
    const box = requested.anchor.fragment;
    if (views && n >= 0 && box) {
      baseline = views.map(anchored);
      commit(requested);
      const y = (box.y + box.height / 2) / sheet.pages[n].targets.height;
      reveal(views[n].top + y * views[n].height - port.getBoundingClientRect().top);
    }
  } else if (restore && content) {
    // Rebuild both witnesses in the new print. Never fall back to a single
    // endpoint if the other or any intervening member has disappeared.
    const views = measure();
    const single = typeof restore === "string";
    const find = (id: string) => sheet.rail.units.findIndex(({ owner,complete }) =>
      complete && owner.zone === "editable" && owner.blockId === id &&
      owner.unit && content.blocks[owner.unit.ordinal]?.id === id &&
      (!single || owner.unit.kind !== "boundary"));
    const start = find(single ? restore : restore[0]);
    const end = single ? start : find(restore[1]);
    if (views && start >= 0 && end >= 0) {
      const anchor = stripWitness(start,views,start <= end);
      const focus = start === end ? anchor : stripWitness(end,views,end < start);
      if (anchor && focus) {
        const range = sheet.rail.range(anchor.point,focus.point);
        if (range && (single || viewer.canAssign(sheet,range,content,true))) {
          baseline = views.map(anchored);
          commit(range);
          reveal(focus.local);
        }
      }
    }
  }
  return () => {
    live = false;
    release();
    observer.disconnect();
    port.removeEventListener("pointerdown",down);
    port.removeEventListener("pointermove",move);
    port.removeEventListener("pointerup",up);
    port.removeEventListener("pointerleave",leave);
    port.removeEventListener("pointercancel",lost);
    port.removeEventListener("lostpointercapture",lost);
    port.removeEventListener("scroll",scroll);
    window.removeEventListener("keydown",key,true);
    window.removeEventListener("blur",blur);
    window.removeEventListener("resize",resize);
  };
}
