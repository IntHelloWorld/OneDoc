import { describe, expect, it } from "vitest";
import { BUILTIN_STYLE_PRESETS } from "../../../presets/stylePresets";
import type { DocBlock, TextRun } from "../../../types/document";
import {
  headingRunsForDisplay,
  withHeadingPrefix,
  withHeadingRuns,
  withHeadingText,
} from "../../headingRuns";
import {
  blocksToOdXml,
  buildVirtualOutlineFromAst,
  normalizeBlocksAgainstProfile,
  odXmlToBlocks,
  reconcileBlockIds,
  searchCurrentDocument,
  serializeBlockBody,
  serializeBlocksWithLineMap,
} from "../index";

const manual = BUILTIN_STYLE_PRESETS[0];
const automatic = BUILTIN_STYLE_PRESETS[1];
const wrap = (body: string) => `<od-doc version="1">\n  ${body}\n</od-doc>`;
const plain: Extract<DocBlock, { type: "heading" }> = {
  type: "heading", id: "s1", level: 1, text: "方法 18 pt", layoutRef: "wide",
};
const mixed = {
  ...plain,
  runs: [{ text: "方法" }, { text: " 18 pt", italic: true }],
};

describe("ODXML headings with inline styling", () => {
  it.each([1, 2, 3, 4])("round trips mixed scripts and an independent number at level %i", (level) => {
    const input = `<h${level} layoutRef="wide"><num>1. </num>方法<em> 18 pt</em></h${level}>`;
    const parsed = odXmlToBlocks(wrap(input));
    expect(parsed.warnings).toEqual([]);
    expect(parsed.blocks).toEqual([{ ...mixed, level, numPrefix: "1. " }]);
    expect(parsed.normalizedXml).toContain(input.replaceAll("em>", "i>"));
    expect(odXmlToBlocks(parsed.normalizedXml).blocks).toEqual(parsed.blocks);
  });

  it("uses paragraph text styles, escapes entities and preserves line breaks", () => {
    const xml = '<h1><b><i>x&amp;y</i></b><u>A<br/>B</u><code>Z</code><span color="#CD1234">xy</span></h1>';
    const parsed = odXmlToBlocks(wrap(xml));
    expect(parsed.warnings).toEqual([]);
    expect(parsed.normalizedXml).toContain(xml);
    expect(parsed.blocks[0]).toMatchObject({
      text: "x&yA\nBZxy",
      runs: [
        { text: "x&y", bold: true, italic: true },
        { text: "A\nB", underline: true },
        { text: "Z", code: true },
        { text: "xy", color: "#CD1234" },
      ],
    });
  });

  it("keeps the first explicit prefix plain and reports discarded tags and unsafe styling", () => {
    const input = '<h1><num><i>2. </i></num>X<num>Y</num><span color="url(x)">Z</span><u>!</u></h1>';
    const parsed = odXmlToBlocks(wrap(input));
    expect(parsed.blocks[0]).toMatchObject({
      numPrefix: "2. ", text: "XYZ!",
      runs: [{ text: "XYZ" }, { text: "!", underline: true }],
    });
    expect(parsed.warnings.map((warning) => warning.kind)).toEqual(["stripped-tag", "stripped-attribute"]);
    expect(parsed.normalizedXml).toContain("<h1><num>2. </num>XYZ<u>!</u></h1>");
  });

  it("strips an automatic prefix across differently styled runs without styling a new number", () => {
    const parsed = odXmlToBlocks(wrap('<h1 layoutRef="wide">  <b>二</b>、方法<i> 18 pt</i></h1>'), {
      numbering: automatic.numbering,
    });
    expect(parsed.warnings.map((w) => w.kind)).toEqual(["auto-num-prefix"]);
    expect(parsed.blocks).toEqual([mixed]);
    expect(headingRunsForDisplay(mixed, mixed.text, "一、")).toEqual([
      { text: "一、" }, ...mixed.runs,
    ]);
    const before = withHeadingRuns(plain, [
      { text: "二、方法", bold: true }, { text: "备注", italic: true },
    ]);
    expect(withHeadingPrefix(before, "方法备注", "10 ")).toEqual({
      ...plain,
      text: "10 方法备注",
      runs: [{ text: "10 " }, { text: "方法", bold: true }, { text: "备注", italic: true }],
    });
    expect(() => withHeadingPrefix(before, "other")).toThrow(/编号/);
  });

  it("normalizes explicit numbers and heading color defaults without losing layout or styling", () => {
    const numbered = { ...mixed, numPrefix: "二、", numbered: true };
    const managed = normalizeBlocksAgainstProfile([numbered], automatic);
    expect(managed).toEqual({ legacyNumMismatches: 1, blocks: [mixed] });
    const migrated = normalizeBlocksAgainstProfile([{ ...mixed, numPrefix: "2. " }], manual);
    expect(migrated.blocks).toEqual([{
      ...mixed, text: "2. 方法 18 pt", runs: [{ text: "2. 方法" }, mixed.runs[1]],
    }]);
    const defaultColor = { ...plain, runs: [{ text: plain.text, color: manual.typography.h1.color }] };
    expect(normalizeBlocksAgainstProfile([defaultColor], manual).blocks).toEqual([plain]);
    expect(blocksToOdXml([defaultColor], { profile: manual })).toBe(blocksToOdXml([plain]));
    expect(normalizeBlocksAgainstProfile([mixed], manual).blocks[0]).toBe(mixed);
  });

  it("uses one searchable heading for the outline and preserves identity on a format-only edit", () => {
    const blocks = reconcileBlockIds([plain], [{ ...mixed, id: "new" }]);
    expect(blocks).toEqual([mixed]);
    expect(serializeBlockBody(mixed)).not.toBe(serializeBlockBody(plain));
    const { xml, lineMap } = serializeBlocksWithLineMap(blocks);
    const numbering = automatic.numbering;
    const sections = buildVirtualOutlineFromAst(blocks, lineMap, numbering);
    expect(sections).toHaveLength(1);
    expect(sections[0]).toMatchObject({ title: mixed.text, displayTitle: "一、方法 18 pt" });
    const { hits } = searchCurrentDocument({
      xml, blocks, lineMap, numbering, corruptError: null,
      query: "法 18", caseSensitive: false, regex: false, maxResults: 10,
    });
    expect(hits).toEqual([{
      line: 3, sectionId: mixed.id, sectionTitle: "一、方法 18 pt", snippet: "一、方法 18 pt",
    }]);
  });

  it("rejects mismatched or empty run lists and equations", () => {
    const invalid: TextRun[][] = [
      [],
      [{ text: "replacement", bold: true }],
      [{ text: plain.text }, { text: "", italic: true }],
      [{ text: plain.text, math: "omml" }],
    ];
    for (const runs of invalid) {
      const bad = { ...plain, runs };
      expect(() => blocksToOdXml([bad])).toThrow(/标题/);
      expect(() => normalizeBlocksAgainstProfile([bad], manual)).toThrow(/标题/);
    }
    expect(odXmlToBlocks(wrap("<h1><math>x</math></h1>")).errorLine).toBe(2);
    expect(() => withHeadingRuns(plain, [{ text: "x", math: "omml" }])).toThrow(/公式/);
  });

  it("keeps old plain headings compact, including when all styles have been removed", () => {
    const xml = '<h1 layoutRef="wide">方法 18 pt</h1>';
    expect(odXmlToBlocks(wrap(xml)).blocks).toEqual([plain]);
    expect(blocksToOdXml([plain])).toContain(xml);
    expect(withHeadingRuns(mixed, [{ text: "方法" }, { text: " 18 pt" }])).toEqual(plain);
    expect(withHeadingText(mixed, "方法")).toEqual({ ...plain, text: "方法" });
    expect(withHeadingText(mixed, "")).toEqual({ ...plain, text: "" });
  });

  it("preserves both sides of a rename including supplementary characters and a styled suffix", () => {
    const initial = withHeadingRuns(plain, [
      { text: "题目" }, { text: "🙂", italic: true }, { text: "2024", bold: true },
    ]);
    const renamed = withHeadingText(initial, "题目🙃2024");
    expect(renamed.runs).toEqual([
      { text: "题目" }, { text: "🙃", italic: true }, { text: "2024", bold: true },
    ]);
    expect(withHeadingText(renamed, "题目🙃2024x").runs?.at(-1)).toEqual({ text: "2024x", bold: true });
    expect(withHeadingText(initial, initial.text)).toBe(initial);
    expect(initial.runs?.[1].text).toBe("🙂");
  });
});
