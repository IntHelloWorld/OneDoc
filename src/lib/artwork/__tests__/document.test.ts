import { describe, expect, it } from "vitest";
import { BUILTIN_STYLE_PRESETS } from "../../../presets/stylePresets";
import type { DocBlock, DocDocument } from "../../../types/document";
import type { ParagraphArtwork } from "../../../types/artwork";
import { computeBlockDiff } from "../../docDiff";
import { lintDocument } from "../../docLinter";
import { applySingleMatchReplace, collectDocumentMatches, replaceAllInDocumentBlocks } from "../../docSearch";
import { astToMarkdown } from "../../markdown";
import {
  applyAtomicBatchXmlEdits, blocksToOdXml, escapeXmlAttr, normalizeBlocksAgainstProfile,
  odXmlToBlocks, pairSimilarityScore, parseOdXmlInternal, searchCurrentDocument, serializeBlocksWithLineMap,
} from "../../odxml";
import {
  cloneBlocksWithFreshIds, extractStructureOnlySkeleton, validateBlocksForTemplatePayload,
} from "../../templatePayload";
import { artworkIssue, assertParagraphArtwork } from "../document";

type Paragraph = Extract<DocBlock, { type: "paragraph" }>;
const profile = BUILTIN_STYLE_PRESETS[0];
const drawing: ParagraphArtwork = {
  kind: "inline", widthEmu: 1000, heightEmu: 500,
  display: {
    width: 160, height: 80, unitsPerInch: 144,
    commands: [
      { op: "font", face: "simsun", height: -15, width: 0, weight: 400,
        charset: 134, outPrecision: 4, clipPrecision: 0, quality: 0, pitch: 2 },
      { op: "select", slot: 0 },
      { op: "label", x: 3, y: 10, rect: [1, 2, 46, 35], text: "图", advances: [15] },
    ],
  },
};
const wrap: ParagraphArtwork = {
  kind: "wrap", shapes: [
    { xEmu: 200, yEmu: 300, widthEmu: 400, heightEmu: 500, zIndex: 111 },
    { xEmu: -30, yEmu: 150, widthEmu: 720, heightEmu: 100, zIndex: 99 },
  ],
};
const inline: Paragraph = { type: "paragraph", id: "p1", runs: [{ text: "" }], artwork: drawing };
const paragraph: Paragraph = {
  type: "paragraph", id: "p2", artwork: wrap, runs: [{ text: "keep " }, { text: "text", bold: true }],
};
const doc: DocDocument = {
  id: "doc", title: "doc", styleProfileId: profile.id,
  updatedAt: "2026-01-01", blocks: [inline, paragraph],
};

function attr(item: unknown) {
  return 'artwork="' + escapeXmlAttr(JSON.stringify(item)) + '"';
}

function source(body: string) {
  return '<od-doc version="1">\n' + body + "\n</od-doc>";
}

describe("artwork in editable document paragraphs", () => {
  it("round-trips both kinds with run order, paragraph layout, canonical keys and one line per host", () => {
    const blocks = [{ ...inline, align: "center", indent: false, layoutRef: "wide" } as Paragraph, paragraph];
    const { xml, lineMap } = serializeBlocksWithLineMap(blocks, { includeIds: true });
    expect(xml).toContain('<p id="p1" align="center" indent="false" layoutRef="wide" ' + attr(drawing) + "></p>");
    expect(xml).toContain('<p id="p2" ' + attr(wrap) + ">keep <b>text</b></p>");
    expect([...lineMap.values()]).toEqual([[3, 3], [4, 4]]);
    const parsed = odXmlToBlocks(xml);
    expect(parsed.error).toBeUndefined();
    expect(parsed.warnings).toEqual([]);
    expect(parsed.blocks).toEqual(blocks);
    expect(parsed.normalizedXml).toBe(blocksToOdXml(blocks));
    const reversed = JSON.stringify(drawing, (_, value) =>
      value && typeof value === "object" && !Array.isArray(value)
        ? Object.fromEntries(Object.entries(value).reverse()) : value);
    const edited = odXmlToBlocks(source("<p artwork='" + reversed + "'/>"));
    expect(edited.normalizedXml).toBe(blocksToOdXml([inline]));
    expect(normalizeBlocksAgainstProfile(doc.blocks, profile).blocks).toEqual(doc.blocks);
  });

  it("returns parse errors without partially accepting bad placement, malformed artwork or inline prose", () => {
    const code = attr(drawing);
    for (const body of [
      "<h1 " + code + "/>", "<p><span " + code + "/></p>",
      "<div><p " + code + "/></div>", "<table><tr><td><p " + code + "/></td></tr></table>",
      "<p " + code + " " + code.replace("artwork", "ArtWork") + "/>",
      "<p artwork/>", "<p artwork='null'/>", "<p artwork='{}'/>",
      "<p " + code.replace("inline", "&#xD800;") + "/>",
      "<p " + code.replace("widthEmu", "unexpected") + "/>",
      "<p " + code.replace("1000", "1000,&quot;widthEmu&quot;:2000") + "/>",
      "<p " + code + "> </p>", "<p " + code + "><br/></p>", "<p " + code + "><math>x</math></p>",
    ]) {
      const parsed = odXmlToBlocks(source("<p>valid</p>\n" + body));
      expect(parsed.error, body).toBeTruthy();
      expect(parsed.blocks).toEqual([]);
      expect(parsed.normalizedXml).toBe("");
    }
  });

  it("rejects misplaced or excessive document artwork before normalization, parsing and serialization", () => {
    const tooMany = Array.from({ length: 9 }, (_, i) => ({ ...inline, id: "p" + i }));
    expect(artworkIssue("od", doc.blocks)).toBeUndefined();
    expect(artworkIssue("od", tooMany)).toMatch(/超限/);
    expect(() => assertParagraphArtwork([{ type: "title", text: "a", id: "t", artwork: drawing } as DocBlock])).toThrow();
    expect(() => normalizeBlocksAgainstProfile(tooMany, profile)).toThrow();
    expect(() => blocksToOdXml(tooMany)).toThrow();
    expect(() => blocksToOdXml([{ ...inline, runs: [{ text: "unexpected" }] }])).toThrow();
    const nine = source(("<p " + attr(drawing) + "/>").repeat(9));
    expect(parseOdXmlInternal(nine).error).toMatch(/超限/);
    expect(odXmlToBlocks(source(("<p " + attr(wrap) + "/>").repeat(65))).error).toMatch(/超限/);
  });

  it("forbids lossy text conversions and template snippets while keeping editable documents independent", () => {
    for (const block of doc.blocks) {
      expect(artworkIssue("txt", [block])).toMatch(/\.od/);
      expect(() => astToMarkdown({ ...doc, blocks: [block] })).toThrow(/\.od/);
      expect(validateBlocksForTemplatePayload([block])).toMatch(/静态绘图/);
    }
    expect(extractStructureOnlySkeleton(doc.blocks, { includeProseAndTables: true })).toEqual([]);
    const copies = cloneBlocksWithFreshIds(doc.blocks);
    expect(copies[0].id).not.toBe(inline.id);
    expect((copies[0] as Paragraph).artwork).toEqual(drawing);
    expect((copies[0] as Paragraph).artwork).not.toBe(drawing);
    expect(lintDocument(doc, profile).issues.some(issue => issue.rule === "empty-block")).toBe(false);
  });

  it("preserves wrapping during text search and never edits static labels as prose", () => {
    expect(collectDocumentMatches(doc, "图", true)).toEqual([]);
    const [match] = collectDocumentMatches(doc, "text", true);
    const changed = applySingleMatchReplace(doc, match, "prose");
    expect(changed.blocks[1]).toEqual({ ...paragraph, runs: [{ text: "keep " }, { text: "prose", bold: true }] });
    const all = replaceAllInDocumentBlocks(doc, "keep text", "edited", true);
    expect(all.totalCount).toBe(1);
    expect(all.doc.blocks[0]).toBe(inline);
    expect(all.doc.blocks[1]).toMatchObject({ artwork: wrap, runs: [{ text: "edited" }] });
    const options = {
      ...serializeBlocksWithLineMap(doc.blocks), blocks: doc.blocks, numbering: profile.numbering,
      corruptError: null, regex: false, caseSensitive: true, maxResults: 10,
    };
    expect(searchCurrentDocument({ ...options, query: "图" }).hits).toEqual([]);
    expect(searchCurrentDocument({ ...options, query: "keep" }).hits).toHaveLength(1);
  });

  it("keeps visible block diffs for placement changes and rejects invalid atomic source edits", () => {
    const moved = { ...paragraph, artwork: { ...wrap, shapes: wrap.shapes.slice().reverse() } };
    const [entry] = computeBlockDiff([paragraph], [moved]);
    expect(entry.kind).toBe("modified");
    expect(entry.inlineDiff).toBeUndefined();
    expect(pairSimilarityScore(inline, { type: "paragraph", id: "other", runs: [] })).toBeNull();
    const snapshot = { ...serializeBlocksWithLineMap(doc.blocks), blocks: doc.blocks, corruptError: null };
    const edit = (newText: string) => applyAtomicBatchXmlEdits({
      snapshot, rawEdits: [{ oldText: "&quot;xEmu&quot;:200", newText: "&quot;xEmu&quot;:" + newText }],
      activeStyle: profile, existingIds: new Set(["p1", "p2"]),
    });
    expect(edit("20116801").ok).toBe(false);
    const valid = edit("-2500");
    expect(valid.ok).toBe(true);
    if (valid.ok) {
      expect(valid.proposedBlocks[0]).toEqual(inline);
      expect(valid.proposedBlocks[1]).toMatchObject({
        artwork: { shapes: [{ xEmu: -2500 }, wrap.shapes[1]] },
      });
    }
  });
});
