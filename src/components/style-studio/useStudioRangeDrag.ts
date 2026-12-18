import { useCallback, useEffect, useRef, useState } from "react";
import type { KeyboardEvent, PointerEvent } from "react";
import type { BodyChildRange } from "../../types/studioCompare";
import { measurePages, positionAtCut, positionAtLocation, type PageGeometry, type SourceTargets } from "./studioSourceGeometry";
import { resolveDragCutPreview, validateZoneRangeAgainstReport } from "./studioZoningModel";
import type { StudioZoningController } from "./useStudioZoning";

type Edge = "start" | "end";

interface Gesture {
  edge: Edge;
  handle: HTMLButtonElement;
  pointerId: number | null;
  cut: number | null;
  clientY?: number;
}

function edgeCut(range: BodyChildRange, edge: Edge) {
  return edge === "start" ? range.startChildIdx : range.endChildIdxExclusive;
}

function hitCut(
  targets: SourceTargets, geometry: PageGeometry, y: number
): number | null {
  if (y < 0 || y > geometry.height) return null;
  let nearest: number | null = null;
  let distance = 16;
  for (const cut of targets.cuts.keys()) {
    const point = positionAtCut(geometry, targets, cut);
    if (!point || point.top < 0 || point.top > geometry.height) continue;
    const delta = Math.abs(point.top - y);
    if (delta < distance) {
      nearest = cut;
      distance = delta;
    } else if (delta === distance) {
      nearest = null;
    }
  }
  // An estimated line must not redirect a drop to the next legal bookmark.
  for (const location of targets.uncertain) {
    const point = positionAtLocation(geometry, location);
    if (point && Math.abs(point.top - y) <= distance) return null;
  }
  return nearest;
}

function evaluate(zoning: StudioZoningController, edge: Edge, cut: number) {
  const { report, selectedRange } = zoning;
  if (!report || !selectedRange) return;
  const range = edge === "start"
    ? { ...selectedRange, startChildIdx: cut }
    : { ...selectedRange, endChildIdxExclusive: cut };
  const result = resolveDragCutPreview(report, cut, edgeCut(selectedRange, edge));
  const valid = validateZoneRangeAgainstReport(report, range, zoning.excludedRanges);
  return {
    range,
    reason: result.illegalReason ?? valid.reason,
    warning: result.sectionWarning,
  };
}

const adjustmentKeys = new Set(["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End"]);

// While a handle is held, the gesture owns a tentative range only. The same
// source validator runs again on release against the current mounted pages.
export function useStudioRangeDrag(
  zoning: StudioZoningController,
  targets: SourceTargets,
  geometry: PageGeometry,
  getContainer: () => HTMLElement | null
) {
  const { selectedRange, report } = zoning;
  const active = useRef<Gesture | null>(null);
  const [gesture, setGesture] = useState<Gesture | null>(null);
  const update = (next: Gesture) => {
    active.current = next;
    setGesture(next);
  };
  const cancel = useCallback(() => {
    const current = active.current;
    if (!current) return;
    active.current = null;
    setGesture(null);
    const { handle, pointerId } = current;
    if (pointerId !== null && handle.hasPointerCapture?.(pointerId)) {
      handle.releasePointerCapture(pointerId);
    }
  }, []);

  useEffect(() => cancel, [
    cancel, targets, selectedRange?.startChildIdx, selectedRange?.endChildIdxExclusive,
    zoning.styleOnly, zoning.pendingStart, zoning.pendingEnd,
  ]);
  const adjusting = gesture !== null;
  useEffect(() => {
    if (!adjusting) return;
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      event.preventDefault();
      cancel();
    };
    window.addEventListener("keydown", escape, true);
    window.addEventListener("blur", cancel);
    return () => {
      window.removeEventListener("keydown", escape, true);
      window.removeEventListener("blur", cancel);
    };
  }, [adjusting, cancel]);

  useEffect(() => {
    if (gesture?.clientY === undefined) return;
    const container = getContainer();
    if (!container) return;
    const rect = container.getBoundingClientRect();
    const y = gesture.clientY - rect.top;
    const direction = y < 24 ? -1 : y > rect.height - 24 ? 1 : 0;
    if (direction === 0) return;
    const timer = window.setInterval(() => {
      container.scrollTop += direction * 10;
    }, 24);
    return () => window.clearInterval(timer);
  }, [gesture?.clientY, getContainer]);

  const finish = (current: Gesture, cut: number | null) => {
    cancel();
    if (cut === null || !selectedRange || cut === edgeCut(selectedRange, current.edge)) return;
    if (!targets.cuts.has(cut)) return;
    const result = evaluate(zoning, current.edge, cut);
    if (!result || result.reason) return;
    if (current.edge === "start") zoning.setStartCut(cut);
    else zoning.setEndCut(cut);
  };

  const handlers = (edge: Edge) => ({
    onPointerDown(event: PointerEvent<HTMLButtonElement>) {
      if (active.current || !selectedRange || event.button !== 0) return;
      event.preventDefault();
      event.currentTarget.focus({ preventScroll: true });
      event.currentTarget.setPointerCapture?.(event.pointerId);
      update({ edge, handle: event.currentTarget, pointerId: event.pointerId, cut: edgeCut(selectedRange, edge) });
    },
    onPointerMove(event: PointerEvent<HTMLButtonElement>) {
      const current = active.current;
      if (!current || current.pointerId !== event.pointerId) return;
      update({ ...current, clientY: event.clientY });
    },
    onPointerUp(event: PointerEvent<HTMLButtonElement>) {
      const current = active.current;
      if (!current || current.pointerId !== event.pointerId) return;
      const container = getContainer();
      if (!container || current.clientY === undefined) return cancel();
      const rect = container.getBoundingClientRect();
      if (event.clientX < rect.left || event.clientX > rect.right) return cancel();
      finish(current, hitCut(targets, measurePages(container), event.clientY - rect.top));
    },
    onPointerCancel(event: PointerEvent<HTMLButtonElement>) {
      if (active.current?.pointerId === event.pointerId) cancel();
    },
    onLostPointerCapture(event: PointerEvent<HTMLButtonElement>) {
      if (active.current?.pointerId === event.pointerId) cancel();
    },
    onBlur: cancel,
    onKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
      const current = active.current;
      if (!selectedRange || !report || (current && current.pointerId !== null)) return;
      if (!adjustmentKeys.has(event.key) || event.ctrlKey || event.metaKey || event.altKey) return;
      event.preventDefault();
      event.stopPropagation();
      const step = event.key === "ArrowDown" || event.key === "ArrowRight" || event.key === "Home" ? 1 : -1;
      const origin = current?.cut ?? edgeCut(selectedRange, edge);
      const total = report.totalTopLevelChildren;
      const first = event.key === "Home" ? 0 : event.key === "End" ? total : origin + step;
      for (let cut = first; cut >= 0 && cut <= total; cut += step) {
        if (!targets.cuts.has(cut)) continue;
        const result = evaluate(zoning, edge, cut);
        if (result && !result.reason) {
          update({ edge, handle: event.currentTarget, pointerId: null, cut });
          return;
        }
      }
    },
    onKeyUp(event: KeyboardEvent<HTMLButtonElement>) {
      const current = active.current;
      if (current?.pointerId !== null || !adjustmentKeys.has(event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      finish(current, current.cut);
    },
  });

  const container = getContainer();
  const cut = gesture?.clientY !== undefined && container
    ? hitCut(targets, geometry, gesture.clientY - container.getBoundingClientRect().top)
    : gesture?.cut;
  const preview = gesture && cut != null ? evaluate(zoning, gesture.edge, cut) : null;
  return { handlers, gesture, cut, preview };
}
