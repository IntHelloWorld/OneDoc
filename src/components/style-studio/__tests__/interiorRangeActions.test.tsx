// @vitest-environment happy-dom
import { StrictMode } from "react";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hasAssignableHosts, hasRangeHosts, type RailRange, type RailUnit } from "../../../lib/studioPageMap/selection";
import { BUILTIN_STYLE_PRESETS } from "../../../presets/stylePresets";
import type { StudioRangeImpact, StudioRangeReply, StudioRangeRequest } from "../../../types/studioCompare";
import type { StudioDirectContent } from "../../../types/studioPageMap";
import { InteriorRangeActions } from "../InteriorRangeActions";
import { checkImpact, interiorPlan, validateStudioOwners } from "../interiorRangePlan";
import { examplePlan } from "../directExamplePlan";
import { fieldLocations } from "../directFieldPlan";
import { fixedGrid } from "../directCellPlan";
import { locations } from "../DirectStructure";
import { useDirectStudioControls, type Studio } from "../useDirectStudioControls";

const review = vi.hoisted(() => vi.fn<(request:StudioRangeRequest) => Promise<StudioRangeReply>>());
vi.mock("../../../lib/tauri", async original => ({
  ...await original<typeof import("../../../lib/tauri")>(),reviewStudioRange:review,
}));
const left = "r_"+"1".repeat(32), fixed = "r_"+"2".repeat(32), right = "r_"+"3".repeat(32);
const key = "f_"+"4".repeat(32);
const source = {
  sessionId:"studio",generation:"one",revision:3,inputSha256:"d".repeat(64),
  directDraft:{ effectiveProfile:BUILTIN_STYLE_PRESETS[0] },
};
const masterRevision = "e".repeat(64);
const original:StudioDirectContent = {
  baseHash:"a".repeat(64),
  blocks:[
    { type:"paragraph",id:"a",runs:[{ text:"Narrative" }] },
    { type:"heading",id:"b",level:1,text:"Work packages" },
    { type:"paragraph",id:"c",runs:[{ text:"Required directions" }] },
    { type:"table",id:"d",grid:{},headers:[],rows:[["Entry"]] },
    { type:"paragraph",id:"e",runs:[{ text:"More entries" }] },
  ],
  form:{ definitions:[{ key,label:"Name" }],occurrences:[
    { occurrenceId:"one",key,blockId:"a",start:0,end:1 },
    { occurrenceId:"two",key,blockId:"c",start:0,end:1 },
  ] },
};
const locked:StudioDirectContent = { ...original, owners:[
  { id:left,fixed:false,blockIds:["a"] },
  { id:fixed,fixed:true,blockIds:["b","c"] },
  { id:right,fixed:false,blockIds:["d","e"] },
] };
const fix:StudioRangeImpact = {
  revision:{ masterRevision,generation:3 },retiredOwnerIds:[],singleWritableSpan:false,
  tableIds:["d"],sectionIds:[],anchorIds:[],occurrenceIds:["one","two"],
  moves:["b","c","d","e"].map((blockId,index) => ({
    blockId,fromOwner:left,toOwner:index<2 ? fixed : right,wasFixed:false,nowFixed:index<2,
  })),
};
const release:StudioRangeImpact = {
  ...fix,singleWritableSpan:true, retiredOwnerIds:[fixed,right],
  moves:fix.moves.map(m => ({ ...m,fromOwner:m.toOwner,toOwner:left,wasFixed:m.nowFixed,nowFixed:false })),
};
const resize:StudioRangeImpact = {
  ...fix,occurrenceIds:[],moves:[{ blockId:"d",fromOwner:right,toOwner:fixed,wasFixed:false,nowFixed:true }],
};
function range(content:StudioDirectContent,a:number,b:number):RailRange {
  const first = Math.min(a,b);
  const units = content.blocks.slice(first,Math.max(a,b)+1).map((block,i):RailUnit => ({
    complete:true,pieces:[],kind:block.type === "table" ? "table" : "paragraph",
    owner:{
      childIndex:first+i,blockId:block.id,zone:"editable",paragraphStart:i,paragraphEnd:i+1,marks:[],
      unit:{ ordinal:first+i,pictureCount:0,kind:block.type === "table" ? "table"
        : block.type === "section_break" ? "boundary" : "paragraph" },
    },
  }));
  return { units,anchor:{ unit:units[a-first],pageNumber:1 },focus:{ unit:units[b-first],pageNumber:1 },editable:true };
}

beforeEach(() => {
  review.mockReset().mockImplementation(async ({ action }) => {
    if (action.type === "confirm") return { type:"confirmed",receipt:"applied" };
    if (action.type === "cancel") return { type:"cancelled" };
    return { type:"review",reviewId:"review",impact:action.type === "fix" ? fix : action.type === "resize" ? resize : release };
  });
});
afterEach(cleanup);

function show(content = original,start = 2,end = 1) {
  const commit = vi.fn();
  const canAssign = vi.fn(() => true);
  const editor = { content,rangeSource:source,disabled:false,commit };
  const selection = range(content,start,end);
  const ui = render(<StrictMode><InteriorRangeActions editor={editor}
    feedback={{ selection,assignable:true,canAssign }} /></StrictMode>);
  return { ...ui,selection,commit,canAssign };
}
function click(name:string) { fireEvent.click(screen.getByTestId("studio-interior-"+name)); }

describe("verified interior ranges", () => {
  it("shows all moved hosts in master order and preserves both gesture endpoints after approval", async () => {
    const { commit } = show();
    click("fix");
    await screen.findByText("Required directions");
    expect(screen.getByTestId("studio-interior-review").textContent).toContain("关联填写位置 2");
    expect(screen.getByText(/Name · 第 1 项/)).toBeTruthy();
    expect(screen.getByText(/Name · 第 3 项/)).toBeTruthy();
    expect(screen.getByText(/整张表格（1 行）/)).toBeTruthy();
    expect(commit).not.toHaveBeenCalled();
    expect(review).toHaveBeenCalledExactlyOnceWith({ ...source,action:{ type:"fix",ids:["b","c"] } });
    click("confirm");
    await waitFor(() => expect(commit).toHaveBeenCalledExactlyOnceWith({ type:"applyRange",receipt:"applied" },["c","b"]));
    expect(review).toHaveBeenLastCalledWith({ ...source,action:{ type:"confirm",reviewId:"review",impact:fix } });
    expect(review).toHaveBeenCalledTimes(2);
  });

  it("requires an overlapping resize or exact release and discloses the last merge", async () => {
    const { commit } = show(locked,1,2);
    click("release");
    await screen.findByText(/仅余一处正文/);
    expect(screen.getByText(/合并后不再独立/)).toBeTruthy();
    expect(review).toHaveBeenCalledExactlyOnceWith({ ...source,action:{ type:"release",ownerId:fixed,ids:["b","c"] } });
    click("cancel");
    expect(review).toHaveBeenLastCalledWith({ ...source,action:{ type:"cancel",reviewId:"review" } });
    expect(commit).not.toHaveBeenCalled();
    cleanup();
    const next = show(locked,3,1);
    click("resize");
    await screen.findByText(/整张表格（1 行）/);
    expect(review).toHaveBeenLastCalledWith({ ...source,action:{ type:"resize",ownerId:fixed,ids:["b","c","d"] } });
    click("confirm");
    await waitFor(() => expect(next.commit).toHaveBeenCalledOnce());
  });

  it("explicitly rejects an unrepresentable single span and retains both owners", async () => {
    const { commit } = show(locked,1,2);
    click("release");
    await screen.findByText(/仅余一处正文/);
    review.mockRejectedValueOnce("[OD_PROTECTED] 不能另存为单正文");
    click("confirm");
    expect((await screen.findByRole("alert")).textContent).toContain("OD_PROTECTED");
    expect(commit).not.toHaveBeenCalled();
    expect(screen.getByTestId<HTMLButtonElement>("studio-interior-confirm").disabled).toBe(true);
    expect(locked.owners).toHaveLength(3);
  });

  it("treats a retired handle as released only during cleanup and reports other errors", async () => {
    const report = vi.spyOn(console,"error").mockImplementation(() => {});
    try {
      show();
      click("fix");
      await screen.findByText("Required directions");
      review.mockRejectedValueOnce("[OD_PROTECTED] Protected");
      click("confirm");
      expect((await screen.findByRole("alert")).textContent).toContain("OD_PROTECTED");
      review.mockRejectedValueOnce("[STUDIO_PAGE_STALE] retired");
      click("cancel");
      await waitFor(() => expect(review).toHaveBeenCalledTimes(3));
      expect(report).not.toHaveBeenCalled();
      click("fix");
      await screen.findByText("Required directions");
      const failure = Error("native transport failed");
      review.mockRejectedValueOnce(failure);
      cleanup();
      await waitFor(() => expect(report).toHaveBeenCalledWith(failure));
      expect(report).toHaveBeenCalledTimes(1);
    } finally {
      report.mockRestore();
    }
  });

  it("requires reselection on a stale revision and never reuses the old decision", async () => {
    const { commit } = show();
    click("fix");
    await screen.findByText("Required directions");
    review.mockRejectedValueOnce("[STUDIO_PAGE_STALE] generation");
    click("confirm");
    expect((await screen.findByRole("alert")).textContent).toContain("重新选择");
    click("cancel");
    expect(screen.queryByTestId("studio-interior-fix")).toBeNull();
    expect(commit).not.toHaveBeenCalled();
  });

  it("checks the gesture again after native confirmation and retires late cancelled reviews", async () => {
    const { commit,canAssign } = show();
    click("fix");
    await screen.findByText("Required directions");
    review.mockImplementationOnce(async () => {
      canAssign.mockReturnValue(false);
      return { type:"confirmed",receipt:"stale" };
    });
    click("confirm");
    await screen.findByRole("alert");
    expect(commit).not.toHaveBeenCalled();
    cleanup();
    let finish!: (reply:StudioRangeReply) => void;
    review.mockReturnValueOnce(new Promise(done => { finish = done; }));
    show();
    click("fix");
    await waitFor(() => expect(review).toHaveBeenCalledTimes(3));
    click("cancel");
    finish({ type:"review",reviewId:"late",impact:fix });
    await waitFor(() => expect(review).toHaveBeenLastCalledWith({ ...source,action:{ type:"cancel",reviewId:"late" } }));
  });

  it("rejects partial hosts, changed ownership, omitted objects and missing linked occurrences", () => {
    validateStudioOwners(locked);
    const broken = structuredClone(locked);
    broken.owners![1].blockIds.reverse();
    expect(() => validateStudioOwners(broken)).toThrow();
    const partial = range(original,1,2);
    partial.units[0].owner.blockId = "changed";
    expect(interiorPlan(original,partial)).toHaveProperty("issue");
    const edit = { type:"fix" as const,ids:["b","c"] };
    for (const bad of [{ tableIds:[] },{ occurrenceIds:["two"] },{ singleWritableSpan:true },
      { moves:fix.moves.slice(1) },{ retiredOwnerIds:[fixed] },{ moves:[...fix.moves].reverse() }]) {
      expect(() => checkImpact(original,edit,{ ...fix,...bad })).toThrow();
    }
    expect(interiorPlan(original,range(original,0,1))).toBeUndefined();
    expect(interiorPlan(locked,range(locked,0,0))).toHaveProperty("issue");
  });

  it("includes a verified section only in an explicit strip decision and protects the resulting contents", () => {
    const content = structuredClone(locked);
    content.blocks[1] = { id:"b",type:"section_break",breakType:"nextPage" };
    const selection = range(content,1,2);
    expect(hasAssignableHosts(selection,content)).toBe(false);
    expect(hasRangeHosts(selection,content)).toBe(true);
    expect(interiorPlan(content,selection)).toHaveProperty("edit.type","release");
    expect(examplePlan(content,selection).requests).toEqual([]);
    expect(locations(content,content.blocks).map(b => b.id)).toEqual(["a","d","e"]);
    expect(fieldLocations(content)[0].rows[1].location).toContain("中间固定");
    checkImpact(content,{ type:"release",ownerId:fixed,ids:["b","c"] },{ ...release,sectionIds:["b"] });
    content.owners![1].blockIds.push("d");
    content.owners![2].blockIds.shift();
    expect(fixedGrid(content,{ index:3,block:content.blocks[3] })).toBe(true);
    expect(examplePlan(content,range(content,3,3)).requests).toEqual([]);
  });

  it("undoes a receipt in one step and preserves its original position across a later text edit", () => {
    const studio = { draft:source.directDraft.effectiveProfile,externalDirtyRef:{ current:false } } as Studio;
    const { result } = renderHook(() => useDirectStudioControls(studio,undefined,true).history);
    const restored = { ids:["c","b"] as const,firstPage:3 };
    const receipt = { type:"applyRange",receipt:"confirmed" } as const;
    act(() => result.current.commit(original,receipt,restored));
    act(() => result.current.commit(locked,{ type:"update",id:"a",index:0,block:locked.blocks[0] }));
    expect(result.current.changes?.operations[0]).toEqual(receipt);
    act(() => result.current.undo());
    expect(result.current.changes?.operations).toEqual([receipt]);
    act(() => result.current.undo());
    expect(result.current.changes).toBeUndefined();
    expect(result.current.restoreRange).toEqual(restored);
    act(() => result.current.redo());
    expect(result.current.changes?.operations).toEqual([receipt]);
  });
});
