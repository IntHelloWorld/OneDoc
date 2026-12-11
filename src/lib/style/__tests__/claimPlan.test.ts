import { describe, expect, it } from "vitest";
import { BUILTIN_STYLE_PRESETS } from "../../../presets/stylePresets";
import type {
  ExemplarStylePool,
  StyleClaimSubmission,
} from "../../../types/style";
import {
  CANONICAL_CLAIM_ROLES,
  applyStyleClaim,
  planStyleClaim,
  validateStyleClaimSubmission,
} from "../claimPlan";

function makeSamplePool(): ExemplarStylePool {
  const gov = BUILTIN_STYLE_PRESETS[1];
  const modern = BUILTIN_STYLE_PRESETS[0];
  return {
    cards: [
      {
        sourceStyleId: "para:Heading1",
        displayName: "标题 1",
        sourceKind: "paragraph",
        previewSpec: {
          ...gov.typography.h1,
          fontZh: "黑体",
          sizePt: 16,
          color: "#0F172A",
        },
        sampleExcerpt: "第一章 项目说明",
        occurrenceCount: 3,
        autoAssignedRoles: ["h1"],
        wordStyleId: "Heading1",
        detectedNumberingPattern: "第{zh1}章 ",
      },
      {
        sourceStyleId: "para:SubStyleA",
        displayName: "子标题 A",
        sourceKind: "paragraph",
        previewSpec: {
          ...modern.typography.h2,
          fontZh: "微软雅黑",
          sizePt: 14,
          bold: true,
        },
        sampleExcerpt: "1.1 研究背景",
        occurrenceCount: 6,
        autoAssignedRoles: ["h2"],
        wordStyleId: "SubStyleA",
      },
      {
        sourceStyleId: "para:LegacyH2",
        displayName: "旧版二级标题",
        sourceKind: "paragraph",
        previewSpec: {
          ...modern.typography.h2,
          fontZh: "楷体",
          sizePt: 13.5,
          bold: false,
        },
        sampleExcerpt: "1.2 核心目标",
        occurrenceCount: 2,
        autoAssignedRoles: ["h2"],
        wordStyleId: "LegacyH2",
      },
      {
        sourceStyleId: "para:Normal",
        displayName: "正文",
        sourceKind: "paragraph",
        previewSpec: {
          ...modern.typography.body,
          fontZh: "宋体",
          sizePt: 10.5,
          color: "#1E293B",
        },
        sampleExcerpt: "围绕国家重大战略需求与行业瓶颈。",
        occurrenceCount: 20,
        autoAssignedRoles: ["body"],
        wordStyleId: "Normal",
      },
      {
        sourceStyleId: "tableHeader",
        displayName: "表格表头",
        sourceKind: "tableHeader",
        previewSpec: {
          ...modern.typography.tableHeader,
          color: "#FFFFFF",
          sizePt: 10,
          bold: true,
        },
        sampleExcerpt: "指标 | 目标值",
        occurrenceCount: 1,
        autoAssignedRoles: ["tableHeader"],
        wordStyleId: "CorpGrid",
        headerBg: "#1E3A8A",
      },
      {
        sourceStyleId: "headerFooter:default",
        displayName: "页眉页脚",
        sourceKind: "headerFooter",
        previewSpec: {
          ...modern.typography.body,
          fontZh: "宋体",
          sizePt: 9,
          align: "right",
        },
        sampleExcerpt: "年度立项报告",
        occurrenceCount: 1,
        autoAssignedRoles: ["headerFooter"],
      },
    ],
    roleSlots: [
      {
        role: "h1",
        assignedSourceStyleIds: ["para:Heading1"],
        primarySourceStyleId: "para:Heading1",
        presetFallback: false,
        needsConfirmation: false,
      },
      {
        role: "h2",
        assignedSourceStyleIds: ["para:SubStyleA", "para:LegacyH2"],
        primarySourceStyleId: "para:SubStyleA",
        presetFallback: false,
        needsConfirmation: true,
      },
      {
        role: "body",
        assignedSourceStyleIds: ["para:Normal"],
        primarySourceStyleId: "para:Normal",
        presetFallback: false,
        needsConfirmation: false,
      },
      {
        role: "caption",
        assignedSourceStyleIds: [],
        presetFallback: true,
        needsConfirmation: false,
      },
    ],
    matchedRoleCount: 3,
    pendingConfirmCount: 1,
  };
}

describe("claimPlan TS parity", () => {
  it("exposes all 12 canonical claimable roles and enforces strict validation", () => {
    expect(CANONICAL_CLAIM_ROLES).toEqual([
      "title",
      "subtitle",
      "h1",
      "h2",
      "h3",
      "h4",
      "body",
      "quote",
      "caption",
      "tableHeader",
      "tableBody",
      "headerFooter",
    ]);

    const pool = makeSamplePool();

    expect(() =>
      validateStyleClaimSubmission(pool, {
        mode: "preserveManual",
        assignments: [
          { role: "unknownRole", sourceStyleIds: ["para:Normal"] },
        ],
      })
    ).toThrow(/未知的认领角色/);

    expect(() =>
      validateStyleClaimSubmission(pool, {
        mode: "preserveManual",
        assignments: [
          {
            role: "h2",
            sourceStyleIds: ["para:SubStyleA", "para:LegacyH2"],
          },
        ],
      })
    ).toThrow(/primarySourceStyleId/);

    expect(() =>
      validateStyleClaimSubmission(pool, {
        mode: "preserveManual",
        assignments: [
          {
            role: "h2",
            sourceStyleIds: ["para:SubStyleA", "para:LegacyH2"],
            primarySourceStyleId: "para:Heading1",
          },
        ],
      })
    ).toThrow(/不在已认领源样式列表中/);
  });

  it("supports many-to-one aliases, 1-to-many independent cloning, presetFallback, and PreserveManual vs OverwriteAll", () => {
    const pool = makeSamplePool();
    const currentDraft = structuredClone(BUILTIN_STYLE_PRESETS[0]);
    currentDraft.typography.h1.sizePt = 19.5;
    currentDraft.typography.h1.fontZh = "楷体";

    const submission: StyleClaimSubmission = {
      mode: "preserveManual",
      assignments: [
        { role: "h1", sourceStyleIds: ["para:Heading1"] },
        {
          role: "h2",
          sourceStyleIds: ["para:SubStyleA", "para:LegacyH2"],
          primarySourceStyleId: "para:SubStyleA",
        },
        { role: "body", sourceStyleIds: ["para:Normal"] },
        { role: "tableBody", sourceStyleIds: ["para:Normal"] },
        { role: "tableHeader", sourceStyleIds: ["tableHeader"] },
        { role: "headerFooter", sourceStyleIds: ["headerFooter:default"] },
        { role: "caption", sourceStyleIds: [] },
      ],
    };

    const manualPointers = [
      "/typography/h1/sizePt",
      "/typography/h1/fontZh",
    ];

    const plan = planStyleClaim({
      currentDraft,
      pool,
      submission,
      manualOverridePointers: manualPointers,
    });

    expect(plan.willPreserveManualCount).toBe(1);
    expect(plan.preservedManualRoles).toEqual(["h1"]);
    const h1Item = plan.roleItems.find((i) => i.role === "h1");
    expect(h1Item?.action).toBe("partial_preserve_manual");
    expect(h1Item?.preservedManualPointers).toEqual([
      "/typography/h1/fontZh",
      "/typography/h1/sizePt",
    ]);

    const res = applyStyleClaim({
      currentDraft,
      pool,
      submission,
      manualOverridePointers: manualPointers,
      existingRoleMap: { caption: "OldCaption" },
    });

    expect(res.profile.typography.h1.sizePt).toBe(19.5);
    expect(res.profile.typography.h1.fontZh).toBe("楷体");
    expect(res.profile.typography.h1.color).toBe("#0F172A");

    expect(res.roleMap.h2).toBe("SubStyleA");
    expect(res.roleMap.roleAliases?.h2).toEqual(["SubStyleA", "LegacyH2"]);
    expect(res.roleMap.tableHeader).toBe("CorpGrid");
    expect(res.roleMap.tableBody).toBe("Normal");
    expect(res.roleMap.headerFooter).toBe("headerFooter:default");
    expect("caption" in res.roleMap).toBe(false);

    expect(res.plan.primaryContentOwnerBySource["para:Normal"]).toBe("body");
    expect(res.roleMap.primaryContentOwners?.["para:Normal"]).toBe("body");

    // Mutating tableCell never mutates body
    res.profile.typography.tableCell.sizePt = 8.5;
    expect(res.profile.typography.body.sizePt).toBe(10.5);

    expect(res.profile.colors.text).toBe("#1E293B");
    expect(res.profile.table.headerBg).toBe("#1E3A8A");
    expect(res.profile.colors.tableHeaderBg).toBe("#1E3A8A");
    expect(res.profile.headerFooter.pageNumberFont).toBe("宋体");
    expect(res.profile.headerFooter.pageNumberSizePt).toBe(9);

    const overwriteRes = applyStyleClaim({
      currentDraft,
      pool,
      submission: { ...submission, mode: "overwriteAll" },
      manualOverridePointers: manualPointers,
    });
    expect(overwriteRes.plan.willPreserveManualCount).toBe(0);
    expect(overwriteRes.profile.typography.h1.sizePt).toBe(16);
    expect(overwriteRes.profile.typography.h1.fontZh).toBe("黑体");
  });
});
