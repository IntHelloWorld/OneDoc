// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RailRange, RailUnit } from "../../../lib/studioPageMap/selection";
import type { StudioDirectContent } from "../../../types/studioPageMap";
import { DirectExampleActions } from "../DirectExampleActions";
import { examplePlan, retainedExamples, validateExamples } from "../directExamplePlan";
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
        kind:b.type === "table" ? "table" : b.type === "image" ? "picture" : "paragraph" } },
    kind:b.type === "table" ? "table" : "paragraph", pieces:[], complete:true,
  }));
  return { units, anchor:{ unit:units.at(-1)!,pageNumber:2 }, focus:{ unit:units[0],pageNumber:1 }, editable:false };
}

function click(key: string) {
  fireEvent.click(screen.getByTestId("studio-example-"+key));
}

afterEach(cleanup);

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
