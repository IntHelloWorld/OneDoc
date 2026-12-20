// @vitest-environment happy-dom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ParagraphRail } from "../../../lib/studioPageMap/selection";
import type { PageFragment, TargetMap } from "../../../lib/studioPageMap/targets";
import type { StudioDirectContent, StudioFieldOccurrence } from "../../../types/studioPageMap";
import { locateField } from "../directFieldLocation";
import { selectionPages, type RailWindow, type StudioWordPageState } from "../studioWordPages";
import { type Studio, useDirectStudioControls } from "../useDirectStudioControls";

vi.mock("../useStudioHistory", () => ({ useStudioWindowClose: () => "" }));
afterEach(cleanup);

const key = "f_" + "a".repeat(32);
const at: StudioFieldOccurrence = {
  key, occurrenceId: "o_" + "b".repeat(32), blockId: "host", start: 0, end: 2,
};
const definition = { key, label: "Name" };
const content: StudioDirectContent = {
  baseHash: "a".repeat(64),
  blocks: [
    { type:"paragraph", id:"before", runs:[{ text:"ab" }] },
    { type:"paragraph", id:"host", runs:[{ text:"ab" }] },
    { type:"paragraph", id:"after", runs:[{ text:"ab" }] },
  ],
  form: { definitions: [definition], occurrences: [at] },
};

// One paragraph split across pages 9 and 10. Page 10 alone lacks its first
// half. Other windows contain only an earlier block with identical text.
function print(start: number, snapshot = content): StudioWordPageState {
  const pages: RailWindow["pages"] = selectionPages(start,10).map(n => {
    const index = n < 9 ? 0 : 1;
    const begin = n === 10 ? 1 : 0;
    const line: PageFragment = {
      kind:"paragraph", x:10, y:10, width:50, height:12, story:1, start:begin, end:n === 9 ? 1 : 3,
      owner: {
        blockId:content.blocks[index].id, childIndex:index, paragraphStart:0, paragraphEnd:3,
        zone:"editable", marks:[], unit:{ ordinal:index, kind:"paragraph", pictureCount:0 },
      },
    };
    const glyph: PageFragment = {
      ...line, kind:"text", width:10, end:begin+1, utf16:{ start:begin,end:begin+1 },
    };
    const targets: TargetMap = {
      pageNumber:n,width:100,height:100,images:[],owners:new Map(),fragments:[line,glyph],
    };
    return {
      canvas:document.createElement("canvas"), targets,
      identity:{
        sessionId:"s",documentId:"doc",revision:start,fieldRevision:0,mode:"authoring",
        generation:"print-"+start,pageNumber:n,pageCount:10,engine:"word",outputId:start+"-"+n,
        inputSha256:"i",pdfSha256:"p",environmentSha256:"e",
        box:{ x:0,y:0,width:100,height:100,origin:"topLeft",rotation:0,userUnit:1 },
      },
    };
  });
  return {
    status:"ready", stale:false, page:pages[0], directContent:snapshot,
    railWindow:{ pages,rail:new ParagraphRail(pages.map(p => p.targets)) },
  };
}

it.each([1,10])("locates the original occurrence from page %i by its full host and both witnesses", async start => {
  const load = vi.fn(async (n: number) => print(n));
  const result = await locateField(print(start),at,load);
  expect(load).toHaveBeenCalled();
  expect(result?.range?.anchor.pageNumber).toBe(9);
  expect(result?.range?.focus.pageNumber).toBe(10);
  expect(result?.range?.anchor.fragment?.kind).toBe("text");
  expect(result?.range?.units[0].owner.blockId).toBe("host");
});

it("never reuses coordinates after navigation, unbinding or a stale refresh", async () => {
  const old = print(10);
  expect(await locateField(old,at,async () => undefined)).toBeUndefined();
  expect(await locateField(old,at,async () => print(9,{...content,baseHash:"b".repeat(64)}))).toBeUndefined();
  expect(await locateField(old,at,async () => print(9,{...content,form:undefined}))).toBeUndefined();
  expect(await locateField(old,{...at,start:1},async () => print(9))).toBeUndefined();
  const current = print(9);
  const load = vi.fn();
  expect((await locateField(current,at,load))?.state).toBe(current);
  expect(load).not.toHaveBeenCalled();
});

it("restores both the bound host and the exact prior edge in one history step", () => {
  const studio = { draft:{ name:"Draft" }, externalDirtyRef:{ current:false } } as Studio;
  const { result } = renderHook(() => useDirectStudioControls(studio,undefined,true).history);
  const anchor = { id:"host",index:1 };
  const edge = { type:"setFixed",edge:"prefix",index:0,id:"before",ids:["before"] } as const;
  act(() => result.current.commit(content,{...edge,ids:[...edge.ids]},{ ids:["before","before"],firstPage:9 }));
  const prior = result.current.changes;
  act(() => result.current.commit(content,{type:"remove",...anchor,unbindIds:[at.occurrenceId]}));
  expect(result.current.changes?.operations).toHaveLength(2);
  act(() => result.current.undo());
  expect(result.current.changes).toBe(prior);
  expect(result.current.restoreId).toBe("host");
  act(() => result.current.commit(content,{type:"unbind",...anchor,occurrenceId:at.occurrenceId}));
  expect(result.current.restoreId).toBe("host");
  expect(result.current.canRedo).toBe(false);
  expect(() => result.current.commit({...content,baseHash:"x"},{
    type:"editField",...anchor,occurrenceId:at.occurrenceId,definition,
  })).toThrow();
});
