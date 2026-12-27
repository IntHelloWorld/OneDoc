// @vitest-environment happy-dom
import { StrictMode } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DirectStudioCanvas } from "../DirectStudioCanvas";
import type { RenderStudioPagesRequest, StudioDraftSessionInfo, StudioPagination,
  StudioRangeReply, StudioRangeRequest } from "../../../types/studioCompare";
import { BUILTIN_STYLE_PRESETS } from "../../../presets/stylePresets";
import { StudioWordPages, type StudioWordPageState } from "../studioWordPages";

const print = vi.hoisted(() => vi.fn<(req:RenderStudioPagesRequest) => Promise<StudioPagination>>());
const review = vi.hoisted(() => vi.fn<(req:StudioRangeRequest) => Promise<StudioRangeReply>>());
const cancel = vi.hoisted(() => vi.fn(async () => {}));
const raster = vi.hoisted(() => vi.fn());
const surfaces = vi.hoisted(() => [] as HTMLCanvasElement[]);
const destroy = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("../../../lib/tauri", () => ({
  renderStudioPages:print,cancelRender:cancel,reviewStudioRange:review,
}));
vi.mock("../studioPdfObjects", () => ({
  readPrintedPage:async () => ({
    width:800,height:600,glyphs:[{ x:50,y:70,width:10,height:12,text:"x" }],objects:[],
  }),
}));
vi.mock("pdfjs-dist", () => ({
  GlobalWorkerOptions:{},
  getDocument:({data}:{data:Uint8Array}) => ({
    destroy,
    promise:Promise.resolve({
      numPages:data[0],
      getPage:async (pageNumber:number) => ({
        pageNumber,view:[0,0,800,600],rotate:0,userUnit:1,
        getViewport:() => ({ width:1600,height:1200 }),
        render:({canvas}:{canvas:HTMLCanvasElement}) => {
          surfaces.push(canvas);
          return { promise:Promise.resolve(raster(pageNumber)),cancel:vi.fn() };
        },
        cleanup:vi.fn(),
      }),
    }),
  }),
}));

let revision = 0;
function request(page:number,count = 1): RenderStudioPagesRequest {
  revision += 2;
  return {
    sessionId:"studio",documentId:"doc",mode:"authoring",revision,expectedFieldRevision:0,engine:"word",
    directDraft:{ effectiveProfile:BUILTIN_STYLE_PRESETS[0] },window:{ startPage:page,count,map:true },
  };
}

async function respond(req:RenderStudioPagesRequest,total = 75,stamp = 1):Promise<StudioPagination> {
  const startPage = Math.min(req.window!.startPage,total);
  const count = Math.min(req.window!.count,total-startPage+1);
  const data = Uint8Array.of(count,startPage,stamp);
  const digest = await crypto.subtle.digest("SHA-256",data);
  const numbers = Array.from({ length:count },(_,i) => i+startPage);
  return {
    documentId:req.documentId,sessionId:req.sessionId,mode:req.mode,revision:req.revision,fieldRevision:0,
    engine:"word",generation:crypto.randomUUID(),inputSha256:"a".repeat(64),environmentSha256:"b".repeat(64),
    pdfBase64:btoa(String.fromCharCode(...data)),
    pdfSha256:Array.from(new Uint8Array(digest),b => b.toString(16).padStart(2,"0")).join(""),
    window:{ startPage,pageCount:total },
    directContent:{ baseHash:"c".repeat(64),blocks:[{ id:"x",type:"paragraph",runs:[{ text:"x" }] }] },
    ...(req.window!.map && { layout:{ pageCount:total,pages:numbers.map(pageNumber => ({
      pageNumber,cells:[],pictures:[],lines:[{
        x:48,y:68,width:100,height:24,text:"x",start:pageNumber,end:pageNumber+1,
        story:1,rectangle:1,lineType:0,owner:{
          blockId:"x",childIndex:0,paragraphStart:pageNumber,paragraphEnd:pageNumber+1,
          marks:[],zone:"editable" as const,unit:{ ordinal:0,kind:"paragraph" as const,pictureCount:0 },
        },
      }],
    })) } }),
  };
}

function visit(viewer:StudioWordPages,page:number,count = 1,navigate = true) {
  const req = request(page,count);
  return viewer.refresh(req,page,true,{ navigate,paintRevision:req.revision-1 });
}

afterEach(cleanup);

beforeEach(() => {
  print.mockReset().mockImplementation(req => respond(req));
  review.mockReset();
  raster.mockReset();
  surfaces.length = 0;
  cancel.mockClear();
  destroy.mockClear();
});

describe("physical page windows", () => {
  it("paints local page 1 before measuring the clipped physical range and never repaints identical bytes", async () => {
    const states:StudioWordPageState[] = [];
    const viewer = new StudioWordPages(s => states.push(s));
    await visit(viewer,73,5);
    expect(states.map(s => [s.status,s.page?.identity.pageNumber,!!s.railWindow])).toEqual([
      ["loading",undefined,false],["loading",73,false],["ready",73,true],
    ]);
    expect(destroy).toHaveBeenCalledOnce();
    expect(cancel).not.toHaveBeenCalled();
    expect(states[1].page?.targets).toBeUndefined();
    expect(states[1].page?.canvas).toBe(states[2].page?.canvas);
    expect(states[2].railWindow?.pages.map(p => p.targets.pageNumber)).toEqual([73,74,75]);
    expect(raster.mock.calls.flat()).toEqual([1,2,3]);
    expect(print.mock.calls.map(([r]) => r.window)).toEqual([false,true].map(map => ({ startPage:73,count:5,map })));
    viewer.afterCommit(states[2]);
    expect(states[1].page?.canvas.width).toBe(1600);
    const interval = viewer.capture(73,75)!;
    expect(interval).toBeDefined();
    await viewer.show(75);
    expect(viewer.isCurrent(interval)).toBe(true);
    expect(viewer.state.page?.identity.pageNumber).toBe(75);
    expect(viewer.showVisit(73)).toBe(false);
    expect(print).toHaveBeenCalledTimes(2);
    viewer.close();
    expect(destroy).toHaveBeenCalledOnce();
  });

  it("clamps against a fresh page count and rerasterizes when a time field changes", async () => {
    print.mockImplementation(req => respond(req,3,req.window?.map ? 2 : 1));
    const viewer = new StudioWordPages();
    await visit(viewer,75);
    expect(viewer.state.page?.identity).toMatchObject({ pageNumber:3,pageCount:3 });
    expect(raster.mock.calls.flat()).toEqual([1,1]);
    expect(destroy).toHaveBeenCalledTimes(2);
    expect(viewer.showVisit(75)).toBe(false);
  });

  it("limits resident visits to five and never reactivates old ownership or merges printed generations", async () => {
    const viewer = new StudioWordPages();
    await visit(viewer,1);
    const prior = viewer.capture(1,1)!;
    const priorWindow = viewer.state.railWindow!;
    const output = viewer.state.page!;
    expect(prior).toBeDefined();
    await visit(viewer,2);
    const evicted = viewer.state.page!.canvas;
    for (const n of [3,4,5]) await visit(viewer,n);
    expect(destroy).toHaveBeenCalledTimes(5);
    expect(viewer.state.cachedVisit).toBeUndefined();
    expect(viewer.showVisit(1)).toBe(true);
    expect(viewer.state.cachedVisit).toBe(true);
    await viewer.show(1);
    expect(viewer.state.cachedVisit).toBe(true);
    expect(viewer.state.page?.canvas).toBe(output.canvas);
    expect(viewer.state.page?.identity).not.toBe(output.identity);
    expect(viewer.isLive(priorWindow)).toBe(false);
    expect(viewer.isCurrent(prior)).toBe(false);
    expect(viewer.capture(1,2)).toBeUndefined();
    await visit(viewer,6);
    expect(viewer.state.cachedVisit).toBeUndefined();
    expect([evicted.width,evicted.height]).toEqual([0,0]);
    expect(output.canvas.width).toBe(1600);
    expect(viewer.showVisit(2)).toBe(false);
    expect(viewer.showVisit(3)).toBe(true);
    expect(print).toHaveBeenCalledTimes(12);
    await visit(viewer,1,1,false);
    expect(output.canvas.width).toBe(0);
    expect(viewer.state.page!.canvas.width).toBe(1600);
    expect(viewer.showVisit(3)).toBe(false);
    viewer.close();
    expect(viewer.showVisit(1)).toBe(false);
  });

  it("drops old visits on environment change and keeps only a stale raster on cancellation", async () => {
    const viewer = new StudioWordPages();
    await visit(viewer,1);
    print.mockImplementation(async req => ({ ...await respond(req),environmentSha256:"8".repeat(64) }));
    await visit(viewer,10);
    expect(viewer.showVisit(1)).toBe(false);
    let finish!: (page:StudioPagination) => void;
    print.mockImplementationOnce(req => respond(req)).mockReturnValueOnce(new Promise(done => { finish = done; }));
    const pending = visit(viewer,11);
    await vi.waitFor(() => expect(print).toHaveBeenCalledTimes(6));
    const job = print.mock.calls.at(-1)![0];
    const page = viewer.state.page;
    viewer.cancel();
    expect(cancel).toHaveBeenCalledWith("studio-pages:studio",job.revision);
    finish(await respond(job));
    await pending;
    expect(viewer.state).toEqual({ status:"cancelled",page,stale:true });
    expect(page!.canvas.width).toBe(1600);
    expect(viewer.capture(11,11)).toBeUndefined();
    expect(viewer.showVisit(10)).toBe(false);
  });

  it.each([1,2])("cancels the last completed Word request while rasterizing local page %d", async delayed => {
    let finish!: () => void;
    const blocked = new Promise<void>(resolve => { finish = resolve; });
    raster.mockImplementation(page => page === delayed ? blocked : undefined);
    const viewer = new StudioWordPages();
    const pending = visit(viewer,12,5);
    await vi.waitFor(() => expect(raster).toHaveBeenCalledWith(delayed));
    expect(print).toHaveBeenCalledTimes(delayed);
    const job = print.mock.calls.at(-1)![0];
    expect(job.window?.map).toBe(delayed === 2);
    expect(cancel).not.toHaveBeenCalled();
    expect(destroy).not.toHaveBeenCalled();
    viewer.cancel();
    expect(cancel).toHaveBeenCalledWith("studio-pages:studio",job.revision);
    expect(destroy).toHaveBeenCalledOnce();
    finish();
    await pending;
    expect([surfaces.at(-1)!.width,surfaces.at(-1)!.height]).toEqual([0,0]);
    if (delayed === 2) expect(surfaces[0].width).toBe(1600);
    expect(viewer.state.status).toBe("cancelled");
    expect(viewer.state.railWindow).toBeUndefined();
    expect(viewer.capture(12,12)).toBeUndefined();
    expect(print).toHaveBeenCalledTimes(delayed);
    viewer.close();
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("keeps the lease on warm navigation and closes its latest revision from a cached visit", async () => {
    const viewer = new StudioWordPages();
    await visit(viewer,1);
    await visit(viewer,7);
    const latest = print.mock.calls.at(-1)![0];
    expect(viewer.showVisit(1)).toBe(true);
    expect(cancel).not.toHaveBeenCalled();
    expect(viewer.state.page?.identity.revision).not.toBe(latest.revision);
    viewer.close();
    expect(cancel).toHaveBeenCalledWith("studio-pages:studio",latest.revision);
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("keeps the proof decoder live while reclaiming rasters evicted by neighbor preparation", async () => {
    const viewer = new StudioWordPages();
    const sample = request(1,8);
    const { window:_window,directContent:_content,layout:_layout,...printout } = await respond(sample,8);
    const { sessionId,documentId,revision,expectedFieldRevision,engine } = sample;
    print.mockResolvedValueOnce({ ...printout,mode:"starting" });
    await viewer.refresh({
      sessionId,documentId,revision,expectedFieldRevision,engine,
      mode:"starting",directDraft:{ effectiveProfile:BUILTIN_STYLE_PRESETS[0] },
    },2);
    const initial = viewer.state.page!.canvas;
    await vi.waitFor(() => expect(raster).toHaveBeenCalledWith(1));
    expect(initial.width).toBe(1600);
    await viewer.show(7);
    await vi.waitFor(() => expect(initial.width).toBe(0));
    expect(surfaces.filter(c => c.width)).toHaveLength(5);
    expect(viewer.state.page!.canvas.width).toBe(1600);
    expect(destroy).not.toHaveBeenCalled();
    viewer.close();
    expect(destroy).toHaveBeenCalledOnce();
    expect(surfaces.every(c => !c.width && !c.height)).toBe(true);
  });

  it("repaints a speculative proof neighbor after its context was restored empty", async () => {
    const viewer = new StudioWordPages();
    const sample = request(1,5);
    const { window:_window,directContent:_content,layout:_layout,...printout } = await respond(sample,5);
    const { sessionId,documentId,revision,expectedFieldRevision,engine } = sample;
    print.mockResolvedValueOnce({ ...printout,mode:"starting" });
    await viewer.refresh({
      sessionId,documentId,revision,expectedFieldRevision,engine,
      mode:"starting",directDraft:{ effectiveProfile:BUILTIN_STYLE_PRESETS[0] },
    },2);
    await vi.waitFor(() => expect(raster).toHaveBeenCalledWith(1));
    const neighbor = surfaces[1];
    expect(raster.mock.calls[1]).toEqual([3]);
    neighbor.dispatchEvent(new Event("contextlost"));
    neighbor.dispatchEvent(new Event("contextrestored"));
    expect(neighbor.width).toBe(0);
    expect(viewer.state.page?.identity.pageNumber).toBe(2);
    await viewer.show(3);
    expect(raster.mock.calls.filter(([n]) => n === 3)).toHaveLength(2);
    expect(viewer.state.page?.canvas).not.toBe(neighbor);
    expect(viewer.state.status).toBe("ready");
    viewer.close();
  });

  it.each([2,3])("rejects an unpublished sheet restored while drawing page %d", async delayed => {
    const viewer = new StudioWordPages();
    raster.mockImplementation(page => {
      if (page !== delayed) return;
      const second = surfaces[1];
      second.dispatchEvent(new Event("contextlost"));
      second.dispatchEvent(new Event("contextrestored"));
    });
    await visit(viewer,1,3);
    expect(viewer.state).toMatchObject({ status:"failed",stale:true,error:expect.stringContaining("绘图") });
    expect(viewer.state.page?.canvas).toBe(surfaces[0]);
    expect(viewer.state.railWindow).toBeUndefined();
    expect(viewer.capture(2,2)).toBeUndefined();
    expect(surfaces.slice(1).every(c => !c.width && !c.height)).toBe(true);
    expect(destroy).toHaveBeenCalledOnce();
    expect(cancel).toHaveBeenCalledWith("studio-pages:studio",print.mock.calls.at(-1)![0].revision);
    raster.mockReset();
    await visit(viewer,1,3);
    expect(viewer.capture(1,3)).toBeDefined();
    viewer.close();
    expect(surfaces.every(c => !c.width && !c.height)).toBe(true);
  });

  it("ignores a lost paint from a cancelled request after the replacement window commits", async () => {
    const viewer = new StudioWordPages();
    let finish!: () => void;
    const blocked = new Promise<void>(resolve => { finish = resolve; });
    raster.mockImplementation(n => n === 2 ? blocked : undefined);
    const old = visit(viewer,1,3);
    await vi.waitFor(() => expect(raster).toHaveBeenCalledWith(2));
    const pending = surfaces[1];
    viewer.cancel();
    raster.mockReset();
    await visit(viewer,20,3);
    const next = viewer.state;
    pending.dispatchEvent(new Event("contextlost"));
    pending.dispatchEvent(new Event("contextrestored"));
    finish();
    await old;
    expect(pending.width).toBe(0);
    expect(viewer.state).toBe(next);
    expect(viewer.capture(20,22)).toBeDefined();
    viewer.close();
  });

  it("does not publish a window whose context was lost while releasing its PDF", async () => {
    const viewer = new StudioWordPages();
    destroy.mockImplementationOnce(async () => {
      surfaces[1].dispatchEvent(new Event("contextlost"));
      surfaces[1].dispatchEvent(new Event("contextrestored"));
    });
    await visit(viewer,1,3);
    expect(viewer.state).toMatchObject({ status:"failed",error:expect.stringContaining("绘图") });
    expect(viewer.state.page).toBeUndefined();
    expect(viewer.capture(1,3)).toBeUndefined();
    expect(surfaces.every(c => !c.width && !c.height)).toBe(true);
    expect(cancel).toHaveBeenCalledOnce();
    viewer.close();
  });

  it("removes the paint watch and frees the backing surface when render throws", async () => {
    const viewer = new StudioWordPages();
    const remove = vi.spyOn(HTMLCanvasElement.prototype,"removeEventListener");
    raster.mockImplementationOnce(() => { throw Error("paint error"); });
    try {
      await visit(viewer,1,3);
      expect(viewer.state).toMatchObject({ status:"failed",error:"paint error" });
      expect(remove).toHaveBeenCalledWith("contextlost",expect.any(Function));
      expect(surfaces[0].width).toBe(0);
      await visit(viewer,10);
      const current = viewer.state;
      surfaces[0].dispatchEvent(new Event("contextlost"));
      expect(viewer.state).toBe(current);
      expect(viewer.capture(10,10)).toBeDefined();
    } finally {
      viewer.close();
      remove.mockRestore();
    }
  });

  it("removes retired watches and ignores their callbacks after reusing the same canvas", async () => {
    const viewer = new StudioWordPages();
    const add = vi.spyOn(HTMLCanvasElement.prototype,"addEventListener");
    const remove = vi.spyOn(HTMLCanvasElement.prototype,"removeEventListener");
    const context = vi.spyOn(HTMLCanvasElement.prototype,"getContext").mockReturnValue({
      reset:vi.fn(),isContextLost:() => false,
    } as unknown as CanvasRenderingContext2D);
    try {
      await visit(viewer,1,3);
      const old = viewer.state.railWindow!.pages[1].canvas;
      const index = add.mock.calls.findIndex(([name],i) => name === "contextlost" && add.mock.contexts[i] === old);
      const callback = add.mock.calls[index][1] as EventListener;
      await visit(viewer,16,3);
      expect(remove).toHaveBeenCalledWith("contextlost",callback);
      const current = viewer.state.railWindow!;
      expect(current.pages.some(page => page.canvas === old)).toBe(true);
      callback.call(old,new Event("contextlost"));
      expect(viewer.isLive(current)).toBe(true);
      old.dispatchEvent(new Event("contextlost"));
      expect(viewer.state.status).toBe("failed");
      expect(viewer.isLive(current)).toBe(false);
    } finally {
      viewer.close();
      context.mockRestore();
      remove.mockRestore();
      add.mockRestore();
    }
  });

  it("resets detached sheets for one navigation without transferring selection authority", async () => {
    const viewer = new StudioWordPages();
    await visit(viewer,1,5);
    const original = viewer.state.railWindow!;
    const interval = viewer.capture(1,5)!;
    const canvases = original.pages.map(sheet => sheet.canvas);
    const reset = vi.fn();
    const mock = vi.spyOn(HTMLCanvasElement.prototype,"getContext").mockReturnValue({
      reset, isContextLost:() => false,
    } as unknown as CanvasRenderingContext2D);
    try {
      for (const canvas of canvases) {
        canvas.dataset.pageNumber = "old";
        canvas.setAttribute("aria-label","old");
      }
      await visit(viewer,16,5);
      const current = viewer.state.railWindow!;
      expect(reset).toHaveBeenCalledTimes(5);
      expect(new Set(current.pages.map(p => p.canvas))).toEqual(new Set(canvases));
      expect(current.pages.map(p => p.identity.pageNumber)).toEqual([16,17,18,19,20]);
      expect(canvases.every(c => !c.hasAttribute("aria-label") && !c.dataset.pageNumber)).toBe(true);
      expect(viewer.isCurrent(interval)).toBe(false);
      expect(viewer.isLive(original)).toBe(false);
      expect(viewer.isLive(current)).toBe(true);
      await visit(viewer,16,5,false);
      expect(reset).toHaveBeenCalledTimes(5);
      expect(canvases.every(c => !c.width && !c.height)).toBe(true);
    } finally {
      viewer.close();
      mock.mockRestore();
    }
  });

  it("releases paused navigation surfaces on cancellation and ignores the late paint", async () => {
    const viewer = new StudioWordPages();
    await visit(viewer,1,5);
    const previous = viewer.state.railWindow!.pages.map(sheet => sheet.canvas);
    let reply!: (page:StudioPagination) => void;
    print.mockImplementationOnce(() => new Promise(resolve => { reply = resolve; }));
    const reset = vi.fn();
    const mock = vi.spyOn(HTMLCanvasElement.prototype,"getContext").mockReturnValue({
      reset, isContextLost:() => false,
    } as unknown as CanvasRenderingContext2D);
    try {
      const next = visit(viewer,12,5);
      expect(reset).toHaveBeenCalledTimes(4);
      viewer.cancel();
      expect(previous.slice(1).every(c => !c.width && !c.height)).toBe(true);
      expect(previous[0].width).toBe(1600);
      reply(await respond(print.mock.calls.at(-1)![0]));
      await next;
      expect(viewer.state.status).toBe("cancelled");
      viewer.close();
      expect(previous[0].width).toBe(0);
    } finally {
      mock.mockRestore();
    }
  });

  it("revokes the whole interval when the browser loses one visible sheet", async () => {
    const viewer = new StudioWordPages();
    await visit(viewer,1,5);
    const original = viewer.state.railWindow!;
    const interval = viewer.capture(1,5)!;
    original.pages[3].canvas.dispatchEvent(new Event("contextlost"));
    expect(viewer.state).toMatchObject({ status:"failed", error:expect.stringContaining("绘图") });
    expect(viewer.isLive(original)).toBe(false);
    expect(viewer.isCurrent(interval)).toBe(false);
    expect(viewer.state.page).toBeUndefined();
    await visit(viewer,1);
    expect(viewer.state.status).toBe("ready");
    original.pages[3].canvas.dispatchEvent(new Event("contextlost"));
    expect(viewer.state.status).toBe("ready");
    viewer.close();
  });

  it("evicts a lost cached visit without discarding an unrelated visible sheet", async () => {
    const viewer = new StudioWordPages();
    await visit(viewer,1);
    const cached = viewer.state.page!.canvas;
    await visit(viewer,10);
    const current = viewer.state;
    cached.dispatchEvent(new Event("contextlost"));
    expect(viewer.showVisit(1)).toBe(false);
    expect(viewer.state).toBe(current);
    expect(cached.width).toBe(0);
    viewer.close();
  });

  it("only clears detached, unowned canvases on the matching React commit", async () => {
    const viewer = new StudioWordPages(vi.fn());
    await visit(viewer,1,5);
    const first = viewer.state;
    const [connected,detached] = first.railWindow!.pages.map(page => page.canvas);
    document.body.append(connected);
    try {
      await visit(viewer,12,5);
      const next = viewer.state;
      viewer.afterCommit(first);
      expect(detached.width).toBe(1600);
      viewer.afterCommit(next);
      expect(detached.width).toBe(0);
      expect(connected.width).toBe(1600);
      connected.remove();
      viewer.afterCommit(next);
      expect(connected.width).toBe(0);
      expect(next.railWindow!.pages.every(p => p.canvas.width === 1600)).toBe(true);
      const pending = visit(viewer,15,5);
      expect(viewer.state.page).toBe(next.railWindow!.pages[3]);
      viewer.afterCommit(viewer.state);
      expect(next.railWindow!.pages.map(p => p.canvas.width)).toEqual([0,0,0,1600,0]);
      await pending;
      viewer.afterCommit(viewer.state);
      expect(next.railWindow!.pages[3].canvas.width).toBe(0);
    } finally {
      connected.remove();
      viewer.close();
    }
  });

  it("preserves a mounted stale fallback until a fresh verified window replaces it", async () => {
    const session = { sessionId:"studio",draftDocKey:"doc",fieldRevision:0 } as StudioDraftSessionInfo;
    const ui = render(<StrictMode><DirectStudioCanvas session={session}
      profile={BUILTIN_STYLE_PRESETS[0]} view="authoring" /></StrictMode>);
    await screen.findByTestId("studio-word-location");
    const previous = screen.getByTestId("studio-word-raster").querySelector("canvas")!;
    expect(previous.width).toBe(1600);
    let finish!: (page:StudioPagination) => void;
    print.mockReturnValueOnce(new Promise(done => { finish = done; }));
    fireEvent.click(screen.getByTestId("studio-word-locate"));
    await screen.findByTestId("studio-word-cancel");
    expect(previous.isConnected).toBe(true);
    expect(previous.width).toBe(1600);
    expect(screen.queryByTestId("studio-word-location")).toBeNull();
    finish(await respond(print.mock.calls.at(-1)![0]));
    await waitFor(() => expect(screen.getAllByTestId("studio-rail-page")).toHaveLength(5));
    expect(previous.width).toBe(0);
    const current = Array.from(screen.getByTestId("studio-word-raster").querySelectorAll("canvas"));
    expect(current.map(c => c.width)).toEqual([1600,1600,1600,1600,1600]);
    ui.unmount();
    await Promise.resolve();
    expect(current.every(c => !c.isConnected && !c.width && !c.height)).toBe(true);
  });

  it("offers a fresh single sheet after failed wide mapping and never enables its stale print", async () => {
    const session = { sessionId:"studio",draftDocKey:"doc",fieldRevision:0 } as StudioDraftSessionInfo;
    render(<DirectStudioCanvas session={session} profile={BUILTIN_STYLE_PRESETS[0]} view="authoring" />);
    await screen.findByTestId("studio-word-location");
    fireEvent.click(screen.getByTestId("studio-word-locate"));
    await waitFor(() => expect(screen.getAllByTestId("studio-rail-page")).toHaveLength(5));
    print.mockImplementation(async req => {
      if (req.window?.count === 5 && req.window.map) throw Error("Cannot measure neighboring sheet");
      return respond(req);
    });
    fireEvent.click(screen.getByTestId("studio-word-refresh"));
    const retry = await screen.findByTestId("studio-word-retry-page");
    expect(print.mock.calls.slice(-2).map(([r]) => r.window?.map)).toEqual([false,true]);
    expect(screen.getByTestId("studio-direct-canvas").dataset.stale).toBe("true");
    expect(screen.getByTestId("studio-word-current").hasAttribute("disabled")).toBe(true);
    expect(screen.queryByTestId("studio-word-location")).toBeNull();
    fireEvent.click(retry);
    await screen.findByTestId("studio-word-location");
    expect(print.mock.calls.slice(-2).map(([r]) => r.window)).toEqual([
      { startPage:1,count:1,map:false,refresh:true },{ startPage:1,count:1,map:true },
    ]);
    expect(screen.getByTestId("studio-word-current").hasAttribute("disabled")).toBe(false);
    expect(screen.getAllByTestId("studio-rail-page")).toHaveLength(1);
    expect(screen.getByTestId("studio-word-locate")).toBeTruthy();
  });

  it.each(["fix","release"] as const)("refreshes only the revisited page before an interior %s decision", async type => {
    const release = type === "release";
    const [left,middle,right] = [1,2,3].map(n => "r_"+String(n).repeat(32));
    const session = { sessionId:"studio",draftDocKey:"doc",fieldRevision:0 } as StudioDraftSessionInfo;
    const onCommit = vi.fn();
    print.mockImplementation(async req => {
      const data = await respond(req);
      data.generation = "ticket-"+req.revision;
      data.directContent!.blocks = ["before","x","after"].map(id => ({ id,type:"paragraph",runs:[{ text:id }] }));
      if (release) data.directContent!.owners = [
        { id:left,fixed:false,blockIds:["before"] },
        { id:middle,fixed:true,blockIds:["x"] },
        { id:right,fixed:false,blockIds:["after"] },
      ];
      const owner = data.layout?.pages[0].lines[0].owner;
      if (owner) owner.childIndex = owner.unit!.ordinal = 1;
      return data;
    });
    review.mockImplementation(async req => req.action.type === "confirm"
      ? { type:"confirmed",receipt:"receipt" }
      : { type:"review",reviewId:"decision",impact:{
        revision:{ masterRevision:"d".repeat(64),generation:req.revision },
        singleWritableSpan:release,retiredOwnerIds:release ? [middle,right] : [],
        tableIds:[],anchorIds:[],sectionIds:[],occurrenceIds:[],
        moves:[
          { blockId:"x",fromOwner:release ? middle : left,toOwner:release ? left : middle,
            wasFixed:release,nowFixed:!release },
          { blockId:"after",fromOwner:release ? right : left,toOwner:release ? left : right,
            wasFixed:false,nowFixed:false },
        ],
      } });
    const props = { session,profile:BUILTIN_STYLE_PRESETS[0],view:"authoring" as const,onCommit };
    const ui = render(<DirectStudioCanvas {...props} />);
    await screen.findByTestId("studio-word-location");
    const port = screen.getByTestId("studio-word-raster");
    Object.defineProperty(port,"clientHeight",{ value:660 });
    const select = () => {
      port.querySelector("canvas")!.getBoundingClientRect = () => new DOMRect(50,20,800,600);
      fireEvent.keyDown(port,{ key:"ArrowDown" });
      expect(port.dataset.members).toBe("1");
    };
    const page = (n:number) => {
      const input = screen.getByTestId<HTMLInputElement>("studio-word-current");
      input.value = String(n);
      fireEvent.submit(input.form!);
    };
    const action = "studio-interior-"+type;
    page(7);
    await screen.findByLabelText("Word 模板第 7 页");
    await screen.findByTestId("studio-word-location");
    page(1);
    expect((await screen.findByTestId("studio-word-proof-status")).textContent).toContain("已缓存");
    // Returning to the last mapped print still identifies that exact
    // request. It must not require another round-trip to Word.
    page(7);
    select();
    expect(screen.getByTestId(action)).toBeTruthy();
    expect(screen.queryByTestId("studio-interior-refresh")).toBeNull();
    page(1);
    expect(port.dataset.members).toBeUndefined();
    const profile = { ...props.profile,name:"new metadata" };
    ui.rerender(<DirectStudioCanvas {...props} profile={profile} />);
    select();
    expect(screen.queryByTestId(action)).toBeNull();
    expect(print).toHaveBeenCalledTimes(4);
    fireEvent.click(screen.getByTestId("studio-interior-refresh"));
    await screen.findByTestId("studio-word-location");
    expect(print.mock.calls.slice(4).map(([req]) => req.window)).toEqual([
      { startPage:1,count:1,map:false,refresh:true },{ startPage:1,count:1,map:true },
    ]);
    expect(port.dataset.members).toBeUndefined();
    expect(screen.queryByTestId(action)).toBeNull();
    expect(review).not.toHaveBeenCalled();
    expect(onCommit).not.toHaveBeenCalled();
    select();
    fireEvent.click(screen.getByTestId(action));
    const approval = await screen.findByTestId<HTMLButtonElement>("studio-interior-confirm");
    await waitFor(() => expect(approval.disabled).toBe(false));
    const revision = print.mock.calls[5][0].revision;
    expect(review).toHaveBeenCalledExactlyOnceWith({
      sessionId:"studio",revision,generation:"ticket-"+revision,inputSha256:"a".repeat(64),
      directDraft:{ effectiveProfile:profile },
      action:{ type,ids:["x"],...(release && { ownerId:middle }) },
    });
    fireEvent.click(approval);
    await waitFor(() => expect(onCommit).toHaveBeenCalledWith(expect.anything(),
      { type:"applyRange",receipt:"receipt" },{ firstPage:1,ids:["x","x"] }));
  });

  it.each([false,true])("rejects malformed owner membership during a window print with map=%s", async map => {
    const viewer = new StudioWordPages();
    print.mockImplementation(async req => {
      const data = await respond(req);
      if (req.window?.map === map) data.directContent!.owners = [];
      return data;
    });
    await visit(viewer,3);
    expect(viewer.state.status).toBe("failed");
    expect(viewer.state.error).toContain("固定范围");
    expect(viewer.state.railWindow).toBeUndefined();
    expect(viewer.state.directContent).toBeUndefined();
    expect(viewer.showVisit(3)).toBe(false);
    expect(print).toHaveBeenCalledTimes(map ? 2 : 1);
  });

  it("rejects missing or wrong physical evidence, unsolicited layouts and mixed requests", async () => {
    const viewer = new StudioWordPages();
    const req = request(32,2);
    const data = await respond(req);
    for (const invalid of [
      { window:undefined },{ window:{ startPage:31,pageCount:75 } },{ window:{ startPage:32,pageCount:32 } },
      { layout:undefined },{ layout:{ ...data.layout!,pageCount:2 } },
      { layout:{ ...data.layout!,pages:data.layout!.pages.map((p,i) => ({ ...p,pageNumber:i+1 })) } },
    ]) {
      print.mockResolvedValueOnce({ ...data,...invalid });
      await viewer.refresh(req,32,true);
      expect(viewer.state.status).toBe("failed");
    }
    await viewer.refresh({ ...req,mapPages:[32,33] } as RenderStudioPagesRequest,32,true);
    expect(print).toHaveBeenCalledTimes(6);
    expect(raster).not.toHaveBeenCalled();
  });
});
