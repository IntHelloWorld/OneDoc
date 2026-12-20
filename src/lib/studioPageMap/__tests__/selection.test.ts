import { describe, expect, it } from "vitest";
import type { StudioWordOwner } from "../../../types/studioPageMap";
import { resolvePage } from "..";
import { ParagraphRail } from "../selection";
import type { PageFragment, TargetMap } from "../targets";

function line(childIndex: number, start: number, end: number, y: number,
  overrides: Partial<StudioWordOwner> = {}): PageFragment {
  return {
    kind: "paragraph", x: 54, y, width: 240, height: 14, story: 1, start, end,
    owner: {
      blockId: "p" + childIndex, childIndex, paragraphStart: start, paragraphEnd: end,
      zone: "editable", marks: [], unit: { ordinal: childIndex, kind: "paragraph", pictureCount: 0 },
      ...overrides,
    },
  };
}

function map(pageNumber: number, ...fragments: PageFragment[]): TargetMap {
  return { pageNumber, width: 380, height: 600, images: [], owners: new Map(), fragments };
}

function at(rail: ParagraphRail, page: number, y: number) {
  return rail.hit(page, { x: -10, y }, .5, "rail")!;
}

describe("logical paragraph strip", () => {
  const blank = line(0, 0, 1, 22);
  const start = line(1, 1, 4, 550, { paragraphEnd: 9 });
  const end = line(1, 4, 9, 22, { paragraphStart: 1 });
  const after = line(3, 9, 12, 50, { unit: { ordinal: 2, kind: "paragraph", pictureCount: 0 } });
  const pages = [map(5, blank, start), map(6, end, after)];

  it("selects reverse, split and empty paragraphs, skipping only verified non-block XML nodes", () => {
    const rail = new ParagraphRail(pages);
    const a = at(rail,5,28);
    const b = at(rail,6,55);
    const range = rail.range(b, a)!;
    expect(range.editable).toBe(true);
    expect(range.units.map(u => u.owner.childIndex)).toEqual([0,1,3]);
    expect(range.anchor).toBe(b);
    expect(range.focus).toBe(a);
    const split = at(rail,6,28);
    expect(at(rail,5,555).unit).toBe(split.unit);
    expect(rail.range(split, split)?.units[0].pieces.map(p => p.pageNumber)).toEqual([5,6]);
    expect(rail.range(a, at(new ParagraphRail(pages),6,55))).toBeUndefined();
    expect(rail.range(a, { ...b })).toBeUndefined();
  });

  it("requires a whole table and keeps nested cell CPs out of row coverage", () => {
    const table = { ...line(0,0,5,70), kind: "table" as const };
    table.owner.unit!.kind = "table";
    table.owner.paragraphEnd = 15;
    const cell = { ...line(0,2,4,70), kind: "cell" as const };
    const maps = [map(2,table,cell),map(3,{ ...table, start: 5, end: 12 }),
      map(4,{ ...table, start: 12, end: 15 })];
    const rail = new ParagraphRail(maps);
    const point = rail.hit(2,{ x: 90, y: 77 },.5,"cell")!;
    expect(point.unit.kind).toBe("table");
    expect(rail.range(point,point)?.units[0].pieces).toHaveLength(3);
    expect(rail.range(point,at(rail,4,77))).toBeUndefined();
    const partial = new ParagraphRail(maps.slice(1));
    const p = at(partial,4,77);
    expect(partial.range(p,p)).toBeUndefined();
    expect(() => new ParagraphRail([maps[0],maps[2]])).toThrow(/连续/);
  });

  it("bridges only an independently verified spacing paragraph immediately after a compiled table", () => {
    const table: PageFragment = { ...line(0,0,3,20), kind: "table" };
    table.owner.unit = { kind: "table", ordinal: 0, pictureCount: 0, trailingSpacer: true };
    const next = line(2,4,8,55,{ unit: { ordinal: 1, kind: "paragraph", pictureCount: 0 } });
    const check = () => {
      const rail = new ParagraphRail([map(1,table,next)]);
      return rail.range(at(rail,1,25),at(rail,1,60));
    };
    expect(check()?.units.map(u => u.owner.childIndex)).toEqual([0,2]);
    next.owner.childIndex = 3;
    expect(check()).toBeUndefined();
    next.owner.childIndex = 2;
    table.owner.zone = next.owner.zone = "source";
    expect(check()).toBeUndefined();
    table.owner.zone = next.owner.zone = "editable";
    delete table.owner.unit.trailingSpacer;
    expect(check()).toBeUndefined();
  });

  it("requires every anchored picture, without extending the strip through unrelated lines", () => {
    const owner = line(0,0,8,60,{ unit: { kind: "paragraph", ordinal: 0, pictureCount: 2 } });
    const one = { ...owner, y: 140, kind: "picture" as const, end: 1 };
    const two = { ...one, start: 4, end: 5, y: 175 };
    for (const boxes of [[one], [one,one], [one,two]]) {
      const rail = new ParagraphRail([map(1,owner,...boxes)]);
      const point = at(rail,1,65);
      expect(at(rail,1,143)).toBeUndefined();
      const result = rail.range(point,point);
      if (boxes[1] === two) expect(result?.units[0].pieces[0].boxes).toEqual([owner,one,two]);
      else expect(result).toBeUndefined();
    }
  });

  it("does not manufacture a text target from Word's picture placeholder", () => {
    const row = line(0,0,2,60,{ unit: { kind: "picture", ordinal: 0, pictureCount: 1 } });
    const page = resolvePage({
      pageNumber: 1, lines: [{ ...row, lineType: 0, rectangle: 1, text: "/\r" }], cells: [], pictures: [],
    }, { width: 380, height: 600, glyphs: [{ x: 55,y: 60,width: 10,height: 10,text: "/" }], objects: [] });
    expect(page.fragments.map(f => f.kind)).toEqual(["paragraph"]);
    expect(new ParagraphRail([page]).units[0].complete).toBe(false);
  });

  it("keeps exact text endpoints distinct within one repeated paragraph and checks both offsets", () => {
    const paragraph = line(0,0,6,20);
    const left = { ...paragraph, kind: "text" as const, end: 1, width: 10, utf16: { start: 0, end: 1 } };
    const right = { ...left, start: 3, end: 4, x: 80, utf16: undefined };
    const rail = new ParagraphRail([map(1,paragraph,left,right)]);
    const hit = (x: number) => rail.hit(1,{ x,y: 25 },.5,"text")!;
    expect(rail.range(hit(58),hit(58))?.editable).toBe(true);
    const range = rail.range(hit(84),hit(58))!;
    expect(range.anchor.fragment?.start).toBe(3);
    expect(range.focus.fragment?.start).toBe(0);
    expect(range.editable).toBe(false);
    expect(hit(70)).toBeUndefined();
  });

  it("refuses edge rounding, collisions, CP gaps, omitted members and contradictory evidence", () => {
    const rail = new ParagraphRail([map(1,blank,line(1,1,2,30))]);
    for (const y of [22.2,30.1,33,44,NaN]) expect(at(rail,1,y)).toBeUndefined();
    for (const middle of [
      line(1,2,9,60), line(1,1,8,60), line(1,1,9,60,{ unit: undefined }),
      line(1,1,9,60,{ zone: "source" }),line(1,1,9,60,{ unit: { ordinal: 3, kind: "paragraph", pictureCount: 0 } }),
    ]) {
      const bad = new ParagraphRail([map(1,blank,middle,after)]);
      expect(bad.range(at(bad,1,26),at(bad,1,55))).toBeUndefined();
    }
  });

  it("shows structural boundaries and source ranges for inspection only", () => {
    for (const row of [line(1,1,3,60,{ zone: "source" }),
      line(1,1,3,60,{ unit: { ordinal: 1, kind: "boundary", pictureCount: 0 } })]) {
      const rail = new ParagraphRail([map(2,row)]);
      const point = at(rail,2,63);
      expect(rail.range(point,point)?.editable).toBe(false);
    }
  });
});
