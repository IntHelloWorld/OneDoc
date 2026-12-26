import { describe, expect, it } from "vitest";
import type { DocBlock, DocDocument, TextRun } from "../../types/document";
import type { HeadingNumbering, MultiBodyPolicy } from "../../types/style";
import { findMultiBodyText, multiBodyText } from "../multiBodyText";

const numbering: HeadingNumbering = {
  enabled: true, h1Pattern: "{n1}. ", h2Pattern: "{n1}.{n2} ", h3Pattern: "", h4Pattern: "",
};
const owner = (letter: string) => "r_" + letter.repeat(32);
const id = (letter: string, n = 1) => "b_" + letter.repeat(32) + "_" + n.toString(16).padStart(32, "0");
const paragraph = (id: string, ...runs: TextRun[]): DocBlock => ({ type: "paragraph", id, runs });

function writing(
  left: DocBlock[], lock = [paragraph(id("b"), { text: "Fixed" })], right = [paragraph(id("c"))],
) {
  const doc: DocDocument = {
    id: "doc", title: "Metadata only", styleProfileId: "style", updatedAt: "2026",
    blocks: [...left, ...lock, ...right],
  };
  const policy: MultiBodyPolicy = {
    version: 2, docId: doc.id, editableFieldKeys: [],
    owners: [
      { id: owner("a"), kind: "writable", lineageKey: "l_" + "1".repeat(32) },
      { id: owner("b"), kind: "fixed", lineageKey: "l_" + "2".repeat(32), blockIds: lock.map(b => b.id) },
      { id: owner("c"), kind: "writable", lineageKey: "l_" + "3".repeat(32) },
    ],
  };
  return { doc, policy };
}

const key = "f_" + "1".repeat(32);
const ref = (n: number) => "o_" + String(n).repeat(32);
const marker = (n: number): TextRun => ({ text: "\ufffc", fieldRef: ref(n), bold: true });

function linked() {
  const { doc, policy } = writing(
    [paragraph(id("a"), { text: "L" }, marker(1), marker(2))],
    [{
      type: "table", id: id("b"), headers: ["H\ufffc", ""], rows: [["B", "\ufffc"], ["", "Z"]],
      headerRuns: [[{ text: "H" }, marker(3)], []],
      rowRuns: [[[{ text: "B" }], [marker(4)]], [[], [{ text: "Z" }]]],
      grid: { cells: [{ row: 0, col: 0, colSpan: 2 }, { row: 1, col: 0, rowSpan: 2 }] },
    }],
    [paragraph(id("c"), { text: "\ufffc" }, marker(5))],
  );
  policy.editableFieldKeys = [key];
  policy.form = {
    definitions: [{ key, label: "Form label" }],
    occurrences: [
      { key, occurrenceId: ref(1), blockId: id("a") },
      { key, occurrenceId: ref(2), blockId: id("a") },
      { key, occurrenceId: ref(3), blockId: id("b"), cell: { row: 0, col: 0 } },
      { key, occurrenceId: ref(4), blockId: id("b"), cell: { row: 1, col: 1 } },
      { key, occurrenceId: ref(5), blockId: id("c") },
    ],
  };
  return { doc, policy };
}

describe("visible multi-body text", () => {
  it("keeps repeated headings and their ownership across a long lock, page and section", () => {
    const long = "说明".repeat(9000);
    const { doc, policy } = writing([
      { type: "toc", id: id("a"), title: "Guide" },
      { type: "heading", id: id("a", 2), text: "Plan", level: 1, numPrefix: "99. " },
      { type: "page_break", id: id("a", 3) },
    ], [
      paragraph(id("b"), { text: long + " Plan" }),
      { type: "heading", id: id("b", 2), text: "Plan", level: 1 },
      { type: "section_break", id: id("b", 3), pageNumberStart: 1, label: "Not prose" },
    ], [
      { type: "heading", id: id("c"), text: "Plan", level: 1 },
      { type: "heading", id: id("c", 2), text: "Next", level: 3, numPrefix: "A. " },
    ]);
    const visible = multiBodyText(doc, policy, numbering);
    const expected = ["Guide\n1. Plan\n", long + " Plan\n2. Plan\n", "3. Plan\nA. Next"];
    expect(visible.text).toBe(expected.join("\n"));
    expect(visible.spans.map(s => visible.text.slice(s.start, s.end))).toEqual(expected);
    expect(visible.spans.map(s => [s.ownerId, s.fixed, s.blockStart, s.blockEnd])).toEqual([
      [owner("a"), false, 0, 3], [owner("b"), true, 3, 6], [owner("c"), false, 6, 8],
    ]);
    expect(visible.blocks.map(b => b.id)).toEqual(doc.blocks.map(b => b.id));
    expect(visible.editableCount).toBe(17);
    expect(findMultiBodyText(visible, "Plan", true)).toEqual([
      { blockId: id("a", 2), start: 3, end: 7 },
      { blockId: id("b"), start: 18001, end: 18005 },
      { blockId: id("b", 2), start: 3, end: 7 },
      { blockId: id("c"), start: 3, end: 7 },
    ]);
    expect(findMultiBodyText(visible, "2. Plan", true)).toEqual([{ blockId: id("b", 2), start: 0, end: 7 }]);
  });

  it("resolves each value exactly once, including rich merged origins and adjacent occurrences", () => {
    const { doc, policy } = linked();
    doc.fields = { [key]: "😀A" };
    const before = structuredClone(doc);
    const visible = multiBodyText(doc, policy, numbering);
    expect(visible.text).toBe("L😀A😀A\nH😀A\nB\t😀A\nZ\n\ufffc😀A");
    expect(visible.editableCount).toBe(12);
    expect(visible.blocks.map(b => [b.fixed, b.editableCount])).toEqual([[false, 5], [true, 4], [false, 3]]);
    const hits = [
      { blockId: id("a"), start: 1, end: 4 }, { blockId: id("a"), start: 4, end: 7 },
      { blockId: id("b"), start: 1, end: 4 }, { blockId: id("b"), start: 7, end: 10 },
      { blockId: id("c"), start: 1, end: 4 },
    ];
    expect(visible.occurrences).toEqual(hits.map((r, i) => ({ ...r, occurrenceId: ref(i + 1), fieldKey: key })));
    expect(findMultiBodyText(visible, "😀a", false)).toEqual(hits);
    expect(findMultiBodyText(visible, "😀a", true)).toEqual([]);
    expect(findMultiBodyText(visible, "L😀A", true)).toEqual([{ blockId: id("a"), start: 0, end: 4 }]);
    expect(doc).toEqual(before);
  });

  it("keeps unset and empty values as zero-length ranges without showing placeholders", () => {
    const { doc, policy } = linked();
    for (const fields of [undefined, { [key]: "" }]) {
      const visible = multiBodyText({ ...doc, fields }, policy, numbering);
      expect(visible.text).toBe("L\nH\nB\t\nZ\n\ufffc");
      expect(visible.occurrences).toHaveLength(5);
      expect(visible.occurrences.every(o => o.start === o.end)).toBe(true);
      expect(visible.editableCount).toBe(2);
      expect(findMultiBodyText(visible, "Form label", true)).toEqual([]);
    }
  });

  it("keeps only authored content and counts code points without layout delimiters", () => {
    const { doc, policy } = writing([
      { type: "title", id: id("a"), text: "T" },
      { type: "subtitle", id: id("a", 2), text: "S" },
      { type: "list", id: id("a", 3), ordered: true, items: [[{ text: "a" }], [{ text: "x", math: "omml" }]] },
      { type: "quote", id: id("a", 4), title: "Q", text: "q" },
      { type: "code_block", id: id("a", 5), code: "x\ny", language: "private" },
      { type: "divider", id: id("a", 6) },
      { type: "image", id: id("a", 7), src: "assets/chart.png", alt: "hidden", caption: "Fig",
        layout: { text: "⚙", widthEmu: 300, heightEmu: 100,
          anchor: { xEmu: 0, yEmu: 0, horizontal: "column", vertical: "paragraph", wrap: "none", zIndex: 1 } } },
      { type: "table", id: id("a", 8), caption: "Tab", headers: ["A", "B"], rows: [["**one**", "two"]] },
      { type: "toc", id: id("a", 9) },
    ]);
    const visible = multiBodyText(doc, policy, numbering);
    expect(visible.text).toBe("T\nS\na\nx\nQ\nq\nx\ny\n\n⚙\nFig\nTab\nA\tB\none\ttwo\n\nFixed\n");
    expect(visible.blocks.map(b => b.editableCount)).toEqual([1, 1, 2, 2, 3, 0, 4, 11, 0, 0, 0]);
    expect(visible.editableCount).toBe(24);
    expect(visible.spans[2]).toMatchObject({ start: visible.text.length, end: visible.text.length });
  });

  it("searches a tall table once in reading order with stable literal UTF-16 offsets", () => {
    const rows = Array.from({ length: 300 }, () => ["😀", "A+B", ""]);
    const { doc, policy } = writing([
      { type: "table", id: id("a"), headers: [], rows, grid: {} },
      paragraph(id("a", 2), { text: "A", italic: true }, { text: "+b" }),
    ]);
    const visible = multiBodyText(doc, policy, numbering);
    const matches = findMultiBodyText(visible, "A+b", false);
    expect(visible.editableCount).toBe(1203);
    expect(matches).toHaveLength(301);
    expect(matches[0]).toEqual({ blockId: id("a"), start: 3, end: 6 });
    expect(matches[299]).toEqual({ blockId: id("a"), start: 2395, end: 2398 });
    expect(matches[300]).toEqual({ blockId: id("a", 2), start: 0, end: 3 });
    expect(findMultiBodyText(visible, "", false)).toEqual([]);
    expect(findMultiBodyText(visible, "A+b\nFixed", false)).toEqual([]);
  });

  it("fails before projecting reordered owners, detached fields or unsupported occurrences", () => {
    const { doc, policy } = linked();
    const shuffled = { ...doc, blocks: doc.blocks.slice().reverse() };
    expect(() => multiBodyText(shuffled, policy, numbering)).toThrow("OD_PROTECTED");
    expect(() => multiBodyText({ ...doc, fields: { rogue: "value" } }, policy, numbering)).toThrow("OD_PROTECTED");
    policy.form!.occurrences[2].cell!.col = 1;
    expect(() => multiBodyText(doc, policy, numbering)).toThrow("OD_PROTECTED");
  });
});
