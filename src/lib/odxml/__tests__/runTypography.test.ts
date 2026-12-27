import { describe, expect, it } from "vitest";
import type { DocBlock, DocDocument, RunTypography, TextRun } from "../../../types/document";
import { BUILTIN_STYLE_PRESETS } from "../../../presets/stylePresets";
import { computeBlockDiff } from "../../docDiff";
import { applySingleMatchReplace, collectDocumentMatches, replaceAllInDocumentBlocks } from "../../docSearch";
import { headingRunsForDisplay, withHeadingPrefix } from "../../headingRuns";
import { InlineMathError } from "../../inlineMath";
import { astToMarkdown, runsToMarkdown } from "../../markdown";
import { extractHeadingOnlySkeleton } from "../../templatePayload";
import { blocksToOdXml, normalizeBlocksAgainstProfile, odXmlToBlocks } from "../index";
import { editTextRuns, mergeRuns, runsListEqual } from "../inlineRuns";

const profile = BUILTIN_STYLE_PRESETS[0];
const typography: RunTypography = {
  ascii: "A & B", hAnsi: "Times New Roman", eastAsia: "仿宋", hint: "eastAsia",
  sizeHalfPt: 25, spacingTwips: -3, snapToGrid: false,
};
const attrs = 'font-ascii="A &amp; B" font-h-ansi="Times New Roman" font-east-asia="仿宋" ' +
  'hint="eastAsia" size-half-pt="25" spacing-twips="-3" snap-to-grid="false"';
const parse = (body: string) => odXmlToBlocks(`<od-doc version="1">\n${body}\n</od-doc>`);
const paragraph = (runs: TextRun[]): DocBlock => ({ type: "paragraph", id: "p1", runs });
const documentOf = (blocks: DocBlock[]): DocDocument => ({
  id: "doc", title: "", updatedAt: "", styleProfileId: profile.id, blocks,
});

describe("explicit run typography in ODXML", () => {
  it("separates complex-script emphasis from ordinary formatting, including nested inheritance", () => {
    const parsed = parse('<p><span bold-cs="on">A<span bold="false" bold-cs="inherit" italic-cs="off">B</span>C</span>D</p>');
    const p = parsed.blocks[0];
    if (p.type !== "paragraph") throw Error("Expected a paragraph");
    expect(p.runs).toStrictEqual([
      {text:"A",typography:{boldCs:"on"}},
      {text:"B",bold:false,typography:{boldCs:"inherit",italicCs:"off"}},
      {text:"C",typography:{boldCs:"on"}},{text:"D"},
    ]);
    expect(parsed.normalizedXml).toContain('<span bold="false" bold-cs="inherit" italic-cs="off">B</span>');
    expect(odXmlToBlocks(blocksToOdXml(parsed.blocks,{profile})).blocks).toStrictEqual(parsed.blocks);
    expect(mergeRuns(p.runs)).toStrictEqual(p.runs);
    expect(editTextRuns(p.runs, "AXCD")[1]).toStrictEqual({...p.runs[1],text:"X"});
    for (const invalid of ['<p bold-cs="on"/>', '<p><span italic-cs="1">x</span></p>',
      '<p><span bold-cs="off" BOLD-CS="on"/></p>']) expect(parse(invalid).error).toBeTruthy();
    for (const bad of [null,true,"Off","", {on:null}]) {
      const run = {text:"x",typography:{italicCs:bad}} as unknown as TextRun;
      expect(() => blocksToOdXml([paragraph([run])])).toThrow();
    }
  });

  it("keeps explicit highlight resets on their own spans through edits and normalization", () => {
    const parsed = parse('<p>A<span highlight="none">B<span spacing-twips="0">C</span></span>D</p>' +
      '<h1><span highlight="none">H</span></h1><table><tr><td><span highlight="none">T</span></td></tr></table>');
    expect(parsed.warnings).toEqual([]);
    const [p, h, t] = parsed.blocks;
    if (p.type !== "paragraph") throw Error("Expected a paragraph");
    expect(p.runs).toStrictEqual([
      {text:"A"}, {text:"B", typography:{highlight:"none"}},
      {text:"C", typography:{spacingTwips:0,highlight:"none"}}, {text:"D"},
    ]);
    expect(h).toMatchObject({runs:[{text:"H", typography:{highlight:"none"}}]});
    expect(t).toMatchObject({rowRuns:[[[{text:"T", typography:{highlight:"none"}}]]]});
    expect(parsed.normalizedXml).toContain('<span spacing-twips="0" highlight="none">C</span>');
    expect(odXmlToBlocks(blocksToOdXml(parsed.blocks, {profile})).blocks).toEqual(parsed.blocks);
    expect(mergeRuns(p.runs)).toEqual(p.runs);
    expect(editTextRuns(p.runs, "AXCD")[1]).toEqual({text:"X", typography:{highlight:"none"}});
    expect(() => runsToMarkdown(p.runs)).toThrow(/Markdown/);
    for (const bad of ['<p highlight="none"/>','<p><span highlight="red">x</span></p>',
      '<p><span highlight="none" HIGHLIGHT="none"/></p>']) expect(parse(bad).error).toBeTruthy();
    for (const highlight of [null, false, "yellow", {none:null}]) {
      const run = {text:"x", typography:{highlight}} as unknown as TextRun;
      expect(() => blocksToOdXml([paragraph([run])])).toThrow(/高亮/);
    }
  });

  it("preserves negative emphasis across nested marks, edits and single-run hosts", () => {
    const parsed = parse('<p>a<b><i>b<span bold="false" italic="false">c<b>d</b>e</span>f</i></b>g</p>' +
      '<h2><span bold="false">h</span></h2><table><tr><td><span italic="false">i</span></td></tr></table>');
    expect(parsed.warnings).toEqual([]);
    const [p,h,t] = parsed.blocks;
    expect(p).toMatchObject({runs:[
      {text:"a"}, {text:"b",bold:true,italic:true}, {text:"c",bold:false,italic:false},
      {text:"d",bold:true,italic:false}, {text:"e",bold:false,italic:false},
      {text:"f",bold:true,italic:true}, {text:"g"}
    ]});
    expect(h).toMatchObject({runs:[{text:"h", bold:false}]});
    expect(t).toMatchObject({rowRuns:[[[{text:"i",italic:false}]]]});
    const normalized = blocksToOdXml(parsed.blocks, {profile});
    expect(normalized).toContain('<span bold="false" italic="false">c</span><b><span italic="false">d</span></b>');
    expect(odXmlToBlocks(normalized).blocks).toEqual(parsed.blocks);
    const marks = [{text:"A"}, {text:"B",bold:false}, {text:"C",italic:false}];
    expect(mergeRuns(marks)).toStrictEqual(marks);
    expect(runsListEqual([marks[0]], [{text:"A",bold:false}])).toBe(false);
    expect(() => runsToMarkdown(marks)).toThrow(/Markdown/);
    for (const value of [null, "false", 0]) {
      const run = {text: "A", bold: value} as unknown as TextRun;
      expect(() => blocksToOdXml([paragraph([run])])).toThrow(/布尔值/);
    }
    for (const body of ['<p bold="false"/>','<span italic="false"/>','<p><span bold="0"/></p>',
      '<p><span bold="&#000000000102;alse">x</span></p>',
      '<p><span italic="true"/></p>', '<p><span bold="false" BOLD="false"/></p>']) {
      expect(parse(body).error).toBeTruthy();
    }
  });

  it("matches the native span and wire contract in od_format/tests/run_typography_tests.rs", () => {
    const parsed = parse('<p><b><sup><span color="#123" font-ascii="A &amp; B" snap-to-grid="true">a' +
      '<span snap-to-grid="false" spacing-twips="-7" size-half-pt="21" hint="eastAsia" font-east-asia="宋体" font-h-ansi="West">' +
      '  </span>b</span></sup></b>c</p>');
    expect(parsed.warnings).toEqual([]);
    expect(parsed.normalizedXml).toContain('<b><sup><span color="#123" font-ascii="A &amp; B" font-h-ansi="West" ' +
      'font-east-asia="宋体" hint="eastAsia" size-half-pt="21" spacing-twips="-7" snap-to-grid="false">  </span></sup></b>');
    const block = parsed.blocks[0];
    expect(block.type === "paragraph" && block.runs[1]).toStrictEqual({
      text: "  ", bold: true, superscript: true, color: "#123",
      typography: { ascii: "A & B", hAnsi: "West", eastAsia: "宋体", hint: "eastAsia",
        sizeHalfPt: 21, spacingTwips: -7, snapToGrid: false },
    });
  });

  it("canonicalizes nested overrides per field, retaining spaces and restoring both outer styles", () => {
    const parsed = parse('<p>A<span color="#CC0033" font-ascii="A &amp; B" hint="default" snap-to-grid="true">' +
      ' <b><i><u><sup><code><span snap-to-grid="false" font-east-asia="仿宋" hint="eastAsia" ' +
      'spacing-twips="-3" size-half-pt="25" font-h-ansi="Times New Roman">中 é<br/>  </span></code>' +
      '</sup></u></i></b>  </span>B</p>');
    const outer = { color: "#CC0033", typography: { ascii: "A & B", hint: "default" as const, snapToGrid: true } };
    const expected = [paragraph([
      { text: "A" }, { text: " ", ...outer },
      { text: "中 é\n  ", color: "#CC0033", bold: true, italic: true, underline: true, superscript: true, code: true, typography },
      { text: "  ", ...outer }, { text: "B" },
    ])];
    expect(parsed.warnings).toEqual([]);
    expect(parsed.blocks).toStrictEqual(expected);
    expect(parsed.normalizedXml).toContain(
      `<b><i><u><sup><code><span color="#CC0033" ${attrs}>中 é<br/>  </span></code></sup></u></i></b>`
    );
    expect(odXmlToBlocks(parsed.normalizedXml).blocks).toStrictEqual(expected);
    expect(blocksToOdXml(expected, { profile })).toBe(parsed.normalizedXml);
  });

  it("keeps explicit zeros, false, defaults and font-only rich cells when stripping redundant color", () => {
    const parsed = parse('<h2><span font-east-asia="宋体">标题</span></h2>' +
      '<ul><li><span spacing-twips="0"> </span>X<span snap-to-grid="false">Y</span></li></ul>' +
      '<table><thead><tr><th><span hint="default">Z</span></th></tr></thead>' +
      '<tbody><tr><td><span color="#1E293B" font-ascii="Arial">  </span></td></tr></tbody></table>');
    const { blocks } = normalizeBlocksAgainstProfile(parsed.blocks, profile);
    expect(blocks).toMatchObject([
      { type: "heading", text: "标题", runs: [{ text: "标题", typography: { eastAsia: "宋体" } }] },
      { type: "list", items: [[{ text: " ", typography: { spacingTwips: 0 } }, { text: "X" }, { text: "Y", typography: { snapToGrid: false } }]] },
      { type: "table", headerRuns: [[{ text: "Z", typography: { hint: "default" } }]],
        rowRuns: [[[{ text: "  ", typography: { ascii: "Arial" } }]]] },
    ]);
    const xml = blocksToOdXml(blocks, { profile });
    expect(xml).not.toContain("color=");
    expect(odXmlToBlocks(xml).blocks).toStrictEqual(blocks);
    for (const block of blocks) expect(() => astToMarkdown(documentOf([block]))).toThrow(/Markdown/);
  });

  it("retains black and near-black exceptions when a detached document uses a captured color", () => {
    const body = { ...profile.typography.body, color: "#14666D" };
    const template = { ...profile, typography: { ...profile.typography, body } };
    const parsed = parse('<p>First<span color="#000000">X</span><span color="#222222">Y</span></p>');
    const { blocks } = normalizeBlocksAgainstProfile(parsed.blocks, template);
    expect(blocks).toStrictEqual(parsed.blocks);
    const xml = blocksToOdXml(blocks, { profile: template });
    expect(xml).toContain('color="#000000"');
    expect(xml).toContain('color="#222222"');
    expect(odXmlToBlocks(xml).blocks).toStrictEqual(blocks);
  });

  it("compares by field regardless of insertion order and never merges across differing overrides", () => {
    const reversed = Object.fromEntries(Object.entries(typography).reverse());
    expect(mergeRuns([{ text: "A", typography }, { text: " ", typography: reversed }]))
      .toStrictEqual([{ text: "A ", typography }]);
    for (const key of Object.keys(typography) as (keyof RunTypography)[]) {
      const other = { ...typography };
      delete other[key];
      const pair = [{ text: " ", typography }, { text: " ", typography: other }];
      expect(runsListEqual([pair[0]], [pair[1]])).toBe(false);
      expect(mergeRuns(pair)).toStrictEqual(pair);
      expect(computeBlockDiff([paragraph([pair[0]])], [paragraph([pair[1]])])[0])
        .toMatchObject({ kind: "modified" });
    }
    expect(computeBlockDiff([paragraph([{ text: " " }])], [paragraph([{ text: " ", typography }])])[0].inlineDiff)
      .toBeUndefined();
  });

  it("round-trips boundary values and counts Unicode scalars rather than UTF-16 units", () => {
    const name = "𠮷".repeat(63);
    const payload = `<p><span font-ascii="${name}" size-half-pt="2" spacing-twips="-31680">a</span>` +
      '<span size-half-pt="400" spacing-twips="31680">b</span></p>';
    expect(parse(payload).normalizedXml).toContain(payload);
    expect(parse(`<p><span font-ascii="${name}a">a</span></p>`).errorLine).toBe(2);
  });

  it.each([
    'size-half-pt="1"', 'size-half-pt="401"', 'size-half-pt="2.0"', 'size-half-pt="+2"',
    'spacing-twips="31681"', 'spacing-twips="-31681"', 'spacing-twips="1e2"', 'spacing-twips=" 2"',
    'hint="eastasia"', 'snap-to-grid="1"', 'snap-to-grid', 'hint="default" hint="eastAsia"',
    'font-ascii=""', 'font-east-asia=" 宋体"', 'font-h-ansi="a&#10;b"', 'font-ascii="&#xD800;&#xDC00;"',
    'font-ascii="a,b"', 'font-ascii="a;b"', 'font-ascii="a{b}"', 'font-ascii="a\\b"',
    'font-ascii="&lt;a&gt;"', 'font-ascii="a&quot;b"', 'font-ascii="a&apos;b"', 'font-ascii="a&#x3000;"',
  ])("rejects invalid span values at the source line for %s", attributes => {
    expect(parse(`<p><span ${attributes}>x</span></p>`)).toMatchObject({ errorLine: 2, blocks: [] });
  });

  it.each([
    '<p font-ascii="A">x</p>', '<p><b hint="default">x</b></p>',
    '<od-title><span hint="default">a</span></od-title>',
    '<p><span hint="default"><math>x</math></span></p>',
    '<p><math><span hint="default">x</span></math></p>',
  ])("rejects misplaced overrides or nested math for %s", source => {
    expect(parse(source)).toMatchObject({ errorLine: 2, blocks: [] });
  });

  it("never normalizes malformed DTO overrides away", () => {
    for (const invalid of [
      null, {}, "Arial", [], { font: "Arial" }, { ascii: undefined }, { hAnsi: null }, { ascii: "a\uD800" },
      { eastAsia: "a\u0085b" }, { snapToGrid: 1 }, { hint: "other" }, { sizeHalfPt: 2.5 },
      { spacingTwips: NaN }, { spacingTwips: "20" }, { ...typography, extra: true },
    ]) {
      const run = { text: "abc", typography: invalid } as unknown as TextRun;
      expect(() => mergeRuns([run])).toThrow();
      expect(() => blocksToOdXml([paragraph([run])])).toThrow();
      expect(() => blocksToOdXml([paragraph([run])], { profile })).toThrow();
    }
    const formula: TextRun = { text: "x", math: "omml", typography };
    expect(() => mergeRuns([formula])).toThrow(InlineMathError);
    expect(() => blocksToOdXml([paragraph([formula])])).toThrow(InlineMathError);
    expect(() => runsToMarkdown([{ text: "x", typography }])).toThrow(/Markdown/);
  });
});

describe("typography through editing and search", () => {
  it("retains a whitespace-only override through caret input and heading prefix changes", () => {
    const runs = [{ text: "9 " }, { text: " ", typography }, { text: "A" }];
    expect(editTextRuns(runs, "9  xA", { caret: 4 })).toStrictEqual([
      runs[0], { text: " x", typography }, runs[2],
    ]);
    const heading = { type: "heading" as const, level: 1 as const, id: "h", text: "9  A", runs };
    const expected = [{ text: "1 " }, runs[1], runs[2]];
    expect(headingRunsForDisplay(heading, " A", "1 ")).toStrictEqual(expected);
    expect(withHeadingPrefix(heading, " A", "1 ")).toEqual({ ...heading, runs: expected, text: "1  A" });
    const [copy] = extractHeadingOnlySkeleton([heading]);
    expect(copy.type === "heading" && copy.runs?.[1].typography).toEqual(typography);
    expect(copy.type === "heading" && copy.runs?.[1].typography).not.toBe(typography);
  });

  it("matches across boundaries once in every run container without changing neighboring math or text", () => {
    const runs = [{ text: "xA", typography }, { text: "BA", italic: true }, { text: "B." }];
    const equation: TextRun = { text: "AB", math: "omml" };
    const doc = documentOf([
      { type: "heading", id: "h", level: 1, text: "xABAB.", runs },
      paragraph([equation, ...runs]),
      { type: "list", id: "l", ordered: false, items: [runs] },
      { type: "table", id: "t", headers: ["xABAB."], rows: [["xABAB."]], headerRuns: [runs], rowRuns: [[runs]] },
    ]);
    const matches = collectDocumentMatches(doc, "AB", true);
    expect(matches).toHaveLength(10);
    expect(applySingleMatchReplace(doc, matches[0], "X").blocks[0]).toMatchObject({
      text: "xXAB.", runs: [{ text: "xX", typography }, { text: "A", italic: true }, runs[2]],
    });
    const result = replaceAllInDocumentBlocks(doc, "AB", "X", true);
    const expected = [{ text: "xX", typography }, { text: "X", italic: true }, { text: "." }];
    expect(result.totalCount).toBe(10);
    expect(result.doc.blocks).toMatchObject([
      { text: "xXX.", runs: expected }, { runs: [equation, ...expected] }, { items: [expected] },
      { headers: ["xXX."], rows: [["xXX."]], headerRuns: [expected], rowRuns: [[expected]] },
    ]);
    expect(collectDocumentMatches(doc, "AB", true)).toHaveLength(10);
  });
});

it("keeps direct typography in paragraphs of a merged grid cell", () => {
  const parsed = parse('<table><tbody><tr><td colspan="2"><p><span font-ascii="Arial">  </span></p><p><sup><span spacing-twips="-3">2</span></sup></p></td></tr></tbody></table>');
  expect(parsed.warnings).toEqual([]);
  expect(parsed.blocks[0]).toMatchObject({ rowRuns: [[[
    { text: "  ", typography: { ascii: "Arial" } },
    { text: "\n" },
    { text: "2", superscript: true, typography: { spacingTwips: -3 } },
  ], []]] });
  expect(odXmlToBlocks(parsed.normalizedXml).blocks).toStrictEqual(parsed.blocks);
});
