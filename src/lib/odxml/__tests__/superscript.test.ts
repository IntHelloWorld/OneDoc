import { describe, expect, it } from "vitest";
import { BUILTIN_STYLE_PRESETS } from "../../../presets/stylePresets";
import type { DocBlock, TextRun } from "../../../types/document";
import { acceptAllDiffs, createPendingDiff, rejectAllDiffs } from "../../docDiff";
import { InlineMathError } from "../../inlineMath";
import { astToMarkdown, markdownToAst, parseInlineRuns, runsToMarkdown } from "../../markdown";
import {
  applyAtomicBatchXmlEdits,
  blocksToOdXml,
  computeOdXmlRevision,
  mergeRuns,
  normalizeBlocksAgainstProfile,
  odXmlToBlocks,
  serializeBlocksWithLineMap,
} from "../index";
import { runsListEqual } from "../inlineRuns";

const profile = BUILTIN_STYLE_PRESETS[0];
const sup = (text: string): TextRun => ({ text, superscript: true });
const paragraph = (runs: TextRun[]): DocBlock => ({ type: "paragraph", id: "p1", runs });
const parse = (body: string) => odXmlToBlocks(`<od-doc version="1">\n${body}\n</od-doc>`);

describe("superscript in ordinary text", () => {
  it("matches the native Word round trip in src-tauri/tests/superscript.rs", () => {
    const parsed = parse('<p id="p1">Volume m<sup>1</sup><sup>2</sup> - cm<sup>3</sup> and x<u><sup>4</sup></u> end</p>');
    expect(parsed.warnings).toEqual([]);
    expect(parsed.blocks).toStrictEqual([paragraph([
      { text: "Volume m" }, sup("12"), { text: " - cm" }, sup("3"),
      { text: " and x" }, { ...sup("4"), underline: true }, { text: " end" },
    ])]);
    expect(parsed.normalizedXml).toContain("m<sup>12</sup> - cm<sup>3</sup> and x<u><sup>4</sup></u> end");
  });

  it("merges only equal adjacent fragments and leaves three raised groups on a plain baseline", () => {
    const input = "<p>面积 m<sup>2</sup><sup>3</sup>，体积 cm<sup>3</sup>，引用<sup>[1]</sup>。</p>";
    const parsed = parse(input);
    const blocks = [paragraph([
      { text: "面积 m" }, sup("23"), { text: "，体积 cm" }, sup("3"),
      { text: "，引用" }, sup("[1]"), { text: "。" },
    ])];
    expect(parsed.warnings).toEqual([]);
    expect(parsed.blocks).toStrictEqual(blocks);
    expect(parsed.normalizedXml).toContain(input.replace("</sup><sup>", ""));
    expect(parsed.normalizedXml).toEqual(blocksToOdXml(blocks, { profile }));
    expect(odXmlToBlocks(parsed.normalizedXml).blocks).toStrictEqual(blocks);
    expect(runsListEqual([sup("2")], [{ text: "2" }])).toBe(false);
    expect(parse("<p>m² ^2 &lt;sup&gt;2&lt;/sup&gt;</p>").blocks).toStrictEqual([
      paragraph([{ text: "m² ^2 <sup>2</sup>" }]),
    ]);
  });

  it("normalizes nested marks, breaks and color without leaking styles into adjacent text or equations", () => {
    const parsed = parse('<p>1<sup class="x"><span color="#CC0033"><code><u><i><b>2&amp;<br/>3</b></i></u></code></span></sup>4<math>x^{2}</math><sup>5</sup>6</p>');
    expect(parsed.warnings.map(w => w.kind)).toEqual(["stripped-attribute"]);
    expect(parsed.normalizedXml).toContain(
      '<p>1<b><i><u><sup><code><span color="#CC0033">2&amp;<br/>3</span></code></sup></u></i></b>4<math>x^{2}</math><sup>5</sup>6</p>'
    );
    expect(parsed.blocks).toEqual([paragraph([
      { text: "1" }, { ...sup("2&\n3"), bold: true, italic: true, underline: true, code: true, color: "#CC0033" },
      { text: "4" }, { math: "omml", text: "x^{2}" }, sup("5"), { text: "6" },
    ])]);
    expect(odXmlToBlocks(parsed.normalizedXml).blocks).toEqual(parsed.blocks);
  });

  it("retains superscript as the sole rich style on headings, list items and table cells", () => {
    const parsed = parse(
      "<h1>A<sup>2</sup></h1><ul><li><sup>3</sup></li></ul>" +
      "<table><thead><tr><th><sup>4</sup></th></tr></thead><tbody><tr><td><sup>5</sup></td></tr></tbody></table>"
    );
    expect(parsed.blocks).toMatchObject([
      { type: "heading", text: "A2", runs: [{ text: "A" }, sup("2")] },
      { type: "list", items: [[sup("3")]] },
      { type: "table", headers: ["4"], rows: [["5"]], headerRuns: [[sup("4")]], rowRuns: [[[sup("5")]]] },
    ]);
    const normalized = normalizeBlocksAgainstProfile(parsed.blocks, profile);
    expect(normalized.blocks).toBe(parsed.blocks);
    expect(odXmlToBlocks(blocksToOdXml(normalized.blocks, { profile })).blocks).toEqual(parsed.blocks);
  });

  it.each(["<sup><math>x</math></sup>", "<math><sup>x</sup></math>"])(
    "rejects nested equation markup before recovery for %s", input => {
      expect(parse(`<p>${input}</p>`)).toMatchObject({ errorLine: 2, blocks: [] });
    }
  );

  it("rejects mixed or malformed marks even before merging or stripping profile defaults", () => {
    const formula: TextRun = { ...sup("x"), math: "omml" };
    expect(() => runsToMarkdown([formula])).toThrow(InlineMathError);
    expect(() => blocksToOdXml([paragraph([formula])])).toThrow(InlineMathError);
    for (const superscript of [false, "true", 1, null]) {
      const run = { text: "2", superscript } as unknown as TextRun;
      expect(() => mergeRuns([run])).toThrow(/上标/);
      expect(() => blocksToOdXml([paragraph([run])])).toThrow(/上标/);
      expect(() => blocksToOdXml([paragraph([run])], { profile })).toThrow(/上标/);
    }
  });

  it("keeps ordinary code spans literal and retains superscript in Markdown paragraphs and rich cells", () => {
    const inline = 'm<sup>2</sup> <u><sup>***`x`***</sup></u> `<sup>3</sup>`';
    const runs = parseInlineRuns(inline);
    expect(runs).toEqual([
      { text: "m" }, sup("2"), { text: " " },
      { ...sup("x"), code: true, bold: true, italic: true, underline: true },
      { text: " " }, { code: true, text: "<sup>3</sup>" },
    ]);
    expect(runsToMarkdown(runs)).toBe(inline);
    const doc = markdownToAst("<sup>**2**</sup>\n\n| <sup>3</sup> | B |\n| --- | --- |\n| <sup>4</sup> | C |");
    const expected = [
      { type: "paragraph", runs: [{ ...sup("2"), bold: true }] },
      { type: "table", headerRuns: [[sup("3")], [{ text: "B" }]], rowRuns: [[[sup("4")], [{ text: "C" }]]] },
    ];
    expect(doc.blocks).toMatchObject(expected);
    expect(markdownToAst(astToMarkdown(doc)).blocks).toMatchObject(expected);
  });

  it.each([
    "*a <sup>2</sup> b*",
    "**a <sup>2</sup> b <sup>3</sup> c**",
    "***a <sup>2</sup> b***",
    "<sup>`</sup>`</sup>",
  ])("reopens shared emphasis and literal code in %s", source => {
    const runs = parseInlineRuns(source);
    expect(runs.some(r => r.superscript)).toBe(true);
    if (source.includes("`")) expect(runs).toEqual([{ ...sup("</sup>"), code: true }]);
    expect(parseInlineRuns(runsToMarkdown(runs))).toEqual(runs);
  });

  it("reviews format-only MultiEdit as two rendered blocks, preserves identity and can reject or accept", () => {
    const blocks = [paragraph([{ text: "m2" }])];
    const snapshot = { ...serializeBlocksWithLineMap(blocks), blocks, corruptError: null };
    const result = applyAtomicBatchXmlEdits({
      snapshot,
      rawEdits: [{ oldText: "m2", newText: "m<sup>2</sup>" }],
      expectedRevision: computeOdXmlRevision(snapshot.xml),
      activeStyle: profile,
      existingIds: new Set(["p1"]),
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.docRevision).not.toBe(computeOdXmlRevision(snapshot.xml));
    const diff = createPendingDiff("Raise exponent", blocks, result.proposedBlocks);
    expect(diff.entries.map(e => e.kind)).toEqual(["modified"]);
    expect(diff.entries[0].inlineDiff).toBeUndefined();
    expect(rejectAllDiffs(diff)).toStrictEqual(blocks);
    expect(acceptAllDiffs(diff)).toStrictEqual([paragraph([{ text: "m" }, sup("2")])]);
  });
});
