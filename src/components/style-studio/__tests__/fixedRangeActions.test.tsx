// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RailRange, RailUnit } from "../../../lib/studioPageMap/selection";
import type { DocBlock } from "../../../types/document";
import type { StudioDirectContent } from "../../../types/studioPageMap";
import { FixedRangeActions } from "../FixedRangeActions";
import { fixedRangePlan } from "../fixedRangePlan";

function draft(p = 0, q = 0): StudioDirectContent {
  const blocks: DocBlock[] = [
    { type: "title", id: "a", text: "Cover" },
    { type: "paragraph", id: "b", runs: [] },
    { type: "table", id: "c", grid: {}, headers: [], rows: [["cell"]] },
    { type: "page_break", id: "d" },
    { type: "paragraph", id: "e", runs: [{ text: "Body" }] },
    { type: "paragraph", id: "f", runs: [{ text: "Sign" }] },
    { type: "paragraph", id: "g", runs: [{ text: "Date" }] },
  ];
  return { baseHash: "a".repeat(64), blocks, protection: p || q ? {
    prefixIds: blocks.slice(0,p).map(b => b.id),
    suffixIds: blocks.slice(blocks.length-q).map(b => b.id),
    editableFieldKeys: [],
  } : undefined };
}

function select(content: StudioDirectContent, first: number, last: number): RailRange {
  const start = Math.min(first,last);
  const units = content.blocks.slice(start,Math.max(first,last)+1).map((b,i): RailUnit => ({
    owner: {
      blockId: b.id, zone: "editable", unit: { ordinal: i+start, pictureCount: 0,
        kind: b.type === "table" ? "table" : b.type === "page_break" ? "boundary" : "paragraph" },
      childIndex: i+start, marks: [], paragraphStart: i, paragraphEnd: i+1,
    },
    pieces: [], complete: true, kind: b.type === "table" ? "table" : "paragraph",
  }));
  const point = (n: number) => ({ unit: units[n-start], pageNumber: n < 4 ? 1 : 2 });
  return { units, anchor: point(first), focus: point(last), editable: false };
}

afterEach(cleanup);

describe("ordered template edge actions", () => {
  it("fixes the cover in document order, then grows a closing edge without consuming ordinary content", () => {
    const empty = draft();
    const cover = fixedRangePlan(empty,select(empty,3,0)).choices[0];
    expect(cover.request).toEqual({ type:"setFixed",edge:"prefix",index:0,id:"a",ids:["a","b","c","d"] });
    expect(cover.ordinary).toBe(3);
    const other = draft(4,1);
    const extend = fixedRangePlan(other,select(other,5,5)).choices[0];
    expect(extend.request).toMatchObject({ edge: "suffix", ids: ["f","g"] });
    expect(extend.ordinary).toBe(1);
    expect(fixedRangePlan(other,select(other,4,5)).choices).toEqual([]);
  });

  it("never bridges a gap, removes the entire body or admits an unverified member", () => {
    const content = draft();
    expect(fixedRangePlan(content,select(content,2,4)).issue).toContain("分开");
    expect(fixedRangePlan(content,select(content,0,6)).issue).toContain("正文");
    const range = select(content,0,3);
    range.units[1].owner.blockId = "replaced";
    expect(fixedRangePlan(content,range).choices).toEqual([]);
    content.blocks[4] = { type:"section_break",id:"e" };
    expect(fixedRangePlan(content,select(content,0,3)).issue).toContain("分节");
  });

  it("offers an explicit resize or full release, protecting field exceptions", () => {
    const content = draft(4,2);
    const left = fixedRangePlan(content,select(content,0,2));
    const right = fixedRangePlan(content,select(content,5,5));
    expect(left.choices.map(c => c.request.ids)).toEqual([["a","b","c"],[]]);
    expect(right.choices.map(c => c.request.ids)).toEqual([["g"],[]]);
    expect(right.choices[1].affected.map(b => b.id)).toEqual(["f","g"]);
    content.protection!.editableFieldKeys = ["owner"];
    expect(fixedRangePlan(content,select(content,0,3)).issue).toContain("填写项");
    content.protection!.prefixIds[0] = "unknown";
    expect(fixedRangePlan(content,select(content,0,3)).choices).toEqual([]);
  });

  it("keeps cancellation and stale confirmation outside history, then commits one verified action", () => {
    const content = draft();
    const selection = select(content,3,0);
    const commit = vi.fn();
    const canAssign = vi.fn(() => true);
    const editor = { content, commit, disabled:false, onOpenChange:vi.fn() };
    render(<FixedRangeActions editor={editor} feedback={{ selection, assignable:true, canAssign }} />);
    const click = (name: string) => fireEvent.click(screen.getByTestId("studio-fixed-"+name));
    click("fix");
    expect(screen.getByText("空白段落")).toBeTruthy();
    expect(screen.getByText("分页符")).toBeTruthy();
    expect(screen.getByText(/整张表格/)).toBeTruthy();
    click("cancel");
    expect(editor.onOpenChange.mock.calls).toEqual([[true],[false]]);
    click("fix");
    canAssign.mockReturnValueOnce(false);
    click("confirm");
    expect(screen.getByRole("alert").textContent).toContain("重新选择");
    expect(commit).not.toHaveBeenCalled();
    click("cancel");
    click("fix");
    click("confirm");
    expect(commit.mock.calls).toEqual([[{ type:"setFixed",edge:"prefix",index:0,id:"a",ids:["a","b","c","d"] },["d","a"]]]);
  });

  it("shows retained bindings and cell origins before releasing the scope, including cancellation", () => {
    const content = draft(4);
    const key = "f_"+"a".repeat(32);
    content.form = {
      definitions:[{ key,label:"作者" }],
      occurrences:[
        { key,occurrenceId:"o_"+"1".repeat(32),blockId:"b",start:0,end:0 },
        { key,occurrenceId:"o_"+"2".repeat(32),blockId:"c",cell:{row:0,col:0},start:0,end:4 },
      ],
    };
    const selection = select(content,0,3);
    const commit = vi.fn();
    render(<FixedRangeActions editor={{ content, commit, disabled:false }}
      feedback={{ selection, assignable:true, canAssign:() => true }} />);
    const click = (name: string) => fireEvent.click(screen.getByTestId("studio-fixed-"+name));
    click("release");
    expect(screen.getByTestId("studio-fixed-fields").textContent).toContain("关联将保留");
    expect(screen.getByText(/作者（第 1 行第 1 列）/)).toBeTruthy();
    click("cancel");
    expect(commit).not.toHaveBeenCalled();
    click("release");
    click("confirm");
    expect(commit).toHaveBeenCalledExactlyOnceWith(
      { type:"setFixed",edge:"prefix",index:0,id:"a",ids:[] },["a","d"],
    );
  });

  it("requires a separate expansion decision for one cell and keeps the previous edge intact", () => {
    const content = draft(2);
    const selected = select(content,2,2);
    const owner = selected.anchor.unit.owner;
    const selection: RailRange = { ...selected, anchor: { ...selected.anchor, fragment: {
      kind: "cell", x: 1,y: 1,width: 20,height: 30,story: 1,start: 1,end: 2,owner,
      cell: { table: 1,cell: 1,row: 1,col: 1,rowSpan: 1,span: 1 },
    } } };
    const commit = vi.fn();
    render(<FixedRangeActions editor={{ content, commit, disabled:false }}
      feedback={{ selection, assignable:true, canAssign:() => true }} />);
    fireEvent.click(screen.getByTestId("studio-fixed-resize"));
    expect(screen.queryByTestId("studio-fixed-confirm")).toBeNull();
    fireEvent.click(screen.getByTestId("studio-fixed-expand"));
    expect(commit).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("studio-fixed-confirm"));
    expect(commit.mock.calls[0][0].ids).toEqual(["a","b","c"]);
  });
});
