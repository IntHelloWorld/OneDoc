// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BUILTIN_STYLE_PRESETS } from "../../../presets/stylePresets";
import type { DocBlock } from "../../../types/document";
import type { StudioDirectContent, StudioDirectOperation } from "../../../types/studioPageMap";
import { DirectFieldActions } from "../DirectFieldActions";
import { bindPosition, validateStudioFields } from "../directFieldPlan";
import { validateStudioOwners } from "../interiorRangePlan";
import { type Studio, useDirectStudioControls } from "../useDirectStudioControls";

vi.mock("../useStudioHistory", () => ({ useStudioWindowClose: () => "" }));
afterEach(cleanup);

const text = "Name: 💡.";
const paragraph = { type:"paragraph", id:"line", runs:[{ text }] } satisfies DocBlock;
const table: DocBlock = {
  type:"table", id:"table", headers:[], rows:[["Where","London"],["",""]],
  grid:{ cells:[{ row:0,col:0,rowSpan:2 }] },
};
const content: StudioDirectContent = {
  nativeFixed:true, baseHash:"a".repeat(64),
  blocks:[{ ...paragraph,id:"a" },paragraph,table,{ ...paragraph,id:"b" }],
  owners:[["a"],["line","table"],["b"]].map((blockIds,i) =>
    ({ blockIds, id:"r_"+String(i+1).repeat(32), fixed:i === 1 })),
};
const line = bindPosition(content,1,undefined,text,{ start:6,end:8 },"","Name","Default");
const location = bindPosition(content,2,{ row:0,col:1 },"London",{ start:0,end:6 },"","Location","");
const one = { ...content,form:{ definitions:[location.definition!],occurrences:[location.occurrence] } };
const both = { ...content,form:{
  definitions:[line.definition!,location.definition!],occurrences:[line.occurrence,location.occurrence],
} };

function dialog(snapshot: StudioDirectContent) {
  const commit = vi.fn();
  render(<DirectFieldActions editor={{ content:snapshot,commit,disabled:false }}
    pageCurrent={() => true} canEdit={() => true} target={{
      index:1,block:paragraph,label:"段落",wholeTable:false,removable:false,
      text:{ runs:paragraph.runs,update:() => paragraph },
    }} />);
  return commit;
}
const field = (id:string) => screen.getByTestId("studio-field-"+id);
const click = (id:string) => fireEvent.click(field(id));
const fill = (id:string,value:string) => fireEvent.change(field(id),{ target:{ value } });

describe("native fixed permissions", () => {
  it("requires a short grapheme-aligned proof and never offers links or caret insertion", () => {
    const commit = dialog(one);
    click("open");
    expect(screen.queryByTestId("studio-field-link")).toBeNull();
    fill("label","Name");
    const area = field("text") as HTMLTextAreaElement;
    for (const end of [6,7,8]) {
      area.setSelectionRange(6,end);
      fireEvent.select(area);
      click("confirm");
      if (end < 8) expect(commit).not.toHaveBeenCalled();
    }
    expect(commit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      type:"bind", id:"line", index:1, expected:"💡",
      occurrence:expect.objectContaining({ blockId:"line",start:6,end:8 }),
      definition:expect.objectContaining({ label:"Name" }),
    }));
  });

  it("clears only the initial value and cancels or removes just the selected occurrence", () => {
    const commit = dialog(both);
    expect(screen.queryByTestId("studio-field-open")).toBeNull();
    click("list");
    click("unbind");
    click("cancel");
    expect(commit).not.toHaveBeenCalled();
    click("list");
    click("edit");
    fill("initial","");
    click("confirm");
    const anchor = { id:"line",index:1,occurrenceId:line.occurrence.occurrenceId };
    expect(commit).toHaveBeenCalledExactlyOnceWith({ ...anchor,type:"editField",definition:{ key:line.occurrence.key,label:"Name" } });
    click("list");
    click("unbind");
    click("confirm");
    expect(commit).toHaveBeenLastCalledWith({ ...anchor,type:"unbind" });
  });

  it("checks form scopes, independent definitions, merge origins and full cell ranges on receipt", () => {
    validateStudioOwners(both);
    validateStudioFields(both);
    for (const changed of [
      { cell:{ row:1,col:0 } }, { cell:{ row:2,col:0 } },
      { start:1 }, { end:5 }, { key:line.occurrence.key },
    ]) {
      const occurrence = { ...location.occurrence,...changed };
      expect(() => validateStudioFields({ ...both,form:{ ...both.form,occurrences:[line.occurrence,occurrence] } })).toThrow();
    }
    const linked = { definitions:[line.definition!],occurrences:[line.occurrence,{ ...location.occurrence,key:line.occurrence.key }] };
    expect(() => validateStudioFields({ ...content,form:linked })).toThrow();
    expect(() => validateStudioFields({ ...both,owners:undefined })).toThrow();
    expect(() => validateStudioFields({ ...both,form:{ ...both.form,repeatRows:[] } })).toThrow();
    expect(() => validateStudioFields({ ...content,form:{
      ...both.form,occurrences:[{ ...line.occurrence,blockId:"a" },location.occurrence],
    } })).toThrow();
    expect(() => validateStudioFields({ ...content,form:{
      ...both.form,occurrences:[line.occurrence,{
        ...line.occurrence,start:0,end:1,key:location.occurrence.key,occurrenceId:location.occurrence.occurrenceId,
      }],
    } })).toThrow();
    const blank = bindPosition(one,2,{ row:1,col:1 },"",{ start:0,end:0 },"","Empty","");
    validateStudioFields({ ...content,form:{
      definitions:[location.definition!,blank.definition!],occurrences:[location.occurrence,blank.occurrence],
    } });
    expect(() => bindPosition(one,2,{ row:1,col:0 },"",{ start:0,end:0 },"","Blocked","")).toThrow();
    expect(() => bindPosition(one,1,undefined,text,{ start:6,end:8 },location.occurrence.key,"","")).toThrow();
    const long = "x".repeat(4097);
    const large = { ...content,blocks:[content.blocks[0],{ ...paragraph,runs:[{ text:long }] },table,content.blocks[3]] };
    expect(() => bindPosition(large,1,undefined,long,{ start:0,end:4097 },"","Long","")).toThrow("4096");
  });

  it("rejects mismatched operations without history and restores the entire permission change on undo", () => {
    const { result } = renderHook(() => {
      const [draft,setDraft] = useState(BUILTIN_STYLE_PRESETS[0]);
      return useDirectStudioControls({ draft,setDraft,externalDirtyRef:{ current:false } } as Studio,undefined,true).history;
    });
    const anchor = { index:1,id:"line",occurrenceId:location.occurrence.occurrenceId };
    const invalid: StudioDirectOperation[] = [
      { ...line,expected:"stale" },{ ...line,definition:undefined },{ ...line,index:0,id:"a" },
      { ...location,occurrence:{ ...location.occurrence,cell:{ row:1,col:0 } } },
      { type:"editField",...anchor,definition:line.definition! },{ type:"unbind",...anchor },
      { type:"remove",index:1,id:"line" },{ type:"update",index:2,id:"table",block:table },
    ];
    for (const operation of invalid) expect(() => result.current.commit(one,operation)).toThrow();
    expect(result.current.canUndo).toBe(false);
    act(() => result.current.commit(one,line));
    expect(result.current.changes?.operations).toEqual([line]);
    act(() => result.current.undo());
    expect(result.current.changes).toBeUndefined();
    act(() => result.current.redo());
    expect(result.current.changes?.operations).toEqual([line]);
  });
});
