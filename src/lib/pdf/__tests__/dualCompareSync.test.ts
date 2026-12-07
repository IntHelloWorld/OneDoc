import { describe, expect, it } from "vitest";
import {
  buildScopedPreviewCandidates,
  computeCounterpartScrollTarget,
  computePrefixLockedPages,
  describeDualCompareSyncState,
  resolveDualEngineTierStatus,
  shouldAutoDowngradeSlowDoc,
  shouldShowPageDeltaBadge,
} from "../dualCompareSync";
import type { LayoutMap } from "../layoutMap";
import type { DocDocument } from "../../../types/document";
import type { StudioAnchorMapping } from "../../../types/studioCompare";

function makeLayoutMap(
  mode: "external" | "od",
  entries: Array<{ blockId: string; page: number; yRatio: number }>
): LayoutMap {
  const anchors = entries.map((e) => ({ ...e, interpolated: false }));
  const totalPages = entries.reduce((acc, e) => Math.max(acc, e.page), 1);
  return {
    mode,
    totalPages,
    anchors,
    byBlockId: new Map(anchors.map((a) => [a.blockId, a])),
  };
}

describe("dualCompareSync", () => {
  it("locks page & yRatio 1:1 when left and right pages match", () => {
    const state = describeDualCompareSyncState({
      leftPages: 6,
      rightPages: 6,
      scopedPreview: false,
      prefixLockedPages: 0,
      bodySyncMode: "unbound",
    });
    expect(state.kind).toBe("equal_lock");
    expect(state.showPageDeltaBadge).toBe(false);

    const target = computeCounterpartScrollTarget({
      sourceSide: "left",
      sourcePos: { page: 4, yRatio: 0.42 },
      leftPages: 6,
      rightPages: 6,
      scopedPreview: false,
      prefixLockedPages: 0,
      bodySyncMode: "unbound",
    });
    expect(target).toEqual({
      page: 4,
      yRatio: 0.42,
      isApproximate: false,
      reason: "equal_lock",
    });
  });

  it("handles unequal pages: shows page delta, locks prefix pages, and keeps body unbound by default", () => {
    const leftMap = makeLayoutMap("external", [
      { blockId: "odp0", page: 1, yRatio: 0.1 },
      { blockId: "odp1", page: 2, yRatio: 0.25 },
      { blockId: "odp2", page: 4, yRatio: 0.5 },
    ]);
    const rightMap = makeLayoutMap("od", [
      { blockId: "s1", page: 3, yRatio: 0.3 },
      { blockId: "p2", page: 6, yRatio: 0.65 },
    ]);
    const mappings: StudioAnchorMapping[] = [
      {
        sourceAnchorId: "odp0",
        draftBlockId: "cover",
        blockType: "title",
        sourceTopLevelIndex: 0,
        isPrefixFixed: true,
      },
      {
        sourceAnchorId: "odp1",
        draftBlockId: "s1",
        blockType: "heading",
        sourceTopLevelIndex: 1,
        isPrefixFixed: false,
      },
      {
        sourceAnchorId: "odp2",
        draftBlockId: "p2",
        blockType: "paragraph",
        sourceTopLevelIndex: 2,
        isPrefixFixed: false,
      },
    ];

    const prefixPages = computePrefixLockedPages(
      {
        kind: "userSelectedRange",
        prefixFlow: "independentPage",
        hasPrefix: true,
        hasSuffix: false,
        slotSectionIndex: 1,
      },
      mappings,
      leftMap
    );
    expect(prefixPages).toBe(1);

    const unequalState = describeDualCompareSyncState({
      leftPages: 5,
      rightPages: 7,
      scopedPreview: false,
      prefixLockedPages: prefixPages,
      bodySyncMode: "unbound",
    });
    expect(unequalState.kind).toBe("unequal_delta");
    expect(unequalState.pageDelta).toBe(2);
    expect(unequalState.showPageDeltaBadge).toBe(true);

    // Prefix fixed zone page 1 stays 1:1 locked without approximate flag.
    const prefixTarget = computeCounterpartScrollTarget({
      sourceSide: "left",
      sourcePos: { page: 1, yRatio: 0.33 },
      leftPages: 5,
      rightPages: 7,
      scopedPreview: false,
      prefixLockedPages: prefixPages,
      bodySyncMode: "unbound",
    });
    expect(prefixTarget).toEqual({
      page: 1,
      yRatio: 0.33,
      isApproximate: false,
      reason: "prefix_locked",
    });

    // Body page 4 with unbound mode stays decoupled (null).
    expect(
      computeCounterpartScrollTarget({
        sourceSide: "left",
        sourcePos: { page: 4, yRatio: 0.5 },
        leftPages: 5,
        rightPages: 7,
        scopedPreview: false,
        prefixLockedPages: prefixPages,
        bodySyncMode: "unbound",
      })
    ).toBeNull();

    // Manual pair applies explicit offset and marks isApproximate = true.
    const pairedTarget = computeCounterpartScrollTarget({
      sourceSide: "left",
      sourcePos: { page: 4, yRatio: 0.5 },
      leftPages: 5,
      rightPages: 7,
      scopedPreview: false,
      prefixLockedPages: prefixPages,
      bodySyncMode: "manual_pair",
      manualPair: { leftPage: 2, rightPage: 4 },
    });
    expect(pairedTarget).toEqual({
      page: 6,
      yRatio: 0.5,
      isApproximate: true,
      reason: "manual_pair",
    });

    // Anchor sync resolves LayoutMap correspondence and marks isApproximate = true.
    const anchorTarget = computeCounterpartScrollTarget({
      sourceSide: "left",
      sourcePos: { page: 2, yRatio: 0.3 },
      leftPages: 5,
      rightPages: 7,
      scopedPreview: false,
      prefixLockedPages: prefixPages,
      bodySyncMode: "anchor_sync",
      anchorMappings: mappings,
      leftLayoutMap: leftMap,
      rightLayoutMap: rightMap,
    });
    expect(anchorTarget).toEqual({
      page: 3,
      yRatio: 0.35,
      isApproximate: true,
      reason: "anchor_sync",
      matchedAnchorId: "odp1",
      matchedBlockId: "s1",
    });
  });

  it("auto-downgrades slow docs on uncached duration >3.5s or >=25 pages and hides delta in scoped preview", () => {
    expect(
      shouldAutoDowngradeSlowDoc({ cached: true, durationMs: 6000, pages: 10 })
        .shouldDowngrade
    ).toBe(false);
    expect(
      shouldAutoDowngradeSlowDoc({ cached: false, durationMs: 4000, pages: 8 })
    ).toEqual({
      shouldDowngrade: true,
      reason: "duration",
      durationMs: 4000,
      pages: 8,
    });
    expect(
      shouldAutoDowngradeSlowDoc({ cached: false, durationMs: 900, pages: 25 })
    ).toEqual({
      shouldDowngrade: true,
      reason: "pages",
      durationMs: 900,
      pages: 25,
    });

    expect(
      shouldShowPageDeltaBadge({
        scopedPreview: true,
        leftPages: 25,
        rightPages: 3,
      })
    ).toBe(false);

    const sampleDoc: DocDocument = {
      id: "doc-long",
      title: "长文档",
      styleProfileId: "gov-gbt9704",
      updatedAt: "",
      blocks: Array.from({ length: 30 }, (_, i) =>
        i === 0 || i === 16
          ? {
              id: `h-${i}`,
              type: "heading" as const,
              level: 1 as const,
              text: `第 ${i + 1} 章`,
            }
          : {
              id: `p-${i}`,
              type: "paragraph" as const,
              runs: [{ text: `段落 ${i}` }],
            }
      ),
    };
    const scopes = buildScopedPreviewCandidates(sampleDoc, 16);
    expect(scopes).toHaveLength(2);
    expect(scopes[0].startBlockIndex).toBe(0);
    expect(scopes[0].endBlockIndexExclusive).toBe(16);
    expect(scopes[1].startBlockIndex).toBe(16);
    expect(scopes[1].endBlockIndexExclusive).toBe(30);
  });

  it("classifies 3-tier rendering engines plus OLE2 missing-engine prompt", () => {
    expect(
      resolveDualEngineTierStatus({
        enginesStatus: {
          available: true,
          engines: [],
          truthPreviewSupported: true,
          circuitBroken: false,
        },
        activeEngineId: "word",
        isTruthGrade: true,
      }).tier
    ).toBe("word_truth");

    expect(
      resolveDualEngineTierStatus({
        enginesStatus: {
          available: true,
          engines: [],
          truthPreviewSupported: false,
          circuitBroken: false,
        },
        activeEngineId: "libreoffice",
        isTruthGrade: false,
      }).tier
    ).toBe("libreoffice_approx");

    expect(
      resolveDualEngineTierStatus({
        enginesStatus: {
          available: false,
          engines: [],
          truthPreviewSupported: false,
          circuitBroken: false,
          fallbackHint: "无可用引擎",
        },
      }).tier
    ).toBe("html_approx");

    expect(
      resolveDualEngineTierStatus({
        enginesStatus: null,
        ole2MissingEngineError: "请另存为 .docx",
      }).tier
    ).toBe("ole2_needs_docx");
  });
});
