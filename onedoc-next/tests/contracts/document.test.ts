import { describe, expect, it } from "vitest";
import images from "./images.json";
import report from "../../resources/report.json";
import water from "../../resources/water.json";
import { blockSchema, documentSchema, templateSchema } from "../../src/model";

const native = {
  format: "onedoc-next.document", version: 1, id: "sample", name: "水质监测简报",
  blocks: [...water.blocks, ...images.blocks], template: report,
};

describe("versioned documents and standalone templates", () => {
  it("round-trips separate snapshots without changing any role, value or asset", () => {
    const original = documentSchema.parse(native);
    const template = templateSchema.parse(JSON.parse(JSON.stringify(report)));
    expect(template).toEqual(report);
    expect(Object.keys(template.groups)).toHaveLength(8);
    expect(Object.keys(template.review).sort()).toEqual(Object.keys(template.groups).sort());
    expect(JSON.stringify(template)).not.toContain("水质监测");
    template.numbering.headings = "chinese";
    template.groups.title.sizePt = 18;
    template.page.leftMm = 30;
    const restyled = documentSchema.parse(JSON.parse(JSON.stringify({ ...original, template })));
    template.groups.title.sizePt = 16;
    expect(restyled.template.groups.title.sizePt).toBe(18);
    expect(restyled.blocks).toEqual(original.blocks);
    expect(original).toEqual(native);
    expect(restyled.template).not.toEqual(original.template);
  });

  it("accepts a genuinely empty document and rejects incompatible versions and kinds", () => {
    expect(documentSchema.parse({ ...native, blocks: [] }).blocks).toHaveLength(0);
    for (const invalid of [
      report,
      { ...native, format: "od" },
      { ...native, version: 2 },
      { ...native, extra: true },
      { ...native, id: "../outside" },
      { ...native, name: "\ufeffprefix" },
      { ...native, template: { ...report, version: 2 } },
      { ...native, template: { ...report, format: "onedoc-next.document" } },
    ]) expect(documentSchema.safeParse(invalid).success).toBe(false);
    expect(templateSchema.safeParse(native).success).toBe(false);
  });

  it("requires named fields and validates unused groups too", () => {
    for (const invalid of [
      { ...report, review: { ...report.review, body: null } },
      { ...report, review: {} },
      { ...report, page: ["a4", 25, 25, 25, 25] },
      { ...report, numbering: ["decimal", true, true] },
      { ...report, page: { ...report.page, leftMm: 100, rightMm: 100 } },
      { ...report, page: { ...report.page, bottomMm: -1 } },
      {
        ...report, review: { ...report.review, title: "unused" },
        groups: { ...report.groups, title: { ...report.groups.title, sizePt: 17.25 } },
      },
    ]) expect(templateSchema.safeParse(invalid).success).toBe(false);
  });

  it("rejects invalid blocks and keeps generated labels outside source text", () => {
    const title = { id: "intro", type: "title", text: "Water quality" };
    for (const block of [
      { id: "h", type: "heading", text: "test", level: 4 },
      { id: "l", type: "list", ordered: false, items: [] },
      { id: "t", type: "table", rows: [["A", "B"], ["1"]], caption: "" },
      { id: "t", type: "table", rows: [["A"]], caption: "" },
      { id: "i", type: "image", src: "https://example.org" },
      { id: "i", type: "image", mime: "image/jpeg", data: "AAAA", caption: "" },
      { id: "p", type: "paragraph", text: "invalid\u0000text" },
      { id: "p", type: "paragraph", text: "invalid\ud800" },
      { ...title, number: "1" },
      { ...title, font: "Arial" },
    ]) expect(blockSchema.safeParse(block).success).toBe(false);
    expect(documentSchema.safeParse({ ...native, blocks: [title, title] }).success).toBe(false);
    expect(documentSchema.safeParse({
      ...native, blocks: [title, { ...title, id: "another" }],
    }).success).toBe(false);
  });

  it("limits empty structures independently of the text byte budget", () => {
    const rows = Array.from({ length: 1000 }, () => Array<string>(63).fill(""));
    const table = { type: "table", id: "t1", rows, caption: "" };
    const over = { ...native, blocks: [table, { ...table, id: "t2" }] };
    expect(documentSchema.safeParse(over).success).toBe(false);
  });
});
