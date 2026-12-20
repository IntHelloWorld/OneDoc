import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { getModalStackDepth } from "../common/ModalDialog";
import { pagePoint, sameScale, type PageTransform, type TargetKind } from "../../lib/studioPageMap/targets";
import type { RailPoint, RailRange } from "../../lib/studioPageMap/selection";
import type { Point, StudioDirectContent } from "../../types/studioPageMap";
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
  /** Bound to the committed gesture, its original transforms and its live viewer. */
  canEdit?(): boolean;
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
) {
  const [feedback, setFeedback] = useState<RailFeedback>({});
  const prior = useRef<RailWindow | undefined>(undefined);

  useLayoutEffect(() => {
    const port = raster.current;
    setFeedback({});
    if (!sheet || !port) return;
    const restore = restoreId && prior.current !== sheet && content ? {
      id: restoreId, index: content.blocks.findIndex(b => b.id === restoreId),
    } : undefined;
    prior.current = sheet;
    return bind(port, viewer, sheet, zoom, mode, setFeedback, restore);
  }, [raster, viewer, sheet, zoom, mode, content, restoreId]);
  return feedback;
}

function bind(
  port: HTMLDivElement, viewer: StudioWordPages, sheet: RailWindow, zoom: number,
  mode: TargetKind, publish: (value: RailFeedback) => void,
  restore?: { id: string; index: number },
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

  function scrollStep() {
    if (!drag) return 0;
    const { top } = port.getBoundingClientRect();
    const y = drag.client.y - top;
    const edge = Math.min(56, port.clientHeight / 5);
    const delta = y < edge ? y - edge : Math.max(0, y - port.clientHeight + edge);
    return delta ? Math.sign(delta) * Math.ceil(4 + 68 * Math.min(1, Math.abs(delta) / edge) ** 2) : 0;
  }

  function tick() {
    frame = 0;
    if (!drag || !measure()) return;
    const before = port.scrollTop;
    port.scrollTop += scrollStep();
    if (port.scrollTop === before) return;
    // A stationary pointer changes its target when the viewport moves.
    extend();
    if (drag) frame = requestAnimationFrame(tick);
  }

  function move(event: PointerEvent) {
    if (!event.isPrimary) return;
    const client = clientPoint(event);
    if (drag) {
      if (event.pointerId !== drag.id) return;
      drag.client = client;
      extend();
      if (!frame && drag && Math.hypot(client.x-drag.start.x,client.y-drag.start.y) > 2 && scrollStep()) {
        frame = requestAnimationFrame(tick);
      }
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
    release();
    // A native picker can outlive the modal, current sheet or even session.
    // Recheck the *original* selection and scroll-adjusted origins on return.
    const canEdit = () => live && editable && current.selection === selection && !!baseline &&
      viewer.isLive(sheet) && viewer.canUse(sheet,selection) &&
      sheet.pages.every((p,i) => port.contains(p.canvas) && !changed(canvasTransform(p.canvas,zoom),i));
    show({ selection, editable, hover: selection.focus, canEdit });
  }

  function up(event: PointerEvent) {
    if (!drag || event.pointerId !== drag.id) return;
    if (!port.hasPointerCapture(event.pointerId)) return cancel("capture");
    const views = measure();
    if (!views) return;
    pointer = clientPoint(event);
    const point = inside(pointer) ? resolvePoint(sheet, views, pointer, mode, drag.kind) : undefined;
    if (!point) return cancel("miss");
    commit(sheet.rail.range(drag.anchor,point));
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
    const unit = units[index];
    if (!unit) return;
    chooseUnit(index, views, forward, event.shiftKey ? prior?.anchor : undefined);
  }

  function chooseUnit(index: number, views: PageTransform[], forward: boolean, anchor?: RailPoint) {
    const unit = sheet.rail.units[index];
    const piece = forward ? unit.pieces[0] : unit.pieces.at(-1);
    if (!piece) return cancel("incomplete");
    const n = sheet.pages.findIndex(p => p.identity.pageNumber === piece.pageNumber);
    const view = views[n];
    const map = sheet.pages[n].targets;
    const y = (piece.top+piece.bottom)/2;
    const rounding = Math.max(map.width/view.width,map.height/view.height)/(2*view.deviceScale);
    const point = sheet.rail.hit(piece.pageNumber,{ x: 0,y },rounding,"rail");
    if (!point || point.unit !== unit) return cancel("miss");
    baseline = views.map(anchored);
    commit(sheet.rail.range(anchor ?? point,point));
    const local = view.top + y * view.height/map.height - port.getBoundingClientRect().top;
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
  if (restore && restore.index >= 0) {
    // Never restore character offsets, cell positions or old geometry. A new
    // page must independently identify the same logical block at its new ordinal.
    const index = sheet.rail.units.findIndex(u => u.complete && u.owner.zone === "editable" &&
      u.owner.blockId === restore.id && u.owner.unit?.ordinal === restore.index &&
      u.owner.unit.kind !== "boundary");
    const views = index >= 0 && measure();
    if (views) chooseUnit(index,views,true);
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
