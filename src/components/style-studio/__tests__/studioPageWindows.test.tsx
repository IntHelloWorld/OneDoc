// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DirectStudioCanvas } from "../DirectStudioCanvas";
import type { RenderStudioPagesRequest, StudioDraftSessionInfo, StudioPagination } from "../../../types/studioCompare";
import { BUILTIN_STYLE_PRESETS } from "../../../presets/stylePresets";
import { StudioWordPages, type StudioWordPageState } from "../studioWordPages";

const print = vi.hoisted(() => vi.fn<(req:RenderStudioPagesRequest) => Promise<StudioPagination>>());
const cancel = vi.hoisted(() => vi.fn(async () => {}));
const raster = vi.hoisted(() => vi.fn());
const destroy = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("../../../lib/tauri", () => ({ renderStudioPages:print,cancelRender:cancel }));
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
        render:() => ({ promise:Promise.resolve(raster(pageNumber)),cancel:vi.fn() }),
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
  raster.mockReset();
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
    expect(states[1].page?.targets).toBeUndefined();
    expect(states[1].page?.canvas).toBe(states[2].page?.canvas);
    expect(states[2].railWindow?.pages.map(p => p.targets.pageNumber)).toEqual([73,74,75]);
    expect(raster.mock.calls.flat()).toEqual([1,2,3]);
    expect(print.mock.calls.map(([r]) => r.window)).toEqual([false,true].map(map => ({ startPage:73,count:5,map })));
    await viewer.show(75);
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
    expect(destroy).toHaveBeenCalledOnce();
    expect(viewer.showVisit(75)).toBe(false);
  });

  it("limits resident visits to five and never reactivates old ownership or merges printed generations", async () => {
    const viewer = new StudioWordPages();
    await visit(viewer,1);
    const prior = viewer.capture(1,1)!;
    const priorWindow = viewer.state.railWindow!;
    const output = viewer.state.page!;
    expect(prior).toBeDefined();
    for (const n of [2,3,4,5]) await visit(viewer,n);
    expect(viewer.showVisit(1)).toBe(true);
    expect(viewer.state.page?.canvas).toBe(output.canvas);
    expect(viewer.state.page?.identity).not.toBe(output.identity);
    expect(viewer.isLive(priorWindow)).toBe(false);
    expect(viewer.isCurrent(prior)).toBe(false);
    expect(viewer.capture(1,2)).toBeUndefined();
    await visit(viewer,6);
    expect(viewer.showVisit(2)).toBe(false);
    expect(viewer.showVisit(3)).toBe(true);
    expect(print).toHaveBeenCalledTimes(12);
    await visit(viewer,1,1,false);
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
    viewer.cancel();
    expect(cancel).toHaveBeenCalledWith("studio-pages:studio",job.revision);
    expect(destroy).toHaveBeenCalledOnce();
    finish();
    await pending;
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
