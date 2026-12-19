import { describe, expect, it } from "vitest";
import { BUILTIN_STYLE_PRESETS } from "../../../presets/stylePresets";
import type { DocBlock, DocDocument, TextRun } from "../../../types/document";
import {
  applySingleMatchReplace,
  collectDocumentMatches,
  replaceAllInDocumentBlocks,
  replaceInRuns,
} from "../../docSearch";
import { InlineMathError, parseInlineMath } from "../../inlineMath";
import { blocksToOdXml, mergeRuns, normalizeBlocksAgainstProfile, odXmlToBlocks } from "../index";

const profile = BUILTIN_STYLE_PRESETS[0];
const equation = (text: string): TextRun => ({ text, math: "omml" });
const wrap = (body: string) => '<od-doc version="1">\n' + body + '\n</od-doc>';

describe("inline Office Math in ODXML", () => {
  it("retains adjacent expressions, surrounding whitespace, styles and number under normalization", () => {
    const runs: TextRun[] = [
      { text: "  A " },
      { text: "x", italic: true },
      equation("  x=\\sqrt{b^{2}−4ac} "),
      equation("𝑦_{2}^{3}<χ&4>1"),
      { text: "     (1.2)" },
    ];
    const blocks: DocBlock[] = [
      { type: "paragraph", runs, id: "p1" },
      { type: "list", ordered: false, items: [[equation("\\frac{α}{β}")]], id: "l1" },
    ];
    expect(mergeRuns(runs)).toEqual(runs);
    expect(normalizeBlocksAgainstProfile(blocks, profile).blocks).toEqual(blocks);
    const xml = blocksToOdXml(blocks, { profile, includeIds: true });
    expect(xml).toContain("</math><math>𝑦_{2}^{3}&lt;χ&amp;4&gt;1</math>     (1.2)");
    const roundTrip = odXmlToBlocks(xml, { profile });
    expect(roundTrip.error).toBeUndefined();
    expect(roundTrip.warnings).toEqual([]);
    expect(roundTrip.blocks).toEqual(blocks);
    expect(roundTrip.normalizedXml).toBe(blocksToOdXml(blocks, { profile }));
  });

  it("does not infer a formula from text resembling markdown, commands or markup", () => {
    const plain = "$x^{2}$ \\frac{1}{2} <math>x</math>";
    const parsed = odXmlToBlocks(wrap("<p>$x^{2}$ \\frac{1}{2} &lt;math&gt;x&lt;/math&gt;</p>"));
    expect(parsed.blocks[0]).toMatchObject({ runs: [{ text: plain }] });
    expect(parsed.normalizedXml).not.toContain("<math>");
  });

  it("decodes scalar references, keeps literal ampersands and always writes escaped XML", () => {
    const parsed = odXmlToBlocks(wrap("<p><math>&#x1d465;&lt;y & z&gt;1</math></p>"));
    expect(parsed.blocks[0]).toMatchObject({ runs: [equation("𝑥<y & z>1")] });
    expect(parsed.normalizedXml).toContain("<math>𝑥&lt;y &amp; z&gt;1</math>");
  });

  it.each([
    "<math>x</math>",
    "<p><math/></p>",
    "<p><math> </math></p>",
    "<p><b><math>x</math></b></p>",
    "<p><math><b>x</b></math></p>",
    "<p><math><math>x</math></math></p>",
    "<p><math>x<!-- comment --></math></p>",
    "<p><math><![CDATA[x]]></math></p>",
    "<p><math attr='x'>x</math></p>",
    "<p><math>&#1114112;</math></p>",
    "<p><math>&#x110000;</math></p>",
    "<p><math>&#xD800;&#xDC00;</math></p>",
    "<p><math>&#xyz;</math></p>",
    "<li><math>x</math></li>",
    "<p><math>\\frac{x}</math></p>",
    "<h1><math>x</math></h1>",
    "<od-fields><od-field key='f'><math>x</math></od-field></od-fields>",
    "<table><tbody><tr><td><p><math>x</math></p></td></tr></tbody></table>",
  ])("rejects bad structure before recovery with an actionable line for %s", (input) => {
    const result = odXmlToBlocks(wrap(input));
    expect(result.errorLine).toBe(2);
    expect(result.error).toMatch(/公式|math/);
    expect(result.blocks).toEqual([]);
  });

  it("does not silently write invalid, styled, empty or misplaced expressions", () => {
    for (const run of [
      equation("x_"), { ...equation("x"), bold: true }, equation(""),
      { ...equation("x"), color: profile.typography.body.color },
    ]) {
      expect(() => blocksToOdXml([{ type: "paragraph", id: "p", runs: [run] }], { profile }))
        .toThrow(InlineMathError);
    }
    expect(() => blocksToOdXml([{
      type: "table", id: "t", headers: ["x"], rows: [], headerRuns: [[equation("x")]],
    }])).toThrow(InlineMathError);
  });

  it("keeps Unicode scalars intact and parses escaped metacharacters without evaluating arbitrary commands", () => {
    expect(parseInlineMath("𝑥^{3}_{2}")).toEqual([{
      kind: "script",
      base: { kind: "literal", value: "𝑥" },
      sub: [{ kind: "literal", value: "2" }],
      sup: [{ kind: "literal", value: "3" }],
    }]);
    expect(parseInlineMath("\\{\\^\\_\\\\\\}")).toEqual(
      Array.from("{^_\\}", (value) => ({ kind: "literal", value }))
    );
    expect(() => parseInlineMath("\ud800")).toThrow(InlineMathError);
  });
});

describe("formula-safe find and replace", () => {
  const runs = [{ text: "A" }, equation("x^{2}"), { text: "x" }, { text: "y", bold: true }];
  const doc: DocDocument = {
    id: "d", title: "d", updatedAt: "2026-01-01", styleProfileId: profile.id,
    blocks: [
      { id: "p", type: "paragraph", runs },
      { id: "l", type: "list", ordered: true, items: [runs] },
    ],
  };

  it("respects equation boundaries without shifting matches or splitting adjacent text formatting", () => {
    for (const query of ["Ax", "Axy", "}x", "x^{2}"]) {
      expect(collectDocumentMatches(doc, query, true)).toEqual([]);
    }
    const matches = collectDocumentMatches(doc, "xy", true);
    expect(matches.map(({ start, end }) => [start, end])).toEqual([[6, 8], [6, 8]]);
    const result = applySingleMatchReplace(doc, matches[0], "z");
    expect(result.blocks[0]).toMatchObject({ runs: [{ text: "A" }, runs[1], { text: "z" }] });
    const all = replaceAllInDocumentBlocks(doc, "x", "z", true);
    expect(all.totalCount).toBe(2);
    const expected = [{ text: "A" }, runs[1], { text: "z" }, runs[3]];
    expect(all.doc.blocks[0]).toMatchObject({ runs: expected });
    expect(all.doc.blocks[1]).toMatchObject({ items: [expected] });
    expect(() => replaceInRuns(runs, 0, 3, "z")).toThrow(/公式/);
  });
});
