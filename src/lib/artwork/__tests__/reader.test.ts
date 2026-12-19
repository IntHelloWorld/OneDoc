import { describe, expect, it } from "vitest";
import { readDrawingDisplay } from "../reader";

function record(fn: number, ...words: number[]) {
  return [words.length + 3, 0, fn, ...words];
}

const origin = record(0x020b, 0, 0);
const extent = record(0x020c, 90, 160);
const rect = record(0x041b, 40, 60, 3, 2);
const eof = record(0);
const select = record(0x012d, 0);
const save = record(0x001e);
const restore = record(0x0127, -1);
const deleteObject = record(0x01f0, 0);
const start = record(0x0626, 15, 30, -1, -1, 4, ...Array(12).fill(0));
const note = record(0x0626, 15, 6, -1, -1, 1);
const bounds = record(0x0626, 15, 22, -1, -1, 0, -4, -1, 2, 0, 90, 0, 65, 0);
const pattern = record(
  0x0142, 5, 0, 40, 0, 8, 0, 8, 0, 1, 1, 0, 0, 32, 0, 0, 0, 0, 0, 0, 0, 0, 0,
  0xffff, 255, 0, 0, 1, 0, 2, 0, 4, 0, 8, 0, 16, 0, 32, 0, 64, 0, 128, 0
);
const fill = record(0x061d, 0x21, 0xf0, 30, 40, 2, 3);
const font = record(0x02fb, -25, 0, 0, 0, 400, 0, 0x8600, 4, 0x200,
  0xcecb, 0xe5cc, 0xaa00, ...Array(13).fill(0xaaaa));
const label = record(0x0a32, 7, 6, 3, 4, 3, 4, 80, 60, 0xd0d6, 0xff20, 24, 0, 8);

function file(slots: number, records: number[][]): Uint8Array {
  const place = [0xcdd7, 0x9ac6, 0, 0, 0, 160, 90, 96, 0, 0];
  const body = records.flat();
  const header = [1, 9, 0x0300, body.length + 9, 0, slots, Math.max(...records.map(r => r.length)), 0, 0];
  const all = [...place, place.reduce((a, b) => a ^ b), ...header, ...body];
  const bytes = new Uint8Array(all.length * 2);
  const view = new DataView(bytes.buffer);
  all.forEach((word, index) => view.setUint16(index * 2, word, true));
  return bytes;
}

function drawing(slots: number, ...records: number[][]): Uint8Array {
  return file(slots, [origin, extent, ...records, eof]);
}

function change(words: number[], index: number, value: number) {
  const copy = words.slice();
  copy[index] = value;
  return copy;
}

describe("standalone static WMF", () => {
  it("uses the exact byte view, removes comments and validates the window", () => {
    const raw = file(0, [start, origin, extent, bounds, note, rect, eof]);
    const padded = new Uint8Array(raw.length + 14).fill(255);
    padded.set(raw, 7);
    const display = readDrawingDisplay(padded.subarray(7, raw.length + 7));
    padded.fill(0);
    expect(display).toEqual({
      width: 160, height: 90, unitsPerInch: 96,
      commands: [{ op: "rectangle", rect: [2, 3, 60, 40] }],
    });
  });

  it("retains only the selected font attributes, Han text and per-character advances", () => {
    const input = drawing(1, font, select, save, record(0x0416, 70, 80, 3, 4),
      record(0x0209, 0, 0x0200), label, restore);
    expect(readDrawingDisplay(input).commands).toEqual([
      { op: "font", face: "simsun", height: -25, width: 0, weight: 400, charset: 134,
        outPrecision: 4, clipPrecision: 0, quality: 0, pitch: 2 },
      { op: "select", slot: 0 }, { op: "save" },
      { op: "clip", rect: [4, 3, 80, 70] },
      { op: "textColor", color: 0x02000000 },
      { op: "label", x: 6, y: 7, rect: [3, 4, 80, 60], text: "中 ", advances: [24, 8] },
      { op: "restore" },
    ]);
  });

  it("retains monochrome brush rows, PATCOPY, modes, geometry and object transitions", () => {
    const input = drawing(2, pattern, select, record(0x0107, 4, 0), fill,
      record(0x0102, 1, 0), record(0x0201, 0xffff, 255), record(0x0106, 2, 0),
      record(0x0324, 3, -3, 0, 25, 10, 90, 7), record(0x02fc, 1, 0, 0, 0),
      record(0x012d, 1), deleteObject, record(0x02fa, 0, 2, 0, 23, 0), select,
      record(0x0325, 2, 1, 2, 5, 6), record(0x0538, 2, 3, 3, 1, 2, 3, 4, 5, 6, 10, 2, 3, 4, 5, 6));
    expect(readDrawingDisplay(input).commands).toEqual([
      { op: "pattern", whiteFirst: true, rows: [1, 2, 4, 8, 16, 32, 64, 128] },
      { op: "select", slot: 0 }, { op: "stretchMode", value: 4 },
      { op: "patternFill", rect: [3, 2, 43, 32] },
      { op: "backgroundMode", value: 1 }, { op: "backgroundColor", color: 0xffffff },
      { op: "fillMode", value: 2 }, { op: "polygon", points: [[-3, 0], [25, 10], [90, 7]] },
      { op: "brush", invisible: true, color: 0 }, { op: "select", slot: 1 },
      { op: "delete", slot: 0 }, { op: "pen", invisible: false, width: 2, color: 23 },
      { op: "select", slot: 0 }, { op: "polyline", points: [[1, 2], [5, 6]] },
      { op: "polygons", paths: [[[1, 2], [3, 4], [5, 6]], [[10, 2], [3, 4], [5, 6]]] },
    ]);
  });

  it("rejects truncation, forged framing, duplicate EOF, arbitrary packages and oversized input", () => {
    const original = drawing(0, rect);
    for (let n = 0; n < original.length; n++) {
      expect(() => readDrawingDisplay(original.slice(0, n))).toThrow();
    }
    for (const index of [0, 6, 20, 22, 24, 26, 28, 32, 34, 38, 40, 42, 46, 56, 60]) {
      const bad = original.slice();
      bad[index] ^= 0x80;
      expect(() => readDrawingDisplay(bad)).toThrow();
    }
    for (const bad of [
      drawing(0, rect, eof), drawing(1, rect), drawing(0, origin, rect),
      file(0, [extent, origin, rect, eof]), file(0, [origin, extent, rect]),
      file(0, [origin, extent, rect, record(0, 0)]), drawing(0, record(0x00fe)),
      Uint8Array.of(0x50, 0x4b, 3, 4, ...Array(100).fill(0)), new Uint8Array(262146),
    ]) {
      expect(() => readDrawingDisplay(bad)).toThrow();
    }
  });

  it("rejects unrecognized escapes, misplaced comments and comment budgets", () => {
    for (const bad of [
      start, change(note, 3, 0), change(note, 4, 8), change(note, 5, 1), change(note, 7, 2),
      change(bounds, 8, -17), change(bounds, 12, 177), record(0x0626, 15, 4, 1, 2),
    ]) {
      expect(() => readDrawingDisplay(drawing(0, rect, bad))).toThrow();
    }
    expect(() => readDrawingDisplay(file(0, [note, origin, extent, rect, eof]))).toThrow();
    expect(() => readDrawingDisplay(file(0, [origin, note, extent, rect, eof]))).toThrow();
    expect(readDrawingDisplay(drawing(0, ...Array(64).fill(bounds), rect)).commands).toHaveLength(1);
    expect(() => readDrawingDisplay(drawing(0, ...Array(65).fill(note), rect))).toThrow();
    expect(() => readDrawingDisplay(file(0,
      [start, origin, extent, ...Array(63).fill(bounds), rect, eof]))).toThrow();
  });

  it("rejects unsupported bitmap, path, mode and pen encodings", () => {
    for (const bad of [
      change(pattern, 7, 7), change(pattern, 13, 1), change(pattern, 25, 3), change(pattern, 30, 1),
      record(0x02fa, 2, 1, 0, 0, 0), record(0x02fc, 0, 0, 0, 1),
    ]) {
      expect(() => readDrawingDisplay(drawing(1, bad, rect))).toThrow();
    }
    for (const bad of [
      change(fill, 3, 0x20), record(0x0f43), record(0x0324, 3, 1, 2),
      record(0x0538, 1, 3, 0, 0), record(0x0538, 17),
      record(0x0107, 2, 0), record(0x0102, 1, 1),
    ]) {
      expect(() => readDrawingDisplay(drawing(1, pattern, select, bad, rect))).toThrow();
    }
    expect(() => readDrawingDisplay(drawing(0, save, record(0x0127, 1), rect))).toThrow();
  });

  it("rejects unsupported text, lead/trail gaps, invalid padding DX and unknown fonts", () => {
    for (const bad of [
      change(label, 6, 2), change(label, 5, 1), change(label, 11, 0x4141),
      change(label, 11, 0xfad7), change(label, 11, 0xa1f8), change(label, 12, 0xffb0),
      change(label, 14, 1), change(label, 13, 0),
    ]) {
      expect(() => readDrawingDisplay(drawing(1, font, select, bad))).toThrow();
    }
    for (const bad of [change(font, 5, 12), change(font, 12, 0), change(font, 14, 0xaaaa)]) {
      expect(() => readDrawingDisplay(drawing(1, bad, rect))).toThrow();
    }
  });
});
