// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ParagraphRail } from "../../../lib/studioPageMap/selection";
import * as api from "../../../lib/tauri";
import { BUILTIN_STYLE_PRESETS } from "../../../presets/stylePresets";
import type { StudioSourceRangeReview } from "../../../types/studioCompare";
import type { PageFragment, TargetMap } from "../../../lib/studioPageMap/targets";
import type { StudioWordOwner } from "../../../types/studioPageMap";
import type { DirectEditorContext } from "../DirectContentEditor";
import type { RailWindow, StudioWordPages, StudioWordPageState } from "../studioWordPages";
import { WordPageControls, WordTargetInspector } from "../WordTargetInspector";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function fixture(reference = false, partial = false, reviewSource = false, variant?: "gap" | "picture" | "edges") {
  const root = { scale: 1, live: true, shift: 0 };
  const makeOwner = (index: number, start: number, end: number, kind: "table" | "paragraph" | "boundary"): StudioWordOwner => ({
    blockId: "private-id-" + index, childIndex: variant === "gap" && index > 1 ? index + 1 : index, paragraphStart: start, paragraphEnd: end,
    zone: reference ? "source" : "editable", marks: [],
    unit: { ordinal: index, kind: variant === "picture" && index === 1 ? "picture" : kind, pictureCount: index === 1 ? 1 : 0 },
  });
  const blank = makeOwner(0,0,1,"paragraph");
  const split = makeOwner(1,1,9,"paragraph");
  const table = makeOwner(2,9,16,"table");
  const boundary = makeOwner(3,16,17,"boundary");
  function box(owner: StudioWordOwner, y: number, start: number, end: number, kind: PageFragment["kind"]): PageFragment {
    return {
      owner, kind, story: 1, start, end, x: 20, y, width: 135, height: 20,
      ...(kind === "text" && { width: 20, utf16: { start: start - 1, end: end - 1 } }),
    };
  }
  function map(pageNumber: number, ...fragments: PageFragment[]): TargetMap {
    return { pageNumber, width: 200, height: 240, images: [], owners: new Map(), fragments };
  }
  const maps = [
    map(1, box(blank,16,0,1,"paragraph"), { ...box(blank,16,0,1,"mark"), hint: true, mark: "empty" },
      box(split,180,1,5,"paragraph"), box(split,180,2,3,"text"), box(split,130,1,2,"picture")),
    map(2, box(split,10,5,9,"paragraph"), box(split,10,7,8,"text"), box(table,80,9,12,"table")),
    map(3, box(table,10,12,16,"table"), box(boundary,68,16,17,"paragraph")),
  ];
  if (partial) maps.pop();
  let port: HTMLDivElement;
  const pages: RailWindow["pages"] = maps.map(targets => {
    const canvas = document.createElement("canvas");
    canvas.width = 400;
    canvas.height = 480;
    const { pageNumber } = targets;
    canvas.getBoundingClientRect = () => new DOMRect(50,
      20 + root.shift + (pageNumber-1)*260 - (port?.scrollTop ?? 0), 200 * root.scale, 240 * root.scale);
    return {
      identity: {
        engine: "word", sessionId: "session", documentId: "letter", fieldRevision: 0,
        revision: 1, mode: reference ? "reference" : "authoring", generation: "run",
        pageNumber, pageCount: 3, outputId: "out-" + pageNumber,
        inputSha256: "s", pdfSha256: "p", environmentSha256: "e",
        box: { x: 0, y: 0, width: 200, height: 240, origin: "topLeft", rotation: 0, userUnit: 1 },
      },
      canvas, targets,
    };
  });
  const sheet: RailWindow = { pages, rail: new ParagraphRail(maps) };
  const canUse = vi.fn(() => true);
  const viewer = { isLive: (s: RailWindow) => root.live && s === sheet, canUse, canAssign: () => false } as unknown as StudioWordPages;
  const editor: DirectEditorContext | undefined = variant === "edges" ? {
    disabled: false, commit: vi.fn(), content: {
      baseHash: "test", nativeFixed: true,
      blocks: [
        { type:"paragraph", id:blank.blockId, runs:[] },
        { type:"paragraph", id:split.blockId, runs:[{ text:"Example" }] },
        { type:"table", id:table.blockId, headers:[], rows:[["A"]] },
        { type:"page_break", id:boundary.blockId },
      ],
      protection: { prefixIds:[blank.blockId], suffixIds:[table.blockId,boundary.blockId], editableFieldKeys:[] },
    },
  } : undefined;
  const locate = vi.fn();
  const visible = vi.fn();
  const draft = { profile: BUILTIN_STYLE_PRESETS[0], accept: vi.fn() };
  const state: StudioWordPageState = { status: "ready", stale: false, page: pages[0], railWindow: sheet };
  const display = (preview = false, page = 1) =>
    <WordTargetInspector viewer={viewer} editor={editor} state={{ ...state, page: pages[page-1] }}
      controls={<span>Word</span>} preview={preview} reviewSource={reviewSource ? draft : undefined} onVisible={visible} locate={locate} />;
  const ui = render(display());
  port = screen.getByTestId<HTMLDivElement>("studio-word-raster");
  port.getBoundingClientRect = () => new DOMRect(0,0,320,340);
  Object.defineProperties(port,{ clientHeight: { value: 340 },clientWidth: { value: 320 } });
  let capture: number | undefined;
  port.setPointerCapture = vi.fn(id => { capture = id; });
  port.releasePointerCapture = vi.fn(() => { capture = undefined; });
  port.hasPointerCapture = id => id === capture;
  const point = (x: number,y: number,shiftKey = false) => ({
    button: 0, pointerId: 4, isPrimary: true, clientX: x, clientY: y, shiftKey,
  });
  const down = (y: number,x = 40,shift = false) => fireEvent.pointerDown(port,point(x,y,shift));
  const up = (y: number,x = 40) => fireEvent.pointerUp(port,point(x,y));
  const move = (y: number,x = 40) => fireEvent.pointerMove(port,point(x,y));
  const click = (y: number,x = 40,shift = false) => { down(y,x,shift); up(y,x); };
  return { root, state, visible, port, down, up, move, click, display, ui, canUse, locate, draft };
}

describe("review of a proposed source writing range", () => {
  const result = { reviewId: "review", startChildIdx: 1, endChildIdxExclusive: 3, totalChildren: 4, tables: 1 };
  const check = () => screen.getByTestId<HTMLButtonElement>("studio-source-range-check");
  beforeEach(() => {
    vi.spyOn(api,"discardStudioSourceRange").mockResolvedValue(undefined);
  });

  it("orders reversed strip endpoints, includes the entire split paragraph, picture and table, and never grants edits", async () => {
    const review = vi.spyOn(api,"reviewStudioSourceRange").mockResolvedValue(result);
    const { port, down, up, canUse } = fixture(true,false,true);
    expect(check().disabled).toBe(true);
    port.scrollTop = 100;
    down(270);
    up(110);
    expect(port.dataset.members).toBe("1,2");
    expect(port.dataset.editable).toBe("false");
    fireEvent.click(check());
    expect(review).toHaveBeenCalledWith({
      sessionId:"session", revision:1, fieldRevision:0, generation:"run", inputSha256:"s", pdfSha256:"p", children:[1,2],
    });
    const summary = await screen.findByTestId("studio-source-range-review");
    expect(summary.textContent).toContain("第 2 至 3 项");
    expect(summary.textContent).toContain("含 1 张整表");
    expect(summary.textContent).toContain("选中内容将保留");
    expect(summary.textContent).toContain("仅正文可编辑");
    expect(screen.getAllByText("1 项拟固定")).toHaveLength(2);
    expect(canUse).not.toHaveBeenCalled();
    fireEvent.keyDown(window,{ key:"Escape" });
    expect(api.discardStudioSourceRange).toHaveBeenCalledWith("session",0,"review");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(check());
    expect(port.dataset.members).toBe("1,2");
  });

  it("selects whole paragraphs even over text and refuses partial tables, gaps and section boundaries", () => {
    const review = vi.spyOn(api,"reviewStudioSourceRange");
    const partial = fixture(true,true,true);
    partial.port.scrollTop = 100;
    partial.click(270);
    expect(partial.port.dataset.cancelReason).toBe("incomplete");
    expect(check().disabled).toBe(true);
    partial.click(110,80);
    expect(partial.port.dataset.members).toBe("1");
    expect(partial.port.dataset.hoverKind).toBe("paragraph");
    expect(partial.port.dataset.editable).toBe("false");
    expect(check().disabled).toBe(false);
    const modes = screen.getByLabelText<HTMLSelectElement>("定位内容");
    expect(modes.value).toBe("paragraph");
    expect(Array.from(modes.options, option => option.value)).toEqual(["paragraph","table"]);
    expect(screen.getByTestId("studio-word-location").textContent).toContain("已选中");
    expect(screen.getByTestId("studio-word-location").textContent).not.toContain("仅供查看");
    partial.ui.unmount();
    const { port, click } = fixture(true,false,true,"gap");
    click(210);
    fireEvent.keyDown(port,{ key:"ArrowDown",shiftKey:true });
    expect(port.dataset.members).toBe("1,3");
    expect(check().disabled).toBe(true);
    fireEvent.keyDown(port,{ key:"ArrowDown" });
    expect(port.dataset.members).toBe("4");
    expect(check().disabled).toBe(true);
    expect(review).not.toHaveBeenCalled();
  });

  it("clears a removed retained span and allows a fresh selection of the same paragraph", async () => {
    vi.spyOn(api,"reviewStudioSourceRange").mockResolvedValue({ ...result,endChildIdxExclusive:2,tables:0 });
    const { port,click } = fixture(true,false,true);
    click(210,80);
    fireEvent.click(screen.getByTestId("studio-source-range-add"));
    const list = await screen.findByTestId("studio-source-range-list");
    expect(check().textContent).toContain("1 处");
    fireEvent.click(list.querySelector("button")!);
    expect(port.dataset.members).toBeUndefined();
    expect(check().disabled).toBe(true);
    expect(screen.queryByTestId("studio-word-highlight")).toBeNull();
    click(210,80);
    expect(check().disabled).toBe(false);
    expect(port.dataset.members).toBe("1");
  });

  it.each(["cancel","switch","unmount","scale","retire"])("discards late reviews after %s", async reason => {
    let resolve!: (reply: StudioSourceRangeReview) => void;
    vi.spyOn(api,"reviewStudioSourceRange").mockImplementation(() => new Promise(done => { resolve = done; }));
    const { root, port, click, display, ui } = fixture(true,false,true);
    click(210);
    fireEvent.keyDown(port,{ key:"ArrowDown",shiftKey:true });
    fireEvent.click(check());
    expect(screen.getByText("正在核对原稿和选区边界…")).toBeTruthy();
    if (reason === "cancel") fireEvent.click(screen.getByTestId("studio-source-range-cancel"));
    if (reason === "switch") ui.rerender(display(true));
    if (reason === "unmount") ui.unmount();
    if (reason === "scale") root.shift = 15;
    if (reason === "retire") root.live = false;
    await act(async () => resolve(result));
    expect(vi.mocked(api.discardStudioSourceRange).mock.calls).toEqual([["session",0,"review"]]);
    expect(screen.queryByTestId("studio-source-range-review")).toBeNull();
    if (reason === "cancel") expect(port.dataset.members).toBe("1,2");
    if (reason === "scale" || reason === "retire") expect(screen.getByRole("alert").textContent).toContain("已更新");
    else expect(screen.queryByRole("dialog")).toBeNull();
  });

  it.each(["accepted","failed"])("transfers authority across synchronous unmount only when %s", async resultKind => {
    vi.spyOn(api,"reviewStudioSourceRange").mockResolvedValue(result);
    vi.spyOn(api,"confirmStudioSourceRange").mockResolvedValue({
      sourceRange:"receipt", baseHash:"b".repeat(64), operations:[],
    });
    const { click, port, ui, draft } = fixture(true,false,true);
    draft.accept.mockImplementation(() => {
      ui.unmount();
      if (resultKind === "failed") throw Error("rejected");
    });
    click(210);
    fireEvent.keyDown(port,{ key:"ArrowDown",shiftKey:true });
    fireEvent.click(check());
    const confirm = await screen.findByTestId("studio-source-range-confirm");
    await act(async () => { fireEvent.click(confirm); });
    expect(draft.accept).toHaveBeenCalledOnce();
    expect(api.discardStudioSourceRange).toHaveBeenCalledTimes(resultKind === "accepted" ? 0 : 1);
  });

  it("reports unexpected release failures but treats a retired print as already released", async () => {
    const report = vi.spyOn(console,"error").mockImplementation(() => {});
    vi.spyOn(api,"reviewStudioSourceRange").mockResolvedValue(result);
    vi.mocked(api.discardStudioSourceRange)
      .mockRejectedValueOnce("[STUDIO_PAGE_STALE] closed").mockRejectedValueOnce("IPC unavailable");
    const { click, port, ui } = fixture(true,false,true);
    click(210);
    fireEvent.keyDown(port,{ key:"ArrowDown",shiftKey:true });
    fireEvent.click(check());
    const dismiss = await screen.findByTestId("studio-source-range-cancel");
    await screen.findByTestId("studio-source-range-confirm");
    await act(async () => { fireEvent.click(dismiss); });
    expect(report).not.toHaveBeenCalled();
    fireEvent.click(check());
    await screen.findByTestId("studio-source-range-confirm");
    await act(async () => ui.unmount());
    expect(report).toHaveBeenCalledExactlyOnceWith("无法释放原稿划区授权","IPC unavailable");
  });

  it("rejects stale geometry before IPC, unsupported cuts and mismatched responses", async () => {
    const review = vi.spyOn(api,"reviewStudioSourceRange")
      .mockRejectedValueOnce("书签跨越边界").mockResolvedValueOnce({ ...result, startChildIdx: 0 })
      .mockResolvedValueOnce({ ...result, reviewId: "" });
    const { port, click, root } = fixture(true,false,true);
    click(210);
    fireEvent.keyDown(port,{ key:"ArrowDown",shiftKey:true });
    root.scale = 2;
    fireEvent.click(check());
    expect(review).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toContain("已更新");
    fireEvent.click(screen.getByTestId("studio-source-range-cancel"));
    root.scale = 1;
    for (const error of ["书签跨越边界","已更新","已更新"]) {
      fireEvent.click(check());
      expect((await screen.findByTestId("studio-source-range-error")).textContent).toContain(error);
      fireEvent.click(screen.getByTestId("studio-source-range-cancel"));
    }
    expect(api.discardStudioSourceRange).toHaveBeenCalledOnce();
    expect(port.dataset.editable).toBe("false");
  });

  it("accepts a complete picture anchor, ignores an earlier cancelled check and rejects a whole-source reply", async () => {
    let resolve!: (reply: StudioSourceRangeReview) => void;
    const review = vi.spyOn(api, "reviewStudioSourceRange")
      .mockImplementationOnce(() => new Promise(done => { resolve = done; }))
      .mockResolvedValueOnce({ ...result, endChildIdxExclusive:2, tables:0 })
      .mockResolvedValueOnce({ ...result, startChildIdx:0, endChildIdxExclusive:1, totalChildren:1, tables:0 });
    const { click } = fixture(true,false,true,"picture");
    click(46);
    fireEvent.click(check());
    fireEvent.click(screen.getByTestId("studio-source-range-cancel"));
    click(210);
    fireEvent.click(check());
    expect(review).toHaveBeenLastCalledWith(expect.objectContaining({ children: [1] }));
    const summary = await screen.findByTestId("studio-source-range-review");
    await act(async () => resolve({ ...result, reviewId:"older", startChildIdx:0, endChildIdxExclusive:1, tables:0 }));
    expect(vi.mocked(api.discardStudioSourceRange).mock.calls).toEqual([["session",0,"older"]]);
    expect(summary.textContent).toContain("第 2 项");
    fireEvent.click(screen.getByTestId("studio-source-range-cancel"));
    click(46);
    fireEvent.click(check());
    expect((await screen.findByTestId("studio-source-range-error")).textContent).toContain("全文可写");
    expect(api.discardStudioSourceRange).toHaveBeenCalledTimes(3);
  });
});

describe("Word page strip gestures", () => {
  it("labels the pending or selected range instead of an unrelated hovered edge", () => {
    const { click, down, move, up, port } = fixture(false,false,false,"edges");
    const status = screen.getByTestId("studio-word-location");
    move(46);
    expect(status.textContent).toContain("开头固定");
    click(210);
    move(46);
    expect(port.dataset.hoverChild).toBe("0");
    expect(port.dataset.members).toBe("1");
    expect(port.dataset.editable).toBe("true");
    expect(status.textContent).not.toContain("固定");
    down(210);
    move(46);
    expect(status.textContent).toContain("拖选中");
    expect(status.textContent).not.toContain("固定");
    up(46);
    expect(port.dataset.members).toBe("0,1");
    expect(status.textContent).not.toContain("固定");
    click(46);
    move(210);
    expect(status.textContent).toContain("开头固定");
  });

  it("links hover, a complete split paragraph, its picture and an independent mark layer", () => {
    const { port, move, click, canUse, locate } = fixture();
    expect(screen.getAllByTestId("studio-rail-strip")).toHaveLength(3);
    expect(screen.getAllByTestId("studio-rail-page")[0].dataset.pageNumber).toBe("1");
    move(210,80);
    expect(port.dataset.hoverChild).toBe("1");
    expect(port.dataset.hoverCp).toBe("2");
    expect(screen.getAllByTestId("studio-word-highlight")).toHaveLength(3);
    move(300);
    expect(port.dataset.hoverPage).toBe("2");
    expect(port.dataset.hoverCp).toBeUndefined();
    click(300);
    expect(port.dataset.members).toBe("1");
    expect(port.dataset.editable).toBe("true");
    expect(canUse).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByTestId("studio-rail-toggle-marks"));
    expect(screen.getByText("¶")).toBeTruthy();
    expect(screen.getAllByTestId("studio-word-highlight")).toHaveLength(3);
    expect(screen.getByTestId("studio-word-location").textContent).toContain("第 1 至 2 页");
    expect(port.dataset.members).toBe("1");
    expect(document.body.textContent).not.toContain("private-id");
    expect(locate).not.toHaveBeenCalled();
  });

  it("keeps exact reversed text CPs and rejects mixed strip and text endpoints", () => {
    const { down, up, port, move } = fixture();
    down(300,80);
    move(210,80);
    expect(port.dataset.members).toBeUndefined();
    expect(port.dataset.dragging).toBe("true");
    expect(port.setPointerCapture).toHaveBeenCalledWith(4);
    up(210,80);
    expect(port.dataset.anchorPage).toBe("2");
    expect(port.dataset.anchorCp).toBe("7");
    expect(port.dataset.focusCp).toBe("2");
    expect(port.releasePointerCapture).toHaveBeenCalledWith(4);
    down(210,80);
    up(300);
    expect(port.dataset.cancelReason).toBe("miss");
    expect(port.dataset.members).toBeUndefined();
    move(46,80);
    expect(port.dataset.hoverChild).toBe("0");
    down(46,80);
    up(46,80);
    expect(port.dataset.members).toBeUndefined();
  });

  it("extends in reverse with Shift-click, then advances the interval using the keyboard", () => {
    const { click, port, canUse } = fixture();
    click(300);
    click(46,40,true);
    expect(port.dataset.anchorChild).toBe("1");
    expect(port.dataset.focusChild).toBe("0");
    expect(port.dataset.members).toBe("0,1");
    fireEvent.keyDown(port,{ key: "ArrowDown", shiftKey: true });
    expect(port.dataset.members).toBe("1");
    fireEvent.keyDown(port,{ key: "ArrowDown", shiftKey: true });
    expect(port.dataset.members).toBe("1,2");
    expect(port.scrollTop).toBeGreaterThan(0);
    expect(canUse).toHaveBeenCalledTimes(4);
    fireEvent.keyDown(port,{ key: "ArrowDown" });
    expect(port.dataset.editable).toBe("false");
    expect(canUse).toHaveBeenCalledTimes(4);
    expect(fireEvent.keyDown(window,{ key: "Escape" })).toBe(false);
    expect(port.dataset.members).toBeUndefined();
  });

  it("can start keyboard navigation beside a continuation without extending into it", () => {
    const { port } = fixture(false,true);
    fireEvent.keyDown(port,{ key: "ArrowUp" });
    expect(port.dataset.members).toBe("1");
    fireEvent.keyDown(port,{ key: "ArrowDown", shiftKey: true });
    expect(port.dataset.members).toBeUndefined();
    expect(port.dataset.cancelReason).toBe("incomplete");
  });

  it("scrolls a captured stationary pointer in both directions and stops on release", () => {
    const { down, up, move, port, locate } = fixture();
    const frames = new Map<number,FrameRequestCallback>();
    let index = 0;
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      frames.set(++index,cb);
      return index;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
    const step = () => act(() => {
      const [[id,cb]] = frames;
      frames.delete(id);
      cb(16);
    });
    down(46);
    move(338);
    step();
    step();
    expect(port.scrollTop).toBeGreaterThan(100);
    up(370-port.scrollTop);
    expect(port.dataset.members).toBe("0,1,2");
    expect(frames.size).toBe(0);
    const before = port.scrollTop;
    down(370-port.scrollTop);
    move(2);
    step();
    step();
    expect(port.scrollTop).toBeLessThan(before);
    up(46-port.scrollTop);
    expect(port.dataset.anchorChild).toBe("2");
    expect(port.dataset.focusChild).toBe("0");
    expect(frames.size).toBe(0);
    expect(locate).not.toHaveBeenCalled();
  });

  it("blocks an incomplete table and preserves the relative scroll position while zooming", () => {
    const { port, click, canUse } = fixture(false,true);
    port.scrollTop = 100;
    fireEvent.scroll(port);
    click(270);
    expect(port.dataset.cancelReason).toBe("incomplete");
    expect(screen.getByTestId("studio-word-location").textContent).toContain("范围不完整");
    expect(canUse).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("页面缩放"), { target: { value: "-2" } });
    expect(port.scrollTop).toBe(100);
    expect(screen.getByRole("option", { name: "适合整页" })).toBeTruthy();
  });

  it("tracks visible sheets under a stationary pointer and respects an explicit jump back", () => {
    const { move, port, display, ui, visible } = fixture();
    move(46);
    expect(port.dataset.hoverChild).toBe("0");
    port.scrollTop = 254;
    fireEvent.scroll(port);
    expect(port.dataset.hoverChild).toBe("1");
    expect(port.dataset.hoverPage).toBe("2");
    expect(visible).toHaveBeenLastCalledWith(2);
    port.scrollTop = 255;
    fireEvent.scroll(port);
    expect(visible).toHaveBeenCalledTimes(2);
    ui.rerender(display(false,1));
    expect(port.scrollTop).toBe(0);
    expect(visible).toHaveBeenLastCalledWith(1);
  });

  it("uses the visible page for the navigation input and both adjacent commands", () => {
    const { state } = fixture();
    const show = vi.fn();
    const nav = render(<WordPageControls state={state} visible={2} show={show} />);
    expect(screen.getByLabelText<HTMLInputElement>("跳至页码").value).toBe("2");
    fireEvent.click(screen.getByLabelText("下一页"));
    fireEvent.click(screen.getByLabelText("上一页"));
    expect(show.mock.calls).toEqual([[3],[1]]);
    nav.rerender(<WordPageControls state={state} visible={3} show={show} />);
    expect(screen.getByLabelText<HTMLInputElement>("跳至页码").value).toBe("3");
    expect(screen.getByLabelText<HTMLButtonElement>("下一页").disabled).toBe(true);
  });

  it("allows scrolling but rejects a same-scale page translation during capture", () => {
    const { root, port, down, up, canUse } = fixture();
    down(46);
    port.scrollTop = 100;
    fireEvent.scroll(port);
    up(200);
    expect(port.dataset.members).toBe("0,1");
    fireEvent.keyDown(window,{ key: "Escape" });
    expect(port.scrollTop).toBe(100);
    down(110);
    root.shift = 12;
    up(212);
    expect(port.dataset.cancelReason).toBe("scale");
    expect(port.dataset.members).toBeUndefined();
    expect(canUse).toHaveBeenCalledTimes(1);
  });

  it("only inspects a reference and immediately removes all strips for preview", () => {
    const { port, click, down, up, canUse, display, ui } = fixture(true);
    click(210);
    expect(port.dataset.members).toBe("1");
    expect(port.dataset.editable).toBe("false");
    expect(canUse).not.toHaveBeenCalled();
    down(46);
    ui.rerender(display(true));
    expect(port.releasePointerCapture).toHaveBeenCalled();
    up(300);
    expect(port.dataset.members).toBeUndefined();
    expect(screen.queryByTestId("studio-rail-strip")).toBeNull();
    expect(screen.queryByTestId("studio-word-locate")).toBeNull();
  });

  it.each(["stale","capture","scale","escape","zoom","commit"])("rejects a gesture after %s", reason => {
    const { down, up, port, root, canUse } = fixture();
    down(46);
    if (reason === "stale") root.live = false;
    if (reason === "scale") root.scale = 1.2;
    if (reason === "escape") fireEvent.keyDown(window,{ key: "Escape" });
    if (reason === "capture") fireEvent.pointerCancel(port,{ pointerId: 4 });
    if (reason === "zoom") fireEvent.change(screen.getByLabelText("页面缩放"), { target: { value: "75" } });
    if (reason === "commit") canUse.mockReturnValue(false);
    up(300);
    expect(port.dataset.members).toBeUndefined();
    expect(port.dataset.dragging).toBe("false");
    expect(port.releasePointerCapture).toHaveBeenCalled();
  });
});
