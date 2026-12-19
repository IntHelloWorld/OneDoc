import { describe, expect, it } from "vitest";
import { BUILTIN_STYLE_PRESETS } from "../../../presets/stylePresets";
import type { DocBlock, TableGrid, TextRun } from "../../../types/document";
import { resolveTableGrid, TableGridError } from "../../tableGrid";
import {
  applyAtomicBatchXmlEdits,
  blocksToOdXml,
  normalizeBlocksAgainstProfile,
  odXmlToBlocks,
  parseOdXmlInternal,
  serializeBlocksWithLineMap,
} from "../index";

type Table = Extract<DocBlock, { type: "table" }>;

const profile = BUILTIN_STYLE_PRESETS[0];
const wrap = (rows: string) => '<od-doc version="1">\n<table>' + rows + '</table>\n</od-doc>';
const rich = (text: string): TextRun[] => [{ text }];
const canonical = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<od-doc version="1">',
  '  <table data-col-widths="1,2,3,4,5" data-col-aligns="left,center">',
  '    <caption>Test</caption>',
  '    <thead>',
  '      <tr><th colspan="2" rowspan="3"><b>H</b></th><th colspan="2">T</th><th>U</th></tr>',
  '    </thead>',
  '    <tbody>',
  '      <tr><td colspan="2"><p></p><p><i>A</i></p><p></p><p>B</p><p></p></td><td></td></tr>',
  '      <tr data-grid-after="1"><td>C<br/>D</td><td>Q</td></tr>',
  '      <tr data-grid-before="1" data-grid-after="1"><td colspan="3">Z</td></tr>',
  '    </tbody>',
  '  </table>',
  '</od-doc>',
  '',
].join("\n");

const table: Table = {
  type: "table",
  id: "t1",
  caption: "Test",
  colWidths: [1, 2, 3, 4, 5],
  colAligns: ["left", "center"],
  headers: ["H", "", "T", "", "U"],
  headerRuns: [[{ text: "H", bold: true }], [], rich("T"), [], rich("U")],
  rows: [
    ["", "", "\nA\n\nB\n", "", ""],
    ["", "", "C\nD", "Q", ""],
    ["", "Z", "", "", ""],
  ],
  rowRuns: [
    [[], [], [{ text: "\n" }, { text: "A", italic: true }, { text: "\n\nB\n" }], [], []],
    [[], [], rich("C\nD"), rich("Q"), []],
    [[], rich("Z"), [], [], []],
  ],
  grid: {
    rows: [{ row: 2, after: 1 }, { row: 3, before: 1, after: 1 }],
    cells: [
      { row: 0, col: 0, colSpan: 2, rowSpan: 3 },
      { row: 0, col: 2, colSpan: 2 },
      { row: 1, col: 2, colSpan: 2, paragraphs: true },
      { row: 3, col: 1, colSpan: 3 },
    ],
  },
};

describe("editable ODXML grids", () => {
  it("round-trips offsets, spans through the header, rich origins and blank paragraphs", () => {
    const result = odXmlToBlocks(canonical);
    expect(result.error).toBeUndefined();
    expect(result.warnings).toEqual([]);
    expect(result.blocks).toEqual([table]);
    expect(result.normalizedXml).toBe(canonical);
    expect(blocksToOdXml([table])).toBe(canonical);
    expect(serializeBlocksWithLineMap([table]).lineMap.get("t1")).toEqual([3, 13]);
    const normalized = normalizeBlocksAgainstProfile(result.blocks, profile);
    expect(normalized.blocks).toEqual([table]);
    expect(blocksToOdXml(normalized.blocks, { profile })).toBe(canonical);
    const layout = resolveTableGrid(table)!;
    expect(layout.cells.map((row) => row.map((c) => c?.col ?? "-").join("")))
      .toEqual(["0-2-4", "--2-4", "--23-", "-1---"]);
  });

  it("accepts rows fully covered by prior spans, with or without omissions", () => {
    const parsed = odXmlToBlocks(wrap(
      '<tr><td>A</td><td colspan="2" rowspan="3">B</td></tr>' +
      '<tr data-grid-before="1"/><tr><td>C</td></tr>'
    ));
    expect(parsed.blocks[0]).toMatchObject({
      headers: [],
      rows: [["A", "B", ""], ["", "", ""], ["C", "", ""]],
      grid: {
        rows: [{ row: 1, before: 1 }],
        cells: [{ row: 0, col: 1, colSpan: 2, rowSpan: 3 }],
      },
    });
    expect(parsed.normalizedXml).toContain('<tr data-grid-before="1"></tr>');
    const header = odXmlToBlocks(wrap('<tr><th rowspan="2">A</th></tr><tr/>'));
    expect(header.normalizedXml).toContain("<tr></tr>");
    expect(header.blocks[0]).toMatchObject({ headers: ["A"], rows: [[""]] });
  });

  it("retains physical paragraphs without spans and splits styled runs across them", () => {
    const parsed = odXmlToBlocks(wrap('<tr><td>\n  <p/> <p/> <p/> \n</td></tr>'));
    expect(parsed.blocks).toEqual([{
      type: "table", id: "t1", rows: [["\n\n"]], headers: [],
      grid: { cells: [{ row: 0, col: 0, paragraphs: true }] },
    }]);
    expect(parsed.normalizedXml).toContain("<td><p></p><p></p><p></p></td>");
    const xml = blocksToOdXml([{
      type: "table", id: "t", headers: [], rows: [["a&\n<b>"]],
      rowRuns: [[[{ text: "a&\n<b>", bold: true }]]],
      grid: { cells: [{ row: 0, col: 0, paragraphs: true }] },
    }]);
    expect(xml).toContain("<td><p><b>a&amp;</b></p><p><b>&lt;b&gt;</b></p></td>");
    expect(odXmlToBlocks(xml).normalizedXml).toBe(xml);
  });

  it("edits origin text atomically, keeping IDs and grid coordinates on reopen", () => {
    const snapshot = { ...serializeBlocksWithLineMap([table]), blocks: [table], corruptError: null };
    const edit = (oldText: string, newText: string) => applyAtomicBatchXmlEdits({
      snapshot, rawEdits: [{ oldText, newText }], activeStyle: profile, existingIds: new Set(["t1"]),
    });
    const result = edit("<i>A</i>", "<i>Edited</i>");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.proposedBlocks[0]).toMatchObject({ id: "t1", grid: table.grid });
    const xml = blocksToOdXml(result.proposedBlocks);
    expect(xml).toBe(canonical.replace("<i>A</i>", "<i>Edited</i>"));
    expect(odXmlToBlocks(xml).blocks).toEqual(result.proposedBlocks);
    expect(edit('rowspan="3"', 'rowspan="4"')).toMatchObject({ ok: false, errorLine: 11 });
    expect(snapshot.xml).toBe(canonical);
  });

  it("preserves ordinary table normalization and exempts simple tables from grid limits", () => {
    const parsed = odXmlToBlocks(wrap(
      "<tr><th>H</th><th>K</th></tr><tr><td><p>A</p></td></tr><tr><td>B<br/>C</td></tr>"
    ));
    expect(parsed.blocks).toEqual([{
      type: "table", id: "t1", headers: ["H", "K"], rows: [["A"], ["B\nC"]],
    }]);
    expect(parsed.normalizedXml).toContain("<tr><td>A</td><td></td></tr>");
    expect(parsed.normalizedXml).toContain("<tr><td>B<br/>C</td><td></td></tr>");
    const wide = odXmlToBlocks(wrap("<tr>" + "<td/>".repeat(65) + "</tr>"));
    expect(wide.error).toBeUndefined();
    expect(wide.blocks[0]).not.toHaveProperty("grid");
  });
});

describe("ODXML grid rejection", () => {
  it.each([
    '<tr><td colspan="0"/></tr>',
    '<tr><td colspan="1"/></tr>',
    '<tr><td colspan="02"/></tr>',
    '<tr><td colspan=" 2"/></tr>',
    '<tr><td colspan="2" colspan="3"/></tr>',
    '<tr><td rowspan="2"/></tr>',
    '<tr><td colspan="2.0"/></tr>',
    '<tr><td colspan="65"/></tr>',
    '<tr><td colspan="9999999999999999999999"/></tr>',
    '<tr data-grid-after="0"><td/></tr>',
    '<tr><td data-grid-before="1"/></tr>',
    '<tr colspan="2"><td/></tr>',
    '<tr data-grid-after="1"/>',
    '<tr/><tr><td colspan="2"/></tr>',
    '<tr><td colspan="2"/></tr><tr/>',
    '<tr><td colspan="2"/></tr><tr><td/></tr>',
    '<tr><td colspan="2"/></tr><tr><td colspan="3"/></tr>',
    '<tr><td rowspan="2"/></tr><tr><td/></tr>',
    '<tr><td/><td rowspan="2"/></tr><tr><td colspan="2"/></tr>',
    '<tr><td rowspan="2"/><td/></tr><tr data-grid-before="1"><td/></tr>',
    '<tr><td/><td rowspan="2"/></tr><tr data-grid-after="1"><td/></tr>',
    '<tr>hidden<td colspan="2"/></tr>',
    '<caption>C</caption><caption>D</caption><tr><td colspan="2"/></tr>',
    '<caption><tr><td/></tr></caption><tr><td colspan="2"/></tr>',
    '<tr><td colspan="2"><caption>hidden</caption></td></tr>',
    '<tr><td colspan="2"/></tr><thead><tr><th colspan="2"/></tr></thead>',
    '<tr><td><p>A</p>text<p>B</p></td></tr>',
    '<tr><td><p>A</p><i>B</i></td></tr>',
    '<tr><td><p>A<br/>B</p><p>C</p></td></tr>',
    '<tr><td><p>A&#10;B</p><p>C</p></td></tr>',
    '<tr><td><p>A</p><p><b><br/></b></p></td></tr>',
    '<tr><td><b><p>A</p></b></td></tr>',
    '<tr><td><table><tr><td/></tr></table></td></tr>',
    '<tr><td colspan="2"><math>x</math></td></tr>',
  ])("returns an error and source line without recovering a partial grid for %s", (rows) => {
    const result = odXmlToBlocks(wrap(rows));
    expect(result.error).toBeTruthy();
    expect(result.errorLine).toBe(2);
    expect(result.blocks).toEqual([]);
    expect(result.normalizedXml).toBe("");
  });

  it("checks both individual and combined limits before expanding spans", () => {
    const make = (height: number, width: number) => wrap(
      '<tr><th rowspan="' + height + '" colspan="' + width + '"/></tr>' +
      "<tr/>".repeat(height - 1)
    );
    expect(parseOdXmlInternal(make(4096, 16)).error).toBeUndefined();
    expect(parseOdXmlInternal(make(1024, 64)).error).toBeUndefined();
    expect(parseOdXmlInternal(make(4097, 2)).error).toBeTruthy();
    expect(parseOdXmlInternal(make(1025, 64)).error).toBeTruthy();
  });
});

describe("grid model validation", () => {
  const base: Table = {
    type: "table", id: "t", headers: [], rows: [["a", "", "b"], ["", "", "c"]],
    grid: { cells: [{ row: 0, col: 0, colSpan: 2, rowSpan: 2 }] },
  };
  const badGrids: unknown[] = [
    null, { cells: [] }, { rows: [] }, { rows: [], cells: base.grid?.cells },
    { ...base.grid, unknown: true },
    { rows: [{ row: 0 }] },
    { rows: [{ row: 0, before: -1 }] },
    { rows: [{ row: 0, after: 0 }] },
    { rows: [{ row: 1, after: 1 }, { row: 0, after: 1 }] },
    { rows: [{ row: 0, after: 1 }, { row: 0, after: 1 }] },
    { cells: [{ row: 0, col: 0 }] },
    { cells: [{ row: 2, col: 0, colSpan: 2 }] },
    { cells: [{ row: 0, col: 0, colSpan: 1 }] },
    { cells: [{ row: 0, col: 0, rowSpan: 1.2 }] },
    { cells: [{ row: 0, col: 0, rowSpan: 3 }] },
    { cells: [{ row: 0, col: 0, paragraphs: true }] },
    { cells: [{ row: 0, col: 0, paragraphs: false, colSpan: 2 }] },
    { cells: [{ row: 0, col: 0, colSpan: 2 }, { row: 0, col: 1, colSpan: 2 }] },
    { cells: [{ row: 0, col: 0, rowSpan: 2 }, { row: 1, col: 0, colSpan: 2 }] },
    { cells: [{ row: 0, col: 0, rowSpan: 2 }, { row: 0, col: 0, colSpan: 2 }] },
    { cells: [{ row: 1, col: 0, colSpan: 2 }, { row: 0, col: 0, colSpan: 2 }] },
  ];

  it.each(badGrids.map((grid) => [grid]))("rejects malformed sparse descriptors %j", (grid) => {
    expect(() => blocksToOdXml([{ ...base, grid: grid as TableGrid }])).toThrow(TableGridError);
  });

  it("rejects holes, stale rich text, hidden payloads and math even before normalization", () => {
    const dense: TextRun[][][] = [[rich("a"), [], rich("b")], [[], [], rich("c")]];
    const bad: Partial<Table>[] = [
      { rows: [] },
      { rows: [["a", ""], ["", "", "c"]] },
      { rows: [["a", "hidden", "b"], ["", "", "c"]] },
      { rows: [["a", "", "b"], ["", "hidden", "c"]] },
      { rows: [["a", "", "b"], Array<string>(3)] },
      { headerRuns: [[]] },
      { rowRuns: [dense[0]] },
      { rowRuns: [dense[0], [[], []]] },
      { rowRuns: [dense[0], Array<TextRun[]>(3)] },
      { rowRuns: Array<TextRun[][]>(2) },
      { rowRuns: [dense[0], [[], [], []]] },
      { rowRuns: [dense[0], [[], [], rich("stale")]] },
      { rowRuns: [dense[0], [[], rich(""), rich("c")]] },
      { rowRuns: [dense[0], [[], [], [{ text: "c", math: "omml" }]]] },
      { rowRuns: [dense[0], [[], [], Array<TextRun>(1)]] },
    ];
    for (const patch of bad) {
      const invalid = { ...base, ...patch };
      expect(() => blocksToOdXml([invalid])).toThrow(TableGridError);
      expect(() => normalizeBlocksAgainstProfile([invalid], profile)).toThrow(TableGridError);
    }
  });
});

it("keeps explicit literal grids and rejects malformed grid markers", () => {
  const source = '<od-doc><table data-grid="true"><tr><td>**name**</td></tr></table></od-doc>';
  const parsed = odXmlToBlocks(source);
  expect(parsed.blocks[0]).toMatchObject({ grid: {}, rows: [["**name**"]] });
  expect(parsed.normalizedXml).toContain('<table data-grid="true">');
  expect(odXmlToBlocks(parsed.normalizedXml).blocks).toEqual(parsed.blocks);
  for (const bad of [
    source.replace("true", "false"),
    source.replace("<td>", '<td data-grid="true">'),
    source.replace("<tr><td>**name**</td></tr>", ""),
    source.replace("**name**", "<p/>".repeat(65537)),
  ]) expect(parseOdXmlInternal(bad).error).toBeTruthy();
});

it("counts blank paragraphs and vertical continuations before splitting a grid", () => {
  const table: Table = {
    type: "table", id: "t1", headers: [], rows: [["\n".repeat(65534)], [""]],
    grid: { cells: [{ row: 0, col: 0, rowSpan: 2, paragraphs: true }] },
  };
  expect(resolveTableGrid(table)).toBeDefined();
  table.rows[0][0] += "\n";
  expect(() => resolveTableGrid(table)).toThrow(TableGridError);
});
