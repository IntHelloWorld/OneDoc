import { describe, expect, it } from "vitest";
import { BUILTIN_STYLE_PRESETS } from "../../presets/stylePresets";
import type { DocDocument, FontCheckResult } from "../../types/document";
import { lintDocument } from "../docLinter";

function makeSampleDoc(overrides?: Partial<DocDocument>): DocDocument {
  return {
    id: "doc-lint-test",
    title: "测试文档",
    styleProfileId: "modern-report",
    updatedAt: "2026-12-05T00:00:00Z",
    blocks: [
      { type: "title", id: "t1", text: "测试文档" },
      { type: "heading", id: "h1", level: 1, text: "引言" },
      {
        type: "paragraph",
        id: "p1",
        runs: [{ text: "这是一段规范的正文内容。" }],
      },
    ],
    ...overrides,
  };
}

describe("docLinter: 3-state font check reporting (exact / alias / missing)", () => {
  it("reports missing-font as warning, alias-font as info with resolvedFamily & drift warning, and emits nothing for exact", () => {
    const doc = makeSampleDoc();
    const style = BUILTIN_STYLE_PRESETS[0];
    const fontChecks: FontCheckResult[] = [
      {
        font: "Microsoft YaHei",
        installed: true,
        status: "exact",
        resolvedFamily: "Microsoft YaHei",
        matchedFile: "C:\\Windows\\Fonts\\msyh.ttc",
      },
      {
        font: "仿宋_GB2312",
        installed: true,
        status: "alias",
        resolvedFamily: "仿宋",
        matchedFile: "C:\\Windows\\Fonts\\simfang.ttf",
      },
      {
        font: "NonExistentCustomFont",
        installed: false,
        status: "missing",
      },
      // Duplicate entry should be deduplicated
      {
        font: " 仿宋_GB2312 ",
        installed: true,
        status: "alias",
        resolvedFamily: "仿宋",
      },
      // Empty font string should be ignored
      {
        font: "   ",
        installed: false,
        status: "missing",
      },
    ];

    const report = lintDocument(doc, style, { fontChecks });

    const exactIssues = report.issues.filter((i) =>
      i.message.includes("Microsoft YaHei")
    );
    expect(exactIssues).toHaveLength(0);

    const aliasIssues = report.issues.filter((i) => i.rule === "alias-font");
    expect(aliasIssues).toHaveLength(1);
    expect(aliasIssues[0]).toMatchObject({
      id: "alias-font-仿宋_GB2312",
      severity: "info",
      rule: "alias-font",
      autoFixable: false,
    });
    expect(aliasIssues[0].message).toContain("仿宋_GB2312");
    expect(aliasIssues[0].message).toContain("仿宋");
    expect(aliasIssues[0].message).toContain("漂移");
    expect(aliasIssues[0].suggestion).toContain("仿宋");

    const missingIssues = report.issues.filter((i) => i.rule === "missing-font");
    expect(missingIssues).toHaveLength(1);
    expect(missingIssues[0]).toMatchObject({
      id: "missing-font-NonExistentCustomFont",
      severity: "warning",
      rule: "missing-font",
      autoFixable: false,
    });
    expect(missingIssues[0].message).toContain("NonExistentCustomFont");
  });

  it("handles alias font check gracefully even if resolvedFamily is omitted", () => {
    const doc = makeSampleDoc();
    const style = BUILTIN_STYLE_PRESETS[0];
    const report = lintDocument(doc, style, {
      fontChecks: [
        {
          font: "楷体_GB2312",
          installed: true,
          status: "alias",
        },
      ],
    });

    const aliasIssue = report.issues.find((i) => i.rule === "alias-font");
    expect(aliasIssue).toBeDefined();
    expect(aliasIssue?.severity).toBe("info");
    expect(aliasIssue?.message).toContain("楷体_GB2312");
    expect(aliasIssue?.message).toContain("漂移");
  });

  it("suppresses ONLY gov-compliance-redline-divider when bound external gov dotx provides fixed prefix", () => {
    const govStyle = BUILTIN_STYLE_PRESETS.find((s) => s.category === "gov");
    expect(govStyle).toBeDefined();
    if (!govStyle) return;

    const makeGovEntry = (overrides?: Partial<import("../../types/style").DotxTemplateEntry>): import("../../types/style").DotxTemplateEntry => ({
      id: govStyle.id,
      name: govStyle.name,
      description: govStyle.description,
      category: "gov",
      shellHash: "hash-gov",
      sourceKind: "external_dotx",
      profile: govStyle,
      roleMap: {},
      fonts: [],
      warnings: [],
      slotMeta: {
        kind: "bodyTag",
        hasPrefix: true,
        hasSuffix: false,
        slotSectionIndex: 0,
      },
      fields: [],
      diagnostics: [],
      ...overrides,
    });

    const docWithTitle: import("../../types/document").DocDocument = {
      id: "doc-gov-1",
      title: "关于规范管理的通知",
      styleProfileId: govStyle.id,
      updatedAt: "2026-12-06T00:00:00Z",
      blocks: [
        { type: "title", id: "ttl1", text: "关于规范管理的通知" },
        { type: "paragraph", id: "p1", runs: [{ text: "正文内容。" }] },
      ],
    };

    // Baseline without nativeTemplate -> emits gov-compliance-redline-divider
    expect(
      lintDocument(docWithTitle, govStyle).issues.some(
        (i) => i.id === "gov-compliance-redline-divider"
      )
    ).toBe(true);

    // Matching external gov dotx with hasPrefix=true -> suppresses redline divider
    expect(
      lintDocument(docWithTitle, govStyle, { nativeTemplate: makeGovEntry() }).issues.some(
        (i) => i.id === "gov-compliance-redline-divider"
      )
    ).toBe(false);

    // Missing title still triggers gov-compliance-missing-title even with native prefix
    const docMissingTitle = { ...docWithTitle, blocks: [docWithTitle.blocks[1]] };
    const missingTitleReport = lintDocument(docMissingTitle, govStyle, {
      nativeTemplate: makeGovEntry(),
    });
    expect(
      missingTitleReport.issues.some((i) => i.id === "gov-compliance-missing-title")
    ).toBe(true);

    // Any failing condition must NOT suppress gov-compliance-redline-divider
    for (const partial of [
      { id: "other-id" },
      { sourceKind: "builtin_generated" as const },
      { category: "report" as const },
      { slotMeta: { kind: "bodyTag" as const, hasPrefix: false, hasSuffix: true, slotSectionIndex: 0 } },
    ]) {
      const report = lintDocument(docWithTitle, govStyle, {
        nativeTemplate: makeGovEntry(partial),
      });
      expect(
        report.issues.some((i) => i.id === "gov-compliance-redline-divider")
      ).toBe(true);
    }
  });
});
