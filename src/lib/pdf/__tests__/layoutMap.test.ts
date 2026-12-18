import { describe, expect, it, vi } from "vitest";
import {
  blockBookmarkName,
  computePageBreakBoundaries,
  extractLayoutMap,
  isOneDocBlockBookmarkName,
  resolveBlockAtPdfPosition,
  TABLE_ANCHOR_ROW_STRIDE,
  tableRowBookmarkName,
  type PdfDocumentLike,
} from "../layoutMap";

describe("layoutMap PureLib (E03-T01)", () => {
  it("matches exact Rust SHA-256 + RFC4648 lowercase Base32 vectors and predicates", () => {
    expect(TABLE_ANCHOR_ROW_STRIDE).toBe(10);
    const vectors: Array<[string, string]> = [
      ["", "od4oymiquy7qobjgx36tejs35z"],
      ["b1", "odpxew653mqqr6k6rhqvejup44"],
      ["block-1", "odrgq2tdtqt6then2liy533dkz"],
      ["章节-1", "odiew5vs7ts4cz4gic5xwxcrwj"],
      ["🚀", "od5o6awkdq5mzd6k3m76s4je6o"],
    ];

    for (const [blockId, expected] of vectors) {
      const bm = blockBookmarkName(blockId);
      expect(bm).toBe(expected);
      expect(bm).toHaveLength(26);
      expect(bm.startsWith("_")).toBe(false);
      expect(isOneDocBlockBookmarkName(bm)).toBe(true);

      const rowBm = tableRowBookmarkName(blockId, 10);
      expect(rowBm).toBe(`${expected}r10`);
      expect(rowBm.length).toBeLessThanOrEqual(40);
      expect(isOneDocBlockBookmarkName(rowBm)).toBe(true);
    }

    for (const rejected of [
      "",
      "_Toc123456",
      "_Ref42",
      "_GoBack",
      "user_anchor",
      "odp0",
      "odp10",
      "odAAAAAAAAAAAAAAAAAAAAAAAA",
      "odaaaaaaaaaaaaaaaaaaaaaaaar",
      "odaaaaaaaaaaaaaaaaaaaaaaa1",
    ]) {
      expect(isOneDocBlockBookmarkName(rejected)).toBe(false);
    }
  });

  it("extracts merged nested outline + Map destinations, normalizes Y, attaches subAnchors, and interpolates gaps monotonically", async () => {
    const p1Ref = { num: 10, gen: 0 };
    const p2Ref = { num: 20, gen: 0 };
    const p3Ref = { num: 30, gen: 0 };
    const getPageIndex = vi.fn(async (ref: unknown) => {
      if (ref === p1Ref) return 0;
      if (ref === p2Ref) return 1;
      if (ref === p3Ref) return 2;
      return -1;
    });
    const getPage = vi.fn(async (pageNum: number) => {
      if (pageNum === 1) {
        return {
          view: [0, 0, 600, 800],
          getViewport: () => ({
            height: 800,
            convertToViewportPoint: (_x: number, y: number) => [0, 800 - y] as [number, number],
          }),
        };
      }
      // Fallback to raw view array without getViewport on pages 2 and 3
      return { view: [0, 0, 600, 800] };
    });

    const b1 = blockBookmarkName("b1");
    const b2 = blockBookmarkName("b2");
    const b3 = blockBookmarkName("b3");
    const b5 = blockBookmarkName("b5");
    const b5r20 = tableRowBookmarkName("b5", 20);
    const b5r10 = tableRowBookmarkName("b5", 10);

    const pdfDoc: PdfDocumentLike = {
      numPages: 3,
      getPageIndex,
      getPage,
      getOutline: async () => [
        {
          title: b1,
          dest: b1,
          items: [
            { title: "_TocIgnored", dest: "_TocIgnored" },
            { title: b2, dest: [p1Ref, { name: "FitH" }, 600] },
          ],
        },
        {
          title: "Explicit Sub-Array",
          dest: b3,
          items: [{ title: b5, dest: [p2Ref, { name: "Fit" }] }],
        },
      ],
      getDestinations: async () =>
        new Map<string, unknown[]>([
          [b1, [p1Ref, { name: "XYZ" }, 0, 700, null]], // yRatio = (800-700)/800 = 0.125
          // Override Fit (no Y) on b5 with FitR carrying explicit Y = 640 -> (800-640)/800 = 0.2
          [b5, [p2Ref, { name: "FitR" }, 0, 200, 500, 640]],
          [b5r20, [p3Ref, { name: "FitBH" }, 200]], // (800-200)/800 = 0.75
          [b5r10, [p2Ref, { name: "XYZ" }, 0, 160, null]], // (800-160)/800 = 0.8
          ["_Ref99", [p1Ref, { name: "XYZ" }, 0, 400, null]],
        ]),
    };

    const blockIds = ["b0_lead", "b1", "b2", "b3_gap", "b4_gap", "b5", "b6_tail"];
    const layout = await extractLayoutMap(pdfDoc, { mode: "od", blockIds });

    expect(layout.mode).toBe("od");
    expect(layout.totalPages).toBe(3);
    expect(layout.anchors).toHaveLength(7);

    // Leading interpolated block before b1 (page 1, yRatio 0.125)
    expect(layout.byBlockId.get("b0_lead")).toMatchObject({
      page: 1,
      yRatio: 0,
      interpolated: true,
    });
    expect(layout.byBlockId.get("b1")).toMatchObject({
      page: 1,
      yRatio: 0.125,
      interpolated: false,
    });
    expect(layout.byBlockId.get("b2")).toMatchObject({
      page: 1,
      yRatio: 0.25,
      interpolated: false,
    });
    // Interior gap between b2 (1 + 0.25 = 0.25) and b5 (2 + 0.2 = 1.2), step = 0.95/3
    const b3Anchor = layout.byBlockId.get("b3_gap")!;
    const b4Anchor = layout.byBlockId.get("b4_gap")!;
    expect(b3Anchor.interpolated).toBe(true);
    expect(b4Anchor.interpolated).toBe(true);
    const s = (a: { page: number; yRatio: number }) => a.page - 1 + a.yRatio;
    expect(s(b3Anchor)).toBeGreaterThan(0.25);
    expect(s(b4Anchor)).toBeGreaterThan(s(b3Anchor));
    expect(s(b4Anchor)).toBeLessThan(1.2);

    // b5 carries sorted table subAnchors [r10, r20]
    const b5Anchor = layout.byBlockId.get("b5")!;
    expect(b5Anchor.interpolated).toBe(false);
    expect(b5Anchor.page).toBe(2);
    expect(b5Anchor.yRatio).toBeCloseTo(0.2, 5);
    expect(b5Anchor.subAnchors).toEqual([
      { rowIndex: 10, page: 2, yRatio: 0.8, dest: b5r10 },
      { rowIndex: 20, page: 3, yRatio: 0.75, dest: b5r20 },
    ]);

    // Trailing interpolated block sits between b5 and end of doc
    const b6Anchor = layout.byBlockId.get("b6_tail")!;
    expect(b6Anchor.interpolated).toBe(true);
    expect(s(b6Anchor)).toBeGreaterThan(1.2);
    expect(s(b6Anchor)).toBeLessThanOrEqual(3);

    // Resolve cursor positions to blocks and table sub-anchors
    expect(resolveBlockAtPdfPosition(layout, 1, 0.25)?.blockId).toBe("b2");
    const p2Main = resolveBlockAtPdfPosition(layout, 2, 0.25);
    expect(p2Main?.blockId).toBe("b5");
    expect(p2Main?.rowIndex).toBeUndefined();
    expect(resolveBlockAtPdfPosition(layout, 2, 0.85)).toMatchObject({
      blockId: "b5",
      rowIndex: 10,
    });
    expect(resolveBlockAtPdfPosition(layout, 3, 0.8)).toMatchObject({
      blockId: "b5",
      rowIndex: 20,
    });

    // Page break boundaries start at page >= 2
    const breaks = computePageBreakBoundaries(layout, blockIds);
    expect(breaks.map((b) => b.page)).toEqual([2, 3]);
    expect(breaks[0].blockId).toBe("b5");
  });

  it("handles 0-bookmark PDFs and external odp<n> numeric ordering cleanly", async () => {
    const emptyDoc: PdfDocumentLike = {
      numPages: 2,
      getOutline: async () => [],
      getDestinations: async () => new Map(),
    };
    const emptyLayout = await extractLayoutMap(emptyDoc, {
      mode: "od",
      blockIds: ["b1", "b2"],
    });
    expect(emptyLayout.anchors).toEqual([]);
    expect(emptyLayout.byBlockId.size).toBe(0);
    expect(resolveBlockAtPdfPosition(emptyLayout, 1, 0.5)).toBeNull();
    expect(computePageBreakBoundaries(emptyLayout)).toEqual([]);

    const extDoc: PdfDocumentLike = {
      numPages: 2,
      getOutline: async () => [
        { title: "User Heading", dest: "user_keep" },
        { title: "odp10", dest: [1, { name: "XYZ" }, 0, 500, null] },
      ],
      getDestinations: async () => ({
        odp2: [0, { name: "FitH" }, 200],
        odp0: [0, { name: "FitH" }, 750],
        odp10: [1, { name: "XYZ" }, 0, 500, null],
      }),
      getPage: async () => ({ view: [0, 0, 600, 800] }),
    };
    const extLayout = await extractLayoutMap(extDoc, { mode: "external" });
    expect(extLayout.mode).toBe("external");
    expect(extLayout.anchors.map((a) => a.blockId)).toEqual(["odp0", "odp2", "odp10"]);
    expect(extLayout.anchors[0]).toMatchObject({
      blockId: "odp0",
      page: 1,
      interpolated: false,
    });
  });

  it("marks page-only, out-of-page and conflicting external positions as estimates", async () => {
    const doc: PdfDocumentLike = {
      numPages: 2,
      getOutline: async () => [{ title: "odp2", dest: [0, { name: "FitH" }, 700] }],
      getDestinations: async () => ({
        odp0: [0, { name: "Fit" }],
        odp1: [0, { name: "FitH" }, -10],
        odp2: [0, { name: "FitH" }, 500],
        odp3: [1, { name: "XYZ" }, 0, 500, null],
        odp4: [0, { name: "FitH" }, 400],
      }),
      getPage: async (page) => page === 1 ? { view: [0, 0, 600, 800] } : {},
    };
    const { anchors } = await extractLayoutMap(doc, { mode: "external" });
    expect(anchors.map((a) => a.interpolated)).toEqual([true, true, true, true, false]);
  });
});
