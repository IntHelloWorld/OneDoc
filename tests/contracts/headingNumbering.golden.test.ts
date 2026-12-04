import { describe, expect, it } from "vitest";
import {
  checkHeadingNumberingCompliance,
  computeHeadingDisplay,
  computeHeadingNumbers,
  diffHeadingNumbers,
  findReferencesToChangedNumbers,
  formatHeadingNumberByPattern,
  parseChineseNumeral,
  renumberDocumentHeadings,
  splitHeadingNumPrefix,
  stripAutoNumberingPrefix,
  toChineseNumeral,
} from "../../src/lib/numbering";
import { blocksToOdXml, normalizeBlocksAgainstProfile } from "../../src/lib/odxml";
import { BUILTIN_STYLE_PRESETS, cloneStyleProfile } from "../../src/presets/stylePresets";
import type { DocBlock } from "../../src/types/document";
import type { HeadingNumbering, StyleProfile } from "../../src/types/style";
import {
  listRepoDir,
  readRepoJsonFile,
} from "../setup/fixtureIo.mjs";

function getPreset(id: string): StyleProfile {
  const found = BUILTIN_STYLE_PRESETS.find((p) => p.id === id);
  if (!found) {
    throw new Error(`Missing built-in style preset: ${id}`);
  }
  return cloneStyleProfile(found);
}

function h(
  id: string,
  level: 1 | 2 | 3 | 4,
  text: string,
  extra?: Partial<Extract<DocBlock, { type: "heading" }>>
): Extract<DocBlock, { type: "heading" }> {
  return { type: "heading", id, level, text, ...extra };
}

function p(id: string, text: string): Extract<DocBlock, { type: "paragraph" }> {
  return { type: "paragraph", id, runs: [{ text }] };
}

describe("headingNumbering: Chinese numerals", () => {
  it("formats integers 0..1000+ into Chinese numerals", () => {
    expect(toChineseNumeral(0)).toBe("零");
    expect(toChineseNumeral(-3)).toBe("零");
    expect(toChineseNumeral(1)).toBe("一");
    expect(toChineseNumeral(9)).toBe("九");
    expect(toChineseNumeral(10)).toBe("十");
    expect(toChineseNumeral(11)).toBe("十一");
    expect(toChineseNumeral(19)).toBe("十九");
    expect(toChineseNumeral(20)).toBe("二十");
    expect(toChineseNumeral(25)).toBe("二十五");
    expect(toChineseNumeral(100)).toBe("一百");
    expect(toChineseNumeral(105)).toBe("一百零五");
    expect(toChineseNumeral(234)).toBe("二百三十四");
    expect(toChineseNumeral(1000)).toBe("1000");
  });

  it("parses Chinese and Arabic numerals and rejects invalid tokens", () => {
    expect(parseChineseNumeral("一")).toBe(1);
    expect(parseChineseNumeral("两")).toBe(2);
    expect(parseChineseNumeral("十")).toBe(10);
    expect(parseChineseNumeral("十二")).toBe(12);
    expect(parseChineseNumeral("二十")).toBe(20);
    expect(parseChineseNumeral("一百零五")).toBe(105);
    expect(parseChineseNumeral("三百二十一")).toBe(321);
    expect(parseChineseNumeral("42")).toBe(42);
    expect(parseChineseNumeral("")).toBeNull();
    expect(parseChineseNumeral("0")).toBeNull();
    expect(parseChineseNumeral("百")).toBeNull();
    expect(parseChineseNumeral("甲")).toBeNull();
  });
});

describe("headingNumbering: 4 built-in presets & suffix formatting", () => {
  const sampleBlocks: DocBlock[] = [
    h("s1", 1, "总体目标"),
    h("s2", 2, "核心架构"),
    h("s3", 3, "模块边界"),
    h("s4", 4, "实现细则"),
    h("s5", 2, "验证策略"),
    h("s6", 1, "实施计划"),
    h("s7", 2, "阶段一"),
  ];

  it("modern-report (schemeId='none', enabled=false) computes no automatic prefixes", () => {
    const preset = getPreset("modern-report");
    expect(preset.numbering.enabled).toBe(false);
    expect(computeHeadingNumbers(sampleBlocks, preset.numbering).size).toBe(0);
    expect(computeHeadingDisplay(sampleBlocks, preset.numbering).size).toBe(0);
    const renumbered = renumberDocumentHeadings(sampleBlocks, preset.numbering);
    expect(renumbered.changes).toEqual([]);
    expect(renumbered.blocks).toBe(sampleBlocks);
  });

  it("gov-gbt9704 (schemeId='gov', suffix='none') numbers 一、 / （一） / 1. / （1） without trailing space", () => {
    const preset = getPreset("gov-gbt9704");
    const nums = computeHeadingNumbers(sampleBlocks, preset.numbering);
    expect([...nums.entries()]).toEqual([
      ["s1", "一、"],
      ["s2", "（一）"],
      ["s3", "1."],
      ["s4", "（1）"],
      ["s5", "（二）"],
      ["s6", "二、"],
      ["s7", "（一）"],
    ]);
  });

  it("academic-thesis (schemeId='academic', suffix='space') numbers 1 / 1.1 / 1.1.1 / (1) with trailing space", () => {
    const preset = getPreset("academic-thesis");
    const nums = computeHeadingNumbers(sampleBlocks, preset.numbering);
    expect([...nums.entries()]).toEqual([
      ["s1", "1 "],
      ["s2", "1.1 "],
      ["s3", "1.1.1 "],
      ["s4", "(1) "],
      ["s5", "1.2 "],
      ["s6", "2 "],
      ["s7", "2.1 "],
    ]);
  });

  it("bid-proposal (schemeId='chapter') numbers 第一章 / 1.1 / 1.1.1 / （1）", () => {
    const preset = getPreset("bid-proposal");
    const nums = computeHeadingNumbers(sampleBlocks, preset.numbering);
    expect([...nums.entries()]).toEqual([
      ["s1", "第一章 "],
      ["s2", "1.1 "],
      ["s3", "1.1.1 "],
      ["s4", "（1）"],
      ["s5", "1.2 "],
      ["s6", "第二章 "],
      ["s7", "2.1 "],
    ]);
  });

  it("formatHeadingNumberByPattern honors suffix='space', suffix='none', and empty unmanaged patterns", () => {
    const base: HeadingNumbering = {
      enabled: true,
      h1Pattern: "第{zh1}章",
      h2Pattern: "{n1}.{n2}   ",
      h3Pattern: "",
      h4Pattern: "({n4})",
    };

    expect(
      formatHeadingNumberByPattern(1, [2, 0, 0, 0], { ...base, suffix: "space" })
    ).toBe("第二章 ");
    expect(
      formatHeadingNumberByPattern(2, [2, 3, 0, 0], { ...base, suffix: "none" })
    ).toBe("2.3");
    expect(formatHeadingNumberByPattern(3, [2, 3, 1, 0], base)).toBe("");
  });
});

describe("headingNumbering: unnumbered titles, numbered=true/false, and unmanaged levels", () => {
  it("skips configured unnumbered H1 titles and their child headings, while respecting numbered=true/false", () => {
    const numbering = getPreset("academic-thesis").numbering;
    const blocks: DocBlock[] = [
      h("s1", 1, "中文摘要"),
      h("s2", 2, "摘要子节"),
      h("s3", 1, "绪论"),
      h("s4", 2, "研究背景"),
      h("s5", 1, "临时说明", { numbered: false }),
      h("s6", 2, "说明细项"),
      h("s7", 1, "摘要", { numbered: true }),
      h("s8", 2, "强制编号子节"),
      h("s9", 1, "参考文献"),
      h("s10", 1, "附录 A：数据表"),
    ];

    const display = computeHeadingDisplay(blocks, numbering);
    expect(display.get("s1")?.prefix).toBe("");
    expect(display.get("s2")?.prefix).toBe("");
    expect(display.get("s3")?.prefix).toBe("1 ");
    expect(display.get("s4")?.prefix).toBe("1.1 ");
    expect(display.get("s5")?.prefix).toBe("");
    expect(display.get("s6")?.prefix).toBe("");
    // numbered=true overrides unnumberedTitles list and re-enables child numbering
    expect(display.get("s7")?.prefix).toBe("2 ");
    expect(display.get("s8")?.prefix).toBe("2.1 ");
    expect(display.get("s9")?.prefix).toBe("");
    expect(display.get("s10")?.prefix).toBe("");
  });

  it("handles fallback regex mode (unnumberedTitles=undefined) including optional '引言'", () => {
    const numbering: HeadingNumbering = {
      enabled: true,
      h1Pattern: "{n1}. ",
      h2Pattern: "{n1}.{n2} ",
      h3Pattern: "",
      h4Pattern: "",
    };

    const blocksUnnumberedIntro: DocBlock[] = [
      h("s1", 1, "引言"),
      h("s2", 1, "正文"),
    ];
    expect(computeHeadingNumbers(blocksUnnumberedIntro, numbering).get("s1")).toBeUndefined();
    expect(computeHeadingNumbers(blocksUnnumberedIntro, numbering).get("s2")).toBe("1. ");

    const blocksNumberedIntro: DocBlock[] = [
      h("s1", 1, "1. 引言"),
      h("s2", 1, "正文"),
    ];
    expect(computeHeadingNumbers(blocksNumberedIntro, numbering).get("s1")).toBe("1. ");
    expect(computeHeadingNumbers(blocksNumberedIntro, numbering).get("s2")).toBe("2. ");
  });

  it("preserves unmanaged levels verbatim during renumberDocumentHeadings", () => {
    const numbering: HeadingNumbering = {
      enabled: true,
      h1Pattern: "{n1}. ",
      h2Pattern: "",
      h3Pattern: "",
      h4Pattern: "",
    };
    const blocks: DocBlock[] = [
      h("s1", 1, "概览"),
      h("s2", 2, "自定义子节", { numPrefix: "★ " }),
    ];

    const res = renumberDocumentHeadings(blocks, numbering);
    expect(res.changes).toHaveLength(1);
    expect(res.changes[0]).toMatchObject({ blockId: "s1", newPrefix: "1. " });
    const h2 = res.blocks[1] as Extract<DocBlock, { type: "heading" }>;
    expect(h2.numPrefix).toBe("★ ");
    expect(h2.text).toBe("自定义子节");
  });
});

describe("headingNumbering: prefix splitting & false-positive protection", () => {
  const academic = getPreset("academic-thesis").numbering;
  const gov = getPreset("gov-gbt9704").numbering;

  it("refuses false-positive splits on years, decimals, idioms, and quantifiers", () => {
    expect(splitHeadingNumPrefix("2024年工作总结", 1, academic).matched).toBe(false);
    expect(splitHeadingNumPrefix("一带一路建设", 1, gov).matched).toBe(false);
    expect(splitHeadingNumPrefix("第一阶段目标", 1, academic).matched).toBe(false);
    expect(splitHeadingNumPrefix("3.5亿元投资计划", 1, academic).matched).toBe(false);
    expect(splitHeadingNumPrefix("3 大核心优势", 1, academic)).toMatchObject({
      matched: false,
      ambiguous: true,
    });
    expect(splitHeadingNumPrefix("一 总体思路", 1, gov)).toMatchObject({
      matched: false,
      ambiguous: true,
    });
  });

  it("strips genuine handwritten prefixes when auto-numbering is enabled", () => {
    expect(
      stripAutoNumberingPrefix("1.2 系统架构", 2, academic, {
        allowGenericSafe: true,
      })
    ).toEqual({
      stripped: true,
      prefix: "1.2 ",
      text: "系统架构",
    });

    expect(
      stripAutoNumberingPrefix("第一章 建设背景", 1, academic, {
        allowGenericSafe: true,
      })
    ).toEqual({
      stripped: true,
      prefix: "第一章 ",
      text: "建设背景",
    });

    // Disabled numbering never strips
    expect(
      stripAutoNumberingPrefix("1.2 系统架构", 2, {
        ...academic,
        enabled: false,
      })
    ).toEqual({
      stripped: false,
      text: "1.2 系统架构",
    });
  });
});

describe("headingNumbering: compliance & cross-reference detection", () => {
  it("flags residual handwritten prefixes and stale cross-references while ignoring external 《...》 laws", () => {
    const chapterNum = getPreset("bid-proposal").numbering;
    const blocks: DocBlock[] = [
      h("s1", 1, "第一章 背景"), // residual handwritten prefix in auto mode
      h("s2", 2, "目标"),
      h("s3", 1, "方案"),
      p(
        "p1",
        "详见第一章与第 1.1 节；但参见第五章、见第 3.2 节以及 refer to Section 4.1 均已失效；同时应遵守《合同法》第五章规定。"
      ),
    ];

    const res = checkHeadingNumberingCompliance(blocks, chapterNum);
    const manualIssues = res.issues.filter((i) => i.kind === "heading-manual-prefix");
    expect(manualIssues).toHaveLength(1);
    expect(manualIssues[0]).toMatchObject({
      blockId: "s1",
      actualPrefix: "第一章 ",
      expectedPrefix: "第一章 ",
      autoFixable: true,
    });

    const staleRefs = res.issues
      .filter((i) => i.kind === "stale-cross-reference")
      .map((i) => i.referenceText);
    expect(staleRefs).toContain("参见第五章");
    expect(staleRefs).toContain("见第 3.2 节");
    expect(staleRefs).toContain("refer to Section 4.1");
    expect(staleRefs.some((r) => r?.includes("合同法"))).toBe(false);
    expect(staleRefs.some((r) => r?.includes("第一章"))).toBe(false);
    expect(staleRefs.some((r) => r?.includes("1.1"))).toBe(false);
  });

  it("finds body references targeting headings whose numbers shifted", () => {
    const academic = getPreset("academic-thesis").numbering;
    const beforeBlocks: DocBlock[] = [
      h("s1", 1, "背景"),
      h("s2", 2, "现状"),
      h("s3", 1, "方案"),
      p("p1", "如见第二章与第 1.1 节所述，see Section 1.1 细节。"),
    ];
    const afterBlocks: DocBlock[] = [
      h("s0", 1, "新增前言章"),
      ...beforeBlocks,
    ];

    const prevMap = computeHeadingNumbers(beforeBlocks, academic);
    const nextMap = computeHeadingNumbers(afterBlocks, academic);
    const changes = diffHeadingNumbers(prevMap, nextMap, afterBlocks);
    expect(changes.length).toBeGreaterThanOrEqual(3);

    const hits = findReferencesToChangedNumbers(afterBlocks, prevMap, nextMap);
    expect(hits.map((hit) => hit.referenceText)).toEqual(
      expect.arrayContaining(["见第二章", "第 1.1 节", "see Section 1.1"])
    );
  });
});

describe("headingNumbering: with-profile ODXML normalization", () => {
  it("strips legacy <num> under auto-numbering, counts mismatches, and keeps numbered='true' only on excluded titles", () => {
    const academic = getPreset("academic-thesis");
    const blocks: DocBlock[] = [
      h("s1", 1, "绪论", { numPrefix: "1 ", numbered: true }),
      h("s2", 1, "方法", { numPrefix: "99. " }), // mismatched legacy prefix
      h("s3", 1, "摘要", { numbered: true }), // excluded title forced numbered -> must keep numbered=true
      h("s4", 1, "讨论", { numbered: false }),
    ];

    const norm = normalizeBlocksAgainstProfile(blocks, academic);
    expect(norm.legacyNumMismatches).toBe(1);

    const [h1, h2, h3, h4] = norm.blocks as Extract<DocBlock, { type: "heading" }>[];
    expect(h1.numPrefix).toBeUndefined();
    expect(h1.numbered).toBeUndefined(); // redundant numbered=true stripped on normal heading
    expect(h2.numPrefix).toBeUndefined();
    expect(h3.numbered).toBe(true); // preserved on excluded title!
    expect(h4.numbered).toBe(false);

    const xml = blocksToOdXml(norm.blocks, { profile: academic });
    expect(xml).not.toContain("<num>");
    expect(xml).toContain('<h1 numbered="true">摘要</h1>');
    expect(xml).toContain('<h1 numbered="false">讨论</h1>');
  });

  it("merges legacy <num> into plain heading text when profile numbering is disabled", () => {
    const modern = getPreset("modern-report");
    const blocks: DocBlock[] = [h("s1", 1, "概述", { numPrefix: "1. " })];
    const norm = normalizeBlocksAgainstProfile(blocks, modern);
    expect(norm.legacyNumMismatches).toBe(0);
    const [h1] = norm.blocks as Extract<DocBlock, { type: "heading" }>[];
    expect(h1.numPrefix).toBeUndefined();
    expect(h1.text).toBe("1. 概述");
  });
});

const NUMBERING_FIXTURE_PARTS = [
  "src-tauri",
  "tests",
  "fixtures",
  "numbering",
] as const;

interface ChineseNumeralsFixture {
  schemaVersion: number;
  toChineseNumeral: Array<{ input: number; expected: string }>;
  parseChineseNumeral: Array<{ input: string; expected: number | null }>;
}

interface HeadingPlanCase {
  id: string;
  numbering: HeadingNumbering;
  blocks: DocBlock[];
  expectedDisplay: Record<string, { prefix: string; text: string }>;
  expectedNumbers: Record<string, string>;
  expectedForceRenumberPrefixes?: Record<string, string>;
}

interface HeadingPlanFixture {
  schemaVersion: number;
  cases: HeadingPlanCase[];
}

interface SuffixAndPrefixFixture {
  schemaVersion: number;
  formatHeadingNumberByPattern: Array<{
    id: string;
    level: 1 | 2 | 3 | 4;
    counters: [number, number, number, number];
    numbering: HeadingNumbering;
    expected: string;
  }>;
  stripAutoNumberingPrefix: Array<{
    id: string;
    text: string;
    level: 1 | 2 | 3 | 4;
    numbering: HeadingNumbering;
    allowGenericSafe: boolean;
    expected: {
      stripped: boolean;
      prefix?: string;
      text: string;
    };
  }>;
  splitHeadingNumPrefix: Array<{
    id: string;
    rawText: string;
    level: 1 | 2 | 3 | 4;
    numbering: HeadingNumbering;
    expected: {
      numPrefix: string;
      text: string;
      matched: boolean;
      ambiguous?: boolean;
      warning?: string;
    };
  }>;
  residualPrefixDisplayCleanup: {
    numbering: HeadingNumbering;
    blocks: DocBlock[];
    expectedDisplay: Record<string, { prefix: string; text: string }>;
  };
}

interface CrossReferencesFixture {
  schemaVersion: number;
  complianceCases: Array<{
    id: string;
    numbering: HeadingNumbering;
    blocks: DocBlock[];
    expectedExpectedPrefixes: Record<string, string>;
    expectedValidHeadingNumbers: string[];
    expectedIssues: Array<{
      kind: string;
      severity: string;
      blockId: string;
      autoFixable: boolean;
      expectedPrefix?: string;
      actualPrefix?: string;
      referenceText?: string;
    }>;
  }>;
  changedNumberReferenceCases: Array<{
    id: string;
    numbering: HeadingNumbering;
    beforeBlocks: DocBlock[];
    afterBlocks: DocBlock[];
    expectedPrevNumbers: Record<string, string>;
    expectedNextNumbers: Record<string, string>;
    expectedHits: Array<{
      blockId: string;
      referenceText: string;
      headingBlockId: string;
      headingText: string;
      oldPrefix: string;
      newPrefix: string;
    }>;
  }>;
}

function mapToObject<T>(m: Map<string, T>): Record<string, T> {
  const out: Record<string, T> = {};
  for (const [k, v] of m.entries()) {
    out[k] = v;
  }
  return out;
}

describe("headingNumbering: shared cross-language numbering fixtures (OD-1 Option B)", () => {
  it("discovers and validates all 5 shared numbering fixture files with zero skips", () => {
    const files = listRepoDir(...NUMBERING_FIXTURE_PARTS).filter((f) =>
      f.endsWith(".json")
    );
    expect(files).toEqual([
      "chinese_numerals.json",
      "cross_references.json",
      "preset_templates.json",
      "suffix_and_prefix_stripping.json",
      "unnumbered_and_overrides.json",
    ]);
  });

  it("matches chinese_numerals.json (1..21 + edge cases)", () => {
    const fixture = readRepoJsonFile<ChineseNumeralsFixture>(
      ...NUMBERING_FIXTURE_PARTS,
      "chinese_numerals.json"
    );
    expect(fixture.schemaVersion).toBe(1);
    for (const c of fixture.toChineseNumeral) {
      expect(toChineseNumeral(c.input), `toChineseNumeral(${c.input})`).toBe(
        c.expected
      );
    }
    for (const c of fixture.parseChineseNumeral) {
      expect(
        parseChineseNumeral(c.input),
        `parseChineseNumeral(${JSON.stringify(c.input)})`
      ).toBe(c.expected);
    }
  });

  for (const planFile of [
    "preset_templates.json",
    "unnumbered_and_overrides.json",
  ] as const) {
    it(`matches ${planFile} display, numbers, and force-renumber goldens`, () => {
      const fixture = readRepoJsonFile<HeadingPlanFixture>(
        ...NUMBERING_FIXTURE_PARTS,
        planFile
      );
      expect(fixture.schemaVersion).toBe(1);
      expect(fixture.cases.length).toBeGreaterThan(0);

      for (const c of fixture.cases) {
        const display = computeHeadingDisplay(c.blocks, c.numbering);
        expect(mapToObject(display), `${planFile}:${c.id} display`).toEqual(
          c.expectedDisplay
        );

        const numbers = computeHeadingNumbers(c.blocks, c.numbering);
        expect(mapToObject(numbers), `${planFile}:${c.id} numbers`).toEqual(
          c.expectedNumbers
        );

        if (c.expectedForceRenumberPrefixes) {
          const forced = renumberDocumentHeadings(c.blocks, c.numbering, {
            force: true,
          });
          const actualForcePrefixes: Record<string, string> = {};
          for (const blk of forced.blocks) {
            if (blk.type === "heading" && blk.numPrefix) {
              actualForcePrefixes[blk.id] = blk.numPrefix;
            }
          }
          expect(
            actualForcePrefixes,
            `${planFile}:${c.id} force renumber`
          ).toEqual(c.expectedForceRenumberPrefixes);
        }
      }
    });
  }

  it("matches suffix_and_prefix_stripping.json (pattern formatting, stripping, splitting, residual cleanup)", () => {
    const fixture = readRepoJsonFile<SuffixAndPrefixFixture>(
      ...NUMBERING_FIXTURE_PARTS,
      "suffix_and_prefix_stripping.json"
    );
    expect(fixture.schemaVersion).toBe(1);

    for (const c of fixture.formatHeadingNumberByPattern) {
      expect(
        formatHeadingNumberByPattern(c.level, c.counters, c.numbering),
        `format:${c.id}`
      ).toBe(c.expected);
    }

    for (const c of fixture.stripAutoNumberingPrefix) {
      const actual = stripAutoNumberingPrefix(c.text, c.level, c.numbering, {
        allowGenericSafe: c.allowGenericSafe,
      });
      expect(actual, `strip:${c.id}`).toEqual(c.expected);
    }

    for (const c of fixture.splitHeadingNumPrefix) {
      const actual = splitHeadingNumPrefix(c.rawText, c.level, c.numbering);
      expect(actual, `split:${c.id}`).toEqual(c.expected);
    }

    const residual = fixture.residualPrefixDisplayCleanup;
    expect(
      mapToObject(computeHeadingDisplay(residual.blocks, residual.numbering)),
      "residualPrefixDisplayCleanup"
    ).toEqual(residual.expectedDisplay);
  });

  it("matches cross_references.json (compliance issues & shifted reference hits)", () => {
    const fixture = readRepoJsonFile<CrossReferencesFixture>(
      ...NUMBERING_FIXTURE_PARTS,
      "cross_references.json"
    );
    expect(fixture.schemaVersion).toBe(1);

    for (const c of fixture.complianceCases) {
      const res = checkHeadingNumberingCompliance(c.blocks, c.numbering);
      expect(
        mapToObject(res.expectedPrefixes),
        `compliance:${c.id} expectedPrefixes`
      ).toEqual(c.expectedExpectedPrefixes);
      expect(
        [...res.validHeadingNumbers].sort(),
        `compliance:${c.id} validHeadingNumbers`
      ).toEqual([...c.expectedValidHeadingNumbers].sort());

      const normalizedIssues = res.issues.map((issue) => ({
        kind: issue.kind,
        severity: issue.severity,
        blockId: issue.blockId,
        autoFixable: issue.autoFixable,
        ...(issue.expectedPrefix !== undefined
          ? { expectedPrefix: issue.expectedPrefix }
          : {}),
        ...(issue.actualPrefix !== undefined
          ? { actualPrefix: issue.actualPrefix }
          : {}),
        ...(issue.referenceText !== undefined
          ? { referenceText: issue.referenceText }
          : {}),
      }));
      expect(normalizedIssues, `compliance:${c.id} issues`).toEqual(
        c.expectedIssues
      );
    }

    for (const c of fixture.changedNumberReferenceCases) {
      const prevNumbers = computeHeadingNumbers(c.beforeBlocks, c.numbering);
      const nextNumbers = computeHeadingNumbers(c.afterBlocks, c.numbering);
      expect(
        mapToObject(prevNumbers),
        `changedRefs:${c.id} prevNumbers`
      ).toEqual(c.expectedPrevNumbers);
      expect(
        mapToObject(nextNumbers),
        `changedRefs:${c.id} nextNumbers`
      ).toEqual(c.expectedNextNumbers);

      const hits = findReferencesToChangedNumbers(
        c.afterBlocks,
        prevNumbers,
        nextNumbers
      ).map((hit) => ({
        blockId: hit.blockId,
        referenceText: hit.referenceText,
        headingBlockId: hit.headingBlockId,
        headingText: hit.headingText,
        oldPrefix: hit.oldPrefix,
        newPrefix: hit.newPrefix,
      }));
      expect(hits, `changedRefs:${c.id} hits`).toEqual(c.expectedHits);
    }
  });
});
