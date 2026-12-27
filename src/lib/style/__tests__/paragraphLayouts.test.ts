import { describe, expect, it } from "vitest";
import { BUILTIN_STYLE_PRESETS } from "../../../presets/stylePresets";
import type { DocBlock } from "../../../types/document";
import type { HeadingLayout, ParagraphLayout } from "../../../types/layouts";
import { astToMarkdown } from "../../markdown";
import { blocksToOdXml, normalizeBlocksAgainstProfile, odXmlToBlocks } from "../../odxml";
import { cloneBlocksWithFreshIds } from "../../templatePayload";
import { headingLayoutCss, paragraphLayoutCss } from "../cssMapper";
import {
  applyStyleOverrides, detectTemplateUpgradeConflicts, diffStyleToOverrides, validateStyleProfile,
} from "../overrides";
import { documentLayoutIssue, validateParagraphLayouts } from "../paragraphLayouts";

const base = BUILTIN_STYLE_PRESETS[0];
const layout: ParagraphLayout = {
  id: "eq_line", name: "公式行", beforeTwips: 0, afterTwips: 65, line: { rule: "exact", value: 402 },
  leftTwips: -31680, rightTwips: 0, leftChars: -150, rightChars: 100, firstLineTwips: 63, firstLineChars: 0,
  align: "center", keepNext: false, keepLines: true, snapToGrid: false, widowControl: true,
  adjustRightInd: false, textAlignment: "baseline", wordWrap: true, overflowPunct: false,
  autoSpaceDE: false, autoSpaceDN: false, fill: "#ffeeDD", tabStopsTwips: [0, 360, 31680],
  mark: { ascii: "Calibri", eastAsia: "宋体", sizeHalfPt: 21, spacingTwips: 0, snapToGrid: false },
};
const heading: HeadingLayout = { id: "base", level: 1, name: "章", paragraphLayoutRef: layout.id };
const style = { ...base, paragraphLayouts: [layout] };
const derived = { ...style, headingLayouts: [heading] };
const paragraph: DocBlock = {
  type: "paragraph", id: "p1", align: "left", indent: false, runs: [{ text: "" }], layoutRef: layout.id,
};

describe("named paragraph layouts", () => {
  it("preserves line units and cached twips through overrides, independently per side", () => {
    const measured = { ...layout, beforeLines: 125, afterLines: 0 };
    const profile = { ...base, paragraphLayouts: [measured] };
    expect(validateStyleProfile(profile)).toBeNull();
    expect(applyStyleOverrides(base, diffStyleToOverrides(base, profile)).effective.paragraphLayouts)
      .toStrictEqual([measured]);
    expect(paragraphLayoutCss(measured)).toMatchObject({ marginTop: "1.25lh", marginBottom: "0lh" });
    expect(headingLayoutCss({ ...heading, afterTwips: 40 }, [measured]))
      .toMatchObject({ marginTop: "1.25lh", marginBottom: "2pt" });
    expect(paragraphLayoutCss(layout)).toMatchObject({ marginTop: "0pt", marginBottom: "3.25pt" });
    expect(validateParagraphLayouts([{ id: "x", name: "Line", beforeLines: 31680 }])).toBeNull();
    for (const key of ["beforeLines", "afterLines"]) {
      for (const invalid of [null, "0", false, 0.5, -1, 31681]) {
        expect(validateParagraphLayouts([{ ...layout, [key]: invalid }])).toContain(key);
      }
    }
  });

  it("keeps measured bottom rules across editing, assignment and profile overrides", () => {
    const bottomBorder = { style: "single", sizeEighthPt: 6, spacePt: 1, color: "#C00000" } as const;
    const ruled = { ...layout, bottomBorder };
    const profile = { ...base, paragraphLayouts: [ruled] };
    expect(validateStyleProfile(profile)).toBeNull();
    const result = applyStyleOverrides(base, diffStyleToOverrides(base, profile));
    expect(result.effective.paragraphLayouts).toEqual([ruled]);
    expect(paragraphLayoutCss(ruled)).toMatchObject({ borderBottom: "0.75pt solid #C00000", paddingBottom: "1pt" });
    const edited = { ...paragraph, runs: [{ text: "Edited" }] };
    const xml = blocksToOdXml([edited], { profile });
    expect(odXmlToBlocks(xml).blocks[0]).toMatchObject({ layoutRef: layout.id, runs: edited.runs });
    expect(xml).not.toContain("bottomBorder");
    for (const bad of [
      null, ["single", 6, 1, "#000000"], { style: "single" }, { ...bottomBorder, xml: "" },
      { ...bottomBorder, style: "double" }, { ...bottomBorder, color: "auto" },
      { ...bottomBorder, color: "#ABC" }, { ...bottomBorder, spacePt: 32 },
      { ...bottomBorder, spacePt: -1 }, { ...bottomBorder, sizeEighthPt: 1 },
      { ...bottomBorder, sizeEighthPt: 97 }, { ...bottomBorder, sizeEighthPt: 3.5 },
    ]) expect(validateParagraphLayouts([{ ...layout, bottomBorder: bad }])).toContain("下边框");
  });

  it("accepts complete settings, explicit zeroes and false, and 64 Unicode scalar names", () => {
    expect(validateStyleProfile(derived)).toBeNull();
    expect(validateParagraphLayouts(undefined)).toBeNull();
    expect(validateParagraphLayouts([
      { id: "n", name: "😀".repeat(64), snapToGrid: false },
      { id: "m", name: "😀".repeat(64), hangingChars: 0, hangingTwips: 0 },
      { id: "a", name: "A", line: { rule: "auto", value: 1 } },
      { id: "b", name: "B", line: { rule: "atLeast", value: 31680 } },
    ])).toBeNull();
  });

  it("keeps the last of 512 layout definitions through a profile override and ODXML", () => {
    const paragraphLayouts = Array.from({ length: 512 }, (_, n) =>
      ({ id: `p-${n}`, name: `Layout ${n}`, afterTwips: n }));
    const profile = { ...base, paragraphLayouts };
    expect(validateStyleProfile(profile)).toBeNull();
    expect(applyStyleOverrides(base, diffStyleToOverrides(base, profile)).effective).toEqual(profile);
    const block = { ...paragraph, layoutRef: "p-511" };
    expect(documentLayoutIssue([block], profile)).toBeNull();
    expect(odXmlToBlocks(blocksToOdXml([block], { profile })).blocks[0]).toMatchObject({ layoutRef: "p-511" });
    expect(validateParagraphLayouts([...paragraphLayouts, { ...layout, id: "another" }])).toContain("512");
  });

  it("rejects invalid collections, conflicting indents, malformed nested data and unknown properties", () => {
    for (const value of [
      null, [], {}, [null], [layout, layout], [{ id: "x", name: "blank" }],
      Array.from({ length: 513 }, (_, i) => ({ ...layout, id: String(i) })),
      ...[
        { id: "" }, { id: "not.a.path" }, { id: "x".repeat(65) }, { name: " x" }, { name: "\uD800" },
        { name: "x\ny" }, { name: "😀".repeat(65) }, { align: "both" }, { textAlignment: "middle" },
        { firstLineTwips: -1 }, { hangingTwips: 0 }, { hangingChars: 0 }, { afterTwips: -1 },
        { leftChars: -31681 }, { rightTwips: 31681 }, { beforeTwips: 0.5 }, { keepNext: null },
        { keepLines: 1 }, { autoSpaceDE: "false" }, { fill: "auto" }, { fill: "#aabbcg" }, { arbitrary: 1 },
        { line: null }, { line: { rule: "exact", value: 200, extra: 4 } }, { line: { rule: "atLeast" } },
        { line: { rule: "auto", value: 0 } }, { line: { rule: "single", value: 240 } },
        { line: { rule: "exact", value: 31681 } }, { mark: {} }, { mark: { unknown: 3 } },
        { mark: { sizeHalfPt: 1 } }, { mark: { ascii: " leading" } }, { mark: { snapToGrid: null } },
        ...[null, [], [1, 1], [1, 0], [-1], [31681], [0.5], Array.from({ length: 33 }, (_, i) => i)]
          .map(tabStopsTwips => ({ tabStopsTwips })),
      ].map(patch => [{ ...layout, ...patch }]),
    ]) expect(validateParagraphLayouts(value)).toBeTruthy();
  });

  it("validates references after merging both atomic lists, including unused heading bases", () => {
    const overrides = diffStyleToOverrides(base, derived);
    expect(overrides).toEqual({ "/paragraphLayouts": [layout], "/headingLayouts": [heading] });
    expect(applyStyleOverrides(base, overrides)).toEqual({
      effective: derived, orphanPointers: [], validationError: null,
    });
    expect(documentLayoutIssue([paragraph], derived)).toBeNull();
    expect(documentLayoutIssue([paragraph], base)).toContain(layout.id);
    expect(documentLayoutIssue([{ ...paragraph, layoutRef: heading.id }], derived)).toContain(heading.id);
    expect(documentLayoutIssue([{ type: "heading", id: "h", level: 2, layoutRef: heading.id, text: "x" }], derived))
      .toContain("级别");
    expect(validateStyleProfile({ ...base, headingLayouts: [heading] })).toContain(layout.id);
    for (const ref of [null, "", "a b", "unknown"]) {
      expect(applyStyleOverrides(style, { "/headingLayouts": [{ ...heading, paragraphLayoutRef: ref }] }).validationError)
        .toBeTruthy();
    }
    expect(applyStyleOverrides(derived, { "/paragraphLayouts": [] }).validationError).toContain(layout.id);
    const nested = "/paragraphLayouts/0/line/value";
    expect(applyStyleOverrides(derived, { [nested]: 2 }).orphanPointers).toEqual([nested]);
    expect(applyStyleOverrides(derived, { "/paragraphLayouts": null }).validationError).toBeTruthy();
  });

  it("stores [] only as an override and removes it once an upgraded template also drops its last layout", () => {
    const cleared = diffStyleToOverrides(style, base);
    expect(cleared).toEqual({ "/paragraphLayouts": [] });
    expect(applyStyleOverrides(style, cleared).effective).toStrictEqual(base);
    expect(detectTemplateUpgradeConflicts(style, base, cleared)).toEqual([]);
    const upgraded = { ...base, paragraphLayouts: [{ ...layout, name: "Changed" }] };
    expect(detectTemplateUpgradeConflicts(style, upgraded, cleared))
      .toMatchObject([{ pointer: "/paragraphLayouts", label: "段落版式", overrideValue: [] }]);
    expect(diffStyleToOverrides(base, applyStyleOverrides(base, cleared).effective)).toEqual({});
  });

  it("round trips blank and rich paragraphs with direct alignment, indent and layout in a stable order", () => {
    const profile = { ...style, typography: { ...style.typography, body: { ...style.typography.body, align: "left" } } };
    const blocks: DocBlock[] = [paragraph, {
      ...paragraph, id: "p2", runs: [{ text: "A", typography: { sizeHalfPt: 21 } }, { text: "x^{2}", math: "omml" }],
    }];
    expect(normalizeBlocksAgainstProfile(blocks, profile).blocks).toStrictEqual(blocks);
    const xml = blocksToOdXml(blocks, { profile });
    expect(xml).toContain('<p align="left" indent="false" layoutRef="eq_line"></p>');
    expect(odXmlToBlocks(xml, { profile })).toMatchObject({ blocks, warnings: [] });
    const copies = cloneBlocksWithFreshIds(blocks);
    expect(copies[0]).toMatchObject({ layoutRef: layout.id, runs: [{ text: "" }] });
    expect(copies[0].id).not.toBe(paragraph.id);
    expect(() => astToMarkdown({ id: "d", title: "", styleProfileId: base.id, blocks, updatedAt: "" })).toThrow(".od");
  });

  it("checks each layout family independently even when paragraphs, tables and headings reuse an ID", () => {
    const id = layout.id;
    const all = {
      ...style,
      tableLayouts: [{ id, name: "单列", columnTwips: [1000] }],
      headingLayouts: [{ ...heading, id }],
    };
    const blocks: DocBlock[] = [
      paragraph,
      { type: "heading", id: "h", text: "Heading", level: 1, layoutRef: id },
      { type: "table", id: "t", headers: [], rows: [["A"]], grid: { layoutRef: id } },
    ];
    expect(documentLayoutIssue(blocks, all)).toBeNull();
    expect(documentLayoutIssue(blocks, { ...all, tableLayouts: undefined })).toContain("表格");
    expect(documentLayoutIssue(blocks, { ...all, paragraphLayouts: undefined })).toContain("段落");
    expect(documentLayoutIssue(blocks, { ...all, headingLayouts: undefined })).toContain("标题");
    const both = { ...style, tableLayouts: all.tableLayouts };
    const removed = diffStyleToOverrides(both, base);
    expect(removed).toEqual({ "/tableLayouts": [], "/paragraphLayouts": [] });
    expect(applyStyleOverrides(both, removed).effective).toStrictEqual(base);
    expect(detectTemplateUpgradeConflicts(both, base, removed)).toEqual([]);
  });

  it("keeps paragraph mark weight independent of visible text and explicit false distinct from inheritance", () => {
    for (const setting of [{mark:{highlight:"none"}}, {breakHighlight:"none"}]) {
      expect(validateParagraphLayouts([{id:"reset", name:"Reset", ...setting}])).toBeNull();
    }
    for (const highlight of [null, true, "yellow", "NONE"]) {
      expect(validateParagraphLayouts([{id:"p", name:"Mark", mark:{highlight}}])).toBeTruthy();
      expect(validateParagraphLayouts([{id:"p", name:"Break", breakHighlight:highlight}])).toBeTruthy();
    }
    for (const endMarkItalic of [false,true]) {
      const marked = {id:"line", name:"Line", endMarkItalic, mark: {italicCs:"off" as const}};
      expect(validateParagraphLayouts([marked])).toBeNull();
      expect(paragraphLayoutCss(marked, true).fontStyle).toBe(endMarkItalic ? "italic" : "normal");
      expect(paragraphLayoutCss(marked, false)).not.toHaveProperty("fontStyle");
    }
    for (const endMarkBold of [false, true]) {
      const marked = { id: "line", name: "Line", endMarkBold };
      const profile = { ...base, paragraphLayouts: [marked] };
      expect(validateStyleProfile(profile)).toBeNull();
      expect(applyStyleOverrides(base, diffStyleToOverrides(base, profile)).effective).toStrictEqual(profile);
      expect(paragraphLayoutCss(marked, true).fontWeight).toBe(endMarkBold ? "bold" : "normal");
      expect(paragraphLayoutCss(marked)).not.toHaveProperty("fontWeight");
      expect(headingLayoutCss(heading, [{ ...layout, endMarkBold }])).not.toHaveProperty("fontWeight");
    }
    expect(paragraphLayoutCss(layout, true)).not.toHaveProperty("fontWeight");
    for (const endMarkBold of [null, 0, "false", [], {}]) {
      expect(validateParagraphLayouts([{ ...layout, endMarkBold }])).toContain("endMarkBold");
    }
    expect(validateParagraphLayouts([{ ...layout, mark: { bold: true } }])).toBeTruthy();
  });

  it("round trips an assigned page break next to a plain one without implicitly styling its neighbors", () => {
    const blocks: DocBlock[] = [
      { type: "page_break", id: "pb1" },
      { type: "page_break", id: "pb2", layoutRef: layout.id },
    ];
    expect(normalizeBlocksAgainstProfile(blocks, style).blocks).toBe(blocks);
    const xml = blocksToOdXml(blocks, { profile: style });
    expect(xml).toContain('<od-page-break />\n  <od-page-break layoutRef="eq_line" />');
    expect(odXmlToBlocks(xml, { profile: style })).toMatchObject({ blocks, normalizedXml: xml, warnings: [] });
    expect(odXmlToBlocks(blocksToOdXml(blocks, { includeIds: true })).blocks).toStrictEqual(blocks);
    expect(cloneBlocksWithFreshIds(blocks)[1]).toMatchObject({ type: "page_break", layoutRef: layout.id });
    expect(documentLayoutIssue(blocks, style)).toBeNull();
    expect(documentLayoutIssue(blocks, base)).toContain("分页符");
    expect(odXmlToBlocks(xml, { profile: base })).toMatchObject({
      blocks, normalizedXml: xml,
      warnings: [expect.objectContaining({ kind: "unresolved-paragraph-layout", blockId: "pb2", detail: layout.id })],
    });
    expect(() => astToMarkdown({ id: "d", title: "", styleProfileId: base.id, blocks, updatedAt: "" })).toThrow(".od");
  });

  it("rejects content in authored page breaks and preserves legacy parsing for unassigned ones", () => {
    const parse = (inner: string, attr = ' layoutRef="line"') =>
      odXmlToBlocks('<od-doc version="1"><od-page-break' + attr + '>' + inner + '</od-page-break></od-doc>');
    for (const text of [
      "x", "&#65;", "&#160;", "&amp;", "<![CDATA[x]]>", "<br/>", "<p></p>",
      '<!DOCTYPE od-doc>', '<?xml version="1.0"?>',
    ]) {
      expect(parse(text).error).toContain("layoutRef");
    }
    expect(parse(" \r\n&#32;<![CDATA[\t]]><!-- empty --><?note data?>").blocks)
      .toMatchObject([{ type: "page_break", layoutRef: "line" }]);
    expect(parse("legacy", "").blocks).toMatchObject([{ type: "page_break" }]);
  });

  it("rejects malformed and misplaced page break layout references", () => {
    for (const input of [
      '<od-page-break layoutRef=""/>', '<od-page-break layoutRef="a b"/>', '<od-page-break layoutRef/>',
      '<od-page-break layoutRef="a" layoutref="b"/>', '<p><od-page-break layoutRef="x"/></p>',
      '<od-page-break layoutRef="' + "a".repeat(65) + '"/>',
    ]) expect(odXmlToBlocks(`<od-doc version="1">${input}</od-doc>`).error).toContain("layoutRef");
    expect(() => blocksToOdXml([{ type: "page_break", id: "a", layoutRef: "bad ref" }])).toThrow("layoutRef");
  });

  it("restricts layoutRef to supported top-level blocks without dropping unresolved IDs", () => {
    const wrap = (xml: string) => odXmlToBlocks(`<od-doc version="1">${xml}</od-doc>`, { profile: base });
    const broken = wrap('<p layoutRef="missing"/>');
    expect(broken.blocks[0]).toMatchObject({ layoutRef: "missing", runs: [{ text: "" }] });
    expect(broken.warnings).toContainEqual(expect.objectContaining({
      kind: "unresolved-paragraph-layout", detail: "missing",
    }));
    expect(() => blocksToOdXml([{ ...paragraph, layoutRef: "bad ref" }])).toThrow("layoutRef");
    for (const input of [
      '<p layoutRef=""/>', '<p layoutRef="a b"/>', '<p layoutRef="a" layoutref="b"/>', '<p layoutRef/>',
      '<p><span layoutRef="x">x</span></p>', '<table><tr><td><p layoutRef="x"/></td></tr></table>',
    ]) expect(wrap(input).error).toContain("layoutRef");
  });

  it("approximates paragraph metrics while keeping the mark local to empty lines and heading deltas last", () => {
    expect(paragraphLayoutCss(layout)).toMatchObject({
      marginTop: "0pt", marginBottom: "3.25pt", marginLeft: "-1.5em", marginRight: "1em",
      lineHeight: "20.1pt", textIndent: "0em", textAlign: "center", backgroundColor: "#ffeeDD",
    });
    expect(paragraphLayoutCss(layout)).not.toHaveProperty("fontSize");
    expect(paragraphLayoutCss(layout, true)).toMatchObject({ fontSize: "10.5pt", minHeight: "1lh" });
    expect(headingLayoutCss({ ...heading, hangingTwips: 120, leftTwips: 0 }, [layout]))
      .toMatchObject({ textIndent: "-6pt", marginLeft: "0pt", marginBottom: "3.25pt" });
    expect(paragraphLayoutCss({ ...layout, line: { rule: "auto", value: 360 } }).lineHeight).toBe("1.5");
    expect(paragraphLayoutCss({ ...layout, line: { rule: "atLeast", value: 220 } }).lineHeight).toBe("max(1em, 11pt)");
  });
});
