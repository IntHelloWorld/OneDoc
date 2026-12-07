import { describe, expect, it } from "vitest";
import type { DocBlock } from "../../../types/document";
import {
  buildSyncKnots,
  computeStaleTruthBlockIds,
  mapEditorYToPdfY,
  mapPdfYToEditorY,
  type ScrollAnchorPoint,
} from "../scrollSync";

describe("scrollSync PureLib (E03-T02)", () => {
  it("builds monotonic piecewise-linear knots with (0,0) origin and optional scroll bounds fallback", () => {
    const emptyKnots = buildSyncKnots([], [], {
      editorMaxScrollY: 800,
      pdfMaxScrollY: 1600,
    });
    expect(emptyKnots).toEqual([
      { editorY: 0, pdfY: 0 },
      { editorY: 800, pdfY: 1600 },
    ]);
    expect(mapEditorYToPdfY(emptyKnots, 200)).toBeCloseTo(400, 4);
    expect(mapPdfYToEditorY(emptyKnots, 1200)).toBeCloseTo(600, 4);

    // Pair matched IDs, skip unmatched, and clamp non-monotonic PDF jitter.
    const editorAnchors: ScrollAnchorPoint[] = [
      { blockId: "b1", y: 100 },
      { blockId: "unmatched", y: 250 },
      { blockId: "b2", y: 400 },
      { blockId: "b3", y: 700 },
    ];
    const pdfAnchors: ScrollAnchorPoint[] = [
      { blockId: "b1", y: 300 },
      { blockId: "b2", y: 240 }, // non-monotonic regression -> clamped to 300
      { blockId: "b3", y: 1100 },
    ];
    const knots = buildSyncKnots(editorAnchors, pdfAnchors, {
      editorMaxScrollY: 900,
      pdfMaxScrollY: 1500,
    });
    expect(knots).toEqual([
      { editorY: 0, pdfY: 0 },
      { editorY: 100, pdfY: 300, blockId: "b1" },
      { editorY: 400, pdfY: 300, blockId: "b2" },
      { editorY: 700, pdfY: 1100, blockId: "b3" },
      { editorY: 900, pdfY: 1500 },
    ]);
  });

  it("maps editor <-> pdf offsets monotonically across piecewise segments, boundaries, and flat segments", () => {
    const knots = [
      { editorY: 0, pdfY: 0 },
      { editorY: 100, pdfY: 200, blockId: "b1" },
      { editorY: 300, pdfY: 200, blockId: "b2" }, // flat PDF span
      { editorY: 500, pdfY: 1000, blockId: "b3" },
    ];

    expect(mapEditorYToPdfY([], 50)).toBe(0);
    expect(mapEditorYToPdfY(knots, Number.NaN)).toBe(0);
    expect(mapEditorYToPdfY(knots, -25)).toBe(0);
    expect(mapEditorYToPdfY(knots, 50)).toBeCloseTo(100, 5);
    expect(mapEditorYToPdfY(knots, 200)).toBeCloseTo(200, 5);
    expect(mapEditorYToPdfY(knots, 400)).toBeCloseTo(600, 5);
    expect(mapEditorYToPdfY(knots, 999)).toBeCloseTo(1000, 5);

    expect(mapPdfYToEditorY(knots, -10)).toBe(0);
    expect(mapPdfYToEditorY(knots, 100)).toBeCloseTo(50, 5);
    expect(mapPdfYToEditorY(knots, 200)).toBeCloseTo(300, 5);
    expect(mapPdfYToEditorY(knots, 600)).toBeCloseTo(400, 5);
    expect(mapPdfYToEditorY(knots, 1500)).toBeCloseTo(500, 5);
  });

  it("computes stale truth block IDs using docDiff while preserving live currentBlocks IDs", () => {
    const rendered: DocBlock[] = [
      { id: "h1", type: "heading", level: 1, text: "引言", numPrefix: "1 " },
      { id: "p1", type: "paragraph", runs: [{ text: "第一段原文" }] },
      { id: "p2", type: "paragraph", runs: [{ text: "第二段保持不变" }] },
    ];

    expect(computeStaleTruthBlockIds(null, rendered).size).toBe(0);
    expect(computeStaleTruthBlockIds(undefined, rendered).size).toBe(0);
    expect(computeStaleTruthBlockIds(rendered, rendered).size).toBe(0);
    expect(computeStaleTruthBlockIds(rendered, [...rendered]).size).toBe(0);

    // Edit p1 in-place, insert a brand new block with custom ID (that reconcileBlockIds would re-allocate),
    // and change heading numPrefix (which docDiff folds into numbering_batch).
    const current: DocBlock[] = [
      { id: "h1", type: "heading", level: 1, text: "引言", numPrefix: "1.1 " },
      { id: "p1", type: "paragraph", runs: [{ text: "第一段已修改" }] },
      {
        id: "p_inserted_live_id",
        type: "paragraph",
        runs: [{ text: "全新插入的段落" }],
      },
      { id: "p2", type: "paragraph", runs: [{ text: "第二段保持不变" }] },
    ];

    const stale = computeStaleTruthBlockIds(rendered, current);
    expect(stale.has("h1")).toBe(true);
    expect(stale.has("p1")).toBe(true);
    expect(stale.has("p_inserted_live_id")).toBe(true);
    expect(stale.has("p2")).toBe(false);
  });
});
