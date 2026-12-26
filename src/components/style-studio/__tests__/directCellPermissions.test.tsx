// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ParagraphRail } from "../../../lib/studioPageMap/selection";
import type { PageFragment, TargetMap } from "../../../lib/studioPageMap/targets";
import type { DocBlock } from "../../../types/document";
import type { StudioDirectContent, StudioWordOwner } from "../../../types/studioPageMap";
import { resetModalStackForTests } from "../../common/ModalDialog";
import { DirectRepeatRow } from "../DirectRepeatRow";
import { DirectFormCells } from "../DirectFormCells";
import { permissionCells, type CellOperation } from "../directCellPlan";
import { resolveDirectTarget } from "../directEditTarget";
import { validateStudioFields } from "../directFieldPlan";
import { fixedRangePlan } from "../fixedRangePlan";
import type { RailWindow } from "../studioWordPages";

afterEach(() => {
  cleanup();
  resetModalStackForTests();
});

const table: Extract<DocBlock, { type:"table" }> = {
  id:"form", type:"table", headers:["Label", "Entry", "Name"],
  rows:[["Place","",""],["Summary","😀A\n\nB",""],["","Fixed","Text"]],
  grid:{ layoutRef:"form", cells:[
    { row:1, col:1, colSpan:2 }, { row:2, col:0, rowSpan:2 }, { row:2, col:1, colSpan:2, paragraphs:true },
  ] },
  rowRuns:[
    [[{ text:"Place" }],[],[]],
    [[{ text:"Summary" }],[{ text:"😀A", bold:true }, { text:"\n\n" }, { text:"B", italic:true }],[]],
    [[],[{ text:"Fixed" }],[{ text:"Text" }]],
  ],
};

const initial: StudioDirectContent = {
  blocks:[table, { id:"p", type:"paragraph", runs:[] }], baseHash:"a".repeat(64),
  protection:{ prefixIds:["form"], suffixIds:[], editableFieldKeys:[] },
};
const key = "f_" + "1".repeat(32);
const bound: StudioDirectContent = { ...initial, form:{
  definitions:[{ key,label:"Summary" }],
  occurrences:[{ key,occurrenceId:"o_"+"1".repeat(32), blockId:"form",cell:{ row:2,col:1 }, start:5,end:6 }],
} };

function fixture(content = initial) {
  const owner: StudioWordOwner = {
    blockId:"form", childIndex:1, zone:"editable", paragraphStart:1, paragraphEnd:82, marks:[],
    unit:{ ordinal:0, kind:"table", pictureCount:0 },
  };
  const box: PageFragment = {
    owner, kind:"table", story:1, start:1, end:82, x:0,y:0,width:300,height:120,
  };
  const cell = (id: number, row: number, col: number, span = 1, rowSpan = 1): PageFragment => ({
    ...box, kind:"cell", cell:{ table:1,cell:id,row,col,span,rowSpan },
    x:(col-1)*100, y:(row-1)*30, width:100*span,height:30*rowSpan,
  });
  const fragments = [box,cell(1,1,1),cell(2,1,2),cell(3,1,3),cell(4,2,1),cell(5,2,2,2),
    cell(6,3,1,1,2),cell(7,3,2,2),cell(8,4,2),cell(9,4,3)];
  const map: TargetMap = { fragments, pageNumber:1, width:300,height:120,images:[],owners:new Map() };
  const rail = new ParagraphRail([map]);
  const sheet = { rail, pages:[{ targets:map }] } as unknown as RailWindow;
  const range = (x = -1, y = 45) => {
    const hit = rail.hit(1,{ x,y },0,x < 0 ? "rail" : "cell")!;
    return rail.range(hit,hit)!;
  };
  const commitCells = vi.fn<(ops: CellOperation[]) => void>();
  const canEdit = vi.fn(() => true);
  const editor = { content, disabled:false, commit:vi.fn(), commitCells };
  function open(x?: number, y?: number) {
    const target = resolveDirectTarget(content,range(x,y));
    render(<DirectFormCells editor={editor} target={target} sheet={sheet} canEdit={canEdit} pageCurrent={() => true} />);
    fireEvent.click(by("open"));
  }
  return { content, open, range, rail, fragments, sheet, commitCells, canEdit };
}
const by = (id: string) => screen.getByTestId("studio-cells-"+id);
const check = (id: string) => fireEvent.click(by(id));
const fill = (id: string,value: string) => fireEvent.change(by(id),{ target:{ value } });

describe("cell permissions on a verified fixed table", () => {
  it("selects distinct printed origins explicitly and preserves the empty middle paragraph", () => {
    const { open,commitCells } = fixture();
    open();
    expect(screen.queryByTestId("studio-cells-origin-1-1")).toBeNull();
    expect(screen.queryByTestId("studio-cells-origin-2-3")).toBeNull();
    expect(screen.queryByTestId("studio-cells-origin-4-1")).toBeNull();
    expect((by("confirm") as HTMLButtonElement).disabled).toBe(true);
    check("origin-2-2");
    check("paragraph-3-2-1");
    check("paragraph-3-2-3");
    fill("label","Project");
    check("confirm");
    expect(commitCells).toHaveBeenCalledOnce();
    const ops = commitCells.mock.calls[0][0];
    expect(ops).toMatchObject([
      { type:"bind", expected:"", occurrence:{ cell:{ row:1,col:1 },start:0,end:0 } },
      { type:"bind", expected:"😀A", occurrence:{ cell:{ row:2,col:1 },start:0,end:3 } },
      { type:"bind", expected:"B", occurrence:{ cell:{ row:2,col:1 },start:5,end:6 } },
    ]);
    const added = ops.filter(op => op.type === "bind");
    expect(new Set(added.map(op => op.occurrence.key)).size).toBe(3);
    validateStudioFields({ ...initial, form:{
      definitions:added.map(op => op.definition!), occurrences:added.map(op => op.occurrence),
    } });
    expect(table.rows[1][1]).toBe("😀A\n\nB");
  });

  it("binds one shared key including a blank paragraph and an empty merged origin", () => {
    const { open,commitCells } = fixture();
    open(150,45);
    expect((by("origin-2-2") as HTMLInputElement).checked).toBe(true);
    check("paragraph-3-2-2");
    fill("link","shared");
    fill("label","Name");
    fill("initial","Staff");
    check("confirm");
    const [first,second] = commitCells.mock.calls[0][0];
    if (first.type !== "bind" || second.type !== "bind") throw Error("Missing bindings");
    expect(first.definition).toMatchObject({ label:"Name", initial:"Staff" });
    expect(second).not.toHaveProperty("definition");
    expect(second.occurrence).toMatchObject({ start:4,end:4,key:first.occurrence.key });
  });

  it("moves a linked permission before releasing its old occurrence and keeps multi-paragraph hosts fixed", () => {
    const { open,commitCells,range } = fixture(bound);
    expect(fixedRangePlan(bound,range()).issue).toContain("多段");
    expect(() => validateStudioFields({ ...bound,protection:undefined })).toThrow();
    open(150,75);
    check("paragraph-3-2-3");
    check("origin-4-3");
    fill("link",key);
    check("confirm");
    expect(commitCells.mock.calls[0][0]).toMatchObject([
      { type:"bind", occurrence:{ key,cell:{ row:3,col:2 } } },
      { type:"unbind", occurrenceId:bound.form!.occurrences[0].occurrenceId },
    ]);
    expect(fixedRangePlan(initial,range()).choices[0].action).toBe("release");
  });

  it("rejects ambiguous borders, merge continuations, stale hits and mixed spans", () => {
    const { fragments,rail,sheet,range } = fixture();
    expect(rail.hit(1,{x:100,y:45},0,"cell")).toBeUndefined();
    const target = resolveDirectTarget(initial,range());
    const origin = fragments[5];
    origin.cell = { ...origin.cell!,col:3,span:1 };
    expect(() => resolveDirectTarget(initial,range(150,45))).toThrow(/合并范围/);
    expect(permissionCells(initial,target,sheet).some(c => c.row === 1 && c.col === 2)).toBe(false);
    const at = bound.form!.occurrences[0];
    expect(() => validateStudioFields({ ...bound,form:{ ...bound.form!,occurrences:[{ ...at,start:0 }] } })).toThrow();
    expect(() => permissionCells({ ...initial, protection:undefined },target,sheet)).toThrow();
    expect(() => permissionCells({ ...initial, protection:{ ...initial.protection!,prefixIds:["p","form"] } },target,sheet)).toThrow();
  });

  it("shows existing partial spans without allowing replacement of the adjacent label", () => {
    const at = { ...bound.form!.occurrences[0],cell:{ row:3,col:2 }, start:1,end:4 };
    const { open } = fixture({ ...bound, form:{ ...bound.form!,occurrences:[at] } });
    open(250,105);
    expect(screen.getByText("部分可填")).toBeTruthy();
    expect((by("origin-4-3") as HTMLInputElement).disabled).toBe(true);
    expect((by("confirm") as HTMLButtonElement).disabled).toBe(true);
  });

  it("checks live selection again on confirmation and leaves cancelled changes out of history", () => {
    const { open,canEdit,commitCells } = fixture();
    open(150,45);
    fill("label","Pending");
    canEdit.mockReturnValue(false);
    check("confirm");
    expect(screen.getByRole("alert").textContent).toContain("选区");
    fireEvent.click(screen.getByRole("button",{name:"取消"}));
    expect(commitCells).not.toHaveBeenCalled();
  });
});

describe("repeat only a fixed, verified row with approved origins", () => {
  const occurrence = {
    ...bound.form!.occurrences[0],cell:{ row:1,col:1 },start:0,end:0,
  };
  const content = { ...bound,form:{ ...bound.form!,occurrences:[occurrence] } };
  const rule = {
    blockId:"form", patternRow:1,beforeRow:2,occurrenceIds:[occurrence.occurrenceId],
  };
  const configured = { ...content,form:{ ...content.form,repeatRows:[rule] } };
  const repeat = (id: string) => screen.getByTestId("studio-repeat-"+id);
  function open(value: StudioDirectContent) {
    const { range,sheet,canEdit } = fixture(value);
    const target = resolveDirectTarget(value,range());
    const commit = vi.fn();
    render(<DirectRepeatRow editor={{ content:value,disabled:false,commit }}
      target={target} sheet={sheet} canEdit={canEdit} pageCurrent={() => true} />);
    fireEvent.click(repeat("open"));
    return { commit,canEdit };
  }

  it("excludes headers and disallows inserting across a vertical merge or duplicating its origin", () => {
    const { commit } = open(content);
    expect((repeat("pattern") as HTMLSelectElement).options).toHaveLength(3);
    fireEvent.change(repeat("before"),{ target:{ value:"3" } });
    expect(screen.getByRole("alert").textContent).toContain("纵向合并");
    expect((repeat("confirm") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(repeat("pattern"),{ target:{ value:"2" } });
    expect(screen.getByRole("alert").textContent).toContain("纵向合并");
    fireEvent.change(repeat("pattern"),{ target:{ value:"1" } });
    fireEvent.click(repeat("confirm"));
    expect(commit).toHaveBeenCalledExactlyOnceWith({
      type:"setRepeatRow",index:0,id:"form",patternRow:1,beforeRow:2,occurrenceIds:rule.occurrenceIds,
    });
    validateStudioFields(configured);
  });

  it("keeps row permissions and its fixed edge locked until explicitly cleared", () => {
    const { range,sheet } = fixture(configured);
    expect(fixedRangePlan(configured,range()).issue).toContain("重复行");
    const target = resolveDirectTarget(configured,range());
    const cells = permissionCells(configured,target,sheet);
    expect(cells.find(c => c.row === 1 && c.col === 1)?.lines[0].locked).toContain("重复行");
    const { commit } = open(configured);
    expect((repeat("confirm") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(repeat("clear"));
    expect(commit).toHaveBeenCalledExactlyOnceWith({ type:"clearRepeatRow",index:0,id:"form" });
    expect(fixedRangePlan(content,range()).choices[0].action).toBe("release");
  });

  it("still shows an already granted permission on the locked pattern", () => {
    fixture(configured).open();
    expect(by("origin-2-2")).toMatchObject({ disabled:true,checked:true });
    expect(by("origin-2-1")).toMatchObject({ disabled:true,checked:false });
  });

  it("validates every occurrence and refuses a stale selection without mutating the draft", () => {
    for (const invalid of [{ ...rule, occurrenceIds:[] },{ ...rule,beforeRow:3 },{ ...rule,patternRow:0 }]) {
      expect(() => validateStudioFields({ ...content,form:{ ...content.form,repeatRows:[invalid] } })).toThrow();
    }
    const { commit,canEdit } = open(content);
    canEdit.mockReturnValue(false);
    fireEvent.click(repeat("confirm"));
    expect(screen.getByRole("alert").textContent).toContain("选区");
    expect(commit).not.toHaveBeenCalled();
  });

  it("guides the author to grant permissions on the row before permitting repetition", () => {
    open(initial);
    expect(screen.getByRole("alert").textContent).toContain("允许填写单元格");
    expect((repeat("confirm") as HTMLButtonElement).disabled).toBe(true);
  });
});
