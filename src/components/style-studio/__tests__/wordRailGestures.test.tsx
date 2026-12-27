// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ParagraphRail } from "../../../lib/studioPageMap/selection";
import type { PageFragment, TargetMap } from "../../../lib/studioPageMap/targets";
import type { StudioWordOwner } from "../../../types/studioPageMap";
import type { RailWindow, StudioWordPages, StudioWordPageState } from "../studioWordPages";
import { WordPageControls, WordTargetInspector } from "../WordTargetInspector";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function fixture(reference = false, partial = false, height = 340) {
  const root = { scale: 1, live: true, shift: 0 };
  const makeOwner = (index: number, start: number, end: number, kind: "table" | "paragraph" | "boundary"): StudioWordOwner => ({
    blockId: "private-id-" + index, childIndex: index, paragraphStart: start, paragraphEnd: end,
    zone: reference ? "source" : "editable", marks: [],
    unit: { ordinal: index, kind, pictureCount: index === 1 ? 1 : 0 },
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
      box(split,180,1,5,"paragraph"), box(split,180,2,3,"text"),
      { ...box(split,180,3,4,"text"), x:40 }, { ...box(split,180,4,5,"text"), x:65.25 },
      box(split,130,1,2,"picture")),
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
      20 + root.shift + (pageNumber-1)*(240*root.scale+20) - (port?.scrollTop ?? 0), 200 * root.scale, 240 * root.scale);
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
  const viewer = { isLive: (s: RailWindow) => root.live && s === sheet, canUse } as unknown as StudioWordPages;
  const locate = vi.fn();
  const visible = vi.fn();
  const state: StudioWordPageState = { status: "ready", stale: false, page: pages[0], railWindow: sheet };
  const display = (preview = false, page = 1) =>
    <WordTargetInspector viewer={viewer} state={{ ...state, page: pages[page-1] }}
      controls={<span>Word</span>} preview={preview} onVisible={visible} locate={locate} />;
  const ui = render(display());
  port = screen.getByTestId<HTMLDivElement>("studio-word-raster");
  port.getBoundingClientRect = () => new DOMRect(0,0,320,height);
  Object.defineProperties(port,{ clientHeight: { value: height },clientWidth: { value: 320 } });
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
  return { root, state, visible, port, down, up, move, click, display, ui, canUse, locate };
}

describe("Word page strip gestures", () => {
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

  it("paints one text path per selected page, preserving fractional gaps and exact CPs", () => {
    const { port, move, down, up } = fixture();
    down(300,80);
    move(210,80);
    const highlights = screen.getAllByTestId("studio-rail-text");
    expect(highlights).toHaveLength(2);
    expect(highlights[0].getAttribute("viewBox")).toBe("0 0 200 240");
    expect(highlights[0].getAttribute("preserveAspectRatio")).toBe("none");
    expect(highlights[0].querySelector("path")?.getAttribute("d")).toBe("M20 180h40v20h-40ZM65.25 180h20v20h-20Z");
    expect(highlights[1].querySelector("path")?.getAttribute("d")).toBe("M20 10h20v20h-20Z");
    expect(port.querySelectorAll('[data-highlighted="selected"]')).toHaveLength(2);
    move(210,100);
    expect(highlights[0].querySelector("path")?.getAttribute("d")).toBe("M40 180h20v20h-20ZM65.25 180h20v20h-20Z");
    up(210,100);
    expect(port.dataset.anchorCp).toBe("7");
    expect(port.dataset.focusCp).toBe("3");
    expect(screen.getAllByTestId("studio-rail-text")[0]).toBe(highlights[0]);
    fireEvent.keyDown(window,{key:"Escape"});
    expect(screen.queryByTestId("studio-rail-text")).toBeNull();
    expect(port.querySelector("[data-highlighted]")).toBeNull();
  });

  it("reuses line, picture and text overlays without leaving a selection on either sheet", () => {
    const { port, move, down, up } = fixture(true,false,420);
    move(210,80);
    const boxes = screen.getAllByTestId("studio-word-highlight");
    const positions = boxes.map(box => box.style.cssText);
    expect(boxes).toHaveLength(3);
    expect(boxes.every(box => box.classList.contains("bg-sky-400/15"))).toBe(true);
    down(210,80);
    move(300,80);
    up(300,80);
    const paths = screen.getAllByTestId("studio-rail-text").map(svg => svg.querySelector("path")!);
    expect(paths).toHaveLength(2);
    expect(boxes.every(box => box.isConnected && box.classList.contains("bg-blue-500/15"))).toBe(true);
    fireEvent.keyDown(window,{ key:"Escape" });
    expect(port.dataset.members).toBeUndefined();
    expect(boxes.every(box => box.isConnected && box.classList.contains("invisible"))).toBe(true);
    expect(paths.every(path => path.isConnected && !path.hasAttribute("d"))).toBe(true);
    expect(screen.queryByTestId("studio-word-highlight")).toBeNull();
    down(300,80);
    move(210,80);
    up(210,80);
    expect(port.dataset.anchorCp).toBe("7");
    expect(port.dataset.focusCp).toBe("2");
    expect(paths.every(path => path.isConnected && path.hasAttribute("d"))).toBe(true);
    screen.getAllByTestId("studio-word-highlight").forEach((box,i) => {
      expect(box).toBe(boxes[i]);
      expect(box.style.cssText).toBe(positions[i]);
    });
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
    expect(port.scrollTop).toBeGreaterThan(0);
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

  it.each([1,-1])("accelerates long vertical pulls only at the deep edge, direction %d", direction => {
    const height = 1080;
    const { port, root, down, move, up } = fixture(true,false,height);
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame",(callback: FrameRequestCallback) => frames.push(callback));
    root.shift = port.scrollTop = 1200;
    down(direction > 0 ? 210 : 618);
    move(direction > 0 ? height-1 : 1);
    const first = (port.scrollTop-1200) * direction;
    expect(first).toBeGreaterThan(136);
    expect(first).toBeLessThanOrEqual(height / 3);
    act(() => frames.shift()!(16));
    const held = (port.scrollTop-1200) * direction - first;
    expect(held).toBeGreaterThan(72);
    expect(held).toBeLessThanOrEqual(height / 9);
    const position = port.scrollTop;
    move(height / 2);
    act(() => frames.shift()!(32));
    expect(port.scrollTop).toBe(position);
    expect(frames).toHaveLength(0);
    up((direction > 0 ? 618 : 210) - (position-1200));
    expect(port.dataset.members).toBe("1,2,3");
    expect(port.dataset.editable).toBe("false");
  });

  it.each([1,-1])("turns to the adjacent sheet on a steep pull with room for a split target, direction %d", direction => {
    const { port, root, down, move, up, canUse } = fixture(false,false,1000);
    root.scale = 4;
    // Large sheets separated by 20px, with the adjacent sheet partially visible.
    port.scrollTop = direction > 0 ? 280 : 580;
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame",(cb: FrameRequestCallback) => frames.push(cb));
    const start = direction > 0 ? 780 : 1080;
    const end = direction > 0 ? 1080 : 780;
    down(start-port.scrollTop,170);
    move(direction > 0 ? 999 : 1,170);
    const landed = port.scrollTop;
    expect(landed).toBe(direction > 0 ? 900 : 80);
    expect(end-landed).toBeGreaterThan(100);
    expect(end-landed).toBeLessThan(900);
    act(() => frames.shift()!(16));
    expect(port.scrollTop).toBe(landed);
    move(end-landed,170);
    act(() => frames.shift()!(performance.now()+100));
    expect(frames).toHaveLength(0);
    expect(port.scrollTop).toBe(landed);
    up(end-landed,170);
    expect(port.dataset.anchorCp).toBe(direction > 0 ? "2" : "7");
    expect(port.dataset.focusCp).toBe(direction > 0 ? "7" : "2");
    expect(port.dataset.members).toBe("1");
    expect(canUse).toHaveBeenCalledOnce();
  });

  it("retains context on a full turn and resumes small steps only while held", () => {
    const { port, root, down, move, up } = fixture(true,false,1000);
    root.scale = 4;
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame",(cb: FrameRequestCallback) => frames.push(cb));
    down(124);
    move(999);
    expect(port.scrollTop).toBe(900);
    act(() => frames.shift()!(performance.now()+100));
    expect(port.scrollTop).toBeGreaterThan(900);
    expect(port.scrollTop).toBeLessThanOrEqual(1012);
    const landed = port.scrollTop;
    up(1360-landed);
    expect(port.dataset.members).toBe("0,1,2");
    expect(port.dataset.editable).toBe("false");
    act(() => frames.shift()!(performance.now()+120));
    expect(port.scrollTop).toBe(landed);
  });

  it("keeps a slow approach in the continuous band even at the deepest edge", () => {
    const { port, root, down, move } = fixture(false,false,1000);
    root.scale = 4;
    down(124);
    move(360);
    move(600);
    move(800);
    move(999);
    expect(port.scrollTop).toBeLessThanOrEqual(130);
  });

  it("cancels a page turn if the new scroll position changes a page transform", () => {
    const { port, root, down, move, up, canUse } = fixture(false,false,1000);
    root.scale = 4;
    let position = 0;
    Object.defineProperty(port,"scrollTop",{
      get() { return position; },
      set(value: number) { position = value; root.shift++; },
    });
    down(124);
    move(999);
    expect(position).toBe(900);
    expect(port.dataset.cancelReason).toBe("scale");
    up(1080-position);
    expect(port.dataset.members).toBeUndefined();
    expect(canUse).not.toHaveBeenCalled();
  });

  it.each([[300,339],[46,320]])("keeps the normal precision band from %d to %d", (from,to) => {
    const { port, down, move } = fixture();
    down(from);
    move(to);
    expect(port.scrollTop).toBe(Math.ceil(4 + 68 * ((to-284)/56) ** 2));
  });

  it("checks for unexpected geometry changes on both sides of a fast scroll", () => {
    const { port, root, down, move, up, canUse } = fixture(false,false,1080);
    let position = 0;
    Object.defineProperty(port,"scrollTop",{
      get() { return position; },
      set(value: number) { position = value; root.shift++; },
    });
    down(210);
    move(1079);
    expect(position).toBeGreaterThan(136);
    expect(port.dataset.cancelReason).toBe("scale");
    up(618-position);
    expect(port.dataset.members).toBeUndefined();
    expect(canUse).not.toHaveBeenCalled();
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
