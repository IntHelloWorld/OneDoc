import { describe, expect, it } from "vitest";
import type {
  PageRect, PrintedPage, StudioWordCell, StudioWordLine, StudioWordMapPage,
  StudioWordOwner, StudioWordPicture, WordMarkKind,
} from "../../../types/studioPageMap";
import { resolvePage } from "..";
import { findFragments, hitPage, pagePoint, sameScale } from "../targets";

const box = (x: number, y = 40, width = 10, height = 12): PageRect => ({ x,y,width,height });
const owner = (blockId: string, start: number, end: number): StudioWordOwner => ({
  blockId, childIndex: 0, zone: "editable", paragraphStart: start, paragraphEnd: end, marks: [],
});
function line(text: string, start = 0, y = 40): StudioWordLine {
  const end = start+text.length;
  return { ...box(10,y,140,15), text, start, end, owner: owner("p"+start,start,end),
    rectangle: 1, lineType: 0, story: 1 };
}
function printed(text: string, y = 40): PrintedPage {
  const glyphs = [...text].map((s,i) => ({ text:s,...box(10+i*10,y) })).filter(g => !!g.text.trim());
  return { width: 600, height: 800, glyphs, objects: [] };
}
function map(page: PrintedPage, lines: StudioWordLine[], extra: Partial<StudioWordMapPage> = {}) {
  return resolvePage({ pageNumber: 1, lines, cells: [], pictures: [], ...extra },page);
}

describe("logical Word targets", () => {
  it("joins repeated text by position, withholds overlapping claims and uses explicit UTF-16 offsets", () => {
    const p = printed("go");
    p.glyphs.push(...printed("go",65).glyphs);
    const lines = [line("go",3),line("go",110,65)];
    const targets = map(p,lines);
    expect(hitPage(targets,"text",{x:15,y:46},.5)?.start).toBe(3);
    expect(hitPage(targets,"text",{x:15,y:70},.5)?.start).toBe(110);
    expect(hitPage(map(p,[...lines,lines[0]]),"text",{x:15,y:46},.5)).toBeUndefined();
    expect(hitPage(map(printed("go go"),[lines[0]]),"text",{x:15,y:46},.5)).toBeUndefined();
    expect(hitPage(targets,"text",{x:19.75,y:46},.5)).toBeUndefined();
    const emoji = map(printed("🌙a"),[line("🌙a",12)]);
    expect(hitPage(emoji,"text",{x:15,y:46},.5)?.utf16).toEqual({ start:0, end:2 });
    expect(hitPage(emoji,"text",{x:25,y:46},.5)?.start).toBe(14);
    const combining = map(printed("e\u0301"),[line("e\u0301")]);
    expect(hitPage(combining,"text",{x:15,y:46},.5)).toBeUndefined();
  });

  it("keeps generated heading numbers measurable without conferring editable text offsets", () => {
    const numbered = line("1. Read");
    numbered.owner!.marks.push({ kind: "space", position: 2 });
    numbered.owner!.unit = { kind: "paragraph", ordinal: 0, generatedPrefix: 3, pictureCount: 0 };
    const view = map(printed(numbered.text), [numbered]);
    expect(hitPage(view, "paragraph", { x: 15, y: 42 }, .5)?.owner.unit?.generatedPrefix).toBe(3);
    const spans = view.fragments.filter(f => f.kind === "text" || f.kind === "mark");
    expect(spans.some(f => f.mark === "space")).toBe(true);
    expect(spans.some(f => f.kind === "text" && f.start === 3)).toBe(true);
    expect(spans.every(f => f.utf16 === undefined)).toBe(true);
  });

  it("returns all wraps of one paragraph without selecting siblings in the same logical block", () => {
    const first = line("a");
    const wrap = line("b",1,60);
    const sibling = line("c",2,80);
    first.owner = wrap.owner = owner("list",0,2);
    sibling.owner = { ...owner("list",2,3), childIndex: 1 };
    const view = map(printed(""),[first,wrap,sibling]);
    const selected = hitPage(view,"paragraph",{ x:14,y:43 },.5)!;
    expect(findFragments(view,selected).map(f => f.start)).toEqual([0,1]);
  });

  it("refuses unknown stories, generated numbers, omitted owners and discontinuous field positions", () => {
    const body = line("item");
    const p = printed("2.item");
    expect(hitPage(map(p,[body]),"text",{x:15,y:46},.5)).toBeUndefined();
    expect(hitPage(map(p,[body]),"text",{x:35,y:46},.5)?.start).toBe(0);
    for (const change of [{ story: 9 }, { owner: undefined }, { end: 10, owner: owner("p",0,10) }]) {
      expect(hitPage(map(p,[{...body,...change}]),"text",{x:35,y:46},.5)).toBeUndefined();
    }
    const field = { ...body, end: 20, owner: owner("p",0,20), positions: [0,-1,17,18] };
    const mapped = map(p,[field]);
    expect(hitPage(mapped,"text",{x:45,y:46},.5)).toBeUndefined();
    const target = hitPage(mapped,"text",{x:55,y:46},.5)!;
    expect(target.start).toBe(17);
    expect(target.utf16).toBeUndefined();
    expect(map(p,[{ ...field, positions:[0,1,1,2] }]).fragments.some(f => f.kind==="text")).toBe(false);
  });

  it("inspects a verified gap with local CP continuity without inferring a logical edit offset", () => {
    const span = { ...line("A B",20), positions: [20,21,22] };
    span.owner!.marks.push({ kind: "space", position: 21 });
    const pick = () => hitPage(map(printed("A B"),[span]),"mark",{ x:25, y:46 },.5);
    expect(pick()?.start).toBe(21);
    expect(pick()?.utf16).toBeUndefined();
    span.positions = [20,-1,22];
    expect(pick()).toBeUndefined();
  });

  it("does not select a glyph hidden by an unowned PDF image", () => {
    const page = printed("Abc");
    page.objects.push({ kind: "image", ...box(10,40,30,16) });
    expect(hitPage(map(page,[line("Abc")]),"text",{ x:15, y:46 },.5)).toBeUndefined();
  });

  it("withholds apparent gaps containing unmatched printed text or drawings", () => {
    const source = line("ABC DEF");
    source.owner!.marks.push({ kind: "space", position: 3 });
    const pick = (page: PrintedPage) => hitPage(map(page,[source]),"mark",{ x:45, y:46 },.5);
    expect(pick(printed("ABC DEF"))?.start).toBe(3);
    expect(pick(printed("ABCXDEF"))).toBeUndefined();
    const ink = printed("ABC DEF");
    ink.objects.push({ kind: "path", ...box(41,41,7,9) });
    expect(pick(ink)).toBeUndefined();
  });

  it("accepts only isolated space gaps with flanking evidence, without inventing structural tokens", () => {
    const text = "A B  C";
    const body = line(text);
    body.owner!.marks = [1,3,4].map(position => ({ kind:"space",position }));
    const targets = map(printed(text),[body]);
    expect(targets.fragments.filter(f => f.kind==="mark")).toHaveLength(1);
    expect(hitPage(targets,"mark",{x:25,y:46},.5)?.start).toBe(1);
    expect(hitPage(targets,"mark",{x:45,y:46},.5)).toBeUndefined();
    expect(hitPage(targets,"mark",{x:20.25,y:46},.5)).toBeUndefined();
    expect(map(printed("AB"),[body]).fragments.some(f=>f.mark)).toBe(false);
    const bare = line("a\tb\r");
    expect(map(printed("ab"),[bare]).fragments.some(f=>f.mark)).toBe(false);
    const kinds: WordMarkKind[] = ["paragraph","empty","tab","line","page","section","before"];
    for (const kind of kinds) {
      const r = line("\r");
      r.owner!.marks = [{kind,position:0}];
      const target = map(printed(""),[r]);
      expect(target.fragments.find(f=>f.mark===kind)?.hint).toBe(true);
      expect(hitPage(target,"mark",{x:15,y:45},.5)).toBeUndefined();
      expect(map(printed(""),[{...r,y:900}]).fragments).toEqual([]);
    }
  });

  it("separates table intervals from merged origins and refuses the whole uncertainty band", () => {
    const row = { ...line("row"),lineType:1 };
    const item: StudioWordCell = {
      ...box(10,40,64,30),story:1,start:100,end:101,text:"\r\x07",table:1,cell:1,
      row:1,col:1,span:2,rowSpan:2,owner:owner("table",100,101),
    };
    item.owner!.marks = [{kind:"cell",position:100}];
    const got = map(printed(""),[row],{cells:[item]});
    expect(hitPage(got,"table",{x:30,y:45},.5)?.kind).toBe("table");
    const center = hitPage(got,"cell",{x:50,y:55},.5)!;
    expect(center.cell).toMatchObject({row:1,col:1,span:2,rowSpan:2});
    expect(got.fragments.filter(f=>f.mark==="cell")).toHaveLength(1);
    expect(findFragments(got,center)).toEqual([center]);
    for (const x of [10,10.25,10.5,11,12,72,73.5,74]) {
      expect(hitPage(got,"cell",{x,y:55},.5)).toBeUndefined();
    }
    expect(hitPage(got,"cell",{x:14,y:55},.5)).toBe(center);
    expect(hitPage(got,"cell",{x:14,y:55},Infinity)).toBeUndefined();
    expect(hitPage(got,"cell",{x:14,y:55},3)).toBeUndefined();
    expect(hitPage(map(printed(""),[],{cells:[item,item]}),"cell",{x:50,y:55},.5)).toBeUndefined();
  });

  it("verifies individual centered images against their PDF object and clips floating drawings", () => {
    const page = printed("");
    page.objects = [{kind:"image",...box(230,120,140,50)},{kind:"path",...box(100,780,50,20)}];
    const inline: StudioWordPicture = {
      kind:"inline",story:1,start:2,end:3,owner:owner("i",2,3),centered:true,...box(230.5,120,140,50),
    };
    const floating: StudioWordPicture = {
      ...inline,kind:"floating",centered:false,...box(100,780,50,100),
    };
    const targets = map(page,[],{pictures:[inline,floating]});
    expect(hitPage(targets,"picture",{x:232,y:132},.5)?.start).toBe(2);
    expect(hitPage(targets,"picture",{x:120,y:798},.5)?.height).toBe(20);
    expect(map(page,[],{pictures:[{...inline,x:71}]}).fragments).toHaveLength(0);
    expect(map(page,[],{pictures:[inline,inline]}).fragments).toHaveLength(0);
    page.objects.push(page.objects[0]);
    expect(map(page,[],{pictures:[inline]}).fragments).toHaveLength(0);
  });

  it("uses the rendered page transform at different zooms and device scales", () => {
    const got = map(printed("A"),[line("A")]);
    for (const zoom of [.75,1,1.25]) {
      const view = { left:20,top:-10,generation:0,width:600*zoom,height:800*zoom,deviceScale:2 };
      const at = pagePoint(got,view,{x:20+zoom*15,y:-10+zoom*44})!;
      expect(hitPage(got,"text",at,at.rounding)?.start).toBe(0);
      expect(sameScale(view,{...view,top:5})).toBe(true);
      expect(sameScale(view,{...view,generation:1})).toBe(false);
      expect(pagePoint(got,{...view,deviceScale:0},{x:30,y:20})).toBeUndefined();
    }
  });
});
