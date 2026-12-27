// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RailRange, RailUnit } from "../../../lib/studioPageMap/selection";
import type { StudioDirectContent, StudioDirectOperation } from "../../../types/studioPageMap";
import { DirectExampleActions } from "../DirectExampleActions";
import { checkNativeExamples, examplePlan, retainedExamples, validateExamples, validateNativeExampleOperation } from "../directExamplePlan";
import { fixedRangePlan } from "../fixedRangePlan";

function sample(): StudioDirectContent {
  const key = "f_"+"a".repeat(32);
  return {
    baseHash:"b".repeat(64),
    blocks:[
      { id:"cover", type:"title", text:"Cover" },
      { id:"chapter", type:"heading", level:2, text:"Private chapter" },
      { id:"proof", type:"paragraph", runs:[{ text:"Private name" }] },
      { id:"image", type:"image", src:"data:image/png;base64,AAAA" },
      { id:"table", type:"table", grid:{}, headers:["Name"], rows:[["Live"]] },
    ],
    protection:{ prefixIds:["cover","chapter"],suffixIds:[],editableFieldKeys:[] },
    form:{
      definitions:[{ key, label:"作者", initial:"Private initial" }],
      occurrences:[
        { key, blockId:"proof", start:0,end:12, occurrenceId:"o_"+"b".repeat(32) },
        { key, blockId:"table", start:0,end:4, cell:{row:1,col:0}, occurrenceId:"o_"+"c".repeat(32) },
      ],
    },
  };
}

function range(content: StudioDirectContent, index: number, end: number): RailRange {
  const units = content.blocks.slice(index,end).map((b,i): RailUnit => ({
    owner:{ blockId:b.id, zone:"editable", childIndex:index+i, marks:[], paragraphStart:i, paragraphEnd:i+1,
      unit:{ ordinal:index+i, pictureCount:Number(b.type === "image"),
        kind:b.type === "table" ? "table" : b.type === "image" ? "picture" : b.type === "page_break" ? "boundary" : "paragraph" } },
    kind:b.type === "table" ? "table" : "paragraph", pieces:[], complete:true,
  }));
  return { units, anchor:{ unit:units.at(-1)!,pageNumber:2 }, focus:{ unit:units[0],pageNumber:1 }, editable:false };
}

function click(key: string) {
  fireEvent.click(screen.getByTestId("studio-example-"+key));
}

afterEach(cleanup);

function nativeRegions(): StudioDirectContent {
  const shared = "data:image/png;base64,BBBB";
  return {
    baseHash:"e".repeat(64), nativeFixed:true, exampleIds:["private"],
    blocks:[
      { id:"text", type:"paragraph", runs:[{ text:"Sample" }] },
      { id:"private", type:"image", src:"data:image/png;base64,AAAA" },
      { id:"shared", type:"image", src:shared },
      { id:"page", type:"page_break" },
      { id:"prompt", type:"paragraph", runs:[{ text:"Fixed prompt" }] },
      { id:"label", type:"paragraph", runs:[{ text:"Fixed label" }] },
      { id:"live", type:"image", src:shared },
      { id:"form", type:"table", grid:{}, headers:[], rows:[["Retained"]] },
    ],
    owners:[["text","private","shared","page"],["prompt","label"],["live","form"]].map((blockIds,i) =>
      ({ id:"r_"+String(i+1).repeat(32), fixed:i === 1, blockIds })),
  };
}

describe("native example permissions", () => {
  it("marks a mixed region by whole blocks including private and shared pictures and a break", () => {
    const content = nativeRegions();
    const commit = vi.fn();
    render(<DirectExampleActions editor={{ content,commit,disabled:false }}
      feedback={{ selection:range(content,0,4),assignable:true,canAssign:() => true }} />);
    click("mark");
    expect(screen.getAllByAltText("所选示例图片")).toHaveLength(2);
    expect(screen.getByText(/相同图片仍会保留/)).toBeTruthy();
    click("confirm");
    const ids = ["text","private","shared","page"];
    const op: StudioDirectOperation = { type:"setExamples",action:"mark",index:0,id:"text",ids,unlockIds:[],unbindIds:[] };
    expect(commit).toHaveBeenCalledExactlyOnceWith(op,["page","text"]);
    const marked = { ...content,exampleIds:ids };
    const changes = { baseHash:content.baseHash, operations:[op] };
    validateExamples(marked);
    validateNativeExampleOperation(content,op);
    checkNativeExamples(marked,content.exampleIds,changes);
    expect(retainedExamples(content.exampleIds,changes)).toBe(4);
    expect(() => checkNativeExamples({ ...marked,exampleIds:["text","private","page","live"] },content.exampleIds,changes)).toThrow();
    expect(examplePlan(marked,range(marked,6,8)).requests[0].ids).toEqual(["live","form"]);
    validateExamples({ ...marked,exampleIds:[...ids,"form"] });
    expect(content.exampleIds).toEqual(["private"]);
  });

  it("restores a marked range without granting any destructive or linked command", () => {
    const content = nativeRegions();
    const selection = range(content,1,2);
    const commit = vi.fn();
    render(<DirectExampleActions editor={{ content,commit,disabled:false }}
      feedback={{ selection,assignable:true,canAssign:() => true }} />);
    expect(screen.getAllByRole("button")).toHaveLength(1);
    expect(screen.getByRole("button",{ name:"恢复为初始内容" })).toBeTruthy();
    click("restore");
    click("confirm");
    const op = examplePlan(content,selection).requests[0];
    expect(commit).toHaveBeenCalledExactlyOnceWith(op,["private","private"]);
    expect(op.action).toBe("restore");
    validateNativeExampleOperation(content,op);
    for (const invalid of [
      { action:"neutral" as const }, { action:"remove" as const }, { action:"mark" as const },
      { unlockIds:["private"] }, { unbindIds:["field"] }, { index:0 }, { id:"live" },
      { ids:[] }, { ids:["private","page"] }, { ids:["private","shared"] },
    ]) expect(() => validateNativeExampleOperation(content,{ ...op,...invalid })).toThrow();
  });

  it("never converts fixed owners, linked fields, mixed owners, stale or incomplete units", () => {
    const content = nativeRegions();
    for (const [start,end] of [[4,5],[3,6],[1,7]]) {
      const selected = range(content,start,end);
      expect(examplePlan(content,selected).requests).toEqual([]);
      const ids = selected.units.map(unit => unit.owner.blockId);
      expect(() => validateNativeExampleOperation(content,{
        type:"setExamples",action:"mark",index:start,id:ids[0],ids,unlockIds:[],unbindIds:[],
      })).toThrow();
    }
    expect(() => validateExamples({ ...content,exampleIds:["prompt"] })).toThrow();
    const single = { ...sample(),nativeFixed:true };
    expect(examplePlan(single,range(single,1,2)).requests).toEqual([]);
    expect(examplePlan(single,range(single,2,3)).requests).toEqual([]);
    const stale = range(content,0,4);
    stale.units[2].owner.blockId = "live";
    expect(examplePlan(content,stale).requests).toEqual([]);
    const partial = range(content,0,4);
    const units = partial.units.map((unit,i) => i === 2 ? { ...unit,complete:false } : unit);
    expect(examplePlan(content,{ ...partial,units }).requests).toEqual([]);
  });
});

describe("example-only range editing", () => {
  it("reviews locks and affected linked values and rejects stale confirmations before a single history step", () => {
    const content = sample();
    const selection = range(content,1,4);
    const commit = vi.fn();
    const canAssign = vi.fn(() => true);
    const editor = { content, commit, disabled:false, onOpenChange:vi.fn() };
    render(<DirectExampleActions editor={editor} feedback={{ selection, assignable:true, canAssign }} />);
    click("mark");
    expect(screen.getByText("解除固定")).toBeTruthy();
    expect(screen.getByText(/解除填写位置.*作者/)).toBeTruthy();
    expect(screen.getByText(/清空关联初值/)).toBeTruthy();
    expect(screen.getByAltText("所选示例图片")).toBeTruthy();
    click("cancel");
    expect(editor.onOpenChange.mock.calls).toEqual([[true],[false]]);
    click("mark");
    canAssign.mockReturnValueOnce(false);
    click("confirm");
    expect(screen.getByRole("alert").textContent).toContain("重新选择");
    expect(commit).not.toHaveBeenCalled();
    click("cancel");
    click("mark");
    click("confirm");
    expect(commit).toHaveBeenCalledExactlyOnceWith({
      type:"setExamples", action:"mark", index:1,id:"chapter", ids:["chapter","proof","image"],
      unlockIds:["chapter"], unbindIds:["o_"+"b".repeat(32)],
    },["image","chapter"]);
  });

  it.each(["restore","neutral","remove"])("offers %s only for complete sample ranges", action => {
    const content: StudioDirectContent = { ...sample(), exampleIds:["proof","image","table"], form:undefined };
    const selection = range(content,2,5);
    const commit = vi.fn();
    render(<DirectExampleActions editor={{ content, commit, disabled:false }}
      feedback={{ selection, assignable:true, canAssign:() => true }} />);
    expect(screen.queryByTestId("studio-example-mark")).toBeNull();
    expect(fixedRangePlan(content,selection).choices).toEqual([]);
    click(action);
    click("confirm");
    expect(commit).toHaveBeenCalledExactlyOnceWith({
      type:"setExamples", action,index:2,id:"proof",ids:["proof","image","table"],unlockIds:[],unbindIds:[],
    },["table","proof"]);
  });

  it("rejects hidden, out-of-order and duplicate members, stale hosts, and holes in a fixed prefix", () => {
    const content = sample();
    for (const exampleIds of [[],["missing"],["table","image"],["image","image"],["chapter"],["proof"]]) {
      expect(() => validateExamples({ ...content, exampleIds })).toThrow();
    }
    validateExamples({ ...content, exampleIds:["image"] });
    expect(examplePlan(content,range(content,0,1)).issue).toContain("解除固定");
    const bad = range(content,1,4);
    bad.units[1].owner.blockId = "other";
    expect(examplePlan(content,bad).requests).toEqual([]);
    const partial = range(content,1,4);
    partial.units[2].owner.unit!.pictureCount = 0;
    expect(examplePlan(content,partial).requests).toEqual([]);
  });

  it("computes retention disclosure from the pinned selection and undoable changes even off the current page", () => {
    const content = sample();
    const mark = examplePlan(content,range(content,1,4)).requests[0];
    const baseHash = content.baseHash;
    expect(retainedExamples(["break"], { baseHash, operations: [
      {type:"layout",index:2,id:"break",insert:true,block:{type:"page_break",id:"new"}},
    ] })).toBe(1);
    expect(retainedExamples(["break"], { baseHash, operations: [
      {type:"layout",index:2,id:"break",insert:false},
    ] })).toBe(0);
    expect(retainedExamples(undefined,{ baseHash, operations:[mark] })).toBe(3);
    expect(retainedExamples(["proof"],{ baseHash, operations:[mark] })).toBe(3);
    expect(retainedExamples(mark.ids,{ baseHash, operations:[{...mark,action:"neutral"}] })).toBe(3);
    expect(retainedExamples(mark.ids,{ baseHash, operations:[{...mark,action:"restore"}] })).toBe(0);
    expect(retainedExamples(mark.ids,{ baseHash, operations:[{type:"remove",index:2,id:"proof"}] })).toBe(2);
  });
});
