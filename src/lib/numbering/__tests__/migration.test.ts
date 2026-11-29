import { describe, expect, it } from "vitest";
import {
  NUMBERING_PRESET_SCHEMES,
  applySolidifiedHeadingNumbers,
  applyStrippedHeadingPrefixes,
  detectManualHeadingPrefixes,
  endsWithBareNumberToken,
  parseUnnumberedTitlesText,
  planSolidifyHeadingNumbers,
  resolveNumberingSchemeId,
  resolveNumberingSuffix,
  sanitizeBareNumberPattern,
  sanitizeNumberingPatternsOnCommit,
} from "../index";
import type { DocBlock } from "../../../types/document";
import type { HeadingNumbering } from "../../../types/style";

const ACADEMIC_NUMBERING: HeadingNumbering = {
  enabled: true,
  schemeId: "academic",
  h1Pattern: "{n1} ",
  h2Pattern: "{n1}.{n2} ",
  h3Pattern: "{n1}.{n2}.{n3} ",
  h4Pattern: "{n1}.{n2}.{n3}.{n4} ",
  suffix: "space",
};

const GOV_NUMBERING: HeadingNumbering = {
  enabled: true,
  schemeId: "gov",
  h1Pattern: "{zh1}、",
  h2Pattern: "（{zh2}）",
  h3Pattern: "{n3}.",
  h4Pattern: "（{n4}）",
  suffix: "none",
};

describe("src/lib/numbering/migration", () => {
  it("resolves numbering schemes and suffixes deterministically", () => {
    expect(NUMBERING_PRESET_SCHEMES.map((s) => s.id)).toEqual([
      "none",
      "gov",
      "academic",
      "chapter",
      "custom",
    ]);

    expect(
      resolveNumberingSchemeId({ ...ACADEMIC_NUMBERING, enabled: false })
    ).toBe("none");
    expect(resolveNumberingSchemeId(GOV_NUMBERING)).toBe("gov");
    expect(resolveNumberingSchemeId(ACADEMIC_NUMBERING)).toBe("academic");
    expect(
      resolveNumberingSchemeId({
        enabled: true,
        h1Pattern: "第{zh1}章 ",
        h2Pattern: "第{zh2}节 ",
        h3Pattern: "{zh3}、",
        h4Pattern: "（{zh4}）",
        suffix: "none",
      })
    ).toBe("chapter");
    expect(
      resolveNumberingSchemeId({
        ...ACADEMIC_NUMBERING,
        schemeId: undefined,
        h1Pattern: "Part {n1}: ",
      })
    ).toBe("custom");

    expect(resolveNumberingSuffix(ACADEMIC_NUMBERING)).toBe("space");
    expect(resolveNumberingSuffix(GOV_NUMBERING)).toBe("none");
    expect(
      resolveNumberingSuffix({
        enabled: true,
        h1Pattern: "{n1}. ",
        h2Pattern: "{n1}.{n2}. ",
        h3Pattern: "",
        h4Pattern: "",
      })
    ).toBe("space");
  });

  it("sanitizes bare trailing number tokens on commit and upgrades suffix when needed", () => {
    expect(endsWithBareNumberToken("{n1}")).toBe(true);
    expect(endsWithBareNumberToken("{n1}.{n2}")).toBe(true);
    expect(endsWithBareNumberToken("{zh1}、")).toBe(false);
    expect(endsWithBareNumberToken("")).toBe(false);

    expect(sanitizeBareNumberPattern("{n1}")).toEqual({
      value: "{n1} ",
      padded: true,
    });
    expect(sanitizeBareNumberPattern("{n1}. ")).toEqual({
      value: "{n1}. ",
      padded: false,
    });

    const sanitized = sanitizeNumberingPatternsOnCommit({
      enabled: true,
      schemeId: "custom",
      h1Pattern: "{n1}",
      h2Pattern: "{n1}.{n2}",
      h3Pattern: "{n1}.{n2}.{n3}. ",
      h4Pattern: "",
      suffix: "none",
    });
    expect(sanitized.h1Pattern).toBe("{n1} ");
    expect(sanitized.h2Pattern).toBe("{n1}.{n2} ");
    expect(sanitized.h3Pattern).toBe("{n1}.{n2}.{n3}. ");
    expect(sanitized.suffix).toBe("space");

    const disabled: HeadingNumbering = {
      ...ACADEMIC_NUMBERING,
      enabled: false,
      h1Pattern: "{n1}",
    };
    expect(sanitizeNumberingPatternsOnCommit(disabled)).toBe(disabled);
  });

  it("parses and deduplicates unnumbered title lists across Chinese and English separators", () => {
    expect(
      parseUnnumberedTitlesText("摘要， 参考文献; 致谢\nAbstract, 摘 要；abstract")
    ).toEqual(["摘要", "参考文献", "致谢", "Abstract"]);
  });

  it("plans and applies solidification when disabling auto-numbering while preserving unnumbered sections", () => {
    const blocks: DocBlock[] = [
      { type: "heading", id: "h-abs", level: 1, text: "摘要" },
      { type: "heading", id: "h-abs-sub", level: 2, text: "研究亮点" },
      { type: "heading", id: "h1", level: 1, text: "系统架构设计" },
      { type: "heading", id: "h2", level: 2, text: "核心模块划分" },
      {
        type: "heading",
        id: "h-skip",
        level: 2,
        text: "免编号小节",
        numbered: false,
      },
      { type: "paragraph", id: "p1", runs: [{ text: "正文内容" }] },
      {
        type: "heading",
        id: "h1-2",
        level: 1,
        text: "实施路线与总结",
        numPrefix: "旧前缀",
      },
    ];

    const plan = planSolidifyHeadingNumbers(blocks, ACADEMIC_NUMBERING);
    expect(plan.count).toBe(3);
    expect(plan.samples).toEqual([
      { id: "h1", before: "系统架构设计", after: "1 系统架构设计" },
      { id: "h2", before: "核心模块划分", after: "1.1 核心模块划分" },
      { id: "h1-2", before: "实施路线与总结", after: "2 实施路线与总结" },
    ]);

    const { blocks: solidified, changedCount } = applySolidifiedHeadingNumbers(
      blocks,
      plan.displayMap
    );
    expect(changedCount).toBe(3);
    expect(solidified[0]).toEqual(blocks[0]); // 摘要 untouched
    expect(solidified[1]).toEqual(blocks[1]); // sub under 摘要 untouched
    expect(solidified[2]).toEqual({
      type: "heading",
      id: "h1",
      level: 1,
      text: "1 系统架构设计",
    });
    expect(solidified[3]).toEqual({
      type: "heading",
      id: "h2",
      level: 2,
      text: "1.1 核心模块划分",
    });
    expect(solidified[4]).toEqual(blocks[4]); // numbered: false untouched
    expect(solidified[6]).toEqual({
      type: "heading",
      id: "h1-2",
      level: 1,
      text: "2 实施路线与总结",
    });
    expect("numPrefix" in solidified[6]).toBe(false);

    // Second pass is strictly idempotent
    const secondPass = applySolidifiedHeadingNumbers(solidified, plan.displayMap);
    expect(secondPass.changedCount).toBe(0);
  });

  it("detects and strips handwritten prefixes & legacy numPrefix when enabling auto-numbering, respecting unnumbered titles and unmanaged levels", () => {
    const partialManaged: HeadingNumbering = {
      ...ACADEMIC_NUMBERING,
      h3Pattern: "", // H3 unmanaged
    };

    const blocks: DocBlock[] = [
      { type: "heading", id: "abs", level: 1, text: "1 摘要" }, // unnumbered title -> skip
      { type: "heading", id: "abs-sub", level: 2, text: "1.1 英文摘要" }, // child of unnumbered H1 -> skip
      { type: "heading", id: "h1", level: 1, text: "第一章 绪论" }, // manual prefix -> strip
      { type: "heading", id: "h2", level: 2, text: "1.1 研究现状" }, // manual prefix -> strip
      { type: "heading", id: "h3-unmanaged", level: 3, text: "1.1.1 不受管三级" }, // unmanaged H3 -> preserve
      {
        type: "heading",
        id: "h2-legacy",
        level: 2,
        text: "旧结构字段",
        numPrefix: "（二）",
      }, // legacy numPrefix -> strip
      {
        type: "heading",
        id: "h1-forced",
        level: 1,
        text: "2 摘要",
        numbered: true,
      }, // explicit numbered=true overrides unnumbered title rule -> strip
      {
        type: "heading",
        id: "h1-disabled",
        level: 1,
        text: "3 手动免编",
        numbered: false,
      }, // explicit numbered=false -> preserve
    ];

    // Disabled target returns zero hits
    expect(
      detectManualHeadingPrefixes(blocks, { ...partialManaged, enabled: false })
        .count
    ).toBe(0);

    const detected = detectManualHeadingPrefixes(blocks, partialManaged);
    expect(detected.count).toBe(4);
    expect([...detected.hitsById.keys()]).toEqual([
      "h1",
      "h2",
      "h2-legacy",
      "h1-forced",
    ]);
    expect(detected.samples).toHaveLength(3);
    expect(detected.samples[0]).toEqual({
      id: "h1",
      before: "第一章 绪论",
      after: "绪论",
    });

    const { blocks: stripped, changedCount } = applyStrippedHeadingPrefixes(
      blocks,
      detected.hitsById
    );
    expect(changedCount).toBe(4);
    expect((stripped[0] as Extract<DocBlock, { type: "heading" }>).text).toBe(
      "1 摘要"
    );
    expect((stripped[1] as Extract<DocBlock, { type: "heading" }>).text).toBe(
      "1.1 英文摘要"
    );
    expect((stripped[2] as Extract<DocBlock, { type: "heading" }>).text).toBe(
      "绪论"
    );
    expect((stripped[3] as Extract<DocBlock, { type: "heading" }>).text).toBe(
      "研究现状"
    );
    expect((stripped[4] as Extract<DocBlock, { type: "heading" }>).text).toBe(
      "1.1.1 不受管三级"
    );
    expect(stripped[5]).toEqual({
      type: "heading",
      id: "h2-legacy",
      level: 2,
      text: "旧结构字段",
    });
    expect("numPrefix" in stripped[5]).toBe(false);
    expect((stripped[6] as Extract<DocBlock, { type: "heading" }>).text).toBe(
      "摘要"
    );
    expect((stripped[7] as Extract<DocBlock, { type: "heading" }>).text).toBe(
      "3 手动免编"
    );

    // Second pass is strictly idempotent
    expect(applyStrippedHeadingPrefixes(stripped, detected.hitsById).changedCount).toBe(
      0
    );
  });
});
