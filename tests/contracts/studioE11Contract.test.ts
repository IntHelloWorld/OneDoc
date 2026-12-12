import { describe, expect, it } from "vitest";
import type {
  BuiltinExemplarInfo,
  OdtplNetBudgetReport,
  OdtplNetBudgetRequest,
  StudioZoneSelection,
} from "../../src/types/style";

function assertNoNullValues(value: unknown, pathLabel: string): void {
  expect(value, `${pathLabel} must not contain null`).not.toBeNull();
  if (Array.isArray(value)) {
    value.forEach((item, idx) =>
      assertNoNullValues(item, `${pathLabel}[${idx}]`)
    );
  } else if (typeof value === "object" && value !== null) {
    for (const [k, v] of Object.entries(value)) {
      assertNoNullValues(v, `${pathLabel}.${k}`);
    }
  }
}

describe("E11 studio IPC DTO contracts (zero-null & excludedRanges parity)", () => {
  it("validates StudioZoneSelection UserTopLevelRange with and without excludedRanges", () => {
    const plain: StudioZoneSelection = {
      mode: "userTopLevelRange",
      startChildIdx: 2,
      endChildIdxExclusive: 6,
    };
    const withExcluded: StudioZoneSelection = {
      mode: "userTopLevelRange",
      startChildIdx: 2,
      endChildIdxExclusive: 6,
      excludedRanges: [
        { startChildIdx: 0, endChildIdxExclusive: 1 },
        { startChildIdx: 6, endChildIdxExclusive: 8 },
      ],
    };
    assertNoNullValues(plain, "zoneSelection(plain)");
    assertNoNullValues(withExcluded, "zoneSelection(withExcluded)");
    expect(withExcluded.excludedRanges).toHaveLength(2);
  });

  it("validates OdtplNetBudgetRequest, OdtplNetBudgetReport, and BuiltinExemplarInfo zero-null wire DTOs", () => {
    const req: OdtplNetBudgetRequest = {
      sessionId: "sess-1",
      zoneSelection: {
        mode: "userTopLevelRange",
        startChildIdx: 1,
        endChildIdxExclusive: 4,
        excludedRanges: [{ startChildIdx: 0, endChildIdxExclusive: 1 }],
      },
    };
    const okReport: OdtplNetBudgetReport = {
      status: "ok",
      estimatedArchiveBytes: 24576,
      maxArchiveBytes: 8 * 1024 * 1024,
      bytesRatioPercent: 0.3,
      estimatedEntryCount: 14,
      maxEntryCount: 64,
      entriesRatioPercent: 21.9,
      mediaCount: 0,
      mediaBytes: 0,
      warnings: [],
    };
    const exceededReport: OdtplNetBudgetReport = {
      status: "exceeded",
      estimatedArchiveBytes: 9 * 1024 * 1024,
      maxArchiveBytes: 8 * 1024 * 1024,
      bytesRatioPercent: 112.5,
      estimatedEntryCount: 66,
      maxEntryCount: 64,
      entriesRatioPercent: 103.1,
      mediaCount: 3,
      mediaBytes: 8_900_000,
      warnings: ["exceeded"],
      largestMediaPaths: ["word/media/image1.png"],
    };
    const exemplarInfo: BuiltinExemplarInfo = {
      presetId: "modern-report",
      exemplarPath: "C:/app/builtin-exemplars/modern-report-v1.docx",
      version: "v1",
      title: "现代技术/商业报告",
      archiveBytes: 18432,
    };

    assertNoNullValues(req, "OdtplNetBudgetRequest");
    assertNoNullValues(okReport, "OdtplNetBudgetReport(ok)");
    assertNoNullValues(exceededReport, "OdtplNetBudgetReport(exceeded)");
    assertNoNullValues(exemplarInfo, "BuiltinExemplarInfo");
  });
});
