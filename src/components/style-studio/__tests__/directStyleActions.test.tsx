// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RailUnit } from "../../../lib/studioPageMap/selection";
import { BUILTIN_STYLE_PRESETS } from "../../../presets/stylePresets";
import type { DocBlock } from "../../../types/document";
import type { SourceFormatReport } from "../../../types/sourceFormat";
import type { StudioDirectContent } from "../../../types/studioPageMap";
import type { StyleProfile } from "../../../types/style";
import { resetModalStackForTests } from "../../common/ModalDialog";
import { DirectContentEditor } from "../DirectContentEditor";
import { STALE_TARGET } from "../directEditTarget";
import type { DirectStyleContext } from "../directStyleCapture";
import type { RailFeedback } from "../useWordRailGesture";

vi.mock("../../../lib/tauri/runtime", () => ({ pickImageFile: vi.fn() }));
vi.mock("../../../lib/tauri/documentApi", () => ({ readLocalImageDataUri: vi.fn() }));

afterEach(() => {
  cleanup();
  resetModalStackForTests();
});

const profile = BUILTIN_STYLE_PRESETS[0];
const paragraph: Extract<DocBlock,{type:"paragraph"}> = {
  type:"paragraph", id:"p", runs:[{text:"测试",bold:true},{text:"正文",italic:true}],
};
const picture: Extract<DocBlock,{type:"image"}> = {
  type:"image", id:"img", src:"data:image/jpeg;base64,/9j/", alt:"校徽", align:"right",
  layout:{widthEmu:720000,heightEmu:360000,paragraphLayoutRef:"photo"},
};
const placement = {layout:{widthEmu:540000,heightEmu:540000}};

function result(runIndex?:number): SourceFormatReport {
  return {
    childIdx:7, effectiveProfile:{ ...profile, paragraphLayouts:[{id:"photo",name:"图片行",align:"center"}] },
    part:"word/document.xml", sectionIndex:1, sharedSections:[], locked:false,
    paragraphs:[{index:0,excerpt:"测试正文",cellPath:[]}], paragraphIndex:0,
    runs:[{index:0,excerpt:"测试"},{index:1,excerpt:"正文"}],
    ...(runIndex !== undefined && {runIndex}),
    properties:[
      {key:"fontZh",status:"known",raw:"宋体",origin:"paragraphStyle",styleId:"BodyText"},
      {key:"sizePt",unit:"halfPoint",raw:"47",status:"known",origin:"run"},
      runIndex === undefined ? {key:"bold",status:"mixed"} :
        {key:"bold",status:"known",raw:runIndex === 0 ? "true" : "false",unit:"boolean",origin:"run"},
      {key:"spaceBeforePt",unit:"twip",raw:"140",status:"known"},
      {key:"leftIndent",unit:"twip",raw:"91",status:"known"},
      {key:"numText",status:"known",raw:"%1.",origin:"numbering"},
    ],
    warnings:[],
  };
}

function setup(block:DocBlock = paragraph, draft:StyleProfile = profile, extra:Partial<StudioDirectContent> = {}) {
  const content: StudioDirectContent = { baseHash:"a".repeat(64), blocks:[block], ...extra };
  const commit = vi.fn();
  const apply = vi.fn();
  const inspect = vi.fn<DirectStyleContext["inspect"]>(async (_i,_id,_child,run) => result(run));
  const canEdit = vi.fn(() => true);
  const onOpenChange = vi.fn();
  const style = {profile:draft,headingMode:"native",apply,inspect};
  const editor = {content,style,commit,disabled:false,onOpenChange};
  const image = block.type === "image";
  const unit: RailUnit = {
    owner:{ blockId:block.id,childIndex:7,zone:"editable",paragraphStart:0,paragraphEnd:5,marks:[],
      unit:{ordinal:0,kind:image ? "picture" : "paragraph",pictureCount:Number(image)} },
    kind:"paragraph",complete:true,pieces:[],
  };
  const point = { unit,pageNumber:1 };
  const feedback: RailFeedback = {
    editable:true,canEdit,selection:{anchor:point,focus:point,units:[unit],editable:true},
  };
  const props = {editor,feedback,editTrigger:createRef<HTMLButtonElement>(),emptyCurrent:() => true};
  const mounted = render(<DirectContentEditor {...props} />);
  return {apply,inspect,canEdit,commit,onOpenChange,replaceContent() {
    mounted.rerender(<DirectContentEditor {...props} editor={{...editor,content:{...content}}} />);
  }};
}

const by = (name:string) => screen.getByTestId("studio-style-"+name);
const press = (name:string) => fireEvent.click(by(name));
const change = (name:string,value:string) => fireEvent.change(by(name),{target:{value}});
const confirm = () => by("confirm") as HTMLButtonElement;
const ready = () => screen.findByTestId("studio-style-compare");
async function open(scope?:"reusable"|"once",role?:string) {
  press("open");
  await ready();
  if (scope) press("scope-"+scope);
  if (role) change("role",role);
}

describe("inspecting and changing one verified selection",() => {
  it("requires an explicit destination and scope, shows provenance and exact units, cancels without edits", async () => {
    const {apply,commit,inspect,onOpenChange} = setup();
    await open();
    expect(inspect).toHaveBeenCalledWith(0,"p",7,undefined);
    expect(by("fontZh").textContent).toContain("段落样式 BodyText");
    expect(by("sizePt").textContent).toContain("23.5 磅");
    expect(by("sizePt").textContent).not.toContain("47 (半磅)");
    press("raw");
    expect(by("sizePt").textContent).toContain("47 (半磅)");
    expect(by("spaceBeforePt").textContent).toContain("140 (twip)");
    expect(by("numText").textContent).toContain("编号定义");
    expect(by("local").textContent).toContain("保留局部格式");
    expect(confirm().disabled).toBe(true);
    change("role","h3");
    expect(confirm().disabled).toBe(true);
    press("scope-reusable");
    expect(by("local").textContent).toContain("Word 原生编号");
    expect(by("leftIndent").textContent).toContain("不支持");
    expect(by("bold").textContent).toContain("混合");
    expect(by("dialog").textContent).toContain("加粗不一致");
    expect(confirm().disabled).toBe(false);
    fireEvent.keyDown(window,{key:"Escape"});
    expect(document.activeElement).toBe(by("open"));
    expect(onOpenChange.mock.calls).toEqual([[true],[false]]);
    expect(apply).not.toHaveBeenCalled();
    expect(commit).not.toHaveBeenCalled();
  });

  it.each(["body","h1","h2","h3","h4","caption"] as const)("captures %s without flattening mixed runs", async role => {
    const {apply,commit} = setup(paragraph,profile,{
      blocks:[paragraph,{...paragraph,id:"p2"}],
      protection:{prefixIds:["p"],suffixIds:[],editableFieldKeys:[]},
    });
    await open("reusable",role);
    if (role === "caption") expect(by("dialog").textContent).toContain("应用于图片和表格的题注");
    if (role === "body") expect(by("impact").textContent).toContain("2 项（其中 1 项固定）");
    expect(by("sizePt").querySelectorAll("td")[2].textContent).toBe("23.5 磅");
    press("confirm");
    expect(apply).toHaveBeenCalledWith(0,"p",{
      role,spec:{ ...profile.typography[role],fontZh:"宋体",sizePt:23.5,spaceBeforePt:7 },
    });
    expect(commit).not.toHaveBeenCalled();
  });

  it("inspects the chosen run and keeps the whole report unavailable during a new request",async () => {
    const {inspect,apply} = setup();
    await open("reusable","body");
    let resolve!: (report:SourceFormatReport) => void;
    inspect.mockReturnValueOnce(new Promise(done => {resolve=done;}));
    change("run","0");
    expect(confirm().disabled).toBe(true);
    expect(screen.queryByTestId("studio-style-compare")).toBeNull();
    expect(inspect).toHaveBeenLastCalledWith(0,"p",7,0);
    await act(async () => resolve(result(0)));
    expect(by("bold").dataset.status).toBe("known");
    press("confirm");
    expect(apply).toHaveBeenCalledWith(0,"p",{role:"body",spec:expect.objectContaining({bold:true})});
  });

  it("allows exactly one reassignment and explains unavailable destinations",async () => {
    const {apply,commit} = setup();
    await open("once","caption");
    expect(confirm().disabled).toBe(true);
    expect(by("issue").textContent).toContain("单处更改");
    change("role","body");
    expect(by("issue").textContent).toContain("已使用");
    change("role","h2");
    expect(by("impact").textContent).toContain("后续编号");
    press("confirm");
    expect(commit).toHaveBeenCalledWith({type:"assignRole",id:"p",index:0,role:"h2"});
    expect(apply).not.toHaveBeenCalled();
  });

  it("requires retaining the explicit numbering of an existing heading",async () => {
    const {commit} = setup({type:"heading",id:"h",level:2,numbered:true,text:"标题"});
    await open("once","body");
    expect(by("issue").textContent).toContain("保留编号");
    expect(confirm().disabled).toBe(true);
    change("role","h3");
    press("confirm");
    expect(commit).toHaveBeenCalledWith({type:"assignRole",id:"h",index:0,role:"h3"});
  });

  it("keeps a field binding intact while allowing reuse of the host format",async () => {
    const {apply,commit} = setup(paragraph,profile,{form:{
      definitions:[{key:"a",label:"姓名"}],
      occurrences:[{blockId:"p",key:"a",occurrenceId:"field-1",start:0,end:2}],
    }});
    await open("once","h1");
    expect(confirm().disabled).toBe(true);
    expect(by("issue").textContent).toContain("填写项");
    press("scope-reusable");
    press("confirm");
    expect(apply).toHaveBeenCalledTimes(1);
    expect(commit).not.toHaveBeenCalled();
  });

  it("carries only geometry, alignment and the resolved paragraph reference into the reusable placement",async () => {
    const {apply,commit} = setup(picture);
    await open("once");
    expect(by("issue").textContent).toContain("尚未提取");
    expect(confirm().disabled).toBe(true);
    press("scope-reusable");
    press("raw");
    expect(by("picture").textContent).toContain("720000 EMU");
    expect(by("picture").textContent).toContain("图片行");
    press("confirm");
    expect(apply).toHaveBeenCalledWith(0,"img",{placement:{layout:picture.layout,align:"right"}});
    expect(commit).not.toHaveBeenCalled();
  });

  it("applies a placement to just the selected image",async () => {
    const {apply,commit} = setup(picture,{...profile,picturePlacement:placement});
    await open("once");
    expect(by("picture").textContent).toContain("15 mm");
    press("confirm");
    expect(commit).toHaveBeenCalledWith({type:"placePicture",id:"img",index:0,placement});
    expect(apply).not.toHaveBeenCalled();
  });

  it("keeps a fixed image releasable when a margin anchor cannot be mapped",async () => {
    const anchor = { horizontal:"margin", vertical:"page", wrap:"none", xEmu:0, yEmu:0, zIndex:0 } as const;
    const {commit} = setup(picture,{ ...profile, picturePlacement:{ layout:{ ...placement.layout, anchor } } },{
      protection:{prefixIds:[picture.id],suffixIds:[],editableFieldKeys:[]},
    });
    await open("once");
    expect(confirm().disabled).toBe(true);
    expect(by("issue").textContent).toContain("固定图片");
    expect(commit).not.toHaveBeenCalled();
  });

  it("refuses extracting an imprecise width-only image",async () => {
    const {apply} = setup({type:"image",src:picture.src,widthMm:20,id:"width"});
    await open("reusable");
    expect(by("issue").textContent).toContain("精确宽高");
    expect(confirm().disabled).toBe(true);
    press("cancel");
    expect(apply).not.toHaveBeenCalled();
  });

  it("allows retry but does not authorize outdated results",async () => {
    const {inspect,canEdit,apply} = setup();
    inspect.mockRejectedValueOnce(Error("请稍后再试"));
    press("open");
    await screen.findByTestId("studio-style-retry");
    expect(by("issue").textContent).toContain("请稍后再试");
    inspect.mockImplementationOnce(async () => ({...result(),childIdx:9}));
    press("retry");
    await screen.findByTestId("studio-style-retry");
    expect(by("issue").textContent).toBe(STALE_TARGET);
    press("retry");
    await ready();
    press("scope-reusable");
    change("role","h4");
    canEdit.mockReturnValue(false);
    press("confirm");
    expect(by("issue").textContent).toBe(STALE_TARGET);
    expect(apply).not.toHaveBeenCalled();
  });

  it("rechecks authority after inspection and when the draft is replaced",async () => {
    const {inspect,canEdit,commit,replaceContent} = setup();
    inspect.mockImplementationOnce(async () => {
      canEdit.mockReturnValue(false);
      return result();
    });
    press("open");
    await screen.findByTestId("studio-style-retry");
    expect(by("issue").textContent).toBe(STALE_TARGET);
    canEdit.mockReturnValue(true);
    press("retry");
    await ready();
    replaceContent();
    press("scope-once");
    change("role","h1");
    expect(confirm().disabled).toBe(true);
    expect(by("issue").textContent).toBe(STALE_TARGET);
    expect(commit).not.toHaveBeenCalled();
  });

  it("does not inspect an expired selection",() => {
    const {canEdit,inspect} = setup();
    canEdit.mockReturnValue(false);
    press("open");
    expect(screen.getByRole("alert").textContent).toBe(STALE_TARGET);
    expect(inspect).not.toHaveBeenCalled();
  });
});
