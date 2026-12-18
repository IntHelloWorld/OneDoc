import { describe, expect, it } from "vitest";
import type {
  AttachExemplarAlignRequest,
  AttachExemplarAlignmentReport,
  DocxBodyStructureReport,
  DocxCutBoundary,
} from "../../src/types/studioCompare";
import type {
  BuiltinExemplarInfo,
  FixedZoneReloadFieldDiffReport,
  FixedZoneTextView,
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

  it("validates E11-T02 DocxBodyStructureReport section semantics, nearestLegalCutIndex, and TOC notice zero-null contracts", () => {
    const boundaryDisabled: DocxCutBoundary = {
      cutIdx: 3,
      allowed: false,
      anchorBlockId: "odp2",
      disabledReason: "表格需整体保留",
      nearestLegalCutIndex: 2,
    };
    const boundarySection: DocxCutBoundary = {
      cutIdx: 1,
      allowed: true,
      anchorBlockId: "odp1",
      sectionBreakAtBoundary: true,
      sectionIndexAfter: 2,
      pageNumberFormat: "decimal",
      pageNumberRestart: 1,
      headerFooterChanged: true,
      sectionChangeSummary: "页码重启 (1)，独立页眉页脚",
    };
    const report: DocxBodyStructureReport = {
      totalTopLevelChildren: 4,
      bookmarkLinks: [{ sourceChildIdx: 0, targetChildIdx: 3, name: "_Toc007" }],
      children: Array.from({ length: 4 }, (_, childIdx) => ({
        childIdx, kind: "paragraph" as const, previewText: "Text " + childIdx,
        anchorBlockId: "odp" + childIdx, sectionIndex: 1, containsToc: false, hasSectionBreak: false,
      })),
      existingSlotChildIndices: [],
      groups: [
        {
          groupId: "g0",
          kind: "cover",
          title: "封面",
          previewText: "封面",
          range: { startChildIdx: 0, endChildIdxExclusive: 1 },
          childCount: 1,
          anchorBlockId: "odp0",
          containsToc: false,
          hasSectionBreak: true,
          hasPageBreak: false,
          sectionIndex: 1,
          sectionBreakAfter: true,
          pageNumberFormat: "upperRoman",
          pageNumberRestart: 1,
        },
        {
          groupId: "g1",
          kind: "toc",
          title: "目录",
          previewText: "目录",
          range: { startChildIdx: 1, endChildIdxExclusive: 2 },
          childCount: 1,
          anchorBlockId: "odp1",
          containsToc: true,
          hasSectionBreak: false,
          hasPageBreak: false,
          sectionIndex: 2,
          pageNumberFormat: "decimal",
          pageNumberRestart: 1,
          headerFooterChanged: true,
          sectionChangeSummary: "页码重启 (1)，独立页眉页脚",
        },
      ],
      cutBoundaries: [boundarySection, boundaryDisabled],
      tocNotices: [
        {
          code: "StaleToc",
          message: "检测到源文档目录 (TOC)，建议转为 <od-toc/> 动态目录",
          range: { startChildIdx: 1, endChildIdxExclusive: 2 },
          anchorBlockId: "odp1",
          defaultAction: "convert_dynamic",
          staticWarning: "静态目录页码不会随新文档更新",
        },
      ],
      fieldsSummary: {
        totalCount: 0,
        placeholderKeys: [],
        docpropertyKeys: [],
        corePropertyKeys: [],
        fields: [],
      },
      containsToc: true,
      warnings: [],
    };
    assertNoNullValues(report, "DocxBodyStructureReport(E11-T02)");
  });

  it("validates E11-T03 AttachExemplarAlignmentReport and FixedZoneReloadFieldDiffReport zero-null contracts", () => {
    const alignReq: AttachExemplarAlignRequest = {
      sourceFilePath: "C:\\ref\\exemplar.docx",
      templateId: "tpl-saved-1",
      expectedShellHash: "hash-saved-1",
      manualOverridePointers: ["/typography/h1/sizePt"],
      existingFieldKeys: ["doc_no"],
    };
    const alignReport: AttachExemplarAlignmentReport = {
      status: "partial",
      summary: "已保留既有手调与字段，请核对差异项",
      shellHashMatched: false,
      savedShellHash: "hash-saved-1",
      alignedShellHash: "hash-aligned-1",
      preservedOverrideCount: 1,
      preservedOverridePointers: ["/typography/h1/sizePt"],
      preservedFieldKeys: ["doc_no"],
      unmatchedFieldKeys: ["signer"],
      fieldItems: [
        {
          key: "doc_no",
          label: "文号",
          status: "matched",
          savedPart: "prefix",
          sourceAnchorId: "odp0",
          detail: "对齐",
        },
      ],
      reviewItems: [
        {
          kind: "field_missing_in_exemplar",
          label: "字段 {{signer}} 需核对",
          detail: "参考范文中未检测到同名占位符",
        },
      ],
    };
    const reloadFieldDiff: FixedZoneReloadFieldDiffReport = {
      matched: [
        {
          key: "doc_no",
          label: "文号",
          status: "matched",
          part: "prefix",
          zone: "prefix",
          paraIndex: 0,
          beforeContext: "红头文件",
          afterContext: "",
          clueSummary: "位于前置固定区第 1 段，位置与上下文一致",
          affectedFilled: false,
        },
      ],
      needsRelocation: [
        {
          key: "org",
          label: "机关",
          status: "needsRelocation",
          part: "prefix",
          zone: "prefix",
          paraIndex: 2,
          beforeContext: "主办单位：",
          afterContext: "专班",
          basePart: "prefix",
          baseParaIndex: 1,
          clueSummary: "位置或上下文变化，请点击定位核对",
          hint: "点击定位核对",
          affectedFilled: false,
        },
      ],
      invalidated: [
        {
          key: "signer",
          label: "签发",
          status: "invalidated",
          part: "prefix",
          zone: "prefix",
          paraIndex: 3,
          beforeContext: "签发：",
          afterContext: "",
          clueSummary: "字段标记已移除",
          hint: "请在固定区补标",
          affectedFilled: true,
        },
      ],
      addedKeys: ["extra_note"],
      summary: "仍匹配 1 个，需重定位 1 个，已失效 1 个",
    };

    assertNoNullValues(alignReq, "AttachExemplarAlignRequest(E11-T03)");
    assertNoNullValues(alignReport, "AttachExemplarAlignmentReport(E11-T03)");
    assertNoNullValues(
      reloadFieldDiff,
      "FixedZoneReloadFieldDiffReport(E11-T03)"
    );
  });

  it("validates E11-T04 FixedZoneTextView anchor confidence, HfSectionScope, and headerFooterLock with zero nulls", () => {
    const view: FixedZoneTextView = {
      targetKind: "studio_session",
      sessionId: "sess-1",
      shellHash: "abc123",
      canEdit: true,
      paragraphs: [
        {
          part: "prefix",
          zone: "prefix",
          paraIndex: 0,
          text: "编号：____",
          inTableCell: false,
          sourceChildIdx: 0,
          anchorBlockId: "odp0",
          anchorConfidence: "paragraph",
          lockedSpans: [],
          existingTokens: [],
        },
        {
          part: "prefix",
          zone: "prefix",
          paraIndex: 1,
          text: "____",
          inTableCell: true,
          anchorBlockId: "odp1",
          anchorConfidence: "table_fallback",
          tableId: "prefix#tbl-0",
          rowIndex: 0,
          colIndex: 1,
          lockedSpans: [],
          existingTokens: [],
        },
      ],
      fields: [],
      diagnostics: [],
      hfScopes: [
        {
          sectionIndex: 2,
          part: "word/header2.xml",
          zone: "header",
          headerFooterKind: "even",
          scopeLabel: "第 2 节 偶数页",
          linkToPrevious: false,
          syncSectionIndices: [2],
          locked: false,
          anchorBlockId: "odp6",
        },
        {
          sectionIndex: 3,
          part: "word/header2.xml",
          zone: "header",
          headerFooterKind: "default",
          scopeLabel: "第 3 节 沿用上节（修改将同步第 2–3 节）",
          linkToPrevious: true,
          syncSectionIndices: [2, 3],
          locked: true,
          lockReasons: ["页眉页脚包含浮图/绘图对象"],
          anchorBlockId: "odp10",
        },
      ],
      headerFooterLock: {
        locked: true,
        lockedParts: ["word/header2.xml"],
        reasons: ["页眉页脚包含浮图/绘图对象"],
      },
    };
    assertNoNullValues(view, "FixedZoneTextView(E11-T04)");
  });
});
