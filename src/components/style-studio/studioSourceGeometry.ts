import { useLayoutEffect, useState } from "react";
import type { LayoutAnchor, LayoutMap } from "../../lib/pdf/layoutMap";
import type { BodyChildRange } from "../../types/style";
import type { DocxBodyChild, DocxBodyStructureReport } from "../../types/studioCompare";

type Location = Pick<LayoutAnchor, "page" | "yRatio">;

export interface SourceTargets {
  children: Map<string, DocxBodyChild>;
  cuts: Map<number, Location>;
  uncertain: Location[];
}

const EPSILON = 1e-6;

// A group or a cut may point to the next available bookmark. Only a direct
// child bookmark identifies the source row, even when text or table cells repeat.
export function buildSourceTargets(report: DocxBodyStructureReport, map: LayoutMap): SourceTargets {
  const children = new Map<string, DocxBodyChild>();
  const cuts = new Map<number, Location>();
  const ambiguous = new Set<string>();
  const owners = new Set<string>();
  for (const child of report.children) {
    if (!child.anchorBlockId) continue;
    if (owners.has(child.anchorBlockId)) ambiguous.add(child.anchorBlockId);
    owners.add(child.anchorBlockId);
  }

  const sorted = [...map.anchors].sort((a, b) => a.page - b.page || a.yRatio - b.yRatio);
  const ids = new Set<string>();
  sorted.forEach((anchor, index) => {
    if (ids.has(anchor.blockId)) ambiguous.add(anchor.blockId);
    ids.add(anchor.blockId);
    const previous = sorted[index - 1];
    if (previous?.page === anchor.page && anchor.yRatio - previous.yRatio <= EPSILON) {
      ambiguous.add(anchor.blockId);
      ambiguous.add(previous.blockId);
    }
  });

  for (const child of report.children) {
    const id = child.anchorBlockId;
    if (!id || ambiguous.has(id) || !ids.has(id)) continue;
    const anchor = map.byBlockId.get(id);
    if (
      !anchor || anchor.interpolated !== false || !Number.isInteger(anchor.page) ||
      anchor.page < 1 || anchor.page > map.totalPages ||
      !Number.isFinite(anchor.yRatio) || anchor.yRatio < 0 || anchor.yRatio >= 1
    ) continue;
    children.set(id, child);
    cuts.set(child.childIdx, anchor);
  }
  // The final cut is the end of the actual last page. A missing final
  // bookmark must not turn the preceding visible row into the final child.
  if (cuts.has(report.totalTopLevelChildren - 1)) {
    cuts.set(report.totalTopLevelChildren, { page: map.totalPages, yRatio: 1 });
  }
  const uncertain = map.anchors.filter(anchor => !children.has(anchor.blockId));
  return { children, cuts, uncertain };
}

export function resolveSourceHit(
  targets: SourceTargets, id: string, page: number, yRatio: number
): DocxBodyChild | undefined {
  const child = targets.children.get(id);
  if (!child) return;
  const position = targets.cuts.get(child.childIdx);
  if (!position || position.page !== page || yRatio < position.yRatio - EPSILON) return;
  const end = targets.cuts.get(child.childIdx + 1);
  // The previous bookmark cannot stand in for a missing next row in a gap.
  if (!end || end.page < page || (end.page === page && end.yRatio <= yRatio)) return;
  return child;
}

export interface PageBox {
  page: number;
  top: number;
  left: number;
  width: number;
  height: number;
}

export interface PageGeometry {
  height: number;
  pages: Map<number, PageBox>;
}

const PAGE_SELECTOR = ".page[data-page-number]";

export function measurePages(container: HTMLElement): PageGeometry {
  const rect = container.getBoundingClientRect();
  const pages = new Map<number, PageBox>();
  for (const element of container.querySelectorAll<HTMLElement>(PAGE_SELECTOR)) {
    const page = Number(element.dataset.pageNumber);
    const box = element.getBoundingClientRect();
    if (!Number.isInteger(page) || page < 1 || box.height <= 0) continue;
    pages.set(page, {
      page, top: box.top - rect.top, left: box.left - rect.left,
      width: box.width, height: box.height,
    });
  }
  return { height: rect.height, pages };
}

export function usePageGeometry(getContainer: () => HTMLElement | null) {
  const [geometry, setGeometry] = useState<PageGeometry>({ height: 0, pages: new Map() });
  useLayoutEffect(() => {
    const container = getContainer();
    if (!container) return;
    let frame: number | undefined;
    const refresh = () => {
      if (frame !== undefined) return;
      frame = requestAnimationFrame(() => {
        frame = undefined;
        setGeometry(measurePages(container));
      });
    };
    const resize = new ResizeObserver(refresh);
    const observePages = () => {
      resize.disconnect();
      resize.observe(container);
      container.querySelectorAll(PAGE_SELECTOR).forEach((page) => resize.observe(page));
    };
    const changes = new MutationObserver(() => {
      observePages();
      refresh();
    });
    changes.observe(container, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-page-number"] });
    observePages();
    setGeometry(measurePages(container));
    container.addEventListener("scroll", refresh, { passive: true });
    return () => {
      container.removeEventListener("scroll", refresh);
      changes.disconnect();
      resize.disconnect();
      if (frame !== undefined) cancelAnimationFrame(frame);
    };
  }, [getContainer]);
  return geometry;
}

export function positionAtCut(geometry: PageGeometry, targets: SourceTargets, cutIdx: number) {
  const point = targets.cuts.get(cutIdx);
  return point && positionAtLocation(geometry, point);
}

export function positionAtLocation(geometry: PageGeometry, point: Location) {
  const box = geometry.pages.get(point.page);
  if (!box) return;
  return { left: box.left, width: box.width, top: box.top + box.height * point.yRatio };
}

// Draw each page separately. The gap between pages and the scrollbar belong to
// the viewer, even while a selected range crosses a page or changes zoom.
export function rangeBoxes(geometry: PageGeometry, targets: SourceTargets, range: BodyChildRange) {
  const start = targets.cuts.get(range.startChildIdx);
  const end = targets.cuts.get(range.endChildIdxExclusive);
  const result: PageBox[] = [];
  if (!start || !end) return result;
  for (const box of geometry.pages.values()) {
    if (box.page < start.page || box.page > end.page) continue;
    const top = box.top + box.height * (box.page === start.page ? start.yRatio : 0);
    const bottom = box.top + box.height * (box.page === end.page ? end.yRatio : 1);
    if (bottom > 0 && top < geometry.height && bottom > top) {
      result.push({ ...box, top, height: bottom - top });
    }
  }
  return result;
}
