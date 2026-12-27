// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ParagraphRail } from "../../../lib/studioPageMap/selection";
import type { PageFragment, TargetMap } from "../../../lib/studioPageMap/targets";
import type { DocBlock } from "../../../types/document";
import type { StudioDirectContent, StudioDirectOperation, StudioWordOwner } from "../../../types/studioPageMap";
import { resetModalStackForTests } from "../../common/ModalDialog";
import type { RailWindow, StudioWordPages, StudioWordPageState } from "../studioWordPages";
import { WordTargetInspector } from "../WordTargetInspector";

const images = vi.hoisted(() => ({ pickImageFile: vi.fn(), readLocalImageDataUri: vi.fn() }));
vi.mock("../../../lib/tauri/runtime", () => ({ pickImageFile: images.pickImageFile }));
vi.mock("../../../lib/tauri/documentApi", () => ({ readLocalImageDataUri: images.readLocalImageDataUri }));

const decode = vi.fn();
beforeEach(() => {
  decode.mockResolvedValue(undefined);
  vi.stubGlobal("Image",class {
    naturalWidth = 1;
    naturalHeight = 1;
    decode = decode;
  });
});

afterEach(() => {
  cleanup();
  resetModalStackForTests();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

const by = (name: string) => screen.getByTestId("studio-edit-"+name);
const press = (name: string) => fireEvent.click(by(name));
const field = () => by("text") as HTMLTextAreaElement;
const change = (name: string,value: string) => fireEvent.change(by(name),{target: { value }});
const locate = (value: string) => fireEvent.change(screen.getByLabelText("定位内容"),{target: { value }});
const picture = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

const paragraph: DocBlock = {
  id: "letter", type: "paragraph", align: "center", layoutRef: "cover",
  runs: [{ text: "甲",bold: true }, { text: "甲",italic: true },{ text: "  乙" }],
};
const table: DocBlock = {
  id: "details", type: "table", headers: ["序号","姓名"], rows: [["示例",""]],
  grid: { layoutRef: "form", cells: [{ row: 1, col: 0, colSpan: 2 }] },
  headerRuns: [[{ text: "序号" }],[{ text: "姓名", bold: true }]],
  rowRuns: [[[{ text: "示例", color: "886633" }],[]]],
};
const image: DocBlock = {
  id: "logo", type: "image", src: "data:image/jpeg;base64,/9j/", align: "center", alt: "logo",
  layout: { widthEmu: 12000, heightEmu: 15000, crop: { left: 50 } },
};

function mappedSheet(seq: number, empty: boolean) {
  const owner = (ordinal: number, blockId: string, kind: "paragraph" | "table" | "picture",
    paragraphStart: number, paragraphEnd: number): StudioWordOwner => ({
    blockId, childIndex: ordinal+7, zone: "editable", paragraphStart, paragraphEnd, marks: [],
    unit: { ordinal, kind, pictureCount: Number(kind === "picture") },
  });
  const line = owner(0,"letter","paragraph",0,6);
  const row = owner(1,"details","table",6,18);
  const logo = owner(2,"logo","picture",19,21);
  const box = (owner: StudioWordOwner, y: number, kind: PageFragment["kind"]): PageFragment => ({
    kind, owner, x: 18, y, width: 160, height: 20,
    story: 1, start: owner.paragraphStart, end: owner.paragraphEnd,
  });
  const header = { table: 1, cell: 2, row: 1, col: 2, span: 1, rowSpan: 1 };
  const body = { table: 1, cell: 3, row: 2, col: 1, span: 2, rowSpan: 1 };
  const map: TargetMap = {
    pageNumber: 1, width: 200, height: 240, images: [], owners: new Map(),
    fragments: empty ? [] : [
      box(line,10,"paragraph"),
      ...[0,1].map(start => ({ ...box(line,10,"text"), x: 20+20*start, width: 20,
        start, end: start+1, utf16: { start, end: start+1 } })),
      { ...box(line,10,"mark"), x: 62, width: 8, start: 3, end: 4, mark: "space", hint: true },
      { ...box(row,50,"table"), height: 50 },
      { ...box(row,50,"cell"), cell: header, x: 100, width: 70 },
      { ...box(row,75,"cell"), cell: body },
      box(logo,115,"paragraph"),
      { ...box(logo,115,"picture"), x: 90, width: 30, end: 20 },
    ],
  };
  const canvas = document.createElement("canvas");
  canvas.width = 400;
  canvas.height = 480;
  const sheet: RailWindow = {
    rail: new ParagraphRail([map]),
    pages: [{ canvas, targets: map, identity: {
      sessionId: "test", documentId: "book", fieldRevision: 0, revision: seq, mode: "authoring",
      generation: "print-"+seq, pageNumber: 1, pageCount: 1, engine: "word", outputId: "page-"+seq,
      inputSha256: "s", pdfSha256: "p", environmentSha256: "e",
      box: { x: 0,y: 0,width: 200,height: 240,origin: "topLeft", rotation: 0, userUnit: 1 },
    }}],
  };
  return sheet;
}

function fixture(blocks: DocBlock[] = [paragraph,table,image], protection?: StudioDirectContent["protection"],
  form?: StudioDirectContent["form"], nativeFixed?: boolean, owners?: StudioDirectContent["owners"]) {
  const geometry = { top: 20, scale: 1, live: true, allowed: true };
  let port: HTMLDivElement;
  function refresh(seq: number, blocks: DocBlock[]): StudioWordPageState {
    const sheet = mappedSheet(seq,!blocks.length);
    const page = sheet.pages[0];
    page.canvas.getBoundingClientRect = () => new DOMRect(50,geometry.top-(port?.scrollTop ?? 0),
      200*geometry.scale,240*geometry.scale);
    return { page, railWindow: blocks.length ? sheet : undefined, status: "ready", stale: false,
      directContent: { baseHash: "fixture",blocks,protection,form,nativeFixed,owners } };
  }
  let state = refresh(1,blocks);
  const viewer = {
    get state() { return state; },
    isLive: (sheet: RailWindow) => geometry.live && sheet === state.railWindow,
    canUse: vi.fn(() => geometry.allowed),
    canAssign: vi.fn(() => false),
  } as unknown as StudioWordPages;
  const commit = vi.fn<(_op: StudioDirectOperation) => void>();
  const onOpenChange = vi.fn();
  const onLocate = vi.fn();
  function display(restoreId?: string, preview = false, disabled = false) {
    return <WordTargetInspector state={state} viewer={viewer} controls={<span>Word</span>}
      locate={vi.fn()} preview={preview} editor={{ content: state.directContent!, commit, commitCells:vi.fn(), disabled, restoreId, onOpenChange,
        locate:onLocate }} />;
  }
  const ui = render(display());
  port = screen.getByTestId<HTMLDivElement>("studio-word-raster");
  port.getBoundingClientRect = () => new DOMRect(0,0,320,340);
  Object.defineProperties(port,{ clientHeight: { value: 340 },clientWidth: { value: 320 } });
  let capture: number | undefined;
  port.setPointerCapture = id => { capture = id; };
  port.releasePointerCapture = () => { capture = undefined; };
  port.hasPointerCapture = id => id === capture;
  const click = (y: number,x = 40) => {
    const point = { button: 0, pointerId: 7, isPrimary: true, clientX: x, clientY: y };
    fireEvent.pointerDown(port,point);
    fireEvent.pointerUp(port,point);
  };
  function reflow(restoreId: string, next = blocks) {
    state = refresh(2,next);
    ui.rerender(display(restoreId));
  }
  return { commit,geometry,viewer,port,click,reflow,ui,display,onOpenChange,onLocate };
}

const item = (name: string) => screen.getByTestId("studio-field-"+name);
const choose = (name: string) => fireEvent.click(item(name));
const fill = (name: string,value: string) => fireEvent.change(item(name),{ target:{ value } });
const source = () => item("text") as HTMLTextAreaElement;
function mark(start: number, end = start) {
  source().setSelectionRange(start,end);
  fireEvent.select(source());
}
const key = "f_"+"a".repeat(32);
const pair = {
  definitions:[{ key,label:"姓名",initial:"默认值" }],
  occurrences:[
    { blockId:"letter",key,occurrenceId:"o_"+"a".repeat(32),start:0,end:1 },
    { blockId:"details",key,occurrenceId:"o_"+"b".repeat(32),cell:{row:0,col:1},start:0,end:2 },
  ],
};

describe("a writable slot within retained native material", () => {
  it("grants only a whole origin in a native fixed table and rechecks the active page", () => {
    const grid: DocBlock = { id:"details", type:"table", headers:[], rows:[["Label",""],["Example",""]],
      grid:{ cells:[{ row:1,col:0,colSpan:2 }] } };
    const blocks = [paragraph,grid,image];
    const { click,port,commit,geometry } = fixture(blocks,undefined,undefined,true,
      blocks.map((b,i) => ({ id:String(i),fixed:i === 1,blockIds:[b.id] })));
    expect(by("toolbar").textContent).toContain("单元格");
    expect(screen.getAllByLabelText("可写区")).toHaveLength(2);
    expect(screen.getByLabelText("中间固定")).toBeTruthy();
    locate("cell");
    click(80,160);
    expect(port.dataset.editable).toBe("false");
    expect(screen.queryByTestId("studio-edit-open")).toBeNull();
    expect(screen.queryByTestId("studio-cells-open")).toBeNull();
    choose("open");
    expect(screen.queryByTestId("studio-field-text")).toBeNull();
    fill("label","Name");
    choose("confirm");
    expect(commit.mock.calls[0][0]).toMatchObject({ type:"bind",id:"details",expected:"",
      occurrence:{cell:{row:0,col:1},start:0,end:0}, definition:{label:"Name"} });
    click(105,80);
    choose("open");
    fill("label","Other");
    geometry.allowed = false;
    choose("confirm");
    expect(item("issue").textContent).toContain("权限");
    expect(commit).toHaveBeenCalledOnce();
  });

  it("keeps native fixed text out of the editor even when Word maps it as an editable line", () => {
    const { click, port, commit } = fixture([paragraph,table,image],undefined,undefined,true,[
      { id: "fixed", fixed: true, blockIds: [paragraph.id] },
      { id: "body", fixed: false, blockIds: [table.id, image.id] },
    ]);
    expect(screen.getByLabelText("开头固定")).toBeTruthy();
    click(40);
    expect(port.dataset.editable).toBe("false");
    expect(by("toolbar").querySelectorAll("button")).toHaveLength(0);
    fireEvent.keyDown(port, { key: "Enter" });
    expect(screen.queryByTestId("studio-edit-open")).toBeNull();
    expect(commit).not.toHaveBeenCalled();
  });

  it("allows heading text only and leaves tables, pictures and multi-block ranges read-only", () => {
    const heading: DocBlock = { id:"letter", type:"heading", level:2, text:"Item" };
    const { click,port,commit,viewer } = fixture([heading,table,image],undefined,undefined,true);
    expect(screen.queryByTestId("studio-edit-insert")).toBeNull();
    for (const y of [80,145]) {
      click(y);
      expect(port.dataset.editable).toBe("false");
      expect(by("toolbar").querySelectorAll("button")).toHaveLength(0);
    }
    click(40);
    fireEvent.keyDown(port,{ key:"ArrowDown",shiftKey:true });
    expect(port.dataset.members).toBe("7,8");
    expect(by("toolbar").querySelectorAll("button")).toHaveLength(0);
    click(40);
    expect(by("toolbar").querySelectorAll("button")).toHaveLength(1);
    press("open");
    change("text","New title");
    press("confirm");
    expect(commit).toHaveBeenCalledWith({
      type:"update",index:0,id:"letter",block:expect.objectContaining({ ...heading,text:"New title" }),
    });
    expect(viewer.canAssign).toHaveBeenCalled();
    expect(screen.queryByTestId("studio-example-mark")).toBeNull();
  });
});

describe("template field authoring", () => {
  it("preselects a verified repeated glyph and creates an independent field with the same label", () => {
    const { click,commit } = fixture(undefined,undefined,pair);
    click(40,100);
    expect(screen.queryByTestId("studio-edit-open")).toBeNull();
    choose("open");
    expect(source().selectionStart).toBe(1);
    expect(source().selectionEnd).toBe(2);
    expect(item("dialog").textContent).toContain("「甲」");
    fill("label"," 姓名 ");
    choose("confirm");
    expect(commit).toHaveBeenCalledOnce();
    expect(commit.mock.calls[0][0]).toEqual({
      type:"bind",index:0,id:"letter",expected:"甲",
      definition:{key:expect.stringMatching(/^f_[0-9a-f]{32}$/),label:"姓名"},
      occurrence:{blockId:"letter",key:expect.not.stringMatching(key),start:1,end:2,
        occurrenceId:expect.stringMatching(/^o_[0-9a-f]{32}$/)},
    });
  });

  it("binds only explicit ranges from a paragraph strip and refuses guessed offsets or a broken grapheme", () => {
    const { click,commit } = fixture([{type:"paragraph",id:"letter",runs:[
      { text:"💡",bold:true },{ text:"文\t字\n" },
    ]},table,image]);
    click(40);
    choose("open");
    fill("label","作者");
    choose("confirm");
    expect(item("issue").textContent).toContain("原文");
    mark(1,2);
    choose("confirm");
    expect(item("issue").textContent).toContain("完整");
    mark(2,4);
    choose("confirm");
    expect(item("issue").textContent).toContain("制表符");
    expect(commit).not.toHaveBeenCalled();
    mark(0,3);
    fill("initial","新文档");
    choose("confirm");
    expect(commit.mock.calls[0][0]).toMatchObject({
      expected:"💡文",occurrence:{start:0,end:3},definition:{label:"作者",initial:"新文档"},
    });
  });

  it("treats an empty paragraph as an explicit blank and never defaults to the proof", () => {
    const { click,commit } = fixture([{type:"paragraph",id:"letter",runs:[]},table,image]);
    click(40);
    choose("open");
    fill("label","填空");
    choose("confirm");
    expect(commit.mock.calls[0][0]).toMatchObject({ expected:"",occurrence:{start:0,end:0} });
  });

  it("refuses the first field when an unprotected section break would invalidate the writing policy", () => {
    const { click,commit } = fixture([paragraph,table,image,{type:"section_break",id:"end"}]);
    click(40,100);
    choose("open");
    fill("label","作者");
    choose("confirm");
    expect(item("issue").textContent).toContain("分节符");
    expect(commit).not.toHaveBeenCalled();
  });

  it("rejects overlapping substitutions and touching insertion points, then links an explicit caret", () => {
    const { click,commit } = fixture(undefined,undefined,pair);
    click(40);
    choose("open");
    fill("link",key);
    expect(item("dialog").textContent).toContain("默认值");
    expect(screen.queryByTestId("studio-field-label")).toBeNull();
    for (const [start,end] of [[0,2],[0,0],[1,1]]) {
      mark(start,end);
      choose("confirm");
      expect(item("issue").textContent).toContain("已有填写项");
    }
    expect(commit).not.toHaveBeenCalled();
    mark(2);
    choose("confirm");
    expect(commit).toHaveBeenCalledExactlyOnceWith({
      type:"bind",index:0,id:"letter",expected:"",
      occurrence:{key,occurrenceId:expect.stringMatching(/^o_/),blockId:"letter",start:2,end:2},
    });
  });

  it("accepts an entire merged cell origin, never an unrelated cell or a guessed space", () => {
    const { click,commit } = fixture(undefined,undefined,pair);
    locate("mark");
    click(40,116);
    expect(screen.queryByTestId("studio-field-open")).toBeNull();
    locate("cell");
    click(80,160);
    expect(screen.queryByTestId("studio-edit-open")).toBeNull();
    click(105,80);
    expect(by("open")).toBeTruthy();
    choose("open");
    fill("link",key);
    choose("confirm");
    expect(commit.mock.calls[0][0]).toMatchObject({
      type:"bind",id:"details",expected:"示例",occurrence:{cell:{row:1,col:0},key,start:0,end:2},
    });
  });

  it("distinguishes header, merged origin and border hits on the fixed table toolbar", () => {
    const { click } = fixture(undefined,{ prefixIds:["letter","details"],suffixIds:[],editableFieldKeys:[] });
    locate("cell");
    click(80,160);
    expect(screen.queryByTestId("studio-cells-open")).toBeNull();
    expect(screen.queryByTestId("studio-field-open")).toBeNull();
    click(105,68);
    expect(screen.queryByTestId("studio-cells-open")).toBeNull();
    click(105,80);
    fireEvent.click(screen.getByTestId("studio-cells-open"));
    expect(screen.getByTestId<HTMLInputElement>("studio-cells-origin-2-1").checked).toBe(true);
    expect(screen.queryByTestId("studio-cells-origin-2-2")).toBeNull();
    expect(screen.queryByTestId("studio-cells-origin-1-2")).toBeNull();
    fireEvent.click(screen.getByRole("button",{name:"取消"}));
  });

  it("locates existing positions without selection but only changes a freshly verified owner", () => {
    const { click,commit,onLocate,geometry } = fixture(undefined,undefined,pair);
    choose("list");
    expect(screen.queryByTestId("studio-field-edit")).toBeNull();
    fireEvent.click(screen.getAllByTestId("studio-field-locate")[1]);
    expect(onLocate).toHaveBeenCalledExactlyOnceWith(pair.occurrences[1]);
    click(40);
    choose("list");
    choose("edit");
    expect(item("dialog").textContent).toContain("2 处位置");
    fill("label","撰稿人");
    fill("initial","");
    choose("confirm");
    expect(commit).toHaveBeenCalledExactlyOnceWith({
      type:"editField",index:0,id:"letter",occurrenceId:pair.occurrences[0].occurrenceId,
      definition:{key,label:"撰稿人"},
    });
    choose("list");
    choose("unbind");
    expect(item("dialog").textContent).toContain("带入新文档");
    geometry.allowed = false;
    choose("confirm");
    expect(item("issue").textContent).toContain("重新选择");
    choose("cancel");
    expect(commit).toHaveBeenCalledOnce();
    geometry.allowed = true;
    choose("list");
    choose("unbind");
    choose("confirm");
    expect(commit).toHaveBeenLastCalledWith({
      type:"unbind",index:0,id:"letter",occurrenceId:pair.occurrences[0].occurrenceId,
    });
  });

  it("keeps dependent removals atomic and requires the specific conflict acknowledgement", () => {
    const { click,commit } = fixture(undefined,undefined,pair);
    click(82);
    press("remove");
    expect(by("dialog").textContent).toContain("姓名 · 第 1 行第 2 列");
    fireEvent.keyDown(by("dialog"),{key:"Enter",ctrlKey:true});
    expect(commit).not.toHaveBeenCalled();
    press("cancel");
    press("remove");
    press("unbind");
    press("confirm");
    expect(commit).toHaveBeenCalledExactlyOnceWith({
      type:"remove",index:1,id:"details",unbindIds:[pair.occurrences[1].occurrenceId],
    });
  });

  it("rejects changed geometry on open and an obsolete generation on commit", () => {
    const { click,geometry,commit,reflow } = fixture();
    click(40);
    geometry.top++;
    choose("open");
    expect(screen.queryByTestId("studio-field-dialog")).toBeNull();
    geometry.top--;
    click(40);
    choose("open");
    mark(1,2);
    fill("label","填写项");
    reflow("letter");
    choose("confirm");
    expect(commit).not.toHaveBeenCalled();
    expect(item("issue").textContent).toContain("重新选择");
  });
});

describe("focused editing on verified Word pages", () => {
  it.each([["X","B"],["A","X"],["👋","B"]])(
    "retains run formatting when pasting %s%s over a complete selection", (left,right) => {
      const source: DocBlock = {
        id:"letter",type:"paragraph",runs:[{text:"A",bold:true},{text:"B",italic:true}],
      };
      const { click,commit } = fixture([source,table,image]);
      click(40);
      press("open");
      field().setSelectionRange(0,2);
      fireEvent(field(),new InputEvent("beforeinput",{ bubbles:true,inputType:"insertFromPaste" }));
      const value = left+right;
      fireEvent.change(field(),{ target:{ value,selectionStart:value.length,selectionEnd:value.length } });
      press("confirm");
      expect(commit).toHaveBeenCalledExactlyOnceWith({
        type:"update",id:"letter",index:0,
        block:{...source,runs:[{text:left,bold:true},{text:right,italic:true}]},
      });
    });

  it("keeps the editor open if several keystrokes would change the style of a shared end", () => {
    const source: DocBlock = {
      id:"letter",type:"paragraph",runs:[{text:"A",bold:true},{text:"B",italic:true}],
    };
    const { click,commit } = fixture([source,table,image]);
    click(40);
    press("open");
    field().setSelectionRange(0,2);
    fireEvent(field(),new InputEvent("beforeinput",{ bubbles:true,inputType:"insertText" }));
    change("text","X");
    change("text","XB");
    press("confirm");
    expect(by("issue").textContent).toContain("分次修改");
    expect(field().value).toBe("XB");
    expect(commit).not.toHaveBeenCalled();
  });

  it.each([["deleteContentBackward",1],["deleteContentForward",0]] as const)(
    "uses the actual collapsed caret on %s between identically spelled runs", (inputType,caret) => {
      const source: DocBlock = {
        id:"letter", type:"paragraph",runs:[{text:"甲",bold:true},{text:"甲",italic:true}],
      };
      const { click,commit } = fixture([source,table,image]);
      click(40);
      press("open");
      field().setSelectionRange(caret,caret);
      fireEvent(field(),new InputEvent("beforeinput",{ bubbles:true,inputType }));
      fireEvent.change(field(),{ target:{ value:"甲",selectionStart:0,selectionEnd:0 } });
      press("confirm");
      expect(commit).toHaveBeenCalledExactlyOnceWith({
        type:"update",id:"letter",index:0,block:{...source,runs:[{text:"甲",italic:true}]},
      });
    });

  it("places a repeated glyph precisely and treats IME composition as one local edit", () => {
    const { click,port,commit,ui,display } = fixture();
    click(40,100);
    fireEvent.keyDown(port,{key:"Enter"});
    expect(field().selectionStart).toBe(1);
    expect(field().selectionEnd).toBe(2);
    fireEvent.compositionStart(field());
    change("text","甲yi  乙");
    fireEvent.keyDown(field(),{ key:"Enter", ctrlKey:true, isComposing:true });
    fireEvent.keyDown(field(),{ key:"Escape", isComposing:true });
    expect(commit).not.toHaveBeenCalled();
    ui.rerender(display());
    expect(field().value).toBe("甲yi  乙");
    change("text","甲一  乙");
    field().setSelectionRange(2,2);
    fireEvent.compositionEnd(field());
    fireEvent.keyDown(field(),{ key:"Enter", ctrlKey:true });
    expect(commit).toHaveBeenCalledExactlyOnceWith({
      type:"update", index:0, id:"letter",
      block: { ...paragraph, runs: [{ text:"甲",bold:true },{ text:"一",italic:true },{ text:"  乙" }] },
    });
    expect(screen.queryByTestId("studio-edit-dialog")).toBeNull();
  });

  it("uses the strip for uncertain spaces and accepts an explicit caret without guessing", () => {
    const { click,commit } = fixture();
    locate("mark");
    click(40,116);
    expect(screen.queryByTestId("studio-edit-open")).toBeNull();
    expect(by("toolbar").textContent).toContain("页边");
    click(40);
    press("open");
    field().setSelectionRange(3,4);
    fireEvent(field(),new InputEvent("beforeinput",{ bubbles:true, inputType:"insertText" }));
    fireEvent.change(field(),{ target: { value:"甲甲 好乙",selectionStart:4,selectionEnd:4 }});
    press("confirm");
    expect(commit).toHaveBeenCalledExactlyOnceWith({
      type:"update", index:0, id:"letter",
      block:{ ...paragraph, runs:[{ text:"甲", bold:true },{ text:"甲",italic:true },{ text:" 好乙" }]},
    });
  });

  it("cancels local changes, returns focus, and keeps the original logical owner", () => {
    const { click,commit,port,onOpenChange } = fixture();
    click(40);
    press("open");
    change("text","替换");
    fireEvent.keyDown(field(),{ key:"Escape" });
    expect(commit).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(by("open"));
    expect(onOpenChange.mock.calls).toEqual([[true],[false]]);
    expect(port.dataset.blockId).toBe("letter");
    press("open");
    expect(field().value).toBe("甲甲  乙");
    press("cancel");
  });

  it.each(["shift","scale","stale","permission","disabled"])("rejects %s after opening the editor", reason => {
    const { click,commit,geometry,ui,display } = fixture();
    click(40);
    press("open");
    change("text","新文字");
    if (reason === "shift") geometry.top += 6;
    if (reason === "scale") geometry.scale = 1.2;
    if (reason === "stale") geometry.live = false;
    if (reason === "permission") geometry.allowed = false;
    if (reason === "disabled") {
      ui.rerender(display(undefined,false,true));
      ui.rerender(display());
    }
    press("confirm");
    expect(commit).not.toHaveBeenCalled();
    expect(by("issue").textContent).toContain("重新选择");
    expect(field().value).toBe("新文字");
  });

  it("rechecks geometry on open, allows scrolling, then restores only the same surviving block", () => {
    const { click,port,geometry,commit,reflow } = fixture();
    click(40);
    geometry.top++;
    press("open");
    expect(screen.queryByTestId("studio-edit-dialog")).toBeNull();
    geometry.top--;
    fireEvent.keyDown(port,{key:"Escape"});
    click(40);
    port.scrollTop = 8;
    fireEvent.scroll(port);
    press("open");
    change("text","编辑");
    press("confirm");
    expect(commit).toHaveBeenCalledTimes(1);
    reflow("letter");
    expect(port.dataset.blockId).toBe("letter");
    reflow("letter",[{ ...paragraph, id:"new" },table,image]);
    expect(port.dataset.blockId).toBeUndefined();
    expect(screen.queryByTestId("studio-edit-open")).toBeNull();
  });

  it("never enables an arbitrary preview hit, and rejects a changed ordinal", () => {
    const { ui,display,click,commit } = fixture([table,paragraph,image]);
    click(40);
    expect(screen.queryByTestId("studio-edit-open")).toBeNull();
    expect(by("toolbar").textContent).toContain("重新选择");
    ui.rerender(display(undefined,true));
    expect(screen.queryByTestId("studio-edit-toolbar")).toBeNull();
    expect(commit).not.toHaveBeenCalled();
  });

  it.each(["heading","title","subtitle"] as const)("preserves %s identity and structure and refuses blank titles", type => {
    const source: DocBlock = type === "heading" ? { type, id:"letter",text:"甲甲  乙",level:2,numbered:true }
      : { type, id:"letter",text:"甲甲  乙" };
    const { click,commit } = fixture([source,table,image]);
    click(40);
    press("open");
    change("text"," ");
    press("confirm");
    expect(by("issue").textContent).toContain("标题");
    expect(commit).not.toHaveBeenCalled();
    change("text","修改后");
    press("confirm");
    expect(commit).toHaveBeenCalledExactlyOnceWith({
      type:"update", id:"letter",index:0,block:{...source,text:"修改后"},
    });
  });

  it("preserves manual marks, rejects partial graphemes and surfaces commit failures without closing", () => {
    const source: DocBlock = { type:"paragraph",id:"letter",runs:[{text:"💡\t甲\n"}] };
    const { click,commit } = fixture([source,table,image]);
    click(40,100);
    expect(screen.queryByTestId("studio-edit-open")).toBeNull();
    expect(by("toolbar").textContent).toContain("放置光标");
    click(40);
    press("open");
    change("text","甲乙");
    press("confirm");
    expect(by("issue").textContent).toContain("换行");
    expect(commit).not.toHaveBeenCalled();
    change("text","💡\t乙\n");
    commit.mockImplementationOnce(() => { throw Error("内容超出限制"); });
    press("confirm");
    expect(by("issue").textContent).toBe("内容超出限制");
    expect(field().value).toBe("💡\t乙\n");
    press("confirm");
    expect(commit).toHaveBeenLastCalledWith({
      type:"update",id:"letter",index:0,block:{...source,runs:[{text:"💡\t乙\n"}]},
    });
  });

  it("changes a merged cell origin and leaves its grid, covered slot and heading styles intact", () => {
    const { click,commit } = fixture();
    click(82);
    expect(by("toolbar").textContent).toContain("单元格");
    expect(screen.queryByTestId("studio-edit-open")).toBeNull();
    locate("cell");
    click(105,80);
    expect(by("open").textContent).toContain("第 2 行第 1 列");
    expect(by("cell-highlight")).toBeTruthy();
    expect(screen.queryByTestId("studio-edit-remove")).toBeNull();
    press("open");
    expect(field().value).toBe("示例");
    change("text","新值");
    press("confirm");
    expect(commit).toHaveBeenCalledExactlyOnceWith({
      type:"update",index:1,id:"details",
      block:{ ...table,rows:[["新值",""]],rowRuns:[[[{text:"新值",color:"886633"}],[]]] },
    });
  });

  it("edits a verified header origin and refuses a mismatched span", () => {
    const { click,commit } = fixture([paragraph,{...table,grid:{}},image]);
    locate("cell");
    click(105,80);
    expect(by("toolbar").textContent).toContain("合并范围");
    expect(screen.queryByTestId("studio-edit-open")).toBeNull();
    click(80,160);
    press("open");
    expect(field().value).toBe("姓名");
    change("text","名称");
    press("confirm");
    expect(commit).toHaveBeenCalledExactlyOnceWith({
      type:"update",index:1,id:"details",
      block:{ ...table,grid:{},headers:["序号","名称"],headerRuns:[[{text:"序号"}],[{text:"名称",bold:true}]] },
    });
  });

  it("creates a bounded table before the exact target as one operation", () => {
    const { click,commit } = fixture();
    click(40);
    press("insert");
    change("kind","table");
    change("side","before");
    change("cols","65");
    press("confirm");
    expect(commit).not.toHaveBeenCalled();
    expect(by("issue").textContent).toContain("65536");
    change("cols","2");
    const cells = screen.getAllByTestId("studio-edit-cell");
    expect(cells).toHaveLength(4);
    fireEvent.change(cells[1],{target:{value:"内容"}});
    press("confirm");
    expect(commit).toHaveBeenCalledExactlyOnceWith({
      type:"insert",id:"letter",index:0,side:"before",
      block:{ type:"table", id:expect.stringMatching(/^b-[0-9a-f]{32}$/),
        headers:[], rows:[["","内容"],["",""]], grid:{} },
    });
  });

  it("allows a first empty paragraph without a map only when content is empty", () => {
    const { commit } = fixture([]);
    press("insert");
    expect(screen.queryByTestId("studio-edit-side")).toBeNull();
    press("confirm");
    expect(commit).toHaveBeenCalledExactlyOnceWith({
      type:"first",block:{type:"paragraph",id:expect.stringMatching(/^b-[0-9a-f]{32}$/),runs:[{text:""}]},
    });
  });

  it("allows authors to edit a fixed edge and preserves protected membership and the last writable item", () => {
    const { click,commit } = fixture([paragraph,table,image],{
      prefixIds:["letter"],suffixIds:["logo"],editableFieldKeys:[],
    });
    click(40);
    expect(by("open")).toBeTruthy();
    expect(screen.queryByTestId("studio-edit-remove")).toBeNull();
    press("insert");
    expect(screen.queryByText("所选内容之前")).toBeNull();
    change("text","新段");
    press("confirm");
    expect(commit).toHaveBeenCalledExactlyOnceWith({
      type:"insert",index:0,id:"letter",side:"after",
      block:{type:"paragraph",id:expect.any(String),runs:[{text:"新段"}]},
    });
    click(82);
    expect(screen.queryByTestId("studio-edit-remove")).toBeNull();
  });

  it.each([[40,"letter",0],[80,"details",1],[145,"logo",2]] as const)(
    "requires explicit confirmation before removing the whole owner at y=%i", (y,id,index) => {
      const { click,commit } = fixture();
      click(y);
      press("remove");
      press("cancel");
      expect(commit).not.toHaveBeenCalled();
      press("remove");
      press("confirm");
      expect(commit).toHaveBeenCalledExactlyOnceWith({ type:"remove",id,index });
    });

  it("rejects the margin caret and changes only the verified centered image's bytes", async () => {
    const { click,commit } = fixture();
    images.pickImageFile.mockResolvedValue("C:/test/logo.png");
    images.readLocalImageDataUri.mockResolvedValue(picture);
    locate("picture");
    click(145,80);
    expect(screen.queryByTestId("studio-edit-open")).toBeNull();
    click(145,155);
    press("open");
    press("pick");
    await screen.findByAltText("所选图片预览");
    expect(decode).toHaveBeenCalledOnce();
    expect(images.readLocalImageDataUri).toHaveBeenCalledWith("C:/test/logo.png", undefined, { directAuthoring: true });
    expect(commit).not.toHaveBeenCalled();
    press("confirm");
    expect(commit).toHaveBeenCalledExactlyOnceWith({
      type:"update",index:2,id:"logo",block:{ ...image,src:picture },
    });
  });

  it("cancels a native picker, rejects other formats and inserts a self-contained image", async () => {
    const { click,commit } = fixture();
    images.pickImageFile.mockResolvedValueOnce(null).mockResolvedValue("C:/test/pic.png");
    images.readLocalImageDataUri.mockResolvedValueOnce("data:image/gif;base64,AA==").mockResolvedValue(picture);
    click(40);
    press("insert");
    change("kind","image");
    press("pick");
    await waitFor(() => expect((by("pick") as HTMLButtonElement).disabled).toBe(false));
    expect(images.readLocalImageDataUri).not.toHaveBeenCalled();
    press("pick");
    await waitFor(() => expect(by("issue").textContent).toContain("PNG"));
    press("pick");
    await screen.findByAltText("所选图片预览");
    press("confirm");
    expect(commit).toHaveBeenCalledExactlyOnceWith({
      type:"insert",id:"letter",index:0,side:"after",
      block:{ type:"image",id:expect.any(String),src:picture },
    });
  });

  it.each(["damaged","oversize","zero"])("requires a bounded successful decode and refuses a %s image", async problem => {
    const { click,commit } = fixture();
    images.pickImageFile.mockResolvedValue("C:/test/logo.png");
    images.readLocalImageDataUri.mockResolvedValue(picture);
    if (problem === "damaged") decode.mockRejectedValue(new Error("broken"));
    else vi.stubGlobal("Image", class {
      naturalWidth = problem === "zero" ? 0 : 4097;
      naturalHeight = 4096;
      decode = decode;
    });
    click(145);
    press("open");
    press("pick");
    await waitFor(() => expect(by("issue").textContent).toContain(problem === "damaged" ? "解码" : "16,777,216"));
    expect((by("confirm") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(by("pick"),{ key:"Enter", ctrlKey:true });
    expect(commit).not.toHaveBeenCalled();
  });

  it.each(["picker","reader","decoder"])("invalidates a pending %s before any image mutation", async stage => {
    const { click,commit,geometry } = fixture();
    let finish!: (result: string) => void;
    const promise = new Promise<string>(resolve => { finish = resolve; });
    images.pickImageFile.mockResolvedValue(stage === "picker" ? promise : "C:/test/logo.png");
    images.readLocalImageDataUri.mockResolvedValue(stage === "reader" ? promise : picture);
    if (stage === "decoder") decode.mockReturnValue(promise);
    click(145);
    press("open");
    press("pick");
    if (stage === "reader") await waitFor(() => expect(images.readLocalImageDataUri).toHaveBeenCalled());
    if (stage === "decoder") await waitFor(() => expect(decode).toHaveBeenCalled());
    geometry.allowed = false;
    await act(async () => { finish(stage === "picker" ? "C:/test/logo.png" : picture); await promise; });
    expect(by("issue").textContent).toContain("重新选择");
    if (stage === "picker") expect(images.readLocalImageDataUri).not.toHaveBeenCalled();
    expect(screen.queryByAltText("所选图片预览")).toBeNull();
    expect(commit).not.toHaveBeenCalled();
  });
});
