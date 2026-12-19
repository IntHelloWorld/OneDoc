import { describe, expect, it } from "vitest";
import { BUILTIN_STYLE_PRESETS } from "../../../presets/stylePresets";
import type { DocBlock, DocDocument, PictureLayout } from "../../../types/document";
import { computeBlockDiff } from "../../docDiff";
import { applySingleMatchReplace, collectDocumentMatches, replaceAllInDocumentBlocks } from "../../docSearch";
import { astToMarkdown } from "../../markdown";
import { documentLayoutIssue } from "../../style/paragraphLayouts";
import {
  applyAtomicBatchXmlEdits, blocksToOdXml, normalizeBlocksAgainstProfile,
  odXmlToBlocks, searchCurrentDocument, serializeBlocksWithLineMap,
} from "../index";
import { PictureLayoutError } from "../pictureLayout";

const profile = BUILTIN_STYLE_PRESETS[0];
const extent = 'data-width-emu="900000" data-height-emu="1200000"';
const position = 'data-x-emu="-20" data-y-emu="0" data-relative-x="column" ' +
  'data-relative-y="paragraph" data-wrap="topAndBottom" data-z-index="7"';
const img = '<img src="assets/sample.png" />';
const figure = (attrs: string, content = img) => `<figure ${attrs}>${content}</figure>`;
const parse = (body: string) => odXmlToBlocks(`<od-doc version="1">\n${body}\n</od-doc>`);
const canonical = figure(`${extent} data-crop-top="310" data-grayscale="true" ${position} ` +
  'data-allow-overlap="false" data-picture-snap="false" data-anchor-text=" A &amp; B "');
const layout: PictureLayout = {
  widthEmu: 900000, heightEmu: 1200000, crop: { top: 310 }, grayscale: true,
  anchor: {
    xEmu: -20, yEmu: 0, horizontal: "column", vertical: "paragraph", wrap: "topAndBottom",
    zIndex: 7, allowOverlap: false,
  },
  snapToGrid: false, text: " A & B ",
};
const image: Extract<DocBlock, { type: "image" }> = {
  type: "image", id: "img1", src: "assets/sample.png", layout,
};
const doc: DocDocument = {
  id: "d", title: "Pictures", styleProfileId: profile.id, blocks: [image], updatedAt: "",
};

describe("precise picture ODXML", () => {
  it("matches the canonical Rust figure and preserves zero, false and literal anchor text", () => {
    const result = parse(canonical);
    expect(result.warnings).toEqual([]);
    expect(result.blocks).toStrictEqual([image]);
    expect(result.normalizedXml).toContain(canonical);
    expect(blocksToOdXml([image], { profile })).toBe(result.normalizedXml);
    expect(parse(canonical.replace("data-width-emu", "DATA-WIDTH-EMU")).blocks).toStrictEqual([image]);
    expect(normalizeBlocksAgainstProfile([image], profile).blocks).toStrictEqual([image]);
    expect(parse(figure(extent)).blocks[0]).toStrictEqual({
      ...image, layout: { widthEmu: 900000, heightEmu: 1200000 },
    });
  });

  it("preserves centered body alignment, every edge, explicit controls and independent caption text", () => {
    const full = figure('id="img1" data-align="center" data-width-emu="1" data-height-emu="20116800" ' +
      'data-crop-left="0" data-crop-top="1" data-crop-right="65535" data-crop-bottom="65534" ' +
      'data-grayscale="false" data-bilevel="true" data-picture-fill="#abcDEF" ' +
      'data-x-emu="-20116800" data-y-emu="20116800" data-relative-x="page" data-relative-y="margin" ' +
      'data-wrap="none" data-z-index="2147483647" data-allow-overlap="true" data-behind-text="true" ' +
      'data-picture-snap="true" data-paragraph-layout-ref="base-1" ' +
      'data-anchor-text=" &lt;tag&gt; &quot; &apos; &amp; 𠮷 "',
      '<img src="assets/sample.png" alt="Image" /><figcaption> Caption </figcaption>');
    const result = parse(full);
    expect(result.error).toBeUndefined();
    expect(result.warnings).toEqual([]);
    const normalized = normalizeBlocksAgainstProfile(result.blocks, profile);
    expect(blocksToOdXml(normalized.blocks, { profile, includeIds: true })).toContain(full);
    expect(odXmlToBlocks(result.normalizedXml).blocks).toStrictEqual(result.blocks);
  });

  it("keeps an unresolved host for repair and requires a matching paragraph layout before delivery", () => {
    const id = "figure-host";
    const available = { ...profile, paragraphLayouts: [{ id, name: "Host", beforeTwips: 80 }] };
    const wrong = { ...profile, tableLayouts: [{ id, name: "Other", widthTwips: 900 }] };
    for (const picture of [layout, { widthEmu: 1, heightEmu: 2 }]) {
      const blocks = [{ ...image, align: "center" as const, layout: { ...picture, paragraphLayoutRef: id } }];
      const xml = blocksToOdXml(blocks, { profile: available });
      expect(normalizeBlocksAgainstProfile(blocks, available).blocks).toStrictEqual(blocks);
      expect(odXmlToBlocks(xml, { profile: available })).toMatchObject({ blocks, warnings: [] });
      expect(documentLayoutIssue(blocks, available)).toBeNull();
      expect(documentLayoutIssue(blocks, wrong)).toContain(id);
      const unresolved = odXmlToBlocks(xml, { profile: wrong });
      expect(unresolved.blocks).toStrictEqual(blocks);
      expect(unresolved.normalizedXml).toBe(xml);
      expect(unresolved.warnings).toMatchObject([{
        kind: "unresolved-paragraph-layout", line: 3, blockId: image.id, detail: id,
      }]);
    }
  });

  it("keeps implicit sizing, legacy width and source sanitization", () => {
    const legacy = parse(figure('data-width-mm="35"') + img);
    expect(legacy.blocks).toStrictEqual([
      { type: "image", id: "img1", src: image.src, widthMm: 35 },
      { type: "image", id: "img2", src: image.src },
    ]);
    expect(legacy.normalizedXml).not.toContain("emu");
    const invalid = parse(figure(extent, '<img src="file:///local.png" />'));
    expect(invalid.blocks).toMatchObject([{ src: "", layout: { widthEmu: 900000 } }]);
    expect(invalid.warnings[0]).toMatchObject({ kind: "stripped-attribute", detail: "src" });
  });

  it("bounds literal text by Unicode scalar count and rejects malformed references", () => {
    const text = "𠮷".repeat(32768);
    const withText = (s: string) => parse(figure(`${extent} ${position} data-anchor-text="${s}"`));
    expect(withText(text).blocks[0]).toMatchObject({ layout: { text } });
    for (const raw of [
      "", text + "a", "\uD800", "\u0000", "a\nb", "&#9;", "&#x7F;", "&#x85;", "&#x9f;",
      "&#x2028;", "&#x2029;", "&#xFFFE;", "&#xFFFF;", "&#xD800;&#xDC00;", "&#x110000;",
      "&#bad;", "&#x;", "&#123", "&#000000000065;", "a<b",
    ]) {
      expect(withText(raw)).toMatchObject({ errorLine: 2, blocks: [] });
    }
  });

  it.each([
    'data-width-emu="1"', 'data-height-emu="2"', 'data-crop-right="0"', 'data-picture-snap="false"',
    extent.replace("900000", "0"), extent.replace("1200000", "20116801"), extent.replace("900000", "1e3"),
    extent.replace("900000", "+3"), extent.replace("900000", " 3"), extent.replace("900000", "1.2"),
    ...[
      'data-width-mm="0"', 'DATA-WIDTH-MM="bad"', 'DATA-WIDTH-EMU="8"', 'data-picture-fill="#fff"',
      'data-grayscale', 'data-bilevel="True"', 'data-picture-snap="0"', 'data-crop-left="-0"',
      'data-crop-right="65536"', 'data-crop-top="2" data-crop-bottom="65534"',
      'data-crop-left="32768" data-crop-right="32768"', 'data-paragraph-layout-ref="bad ref"',
      'data-anchor-text="orphan"', 'data-z-index="0"', 'data-allow-overlap="false"',
      position.replace("column", "paragraph"), position.replace("paragraph", "column"),
      position.replace("-20", "-20116801"), position.replace("-20", "+20"),
      position.replace("topAndBottom", "square"), position.replace("7", "2147483648"),
      position.replace("7", "-0"), position + ' data-behind-text="true"', position + ' data-allow-overlap="0"',
    ].map(attrs => extent + " " + attrs),
  ])("rejects incomplete or invalid layout %s", attrs => {
    expect(parse(figure(attrs))).toMatchObject({ errorLine: 2, blocks: [] });
  });

  it.each([
    `<img ${extent} src="assets/sample.png"/>`, `<p ${extent}>A</p>`, `<div>${figure(extent)}</div>`,
    `<figure ${extent}/>`, figure(extent, ""), figure(extent, "<img/>"), figure(extent, "<img src/>"),
    figure(extent, img + img), figure(extent, img + "text"), figure(extent, "<![CDATA[text]]>" + img),
    figure(extent, "<p>" + img + "</p>"), figure(extent, img + "<figcaption><b>styled</b></figcaption>"),
    figure(extent, img + "<figcaption/><figcaption/>"), figure(extent, '<img src="a" SRC="b" />'),
    figure(extent, '<img src="a" data-width-mm="2"/>'), figure(extent, '<img src="a" data-crop-left="0"/>'),
    figure(extent + ' data-align="left" DATA-ALIGN="right"'),
  ])("rejects misplaced attributes and ambiguous pictures in %s", body => {
    expect(parse(body)).toMatchObject({ errorLine: 2, blocks: [] });
  });

  it("rejects malformed DTOs before writing or normalizing", () => {
    const malformed = [
      null, [], {}, { ...layout, crop: {} }, { ...layout, extra: 1 }, { ...layout, text: null },
      { ...layout, widthEmu: "100" }, { ...layout, heightEmu: 1.2 }, { ...layout, fill: 1234567 },
      { ...layout, snapToGrid: undefined }, { ...layout, bilevel: 1 }, { ...layout, crop: [1] },
      { ...layout, crop: { left: NaN } }, { ...layout, crop: { right: null } },
      { ...layout, anchor: null }, { ...layout, anchor: { ...layout.anchor, xEmu: Infinity } },
      { ...layout, anchor: { ...layout.anchor, foo: 4 } }, { ...layout, anchor: { ...layout.anchor, zIndex: -1 } },
    ];
    for (const block of [
      ...malformed.map(layout => ({ ...image, layout })), { ...image, widthMm: 40 }, { ...image, widthMm: null },
    ]) {
      const blocks = [block] as unknown as DocBlock[];
      expect(() => blocksToOdXml(blocks)).toThrow(PictureLayoutError);
      expect(() => normalizeBlocksAgainstProfile(blocks, profile)).toThrow(PictureLayoutError);
    }
  });
});

describe("picture edits", () => {
  it("reports layout-only changes and rejects partial atomic edits and lossy Markdown", () => {
    const snapshot = { ...serializeBlocksWithLineMap(doc.blocks), blocks: doc.blocks, corruptError: null };
    const edit = (newText: string) => applyAtomicBatchXmlEdits({
      snapshot, rawEdits: [{ oldText: "1200000", newText }], activeStyle: profile, existingIds: new Set([image.id]),
    });
    const result = edit("900000");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.proposedBlocks).toStrictEqual([{ ...image, layout: { ...layout, heightEmu: 900000 } }]);
    const [entry] = computeBlockDiff([image], result.proposedBlocks);
    expect(entry.kind).toBe("modified");
    expect(entry.inlineDiff).toBeUndefined();
    expect(edit("0").ok).toBe(false);
    expect(() => astToMarkdown(doc)).toThrow(/Markdown/);
  });

  it("finds and edits the anchor text without changing geometry or creating an empty text field", () => {
    const hits = searchCurrentDocument({
      ...serializeBlocksWithLineMap(doc.blocks), blocks: doc.blocks, numbering: profile.numbering,
      corruptError: null, query: "A & B", regex: false, caseSensitive: true, maxResults: 10,
    }).hits;
    expect(hits[0]).toMatchObject({ line: 3 });
    const [match] = collectDocumentMatches(doc, "A & B", true);
    expect(match.field).toBe("image_text");
    const edited = applySingleMatchReplace(doc, match, "A");
    expect(edited.blocks[0]).toStrictEqual({ ...image, layout: { ...layout, text: " A " } });
    const cleared = replaceAllInDocumentBlocks(edited, " A ", "", true);
    const { text: _text, ...other } = layout;
    expect(cleared.doc.blocks[0]).toStrictEqual({ ...image, layout: other });
    expect(() => applySingleMatchReplace(doc, match, "\n")).toThrow(PictureLayoutError);
    expect(() => replaceAllInDocumentBlocks(doc, "A", "A".repeat(32768), true)).toThrow(PictureLayoutError);
    expect(doc.blocks[0]).toStrictEqual(image);
  });
});

it("keeps the legacy VML choice explicit and rejects incompatible anchors", () => {
  const old = parse(figure(`${extent} ${position} data-legacy-vml="true"`));
  expect(old.normalizedXml).toContain('data-legacy-vml="true"');
  expect(parse(figure(`${extent} data-legacy-vml="false"`)).normalizedXml).toContain('data-legacy-vml="false"');
  for (const anchor of [position.replace("column", "page"), position.replace("topAndBottom", "none")]) {
    expect(parse(figure(`${extent} ${anchor} data-legacy-vml="true"`)).error).toBeTruthy();
  }
});
