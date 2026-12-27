import { describe, expect, it } from "vitest";
import { BUILTIN_STYLE_PRESETS } from "../../../presets/stylePresets";
import type { DocBlock, TableGrid } from "../../../types/document";
import type { TableLayout } from "../../../types/layouts";
import { blocksToOdXml, normalizeBlocksAgainstProfile, odXmlToBlocks } from "../../odxml";
import { editTableGrid, TableGridError } from "../../tableGrid";
import { cloneBlocksWithFreshIds, validateBlocksForTemplatePayload } from "../../templatePayload";
import { applyStyleOverrides, detectTemplateUpgradeConflicts, diffStyleToOverrides, validateStyleProfile } from "../overrides";
import { documentLayoutIssue } from "../paragraphLayouts";
import {
  automaticCellTextColor, resolveTableLayout, resolveTableStyles, validateTableLayouts, withTableLayout,
} from "../tableLayouts";

type Table = Extract<DocBlock, { type: "table" }>;
const layout: TableLayout = {
  id: "narrow-1", name: "窄表", widthTwips: 0, columnTwips: [1, 999],
  fixed: false, repeatHeader: true, compactAfter: false,
  margins: { top: 0, left: 160 },
  borders: { insideH: { size: 2, color: "auto" }, insideV: { size: 96 }, left: { size: 0 } },
  rowDefaults: {
    heightTwips: 640, heightRule: "atLeast", cantSplit: true,
    cell: {
      borders: { top: { size: 4, color: "#00ab12" }, left: { size: 6 } },
      margins: { right: 60 }, fill: "#001122", paragraphFill: "#ffeedd",
      autoSpaceDE: true, autoSpaceDN: false, wordWrap: false, overflowPunct: true,
    },
  },
  rows: [
    { row: 1, style: { heightTwips: 0, cantSplit: false, cell: {
      borders: { top: { size: 0 } }, fill: "none", wordWrap: true, margins: { left: 10 },
    } } },
    { row: 4095, style: { heightRule: "auto" } },
  ],
  cells: [
    { row: 1, col: 1, style: { paragraphFill: "none", margins: { left: 0 }, verticalAlign: "center" } },
    { row: 4095, col: 63, style: { align: "justify" } },
  ],
};
const base = BUILTIN_STYLE_PRESETS[0];
const profile = { ...base, tableLayouts: [layout] };
const table: Table = {
  type: "table", id: "t1", headers: [], rows: [["**literal**", ""]], grid: { layoutRef: layout.id },
};

describe("reusable table layouts", () => {
  it("resolves cell mark italic independently of complex-script emphasis", () => {
    const form: TableLayout = {
      id: "scripts", name: "Scripts",
      rowDefaults: { cell: { endMarkItalic: true, mark: { italicCs: "off", boldCs: "inherit" } } },
      cells: [{ row: 0, col: 1, style: { endMarkItalic: false } }],
    };
    expect(validateTableLayouts([form])).toBeNull();
    const styles = resolveTableStyles(form);
    expect(styles.cell(0, 0).endMarkItalic).toBe(true);
    expect(styles.cell(0, 1)).toMatchObject({
      endMarkItalic: false, mark: { italicCs: "off", boldCs: "inherit" },
    });
    for (const cell of [
      { endMarkItalic: "true" }, { endMarkItalic: null }, { endMarkItalic: 1 },
      { mark: { boldCs: false } }, { mark: { italicCs: null } }, { mark: { italicCs: "maybe" } },
    ]) {
      expect(validateTableLayouts([{ ...form, rowDefaults: { cell } }])).not.toBeNull();
    }
  });

  it("keeps a cell end highlight reset out of adjacent cells and visible text", () => {
    const form: TableLayout = {
      id: "marks", name: "Marks",
      cells: [{ row: 0, col: 1, style: { mark: { highlight: "none", sizeHalfPt: 28 } } }],
    };
    expect(validateTableLayouts([form])).toBeNull();
    const styles = resolveTableStyles(form);
    expect(styles.cell(0, 1).mark).toEqual({ highlight: "none", sizeHalfPt: 28 });
    expect(styles.cell(0, 0).mark).toBeUndefined();
    for (const highlight of [null, "NONE", "yellow", true, {}]) {
      expect(validateTableLayouts([{ ...form, rowDefaults: { cell: { mark: { highlight } } } }])).not.toBeNull();
    }
  });

  it("retains zero-width Word borders per edge and refuses conflicting suppression values", () => {
    const none = { size: 0, suppression: "none" } as const;
    const legacy = { size: 0, color: "#000000" };
    const form: TableLayout = {
      id: "edges", name: "Edges",
      borders: { insideH: none, insideV: legacy },
      rowDefaults: { cell: { borders: { top: none, bottom: legacy } } },
      rows: [{ row: 1, style: { cell: { borders: { top: legacy, bottom: none } } } }],
      cells: [{ row: 1, col: 0, style: { borders: { bottom: { size: 4 } } } }],
    };
    const updated = { ...base, tableLayouts: [form] };
    expect(validateStyleProfile(updated)).toBeNull();
    expect(applyStyleOverrides(base, diffStyleToOverrides(base, updated)).effective).toEqual(updated);
    const styles = resolveTableStyles(form);
    expect(styles.cell(0, 0).borders).toEqual({ top: none, bottom: legacy });
    expect(styles.cell(1, 1).borders).toEqual({ top: legacy, bottom: none });
    expect(styles.cell(1, 0).borders).toEqual({ top: legacy, bottom: { size: 4 } });
    for (const invalid of [
      ...[null, false, undefined, { none: null }, "nil", "None"].map(suppression => ({ size: 0, suppression })),
      { size: 2, suppression: "none" }, { suppression: "none" },
    ]) {
      for (const settings of [
        { borders: { insideH: invalid } },
        { rowDefaults: { cell: { borders: { bottom: invalid } } } },
        { cells: [{ row: 0, col: 0, style: { borders: { left: invalid } } }] },
      ]) expect(validateTableLayouts([{ ...form, ...settings }])).not.toBeNull();
    }
  });

  it("preserves placement, indentation and cell marks independently of visible runs", () => {
    const form: TableLayout = {
      id: "form", name: "Form", indentTwips: 31680,
      rowDefaults: { placement: "right", cell: { mark: { ascii: "Base", sizeHalfPt: 28 } } },
      rows: [{ row: 1, style: { placement: "center" } }],
      cells: [{ row: 1, col: 0, style: { mark: { eastAsia: "Other" } } }],
    };
    expect(validateTableLayouts([form])).toBeNull();
    const styles = resolveTableStyles(form);
    expect(styles.row(0).placement).toBe("right");
    expect(styles.row(1).placement).toBe("center");
    expect(styles.cell(1, 1).mark).toEqual({ ascii: "Base", sizeHalfPt: 28 });
    expect(styles.cell(1, 0).mark).toEqual({ eastAsia: "Other" });
    for (const invalid of [
      { indentTwips: null }, { indentTwips: -1 }, { indentTwips: 31681 },
      { rowDefaults: { placement: null } }, { rowDefaults: { placement: "justify" } },
      ...[null, {}, { ascii: "A,B" }, { sizeHalfPt: 401 }, { text: "not formatting" }]
        .map(mark => ({ rowDefaults: { cell: { mark } } })),
    ]) expect(validateTableLayouts([{ ...form, ...invalid }])).not.toBeNull();
  });

  it("keeps explicit role colors in layouts with automatic text contrast", () => {
    const style = { ...base, tableLayouts: [{ ...layout, autoTextColor: true }] };
    const color = style.typography.tableHeader.color;
    const first: Table = {
      ...table, headers: ["A", ""], headerRuns: [[{ text: "A", color }], []],
    };
    const { blocks } = normalizeBlocksAgainstProfile([first], style);
    expect(blocks[0]).toMatchObject({ headerRuns: first.headerRuns });
    expect(blocksToOdXml(blocks, { profile: style })).toContain(`color="${color}"`);
    expect(automaticCellTextColor({})).toBe("#000000");
    expect(automaticCellTextColor({ fill: "#123456" })).toBe("#FFFFFF");
    expect(automaticCellTextColor({ fill: "#123456", paragraphFill: "#EEEEEE" })).toBe("#000000");
    expect(automaticCellTextColor({ fill: "#123456", paragraphFill: "none" })).toBe("#FFFFFF");
  });

  it("only assigns independent width preferences to matching simple fixed grids", () => {
    const fixed = { ...layout, fixed: true, inheritAlignment: true, columnTwips: [500, 500], preferredCellTwips: [400, 600] };
    expect(validateTableLayouts([fixed])).toBeNull();
    expect(resolveTableLayout(table, [fixed])).toBe(fixed);
    for (const grid of [
      { rows: [{ row: 0, before: 1 }] },
      { cells: [{ row: 0, col: 0, colSpan: 2 }] },
      { cells: [{ row: 0, col: 0, rowSpan: 2 }] },
    ]) {
      expect(resolveTableLayout({ ...table, grid: { ...table.grid, ...grid } }, [fixed])).toBeUndefined();
    }
    for (const change of [
      { columnTwips: undefined }, { fixed: false }, { widthTwips: 1100 }, { autoTextColor: null },
      { inheritAlignment: "true" }, { inheritCellAlignment: "true" }, { inheritCellAlignment: null },
      ...[null, [500, 500], [400, 601], [1000], [0, 1000], [400, 600.1]].map(preferredCellTwips => ({ preferredCellTwips })),
    ]) expect(validateTableLayouts([{ ...fixed, ...change }])).not.toBeNull();
  });

  it("inherits spacing independently and keeps it after a cell edit and ODXML replay", () => {
    const spaced: TableLayout = {
      ...layout,
      inheritCellAlignment: true,
      rowDefaults: { cell: { beforeTwips: 10, afterTwips: 31680, line: { rule: "auto", value: 300 } } },
      rows: [{ row: 0, style: { cell: { beforeTwips: 0 } } }],
      cells: [{ row: 0, col: 1, style: { line: { rule: "exact", value: 560 } } }],
    };
    const style = { ...base, tableLayouts: [spaced] };
    expect(validateStyleProfile(style)).toBeNull();
    expect(applyStyleOverrides(base, diffStyleToOverrides(base, style)).effective).toEqual(style);
    const edited = editTableGrid(table, cell => cell.col === 1 ? [{ text: "Edit" }] : undefined);
    const replay = odXmlToBlocks(blocksToOdXml([edited], { profile: style })).blocks[0] as Table;
    expect(replay.rows[0][1]).toEqual("Edit");
    const named = resolveTableLayout(replay, style.tableLayouts);
    expect(named).toEqual(spaced);
    expect(resolveTableStyles(named!).cell(0, 1)).toMatchObject({
      beforeTwips: 0, afterTwips: 31680, line: { rule: "exact", value: 560 },
    });
    expect(resolveTableStyles(layout).cell(0, 1).line).toBeUndefined();
  });

  it("keeps whole-array overrides atomic and omits the last deleted definition from the profile", () => {
    expect(validateStyleProfile(profile)).toBeNull();
    expect(validateStyleProfile({ ...profile, tableLayouts: [] })).toContain("表格版式");
    const added = diffStyleToOverrides(base, profile);
    expect(added).toEqual({ "/tableLayouts": [layout] });
    const applied = applyStyleOverrides(base, added);
    expect(applied.effective).toEqual(profile);
    expect(applied.validationError).toBeNull();
    expect(applied.orphanPointers).toEqual([]);
    const removed = diffStyleToOverrides(profile, base);
    expect(removed).toEqual({ "/tableLayouts": [] });
    expect(detectTemplateUpgradeConflicts(profile, base, removed)).toEqual([]);
    const changed = { ...profile, tableLayouts: [{ ...layout, name: "新版" }] };
    expect(detectTemplateUpgradeConflicts(profile, changed, removed)).toMatchObject([
      { pointer: "/tableLayouts", overrideValue: [] },
    ]);
    expect(applyStyleOverrides(profile, removed).effective).toEqual(base);
    const nested = "/tableLayouts/0/widthTwips";
    expect(applyStyleOverrides(profile, { [nested]: 500 }).orphanPointers).toEqual([nested]);
    expect(applyStyleOverrides(profile, { "/tableLayouts": null }).validationError).toContain("表格版式");
    expect(profile.tableLayouts[0].widthTwips).toBe(0);
  });

  it("combines individual edges without reviving inherited color, zeros, false or removed fills", () => {
    const styles = resolveTableStyles(layout);
    expect(styles.row(0)).toMatchObject({ heightTwips: 640, cantSplit: true });
    expect(styles.row(1)).toMatchObject({ heightTwips: 0, heightRule: "atLeast", cantSplit: false });
    expect(styles.cell(1, 1)).toEqual({
      borders: { top: { size: 0 }, left: { size: 6 } }, margins: { top: 0, left: 0, right: 60 },
      fill: "none", paragraphFill: "none", verticalAlign: "center", wordWrap: true,
      autoSpaceDE: true, autoSpaceDN: false, overflowPunct: true,
    });
    expect(styles.cell(1, 0)).toMatchObject({ paragraphFill: "#ffeedd", margins: { left: 10 } });
    expect(styles.cell(2, 1)).toMatchObject({ fill: "#001122", margins: { left: 160 }, wordWrap: false });
    expect(styles.cell(4095, 63).align).toBe("justify");
    expect(documentLayoutIssue([table], profile)).toBeNull();
  });

  it("resolves the final mark weight independently and preserves explicit resets", () => {
    const definition: TableLayout = {
      ...layout,
      rowDefaults: { cell: { endMarkBold: true } },
      rows: [{ row: 1, style: { cell: { endMarkBold: false } } }],
      cells: [{ row: 1, col: 2, style: { endMarkBold: true } }],
    };
    expect(validateTableLayouts([definition])).toBeNull();
    const styles = resolveTableStyles(definition);
    expect(styles.cell(0, 2).endMarkBold).toBe(true);
    expect(styles.cell(1, 1).endMarkBold).toBe(false);
    expect(styles.cell(1, 2).endMarkBold).toBe(true);
    expect(resolveTableStyles(layout).cell(1, 2).endMarkBold).toBeUndefined();
  });

  it("rejects malformed or unbounded layout definitions and nested properties", () => {
    const minimal = { id: "x", name: "例" };
    const row = { row: 1, style: { cantSplit: false } };
    const cell = { row: 1, col: 0, style: { fill: "none" } };
    const list = Array.from({ length: 32 }, (_, i) => ({ ...minimal, id: String(i), fixed: false }));
    expect(validateTableLayouts(list)).toBeNull();
    expect(validateTableLayouts([{ ...minimal, name: "🟩".repeat(64), widthTwips: 31680 }])).toBeNull();
    for (const value of [
      null, [], {}, [null], [minimal], [layout, layout], [...list, layout],
      ...[
        { name: " " }, { name: " x" }, { name: "a\nb" }, { name: "x".repeat(65) },
        { id: "" }, { id: "a/b" }, { id: "a".repeat(65) }, { rawXml: "<x/>" },
        { widthTwips: null }, { widthTwips: -1 }, { widthTwips: 31681 }, { fixed: 0 },
        { repeatHeader: 1 }, { compactAfter: "false" }, { margins: [] }, { margins: {} },
        { margins: { insideH: 6 } }, { margins: { left: 0.1 } },
        ...[[], [0], [1.5], [-1], [1, 31680], Array(65).fill(1)].map(columnTwips => ({ columnTwips })),
        { borders: {} }, { borders: { bottom: null } }, { borders: { top: { color: "auto" } } },
        { borders: { top: { size: 1 } } }, { borders: { top: { size: 97 } } },
        { borders: { top: { size: 6, color: "none" } } }, { borders: { left: { size: 0, raw: true } } },
        { rowDefaults: {} }, { rowDefaults: { heightRule: "exactly" } }, { rowDefaults: { cantSplit: 0 } },
        ...[
          { endMarkBold: null }, { endMarkBold: "true" }, { endMarkBold: 1 },
          { beforeTwips: null }, { beforeTwips: -1 }, { afterTwips: 31681 }, { afterTwips: 1.5 },
          { line: null }, { line: ["exact", 560] }, { line: { rule: "exact" } },
          { line: { rule: "auto", value: 0 } }, { line: { rule: "exact", value: 31681 } },
          { line: { rule: "other", value: 1 } }, { line: { rule: "auto", value: 1, raw: true } },
          {}, { borders: { insideV: { size: 2 } } }, { margins: null }, { wordWrap: 1 },
          { fill: "#fff" }, { fill: "auto" }, { paragraphFill: "red" }, { fill: "#zzzzzz" },
          { align: "top" }, { verticalAlign: "left" }, { overflowPunct: null }, { innerXml: "" },
        ].map(cell => ({ rowDefaults: { cell } })),
        { rows: [] }, { rows: [row, row] }, { rows: [{ ...row, row: 4096 }] },
        { rows: [{ ...row, col: 0 }] }, { rows: [{ ...row, style: { cell: {} } }] },
        { cells: [] }, { cells: [cell, cell] }, { cells: [{ ...cell, col: 1 }, cell] },
        { cells: [{ ...cell, row: -1 }] }, { cells: [{ ...cell, col: 64 }] },
        { cells: [{ ...cell, name: "extra" }] }, { cells: [{ ...cell, style: { cantSplit: true } }] },
        { cells: Array.from({ length: 4097 }, (_, i) => ({ ...cell, row: i >> 6, col: i % 64 })) },
      ].map(change => [{ ...minimal, ...change }]),
    ]) expect(validateTableLayouts(value)).toContain("表格版式");
  });

  it("uses a single explicit reference to opt in to grid semantics and preserves detached edits", () => {
    const xml = '<od-doc><table data-grid="true" data-layout-ref="narrow-1"><tr><td>**literal**</td><td/></tr></table></od-doc>';
    const result = odXmlToBlocks(xml, { profile });
    expect(result.error).toBeUndefined();
    expect(result.warnings).toEqual([]);
    expect(result.blocks).toEqual([table]);
    expect(result.normalizedXml).toContain('<table data-layout-ref="narrow-1">');
    expect(odXmlToBlocks(result.normalizedXml).blocks).toEqual([table]);
    const cloned = cloneBlocksWithFreshIds([table])[0] as Table;
    expect(cloned.grid).not.toBe(table.grid);
    const edited = editTableGrid(cloned, cell => cell.col === 1 ? [{ text: "second" }] : undefined);
    expect(edited.grid).toEqual(table.grid);
    const unbound = withTableLayout(edited, "");
    expect(unbound.grid).toEqual({});
    expect(blocksToOdXml([unbound])).toContain('<table data-grid="true">');
    expect(resolveTableLayout(unbound, [layout])).toBeUndefined();
    expect(withTableLayout(unbound, layout.id)).toEqual(edited);
    expect(edited.colWidths).toBeUndefined();
  });

  it("validates references against logical width, preserves repairable reads and rejects invalid templates", () => {
    const merged = { ...table, grid: { ...table.grid, cells: [{ row: 0, col: 0, colSpan: 2 }] } };
    const xml = blocksToOdXml([merged]);
    expect(odXmlToBlocks(xml, { profile }).blocks).toEqual([merged]);
    expect(odXmlToBlocks(xml, { profile: base }).warnings).toContainEqual(expect.objectContaining({
      kind: "unresolved-table-layout", detail: layout.id,
    }));
    expect(odXmlToBlocks(xml, { profile: base }).blocks).toEqual([merged]);
    expect(validateBlocksForTemplatePayload([merged], "常用内容", base)).toContain(layout.id);
    expect(validateBlocksForTemplatePayload([merged], "常用内容", profile)).toBeNull();
    expect(resolveTableLayout(merged, [{ ...layout, columnTwips: [1000] }])).toBeUndefined();
    expect(resolveTableLayout(merged, [{ ...layout, columnTwips: undefined, widthTwips: 1 }])).toBeUndefined();
    expect(resolveTableLayout(merged, [{ ...layout, widthTwips: 1 }])).toBeDefined();
  });

  it("requires one valid reference on a top-level table and rejects forged structured grids", () => {
    for (const body of [
      '<table data-layout-ref=""/>', '<table data-layout-ref=" x"/>', '<table data-layout-ref/>',
      '<table data-layout-ref="x" DATA-LAYOUT-REF="y"/>', '<h1 data-layout-ref="x"/>',
      '<table><tr data-layout-ref="x"/></table>', '<div><table data-layout-ref="x"/></div>',
    ]) expect(odXmlToBlocks("<od-doc>" + body + "</od-doc>").error).toContain("data-layout-ref");
    expect(odXmlToBlocks('<od-doc><table data-layout-ref="x"/></od-doc>').error).toContain("行");
    for (const layoutRef of [null, {}, 0, "bad:id", "", " ".repeat(64)]) {
      const invalid = { ...table, grid: { layoutRef } as TableGrid };
      expect(() => blocksToOdXml([invalid])).toThrow(TableGridError);
      expect(() => normalizeBlocksAgainstProfile([invalid], profile)).toThrow(TableGridError);
      expect(validateBlocksForTemplatePayload([invalid])).toContain("版式");
    }
  });
});
