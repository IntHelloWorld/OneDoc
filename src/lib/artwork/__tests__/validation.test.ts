import { describe, expect, it } from "vitest";
import type { DrawingCommand, DrawingDisplay, ParagraphArtwork, WrapShape } from "../../../types/artwork";
import { parseParagraphArtwork, validateArtworkBudget, validateDrawingDisplay } from "../validation";

const shape: WrapShape = { xEmu: -1000, yEmu: 30, widthEmu: 400, heightEmu: 900, zIndex: 7 };
const wrap: ParagraphArtwork = { kind: "wrap", shapes: [shape, { ...shape, zIndex: 5 }] };
const rectangle: DrawingCommand = { op: "rectangle", rect: [0, 0, 50, 100] };
const font: DrawingCommand = {
  op: "font", face: "simsun", height: -20, width: 0, charset: 134, weight: 400,
  outPrecision: 4, clipPrecision: 0, quality: 0, pitch: 2,
};
const select: DrawingCommand = { op: "select", slot: 0 };
const label: DrawingCommand = {
  op: "label", x: 10, y: 3, rect: [0, 1, 25, 63], text: " 字 ", advances: [7, 19, 6],
};
const pen: DrawingCommand = { op: "pen", width: 2, color: 0, invisible: false };

function display(...commands: DrawingCommand[]): DrawingDisplay {
  return { width: 100, height: 120, unitsPerInch: 96, commands };
}

function inline(drawing: DrawingDisplay): ParagraphArtwork {
  return { kind: "inline", widthEmu: 300, heightEmu: 200, display: drawing };
}

function rejected(value: unknown) {
  expect(() => validateArtworkBudget([value as ParagraphArtwork])).toThrow();
  expect(() => parseParagraphArtwork(JSON.stringify(value))).toThrow();
}

describe("strict paragraph artwork", () => {
  it("accepts typed inline and ordered wrap artwork without changing their values", () => {
    const item = inline(display(font, select, label, rectangle));
    validateArtworkBudget([item, wrap]);
    expect(parseParagraphArtwork(JSON.stringify(item))).toEqual(item);
    expect(parseParagraphArtwork(JSON.stringify(wrap, null, 2))).toEqual(wrap);
  });

  it("rejects duplicate names even after unescaping and invalid integer tokens", () => {
    const json = JSON.stringify(wrap);
    for (const raw of [
      json.replace('"kind"', '"kind": "inline", "kind"'),
      json.replace('"kind"', '"\\u006bind": "wrap", "kind"'),
      json.replace('"xEmu"', '"xEmu":0, "x\\u0045mu"'),
      json.replace('"zIndex"', '"zIndex":1, "zIndex"   '),
    ]) {
      expect(() => parseParagraphArtwork(raw)).toThrow(/重复/);
    }
    for (const token of ["-0", "0.0", "7e0", "7.000000000000000001", "1e-999"]) {
      expect(() => parseParagraphArtwork(json.replace("-1000", token))).toThrow();
    }
    expect(() => parseParagraphArtwork("[".repeat(17) + "]".repeat(17))).toThrow(/嵌套/);
    expect(() => parseParagraphArtwork(json.padEnd(262145))).toThrow(/过大/);
    expect(() => parseParagraphArtwork('"' + "字".repeat(90_000) + '"')).toThrow(/过大/);
  });

  it("rejects misplaced fields, nullable or unknown data and invalid EMU geometry", () => {
    for (const item of [
      null, [], {}, { kind: "picture", src: "external" }, { ...wrap, display: null },
      { ...wrap, shapes: [] }, { ...wrap, shapes: [shape, shape, shape] },
      { ...inline(display(rectangle)), heightEmu: 0 },
      { ...inline(display(rectangle)), widthEmu: 20_116_801 },
      inline({ ...display(rectangle), commands: null } as unknown as DrawingDisplay),
      inline(display({ ...rectangle, bytes: "unknown" } as DrawingCommand)),
      inline(display({ op: "escape" } as unknown as DrawingCommand)),
      inline(display({ op: "save", link: "external" } as DrawingCommand, rectangle, { op: "restore" })),
    ]) rejected(item);
    for (const change of [
      { xEmu: -20_116_801 }, { yEmu: 20_116_801 }, { heightEmu: null }, { widthEmu: 3.5 },
      { zIndex: 2_147_483_648 }, { zIndex: -1 }, { style: "ignored" },
    ]) rejected({ kind: "wrap", shapes: [{ ...shape, ...change }] });
  });

  it("bounds state nesting, selected slots, allocation and permission to delete", () => {
    const del: DrawingCommand = { op: "delete", slot: 0 };
    const save: DrawingCommand = { op: "save" };
    const restore: DrawingCommand = { op: "restore" };
    for (const commands of [
      [select], [pen, select, del], [pen, del, del], [pen, del, select],
      [pen, select, save, pen, { op: "select", slot: 1 }, del, restore],
      [restore], [save], [...Array(9).fill(save), ...Array(9).fill(restore)],
      Array(33).fill(pen), [{ op: "patternFill", rect: rectangle.rect }],
    ]) rejected(inline(display(...commands, rectangle)));
    const valid = display(pen, del, font, select, save, pen, { op: "select", slot: 1 }, restore, label);
    expect(validateDrawingDisplay(valid).slots).toBe(2);
  });

  it("validates font, charset, character ownership, byte lengths and advance budgets", () => {
    for (const change of [
      { charset: 0 }, { face: "custom" }, { height: 0 }, { width: 513 }, { weight: 100 },
      { pitch: 1 }, { outPrecision: 0 }, { clipPrecision: 1 }, { quality: 255 },
    ]) rejected(inline(display({ ...font, ...change } as DrawingCommand, select, label)));
    rejected(inline(display(label)));
    for (const change of [
      { text: " A " }, { text: " 龘 " }, { text: " \t " }, { text: " \ufffd " },
      { text: "字".repeat(65), advances: Array(65).fill(1) },
      { text: " ".repeat(9), advances: Array(9).fill(1024) },
      { advances: [1, 2] }, { advances: [0, 2, 3] }, { advances: [1, 1025, 3] },
      { x: -1 }, { y: 121 }, { rect: [0, 0, 101, 1] },
    ]) rejected(inline(display(font, select, { ...label, ...change } as DrawingCommand)));
    rejected(inline(display(font, select, ...Array(65).fill(label))));
    const blank = { ...label, text: " ", advances: [30] };
    validateArtworkBudget([inline(display({ ...font, charset: 0 }, select, blank))]);
  });

  it("checks per-command geometry, mode and numeric bounds independently", () => {
    for (const command of [
      { ...pen, color: 0x01000000 }, { ...pen, invisible: 1 }, { ...pen, width: 257 },
      { op: "pattern", whiteFirst: true, rows: [0] },
      { op: "pattern", whiteFirst: false, rows: Array(8).fill(256) },
      { op: "fillMode", value: 4 }, { op: "stretchMode", value: 2 },
      { op: "clip", rect: [-1, 0, 1, 2] }, { op: "rectangle", rect: [2, 3, 2, 4] },
      { op: "polygon", points: [[1, 2], [3, 4]] },
      { op: "polyline", points: [[0, 0], [117, 120]] },
      { op: "polygons", paths: Array(17).fill([[0, 0], [1, 1], [2, 3]]) },
    ]) rejected(inline(display(command as DrawingCommand, rectangle)));
    const path: DrawingCommand = { op: "polyline", points: Array(2049).fill([-16, 136]) };
    validateArtworkBudget([inline(display(path))]);
    rejected(inline(display(path, path)));
  });

  it("charges scaled bounding boxes including hidden pen width and saved selection", () => {
    const drawing = display(
      { ...pen, width: 7, invisible: true }, select, { op: "save" },
      pen, { op: "select", slot: 1 }, rectangle, { op: "restore" },
      { op: "polygons", paths: [[[0, 1], [4, 6], [4, 1]], [[4, 2], [20, 3], [7, 1]]] }
    );
    drawing.unitsPerInch = 72;
    // (50+4,100+4) and (20+14,5+14) at 96/72, rounded up per axis.
    expect(validateDrawingDisplay(drawing).work).toBe(72 * 139 + 46 * 26);
    expect(validateDrawingDisplay(display(font, select, label)).work).toBe(25 * 62);
    const big = { ...display(rectangle), width: 8192, height: 8192 };
    rejected(inline({ ...big, unitsPerInch: 72 }));
    rejected(inline({ ...big, commands: [{ op: "rectangle", rect: [0, 0, 8192, 8192] }] }));
    validateArtworkBudget([inline({ ...big, commands: [{ op: "rectangle", rect: [0, 0, 8190, 8190] }] })]);
  });

  it("enforces independent document limits on wraps, displays, area and operation costs", () => {
    const item = inline(display(rectangle));
    validateArtworkBudget([...Array(64).fill(wrap), ...Array(8).fill(item)]);
    expect(() => validateArtworkBudget(Array(65).fill(wrap))).toThrow();
    expect(() => validateArtworkBudget(Array(9).fill(item))).toThrow();
    const large = inline({ ...display(rectangle), width: 8192, height: 8192 });
    expect(() => validateArtworkBudget([large, item])).toThrow();
    const fill: DrawingCommand = { op: "rectangle", rect: [0, 0, 1022, 1022] };
    const costly = inline({ ...display(...Array(64).fill(fill)), width: 1024, height: 1024 });
    validateArtworkBudget([costly, costly]);
    expect(() => validateArtworkBudget([costly, costly, item])).toThrow();
    rejected(inline(display()));
    rejected(inline(display(...Array(257).fill(rectangle))));
    const modes = Array(1020).fill({ op: "backgroundMode", value: 1 });
    validateArtworkBudget([inline(display(...modes, rectangle))]);
    rejected(inline(display(...modes, rectangle, rectangle)));
  });
});
