import { describe, expect, it } from "vitest";
import { BUILTIN_STYLE_PRESETS } from "../../presets/stylePresets";
import type { DocBlock, DocDocument } from "../../types/document";
import { autoFixLintIssues, lintDocument } from "../docLinter";
import {
  applySingleMatchReplace,
  collectDocumentMatches,
  replaceAllInDocumentBlocks,
} from "../docSearch";
import {
  blocksToOdXml, odXmlToBlocks, searchCurrentDocument, serializeBlocksWithLineMap,
} from "../odxml";
import { cloneBlocksWithFreshIds, validateBlocksForTemplatePayload } from "../templatePayload";

type Table = Extract<DocBlock, { type: "table" }>;

const profile = BUILTIN_STYLE_PRESETS[0];
const table: Table = {
  id: "t1", type: "table", caption: "表1 Alpha", headers: ["Alpha", "", "Y"],
  headerRuns: [[{ text: "Al", bold: true }, { text: "pha" }], [], [{ text: "Y" }]],
  rows: [["", "", "alphaALPHA\nend"], ["", "Z", ""]],
  rowRuns: [
    [[], [], [{ text: "alph" }, { text: "aALP", italic: true }, { text: "HA\nend" }]],
    [[], [{ text: "Z" }], []],
  ],
  grid: {
    cells: [{ row: 0, col: 0, colSpan: 2, rowSpan: 2 }, { row: 1, col: 2, paragraphs: true }],
    rows: [{ row: 2, before: 1, after: 1 }],
  },
};

function documentOf(block: Table): DocDocument {
  return { id: "d", title: "grid", styleProfileId: profile.id, blocks: [block], updatedAt: "" };
}

describe("grid cell search", () => {
  const doc = documentOf(table);

  it("matches visible text only, preserves logical coordinates and counts each rich match once", () => {
    const matches = collectDocumentMatches(doc, "alpha", false);
    expect(matches.map(({ field, itemIndex, colIndex, start }) => [field, itemIndex, colIndex, start]))
      .toEqual([
        ["table_caption", undefined, undefined, 3],
        ["table_header", undefined, 0, 0],
        ["table_cell", 0, 2, 0],
        ["table_cell", 0, 2, 5],
      ]);
    const result = replaceAllInDocumentBlocks(doc, "alpha", "X", false);
    expect(result.totalCount).toBe(4);
    const xml = blocksToOdXml(result.doc.blocks);
    expect(xml).toContain("<caption>表1 X</caption>");
    expect(xml).toContain('<th colspan="2" rowspan="2"><b>X</b></th>');
    expect(xml).toContain("<td><p>X<i>X</i></p><p>end</p></td>");
    expect(odXmlToBlocks(xml).blocks).toEqual(result.doc.blocks);
    expect(doc.blocks[0]).toEqual(table);
  });

  it("edits one rich match and drops only the last removed paragraph boundary", () => {
    const matches = collectDocumentMatches(doc, "alpha", false);
    const header = applySingleMatchReplace(doc, matches[1], "Label");
    expect(blocksToOdXml(header.blocks)).toContain("<b>Label</b>");
    const body = applySingleMatchReplace(doc, matches[3], "X");
    expect(blocksToOdXml(body.blocks)).toContain("<p>alph<i>aX</i></p><p>end</p>");
    const [match] = collectDocumentMatches(doc, "ALPHA\nend", true);
    const flat = applySingleMatchReplace(doc, match, "X");
    expect(blocksToOdXml(flat.blocks)).toContain("<td>alph<i>aX</i></td>");
    expect(flat.blocks[0]).toMatchObject({
      grid: { rows: table.grid?.rows, cells: [table.grid!.cells![0]] },
    });
  });

  it("finds headerless tables and excludes non-cells from ODXML snippets", () => {
    const headerless: Table = {
      id: "t1", type: "table", headers: [],
      rows: [["", "One", ""], ["", "Two", ""]],
      grid: { rows: [{ row: 0, before: 1, after: 1 }, { row: 1, before: 1, after: 1 }] },
    };
    const doc = documentOf(headerless);
    const [match] = collectDocumentMatches(doc, "Two", true);
    const edited = applySingleMatchReplace(doc, match, "Three");
    expect(edited.blocks[0]).toEqual({ ...headerless, rows: [["", "One", ""], ["", "Three", ""]] });
    const search = searchCurrentDocument({
      ...serializeBlocksWithLineMap(edited.blocks),
      blocks: edited.blocks, numbering: profile.numbering, corruptError: null,
      query: "Three", regex: false, caseSensitive: true, maxResults: 10,
    });
    expect(search.hits).toHaveLength(1);
    expect(search.hits[0]).toMatchObject({ snippet: "Three", line: 6 });
  });

  it("retains span metadata when a whole rich origin is cleared", () => {
    const result = replaceAllInDocumentBlocks(doc, "Alpha", "", true);
    expect(result.totalCount).toBe(2);
    expect(result.doc.blocks[0]).toMatchObject({ headers: ["", "", "Y"], grid: table.grid });
    expect(blocksToOdXml(result.doc.blocks)).toContain('<th colspan="2" rowspan="2"></th>');
  });
});

describe("grid lints and reusable content", () => {
  it("allows headerless grids and partial column hints without adding a header during auto-fix", () => {
    const block: Table = {
      id: "t1", type: "table", headers: [], colAligns: ["center"], colWidths: [1],
      rows: [["A", ""], ["", "B"]],
      grid: { rows: [{ row: 0, after: 1 }, { row: 1, before: 1 }] },
    };
    const doc = documentOf(block);
    expect(lintDocument(doc, profile).issues.some((issue) => issue.rule === "table-column-mismatch"))
      .toBe(false);
    const staleFix = autoFixLintIssues(doc, profile, ["table-column-mismatch-t1"]);
    expect(staleFix.fixedCount).toBe(0);
    expect(staleFix.doc).toEqual(doc);
    expect(autoFixLintIssues(doc, profile).doc.blocks[0]).toEqual({ ...block, caption: "表1 数据表" });
  });

  it("reports conflicting grids without attempting to repair them or accepting them as snippets", () => {
    const invalid: Table = { ...table, headers: ["Alpha", "hidden", "Y"] };
    const doc = documentOf(invalid);
    const issue = lintDocument(doc, profile).issues.find((item) => item.rule === "table-column-mismatch");
    expect(issue).toMatchObject({ severity: "error", autoFixable: false });
    expect(autoFixLintIssues(doc, profile, [issue!.id]).doc).toEqual(doc);
    expect(validateBlocksForTemplatePayload([invalid], "片段")).toContain("片段");
    expect(validateBlocksForTemplatePayload([table])).toBeNull();
  });

  it("copies sparse descriptors and rich matrices independently when inserting a snippet", () => {
    const [copy] = cloneBlocksWithFreshIds([table]) as Table[];
    expect(copy).toEqual({ ...table, id: copy.id });
    expect(copy.id).not.toBe(table.id);
    expect(copy.grid?.rows?.[0]).not.toBe(table.grid?.rows?.[0]);
    expect(copy.grid?.cells?.[0]).not.toBe(table.grid?.cells?.[0]);
    expect(copy.rowRuns?.[0][2][0]).not.toBe(table.rowRuns?.[0][2][0]);
  });
});
