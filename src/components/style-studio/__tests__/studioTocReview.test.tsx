// @vitest-environment happy-dom
import { act, cleanup, render, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DocxBodyStructureReport } from "../../../types/studioCompare";
import { BUILTIN_STYLE_PRESETS } from "../../../presets/stylePresets";
import { buildStudioTrackModel } from "../studioTrackModel";
import { StudioRangePicker } from "../StudioRailZoningToolbar";
import { hasLegalRange, partitionError, rebuiltToc } from "../studioRangeRules";
import { useStudioZoning } from "../useStudioZoning";
import { studioChildren } from "./helpers/studioChildren";

const api = vi.hoisted(() => ({
  isTauriRuntime: () => true,
  inspectDocxBodyStructure: vi.fn(),
}));
vi.mock("../../../lib/tauri", () => api);

function source(): DocxBodyStructureReport {
  return {
    totalTopLevelChildren: 5,
    children: studioChildren(["Cover", "Old link", "End", "Section", "Target"], {
      1: { containsToc: true },
      2: { containsToc: true },
    }),
    existingSlotChildIndices: [],
    groups: [[0, 1], [1, 3], [3, 4], [4, 5]].map(([start, end]) => ({
      groupId: "g" + start,
      kind: start === 1 ? "toc" : "content",
      title: "Group",
      previewText: "",
      range: { startChildIdx: start, endChildIdxExclusive: end },
      childCount: end - start,
      containsToc: start === 1,
      hasSectionBreak: start === 3,
      hasPageBreak: false,
    })),
    cutBoundaries: Array.from({ length: 6 }, (_, cutIdx) => ({ cutIdx, allowed: cutIdx !== 2 })),
    tocNotices: [
      {
        code: "StaleToc",
        message: "Existing contents",
        range: { startChildIdx: 1, endChildIdxExclusive: 3 },
        defaultAction: "rebuildPrefix",
        changes: ["第 1 条「Old link」，找不到原书签"],
      },
    ],
    bookmarkLinks: [{ name: "Old", sourceChildIdx: 1, targetChildIdx: 4 }],
    warnings: [],
    fieldsSummary: {
      totalCount: 0,
      placeholderKeys: [],
      docpropertyKeys: [],
      corePropertyKeys: [],
      fields: [],
    },
  };
}

const body = { startChildIdx: 4, endChildIdxExclusive: 5 };
describe("Retained native contents review", () => {
  afterEach(cleanup);
  it("allows only the complete verified prefix and still protects other references", () => {
    const report = source();
    expect(rebuiltToc(report, null, [])).toBeUndefined();
    expect(partitionError(report, body, [])).toBeUndefined();
    expect(rebuiltToc(report, body, [{ startChildIdx: 1, endChildIdxExclusive: 3 }])).toBeUndefined();
    expect(partitionError(report, { startChildIdx: 2, endChildIdxExclusive: 5 }, [])).toBeTruthy();
    report.bookmarkLinks!.push({ name: "Other", sourceChildIdx: 0, targetChildIdx: 4 });
    expect(partitionError(report, body, [])).toContain("Other");
    report.bookmarkLinks = [{ name: "Nested", sourceChildIdx: 0, targetChildIdx: 1 }];
    expect(partitionError(report, body, [])).toContain("Nested");
    report.bookmarkLinks = [{ name: "Fallback", sourceChildIdx: 1, targetChildIdx: 4 }];
    report.tocNotices[0].defaultAction = "convert_dynamic";
    expect(partitionError(report, body, [])).toContain("Fallback");
  });
  it("searches after the complete prefix without treating the field as a legal cut", () => {
    const report = source();
    report.existingSlotChildIndices = [4];
    const excluded = [{ startChildIdx: 3, endChildIdxExclusive: 4 }];
    expect(hasLegalRange(report, excluded)).toBe(true);
    report.tocNotices[0].defaultAction = "convert_dynamic";
    expect(hasLegalRange(report, excluded)).toBe(false);
  });
  it("shows a reversible per-entry review only after an author selects the body", async () => {
    api.inspectDocxBodyStructure.mockResolvedValue(source());
    const { result } = renderHook(() => useStudioZoning("old.docx"));
    await waitFor(() => expect(result.current.report).toBeTruthy());
    expect(result.current.hasStaticTocWarning).toBe(true);
    const view = render(<StudioRangePicker zoning={result.current} />);
    expect(view.queryByTestId("studio-rebuilt-toc")).toBeNull();
    act(() => {
      expect(result.current.setStartCut(4).ok).toBe(true);
    });
    act(() => {
      expect(result.current.setEndCut(5).ok).toBe(true);
    });
    view.rerender(<StudioRangePicker zoning={result.current} />);
    expect(result.current.hasStaticTocWarning).toBe(false);
    const track = buildStudioTrackModel({
      report: result.current.report,
      styleOnly: false,
      segments: result.current.segments,
      headerFooter: BUILTIN_STYLE_PRESETS[0].headerFooter,
    });
    expect(track.clips.find((c) => c.containsToc)).toMatchObject({
      zoneState: "fixed",
      tocIncluded: true,
      tocRebuilt: true,
    });
    expect(view.getByTestId("studio-rebuilt-toc").textContent).toContain("找不到原书签");
    expect(view.getByLabelText("目录变更明细").textContent).toContain("Old link");
    act(() => result.current.resetToUnassigned());
    expect(result.current.hasStaticTocWarning).toBe(true);
    view.rerender(<StudioRangePicker zoning={result.current} />);
    expect(view.queryByTestId("studio-rebuilt-toc")).toBeNull();
  });
});
