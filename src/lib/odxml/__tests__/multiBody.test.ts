import { describe, expect, it } from "vitest";
import type { DocBlock, DocDocument, TextRun } from "../../../types/document";
import type { MultiBodyPolicy } from "../../../types/style";
import { multiBodySourceIssue } from "../../multiBodyPolicy";
import { multiBodyFromXml, multiBodyToXml } from "../multiBody";

const ownerId = (key: string) => "r_" + key.repeat(32);
const blockId = (key: string, n = 1) => `b_${key.repeat(32)}_${n.toString(16).padStart(32, "0")}`;
const policy: MultiBodyPolicy = {
  version: 2, docId: "doc", editableFieldKeys: [],
  owners: [
    { kind: "writable", id: ownerId("a"), lineageKey: "l_" + "1".repeat(32) },
    { kind: "fixed", id: ownerId("b"), lineageKey: "l_" + "2".repeat(32), blockIds: [blockId("b")] },
    { kind: "writable", id: ownerId("c"), lineageKey: "l_" + "3".repeat(32) },
  ],
};

function documentOf(...first: DocBlock[]): DocDocument {
  return {
    id: "doc", title: "Work", styleProfileId: "s", updatedAt: "2026",
    blocks: [...first,
      { type: "paragraph", id: blockId("b"), runs: [{ text: "Instructions" }] },
      { type: "paragraph", id: blockId("c"), runs: [] },
    ],
  };
}

describe("strict multi-body ODXML", () => {
  it("indents only generated structural lines and preserves native empty vectors and literal spaces", () => {
    const code = '\n<!DOCTYPE od-doc>\n  <!-- x -->\n</od-owner>\n<od-owner id="a">\n]]> &\n';
    const doc = documentOf(
      { type: "title", id: blockId("a"), text: "  Title\nnext  " },
      { type: "subtitle", id: blockId("a", 2), text: " Sub " },
      { type: "list", id: blockId("a", 3), ordered: false, items: [[], [{ text: "x", math: "omml" }]] },
      { type: "code_block", id: blockId("a", 4), code },
      { type: "image", id: blockId("a", 5), src: "assets/chart.png", caption: " Chart\nA " },
      { type: "table", id: blockId("a", 6), caption: " Tab\nA ", headers: [], rows: [["X", ""]],
        rowRuns: [[[{ text: "X", bold: true }], []]] },
    );
    const xml = multiBodyToXml(policy, doc);
    expect(xml).toContain("\n      <li></li>\n      <li><math>x</math></li>\n    </ul>");
    expect(xml).toContain("\n      <caption> Tab\nA </caption>\n      <tbody>\n        <tr>");
    expect(xml).toContain('<![CDATA[\n<!DOCTYPE od-doc>\n  <!-- x -->\n</od-owner>\n<od-owner id="a">\n');
    const base = { ...doc, blocks: [], fields: { stale: "ignored" } };
    expect(multiBodyFromXml(policy, base, xml)).toStrictEqual(doc);
  });

  it("retains paragraph layout, artwork, picture anchors and the deepest table run context", () => {
    const run: TextRun = {
      text: " A\nB ", bold: true, italic: true, underline: true, superscript: true,
      code: true, typography: { ascii: "A & B", snapToGrid: false },
    };
    const doc = documentOf(
      { type: "paragraph", id: blockId("a"), layoutRef: "intro", runs: [{ text: "A" }], artwork: {
        kind: "wrap", shapes: [{ xEmu: -20, yEmu: 30, widthEmu: 400, heightEmu: 300, zIndex: 2 }],
      } },
      { type: "image", id: blockId("a", 2), src: "assets/chart.png", layout: {
        widthEmu: 300, heightEmu: 100, text: " Literal ", anchor: {
          xEmu: -20, yEmu: 0, horizontal: "column", vertical: "paragraph", wrap: "topAndBottom", zIndex: 7,
        },
      } },
      { type: "table", id: blockId("a", 3), grid: { layoutRef: "data", cells: [{ row: 0, col: 0, colSpan: 2 }] },
        headers: [], rows: [[run.text, ""]], rowRuns: [[[run], []]] },
    );
    const xml = multiBodyToXml(policy, doc);
    expect(xml).toContain('<td colspan="2"><b><i><u><sup><code><span');
    expect(multiBodyFromXml(policy, doc, xml)).toEqual(doc);
    const detached = structuredClone(doc);
    detached.blocks[0] = { type: "paragraph", id: blockId("a"), runs: [{ text: "A" }] };
    expect(multiBodySourceIssue(policy, doc, detached, { ownerId: ownerId("a") })).toContain(blockId("a"));
  });

  it("preserves linked writable and fixed occurrences, enforcing style, order and exact target", () => {
    const fieldKey = "f_" + "a".repeat(32);
    const occurrence = (n: number) => "o_" + String(n).repeat(32);
    const marker = (n: number): TextRun => ({ text: "\ufffc", fieldRef: occurrence(n), bold: true });
    const form: MultiBodyPolicy = {
      ...policy, editableFieldKeys: [fieldKey],
      form: {
        definitions: [{ key: fieldKey, label: "Name" }],
        occurrences: [
          { occurrenceId: occurrence(1), key: fieldKey, blockId: blockId("a") },
          { occurrenceId: occurrence(2), key: fieldKey, blockId: blockId("b") },
        ],
      },
    };
    const doc = documentOf({ type: "paragraph", id: blockId("a"), runs: [marker(1), { text: " here" }] });
    doc.blocks[1] = { type: "paragraph", id: blockId("b"), runs: [marker(2)] };
    const xml = multiBodyToXml(form, doc);
    const filled = { ...doc, fields: { [fieldKey]: "" } };
    expect(multiBodySourceIssue(form, doc, filled, { fieldKey })).toBeNull();
    expect(multiBodyFromXml(form, filled, xml)).toStrictEqual(doc);
    const owner = { ownerId: ownerId("a") };
    const adjacent = multiBodyFromXml(form, doc, xml.replace(" here", " there"));
    expect(multiBodySourceIssue(form, doc, adjacent, owner)).toBeNull();
    const restyled = multiBodyFromXml(form, doc, xml.replace("<b>", "<i>").replace("</b>", "</i>"));
    expect(multiBodySourceIssue(form, doc, restyled, owner)).toContain("OD_PROTECTED");
    expect(() => multiBodyFromXml(form, doc, xml.replace(occurrence(1), occurrence(2)))).toThrow();
    expect(() => multiBodyFromXml(form, doc, xml.replace("<od-ref", "<od-ref typo=\"1\""))).toThrow();
    expect(() => multiBodyToXml(form, { ...doc, fields: { [fieldKey]: "A\nB" } })).toThrow();
  });

  it("refuses information loss even when the normalized output would be canonical", () => {
    const first = blockId("a");
    for (const block of [
      { type: "paragraph", id: first, runs: [{ text: "x" }, { text: "y" }] },
      { type: "paragraph", id: first, runs: [{ text: "x", color: "invalid-color" }] },
      { type: "paragraph", id: first, runs: [{ text: "" }] },
      { type: "heading", id: first, level: 1, text: "x", runs: [{ text: "Y", bold: true }] },
      { type: "image", id: first, src: "file:///private.png" },
      { type: "image", id: first, src: "assets/p.png", widthMm: -1 },
      { type: "table", id: first, headers: ["X", "Y"], rows: [["1"]] },
    ] satisfies DocBlock[]) {
      expect(() => multiBodyToXml(policy, documentOf(block))).toThrow();
    }
  });

  it("requires widths and section properties to be representable by both writers", () => {
    const doc = documentOf(
      { type: "image", id: blockId("a"), src: "assets/chart.png", widthMm: 1.005, align: "right" },
      { type: "table", id: blockId("a", 2), headers: [], rows: [["1"]], colWidths: [23.19] },
      { type: "section_break", id: blockId("a", 3), pageNumberStart: 4294967295, breakType: "nextPage" },
    );
    const xml = multiBodyToXml(policy, doc);
    for (const [before, after] of [
      ["1.005", "1.0051"], ["1.005", "9007199254740992"], ["23.19", "0.0001"],
      ["23.19", "8796093022208.06"], ["4294967295", "4294967296"], ["4294967295", "-1"],
      ["nextPage", "later"], ["right", "justify"],
    ]) {
      expect(() => multiBodyFromXml(policy, doc, xml.replace(before, after))).toThrow();
    }
  });

  it("rejects noncanonical, excessively deep or ambiguous markup before recovery", () => {
    const first = blockId("a");
    const doc = documentOf({ type: "paragraph", id: first, align: "left", runs: [{ text: "Plan" }] });
    const xml = multiBodyToXml(policy, doc);
    const id = `id="${first}"`;
    for (const invalid of [
      xml.replace(id + ' align="left"', 'align="left" ' + id),
      xml.replace("Plan", "<b>".repeat(20000) + "Plan" + "</b>".repeat(20000)),
      xml.replace("Plan", '<od-owner id="a">Plan</od-owner>'),
      xml.replace("Plan", "<!DOCTYPE x>Plan"),
      xml.replace("Plan", "<!-- x -->Plan"),
      xml.replace("Plan", "P&#x6c;an"),
      xml.replace("Plan", "Plan\u0001"),
      xml.replace("Plan", "Plan\ud800"),
      xml.replace("Plan", '<b id="ignored">Plan</b>'),
      xml.replace("Plan", "<font>Plan</font>"),
      xml.replace(id, `${id} ${id}`),
      xml.replace(id, 'id=" x "'),
      xml.replace(id, "id"),
      xml.replace("  <od-owner", "  <od-fields></od-fields>\n  <od-owner"),
      xml.replace("Plan", "界".repeat(7 * 1024 * 1024)),
    ]) {
      expect(() => multiBodyFromXml(policy, doc, invalid)).toThrow(/OD_PROTECTED/);
    }
  });
});
