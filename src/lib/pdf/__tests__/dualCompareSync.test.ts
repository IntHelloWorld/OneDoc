import { describe, expect, it } from "vitest";
import {
  COMPACT_SINGLE_PANE_WIDTH_PX,
  buildViewportPriorityScope,
  formatExcludedSegmentNotice,
  isCompactDualViewport,
  resolveDualEngineTierStatus,
  resolveSegmentAlignmentTarget,
} from "../dualCompareSync";
import type { DocDocument } from "../../../types/document";
import type { LayoutMap } from "../layoutMap";

function makeLayoutMap(
  entries: { blockId: string; page: number; yRatio?: number }[],
  totalPages: number
): LayoutMap {
  const anchors = entries.map((e) => ({
    blockId: e.blockId,
    page: e.page,
    yRatio: e.yRatio ?? 0.25,
    interpolated: false,
  }));
  return {
    mode: "od",
    totalPages,
    anchors,
    byBlockId: new Map(anchors.map((a) => [a.blockId, a])),
  };
}

describe("dualCompareSync", () => {
  it("treats viewport width < 1280px as compact single-column A/B toggle mode", () => {
    expect(COMPACT_SINGLE_PANE_WIDTH_PX).toBe(1280);
    expect(isCompactDualViewport(1024)).toBe(true);
    expect(isCompactDualViewport(1279)).toBe(true);
    expect(isCompactDualViewport(1280)).toBe(false);
    expect(isCompactDualViewport(1440)).toBe(false);
  });

  it("formats Option 1 excluded segment notice without middle-dots", () => {
    const withRange = formatExcludedSegmentNotice({
      label: "原有目录页",
      startPage: 2,
      endPage: 3,
    });
    expect(withRange).toBe("「原有目录页（原第 2–3 页）」已剔除，不会进入模板");
    expect(withRange).not.toContain("·");

    const singlePage = formatExcludedSegmentNotice({
      label: "封面",
      startPage: 1,
      endPage: 1,
    });
    expect(singlePage).toBe("「封面（原第 1 页）」已剔除，不会进入模板");

    const noPage = formatExcludedSegmentNotice({ label: "附录" });
    expect(noPage).toBe("「附录」已剔除，不会进入模板");
  });

  it("resolves one-shot segment alignment cleanly and marks excluded segments rightBlockId: null", () => {
    const leftLayoutMap = makeLayoutMap(
      [
        { blockId: "src_cover", page: 1 },
        { blockId: "src_h1", page: 3 },
      ],
      5
    );
    const rightLayoutMap = makeLayoutMap([{ blockId: "tpl_h1", page: 1 }], 2);
    const anchorMappings = [
      {
        sourceAnchorId: "src_h1",
        draftBlockId: "tpl_h1",
        blockType: "heading",
        sourceTopLevelIndex: 1,
        isPrefixFixed: false,
      },
    ];

    const included = resolveSegmentAlignmentTarget({
      segment: {
        id: "g-body",
        label: "正文",
        excluded: false,
        sourceAnchorId: "src_h1",
      },
      anchorMappings,
      leftLayoutMap,
      rightLayoutMap,
    });
    expect(included).toEqual({
      leftAnchorId: "src_h1",
      rightBlockId: "tpl_h1",
      leftPage: 3,
      rightPage: 1,
      excluded: false,
    });

    const excluded = resolveSegmentAlignmentTarget({
      segment: {
        id: "g-cover",
        label: "封面",
        excluded: true,
        sourceAnchorId: "src_cover",
      },
      anchorMappings,
      leftLayoutMap,
      rightLayoutMap,
    });
    expect(excluded).toEqual({
      leftAnchorId: "src_cover",
      rightBlockId: null,
      leftPage: 1,
      rightPage: null,
      excluded: true,
    });
  });

  it("builds viewport-priority scope only for large documents (> 32 blocks)", () => {
    const smallDoc: DocDocument = {
      id: "doc-small",
      title: "Small",
      styleProfileId: "gov-gbt9704",
      updatedAt: "",
      blocks: Array.from({ length: 32 }, (_, i) => ({
        id: `b-${i}`,
        type: "paragraph" as const,
        runs: [{ text: `P ${i}` }],
      })),
    };
    expect(buildViewportPriorityScope(smallDoc, [], null, 1, 16)).toBeNull();

    const largeDoc: DocDocument = {
      ...smallDoc,
      id: "doc-large",
      blocks: Array.from({ length: 60 }, (_, i) => ({
        id: `b-${i}`,
        type: "paragraph" as const,
        runs: [{ text: `P ${i}` }],
      })),
    };
    const leftMap = makeLayoutMap(
      [
        { blockId: "src_p1", page: 1 },
        { blockId: "src_p4", page: 4 },
      ],
      6
    );
    const anchors = [
      {
        sourceAnchorId: "src_p1",
        draftBlockId: "b-2",
        blockType: "paragraph",
        sourceTopLevelIndex: 1,
        isPrefixFixed: false,
      },
      {
        sourceAnchorId: "src_p4",
        draftBlockId: "b-36",
        blockType: "paragraph",
        sourceTopLevelIndex: 4,
        isPrefixFixed: false,
      },
    ];
    const scope = buildViewportPriorityScope(largeDoc, anchors, leftMap, 4, 16);
    expect(scope).not.toBeNull();
    expect(scope?.startBlockIndex).toBe(28);
    expect(scope?.endBlockIndexExclusive).toBe(44);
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
