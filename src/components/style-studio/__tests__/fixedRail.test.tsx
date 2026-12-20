// @vitest-environment happy-dom
import { useRef } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { hasAssignableHosts, ParagraphRail, type RailRange } from "../../../lib/studioPageMap/selection";
import type { PageFragment, TargetMap } from "../../../lib/studioPageMap/targets";
import type { StudioDirectContent, StudioWordOwner } from "../../../types/studioPageMap";
import type { RailWindow, StudioWordPages } from "../studioWordPages";
import { useWordRailGesture, type RailFeedback } from "../useWordRailGesture";
import { WordRailPage } from "../WordRailPage";

afterEach(cleanup);

function fixture() {
  const content: StudioDirectContent = {
    baseHash: "b".repeat(64),
    blocks: [
      { type:"paragraph", id:"blank", runs:[] },
      { type:"page_break", id:"page" },
      { type:"image", id:"logo", src:"data:image/png;base64,AAAA", layout:{
        widthEmu:15000, heightEmu:29000,
        anchor:{ horizontal:"page",vertical:"page",wrap:"none",xEmu:20,yEmu:60,zIndex:1 },
      } },
      { type:"paragraph", id:"main", runs:[{ text:"a" }] },
      { type:"table", id:"closing", grid:{}, headers:[], rows:[["b"]] },
    ],
    protection: { prefixIds:["blank","page","logo"],suffixIds:["closing"],editableFieldKeys:[] },
  };
  const geometry = { top:10, scale:1, live:true, permitted:true };
  let port: HTMLDivElement;
  let current: RailFeedback;
  function line(index:number,paragraphStart:number,paragraphEnd:number,y:number,
    kind:NonNullable<StudioWordOwner["unit"]>["kind"]): PageFragment {
    return {
      kind:kind === "table" ? "table" : "paragraph", start:paragraphStart,end:paragraphEnd,
      x:20,y,width:100,height:16,story:1,
      owner: {
        blockId:content.blocks[index].id,childIndex:index+1,paragraphStart,paragraphEnd,zone:"editable",marks:[],
        unit: { ordinal:index,kind,pictureCount:Number(kind === "picture") },
      },
    };
  }
  function makeSheet(seq:number, incomplete = false) {
    const pageBreak = line(1,1,3,160,"boundary");
    const logo = line(2,3,5,52,"picture");
    const picture: PageFragment = { ...logo, kind:"picture", end:4, x:132,y:30,width:24,height:30 };
    const pages: RailWindow["pages"] = [
      [line(0,0,1,20,"paragraph"),{ ...pageBreak,end:2 }],
      [{ ...pageBreak,start:2,y:20 },logo,...(incomplete ? [] : [picture]),
        line(3,5,7,88,"paragraph"),line(4,7,10,124,"table")],
    ].map((fragments,i) => {
      const targets: TargetMap = { pageNumber:i+1,width:200,height:200,fragments,images:[],owners:new Map() };
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 400;
      canvas.getBoundingClientRect = () => new DOMRect(50, geometry.top + i*220 - (port?.scrollTop ?? 0),
        geometry.scale*200, geometry.scale*200);
      return {
        canvas, targets, identity: {
          sessionId:"session",documentId:"document",revision:seq,fieldRevision:0,mode:"authoring",
          generation:"print-"+seq,pageNumber:i+1,pageCount:2,engine:"word",outputId:seq+"-"+i,
          inputSha256:"i",pdfSha256:"p",environmentSha256:"e",
          box:{ x:0,y:0,width:200,height:200,origin:"topLeft",rotation:0,userUnit:1 },
        },
      };
    });
    return { pages, rail:new ParagraphRail(pages.map(p => p.targets)) };
  }
  let sheet = makeSheet(1);
  const viewer = {
    isLive: (value: RailWindow) => geometry.live && value === sheet,
    canUse: (_value: RailWindow, range: RailRange) => range.editable,
    canAssign: (value: RailWindow,range: RailRange,snapshot: StudioDirectContent) =>
      value === sheet && geometry.permitted && snapshot === content && hasAssignableHosts(range,snapshot),
  } as unknown as StudioWordPages;

  function Harness({ restore }: { restore?: readonly [string,string] }) {
    const ref = useRef<HTMLDivElement>(null);
    current = useWordRailGesture(ref,viewer,sheet,100,"text",content,undefined,restore);
    return <div ref={ref} data-testid="viewport" tabIndex={0}>
      {sheet.pages.map(page => <WordRailPage key={page.identity.outputId} page={page}
        units={sheet.rail.units} content={content} marks={false} zoom={100} selected={current.selection} />)}
    </div>;
  }

  const ui = render(<Harness />);
  port = screen.getByTestId<HTMLDivElement>("viewport");
  port.getBoundingClientRect = () => new DOMRect(0,0,320,280);
  Object.defineProperties(port,{ clientHeight:{ value:280 },clientWidth:{ value:320 } });
  function remap(restore?: readonly [string,string], incomplete = false) {
    sheet = makeSheet(sheet.pages[0].identity.revision+1,incomplete);
    ui.rerender(<Harness restore={restore} />);
  }
  const key = (key:string,shiftKey = false) => fireEvent.keyDown(port,{ key,shiftKey });
  return { key,geometry,port,remap,feedback:() => current };
}

describe("fixed ranges on measured pages", () => {
  it("marks each printed piece of both edges and its picture without marking ordinary content", () => {
    const { port,key } = fixture();
    expect(port.querySelectorAll('[data-fixed-side="prefix"]')).toHaveLength(4);
    expect(port.querySelectorAll('[data-fixed-side="suffix"]')).toHaveLength(1);
    expect(port.querySelector('[data-child-index="4"]')?.hasAttribute("data-fixed-side")).toBe(false);
    expect(screen.getAllByLabelText("开头固定")).toHaveLength(4);
    expect(screen.getByLabelText("结尾固定")).toBeTruthy();
    expect(screen.getAllByTestId("studio-rail-lock")).toHaveLength(3);
    expect(screen.getByTestId("studio-rail-fixed-picture")).toBeTruthy();
    key("ArrowDown");
    expect(screen.getAllByTestId("studio-rail-lock")).toHaveLength(3);
  });

  it("extends with Shift across a split page break without granting content editing", () => {
    const { key,feedback } = fixture();
    key("ArrowDown");
    const single = feedback();
    expect(single.canEdit?.()).toBe(true);
    key("ArrowDown",true);
    expect(single.canAssign?.()).toBe(false);
    expect(feedback().editable).toBe(false);
    expect(feedback().canEdit?.()).toBe(false);
    expect(feedback().canAssign?.()).toBe(true);
    key("ArrowDown",true);
    expect(feedback().selection?.units.map(u => u.owner.blockId)).toEqual(["blank","page","logo"]);
    expect(feedback().canAssign?.()).toBe(true);
    expect(screen.getAllByTestId("studio-word-highlight")).toHaveLength(5);
  });

  it.each(["shift","scale","permission","generation","escape"])("retires assignment after %s", reason => {
    const { geometry,key,feedback,port } = fixture();
    key("ArrowDown");
    key("ArrowDown",true);
    const captured = feedback();
    port.scrollTop = 24;
    fireEvent.scroll(port);
    expect(captured.canAssign?.()).toBe(true);
    if (reason === "shift") geometry.top++;
    if (reason === "scale") geometry.scale = 1.25;
    if (reason === "permission") geometry.permitted = false;
    if (reason === "generation") geometry.live = false;
    if (reason === "escape") key("Escape");
    expect(captured.canAssign?.()).toBe(false);
  });

  it("remaps reversed endpoints, refuses partial windows and leaves manual navigation untouched", () => {
    const { feedback,remap,port } = fixture();
    remap(["logo","blank"]);
    const restored = feedback();
    expect(restored.selection?.anchor.unit.owner.blockId).toBe("logo");
    expect(restored.selection?.focus.unit.owner.blockId).toBe("blank");
    expect(restored.canAssign?.()).toBe(true);
    expect(restored.canEdit?.()).toBe(false);
    remap(["blank","page"]);
    expect(restored.canAssign?.()).toBe(false);
    expect(feedback().selection?.focus.unit.owner.blockId).toBe("page");
    remap(["blank","main"],true);
    expect(feedback().selection).toBeUndefined();
    remap(["blank","retired"]);
    expect(feedback().selection).toBeUndefined();
    port.scrollTop = 13;
    remap();
    expect(feedback().selection).toBeUndefined();
    expect(port.scrollTop).toBe(13);
  });
});
