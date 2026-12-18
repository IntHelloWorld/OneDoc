import type { DocxBodyChild } from "../../../../types/studioCompare";

/** Synthetic paragraph-only source. Add tables, sections and missing anchors explicitly. */
export function studioChildren(
  excerpts: readonly string[],
  overrides: Record<number, Partial<Omit<DocxBodyChild, "childIdx">>> = {}
): DocxBodyChild[] {
  return excerpts.map((previewText, childIdx) => ({
    childIdx,
    kind: "paragraph",
    previewText,
    anchorBlockId: `odp${childIdx + 1}`,
    sectionIndex: 1,
    containsToc: false,
    hasSectionBreak: false,
    ...overrides[childIdx],
  }));
}

export function studioLayout(points: [string, number, number][]) {
  const anchors = points.map(([blockId, page, yRatio]) => ({ blockId, page, yRatio, interpolated: false }));
  return {
    mode: "external" as const, totalPages: Math.max(...anchors.map(a => a.page)), anchors,
    byBlockId: new Map(anchors.map(anchor => [anchor.blockId, anchor])),
  };
}

export function mountStudioPages(container: HTMLDivElement) {
  container.getBoundingClientRect = () => new DOMRect(0, 0, 300, 400);
  Object.defineProperty(container, "clientHeight", { value: 400, configurable: true });
  for (const page of container.querySelectorAll<HTMLElement>(".page")) {
    const top = (Number(page.dataset.pageNumber) - 1) * 200;
    page.getBoundingClientRect = () => new DOMRect(0, top, 300, 200);
  }
}
