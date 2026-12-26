// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RenderStudioPagesRequest, StudioDraftSessionInfo, StudioPagination } from "../../../types/studioCompare";
import type { StudioDirectContent } from "../../../types/studioPageMap";
import { StudioWordPages } from "../studioWordPages";
import * as gestures from "../useWordRailGesture";
import { DirectStudioCanvas } from "../DirectStudioCanvas";
import { BUILTIN_STYLE_PRESETS } from "../../../presets/stylePresets";
import { StudioWordInspection } from "../StudioWordInspection";

const renderPages = vi.hoisted(() => vi.fn<(request: RenderStudioPagesRequest) => Promise<StudioPagination>>());
const cancel = vi.hoisted(() => vi.fn(async (_docKey: string, _revision: number) => {}));
const pageCount = vi.hoisted(() => vi.fn(() => 81));
const raster = vi.hoisted(() => vi.fn());
const destroy = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("../studioPdfObjects", () => ({
  readPrintedPage: async () => ({
    width: 800, height: 600, glyphs: [{ x: 50, y: 70, width: 10, height: 12, text: "x" }], objects: [],
  }),
}));
vi.mock("../../../lib/tauri", () => ({ renderStudioPages: renderPages, cancelRender: cancel }));
vi.mock("pdfjs-dist", () => ({
  GlobalWorkerOptions: {},
  getDocument: ({data}:{data:Uint8Array}) => ({
    destroy,
    promise: Promise.resolve({
      numPages: Number(/slice=(\d+)/.exec(new TextDecoder().decode(data))?.[1]) || pageCount(),
      getPage: async (pageNumber: number) => ({
        pageNumber, view: [10, 20, 610, 820], rotate: 90, userUnit: 1,
        getViewport: ({ scale }: { scale: number }) => ({ width: 800 * scale, height: 600 * scale }),
        render: () => ({ cancel:vi.fn(),promise: Promise.resolve(raster(pageNumber)) }),
        cleanup: vi.fn(),
      }),
    }),
  }),
}));

const request = {
  sessionId: "s", documentId: "letter", mode: "authoring", revision: 1, engine: "word",
  expectedFieldRevision: 0,
  draft: { doc: { id: "letter" }, effectiveProfile: {} },
} as Extract<RenderStudioPagesRequest, { draft: unknown }>;

async function pagination(req: RenderStudioPagesRequest, digits = "10:01"): Promise<StudioPagination> {
  const range = req.window;
  const startPage = Math.min(range?.startPage ?? 1,81);
  const pages = range && Array.from({ length:Math.min(range.count,82-startPage) },(_,i) => i+startPage);
  const requested = range?.map ? pages : req.mapPages;
  const content = "%PDF-" + digits + (pages ? "slice=" + pages.length : "");
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(content));
  return {
    sessionId: req.sessionId, documentId: req.documentId, mode: req.mode, revision: req.revision,
    engine: "word", generation: crypto.randomUUID(), fieldRevision: req.expectedFieldRevision,
    inputSha256: "a".repeat(64), environmentSha256: "b".repeat(64), pdfBase64: btoa(content),
    ...(range && { window:{ startPage,pageCount:81 } }),
    ...(requested && { layout: {
      pageCount: 81,
      pages: requested.map(pageNumber => ({
        pageNumber, cells: [], pictures: [], lines: [{
          x: 48, y: 68, width: 100, height: 24, text: "x", start: pageNumber, end: pageNumber+1,
          story: 1, rectangle: 1, lineType: 0, owner: {
            blockId: "shared", childIndex: 0, paragraphStart: 1, paragraphEnd: 5, marks: [],
            zone: "editable" as const, unit: { ordinal: 0, kind: "paragraph" as const, pictureCount: 0 },
          },
        }],
      })),
    } }),
    pdfSha256: Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join(""),
  };
}

beforeEach(() => {
  renderPages.mockReset().mockImplementation(async req => ({
    ...await pagination(req),
    ...(req.directDraft && req.mode === "authoring" && { directContent: {
      baseHash: "a".repeat(64), blocks: [{ id: "shared", type: "paragraph" as const, runs: [{ text: "x" }] }],
    } }),
  }));
  pageCount.mockReset().mockReturnValue(81);
  cancel.mockClear();
  raster.mockReset();
  destroy.mockClear();
});
afterEach(cleanup);

describe("on-demand Studio Word pages", () => {
  it("draws the visible page first and coalesces navigation without a geometry scan", async () => {
    const viewer = new StudioWordPages();
    await viewer.refresh(request, 41);
    expect(viewer.state.status, viewer.state.error).toBe("ready");
    const page = viewer.state.page!;
    expect(page.canvas.width).toBe(1600);
    expect(page.identity.box).toEqual({ x: 10, y: 20, width: 600, height: 800, rotation: 90, userUnit: 1, origin: "topLeft" });
    expect(raster.mock.calls[0][0]).toBe(41);
    expect(viewer.capture(41, 41)).toBeUndefined();
    await Promise.all([viewer.show(81), viewer.show(81)]);
    expect(renderPages).toHaveBeenCalledTimes(1);
    expect(raster.mock.calls.filter(([n]) => n === 81)).toHaveLength(1);
    expect(raster.mock.calls.length).toBeLessThan(7);
    expect(viewer.state.page!.identity.generation).toBe(page.identity.generation);
    viewer.close();
    expect(destroy).toHaveBeenCalledOnce();
  });

  it("keeps only the measured window resident and retires every selection on a middle replacement", async () => {
    const viewer = new StudioWordPages();
    await viewer.refresh({ ...request, mapPages: [1,2,3,4] },1,true);
    const window = viewer.state.railWindow!;
    expect(window.pages.map(p => p.identity.pageNumber)).toEqual([1,2,3,4]);
    const hit = (n: number) => window.rail.hit(n,{ x: -10,y: 75 },.5,"rail")!;
    const range = window.rail.range(hit(4),hit(1))!;
    expect(viewer.canUse(window,range)).toBe(true);
    await viewer.show(2);
    expect(viewer.state.railWindow).toBe(window);
    expect(viewer.canUse(window,range)).toBe(true);
    expect(raster.mock.calls).toHaveLength(4);
    expect(renderPages).toHaveBeenCalledTimes(1);
    const replace = viewer.show(2,true);
    expect(viewer.canUse(window,range)).toBe(false);
    await replace;
    expect(viewer.isLive(window)).toBe(false);
    expect(viewer.canUse(window,range)).toBe(false);
    viewer.close();
  });

  it("rechecks all printed owners and the exact native snapshot for whole-range assignment", async () => {
    const direct = { ...request, mapPages: [1,2], draft: undefined, mode: "authoring",
      directDraft: { effectiveProfile: BUILTIN_STYLE_PRESETS[0] } } as RenderStudioPagesRequest;
    const content = { baseHash: "a".repeat(64), blocks: [
      { id:"intro", type:"title" as const, text:"x" },
      { id:"break", type:"page_break" as const },
      { id:"body", type:"paragraph" as const, runs:[{ text:"y" }] },
    ] };
    const result = await pagination(direct);
    const [one,two] = result.layout!.pages;
    const base = one.lines[0];
    const line = (ordinal: number,start: number,end: number,y: number,text: string) => ({
      ...base, start,end,y,text, owner: {
        ...base.owner!, blockId: content.blocks[ordinal].id, childIndex: ordinal,
        paragraphStart: 1+ordinal*2, paragraphEnd: 3+ordinal*2,
        unit:{ ordinal, kind: ordinal === 1 ? "boundary" as const : "paragraph" as const, pictureCount: 0 },
      },
    });
    one.lines = [line(0,1,3,68,"x\r"),line(1,3,4,120,"\x0c")];
    two.lines = [line(1,4,5,68,"\r"),line(2,5,7,120,"y\r")];
    renderPages.mockResolvedValueOnce({ ...result,directContent:content });
    const viewer = new StudioWordPages();
    await viewer.refresh(direct,1,true);
    const sheet = viewer.state.railWindow!;
    const start = sheet.rail.hit(1,{ x:-10,y:75 },.5,"rail")!;
    const end = sheet.rail.hit(2,{ x:-10,y:75 },.5,"rail")!;
    const range = sheet.rail.range(end,start)!;
    expect(range.units[1].pieces).toHaveLength(2);
    expect(viewer.canUse(sheet,range)).toBe(false);
    expect(viewer.canAssign(sheet,range,content)).toBe(true);
    expect(viewer.canAssign(sheet,range,{ ...content })).toBe(false);
    expect(viewer.canAssign(sheet,{ ...range, units:range.units.slice(1) },content)).toBe(false);
    await viewer.show(2);
    expect(viewer.canAssign(sheet,range,content)).toBe(true);
    const replaced = viewer.show(1,true);
    expect(viewer.canAssign(sheet,range,content)).toBe(false);
    await replaced;
    expect(viewer.canAssign(sheet,range,content)).toBe(false);
    viewer.close();
  });

  it("never grants authority to reference, proof, noncontiguous or superseded measurements", async () => {
    const viewer = new StudioWordPages();
    const mapPages = [1,2,3,4];
    const source = { ...request, mode: "reference", documentId: "source", draft: undefined,
      directDraft: undefined, mapPages } as RenderStudioPagesRequest;
    await viewer.refresh(source,1,true);
    const window = viewer.state.railWindow!;
    const point = window.rail.hit(2,{ x: -10,y: 75 },.5,"rail")!;
    expect(viewer.isLive(window)).toBe(true);
    expect(viewer.canUse(window,window.rail.range(point,point)!)).toBe(false);
    expect(viewer.capture(1,4)).toBeUndefined();
    await viewer.refresh({ ...request, mapPages: [1,3] },1,true);
    expect(viewer.isLive(window)).toBe(false);
    expect(viewer.state.status).toBe("failed");
    await viewer.refresh({ ...request, mode: "complete", mapPages } as RenderStudioPagesRequest,1,true);
    expect(viewer.state.status).toBe("failed");
    expect(viewer.state.railWindow).toBeUndefined();
    viewer.close();
  });

  it("requires every verified member and invalidates forward and reverse intervals on one page replacement", async () => {
    const viewer = new StudioWordPages();
    await viewer.refresh({ ...request, mapPages: [1,3] });
    const first = viewer.state.page!.identity;
    expect(viewer.capture(1,1)?.members[0].output).toBe(first);
    await viewer.show(3);
    expect(viewer.capture(3,3)).toBeDefined();
    expect(viewer.capture(1, 3)).toBeUndefined();
    await viewer.refresh({ ...request, mapPages: [1,2,3] });
    await viewer.show(3);
    await viewer.show(2);
    const second = viewer.state.page!.identity;
    expect(viewer.capture(2,2)?.members[0].output).toBe(second);
    const forward = viewer.capture(1, 3)!;
    const reverse = viewer.capture(3, 1)!;
    expect(viewer.isCurrent(forward)).toBe(true);
    expect(viewer.isCurrent(reverse)).toBe(true);
    await viewer.show(2, true);
    const replacement = viewer.state.page!.identity;
    expect(replacement.generation).toBe(second.generation);
    expect(replacement.outputId).not.toBe(second.outputId);
    expect(viewer.capture(2,2)?.members[0].output).toBe(replacement);
    expect(viewer.isCurrent(forward)).toBe(false);
    expect(viewer.isCurrent(reverse)).toBe(false);
    expect(viewer.capture(1, 3)).toBeDefined();
    viewer.close();
  });

  it("replaces the generation at the same revision for changed TIME digits and preserves only a stale image on failure", async () => {
    const viewer = new StudioWordPages();
    await viewer.refresh({ ...request, mapPages: [1] });
    const first = viewer.state.page!.identity;
    const interval = viewer.capture(1, 1)!;
    renderPages.mockRejectedValueOnce(new Error("timeout"));
    const retry = viewer.refresh(request);
    expect(viewer.state.stale).toBe(true);
    expect(viewer.isCurrent(interval)).toBe(false);
    await retry;
    expect(viewer.state).toMatchObject({ status: "failed", stale: true, error: "timeout" });
    expect(viewer.state.page!.identity).toBe(first);
    renderPages.mockImplementationOnce(req => pagination(req, "10:02"));
    await viewer.refresh(request);
    const next = viewer.state.page!.identity;
    expect(next.inputSha256).toBe(first.inputSha256);
    expect(next.pdfSha256).not.toBe(first.pdfSha256);
    expect(next.generation).not.toBe(first.generation);
    expect(next.revision).toBe(first.revision);
    expect(next.box).toEqual(first.box);
    expect(viewer.capture(1,1)).toBeUndefined();
    expect(viewer.isCurrent(interval)).toBe(false);
    viewer.close();
  });

  it("discards out-of-order renders on a view switch and a pending reply after close", async () => {
    const viewer = new StudioWordPages();
    let resolve!: (pagination: StudioPagination) => void;
    renderPages.mockReturnValueOnce(new Promise(done => { resolve = done; }));
    const older = viewer.refresh(request);
    const proof = { ...request, mode: "complete" } as RenderStudioPagesRequest;
    await viewer.refresh(proof);
    resolve(await pagination(request));
    await older;
    const page = viewer.state.page!.identity;
    expect(page.mode).toBe("complete");
    expect(viewer.capture(page.pageNumber,page.pageNumber)).toBeUndefined();
    const last = viewer.refresh({ ...request, sessionId: "other" });
    expect(viewer.state.page).toBeUndefined();
    viewer.close();
    await last;
    expect(viewer.state.status).toBe("empty");
  });

  it("checks the output and scale in both directions, including a same-revision replacement", async () => {
    const viewer = new StudioWordPages();
    await viewer.refresh({ ...request, mapPages: [1,2] });
    const page = viewer.state.page!.identity;
    const transform = { left: 25, top: -40, width: 800, height: 600, deviceScale: 2, generation: 3 };
    const hit = viewer.inspect(page, transform, { x: 80, y: 36 }, "text")!;
    expect(hit.fragment.utf16).toEqual({ start: 0, end: 1 });
    expect(viewer.currentTarget(hit, { ...transform, top: -65 })).toBe(hit.fragment);
    for (const change of [{ generation: 4 }, { width: 600 }, { deviceScale: 1 }]) {
      expect(viewer.currentTarget(hit, { ...transform,...change })).toBeUndefined();
    }
    const line = viewer.inspect(page,transform,{ x: 80, y: 36 },"paragraph")!;
    await viewer.show(2);
    expect(viewer.fragments(line).map(x => x.output.pageNumber)).toEqual([1,2]);
    await viewer.show(1,true);
    expect(viewer.fragments(line)).toEqual([]);
    expect(viewer.currentTarget(hit,transform)).toBeUndefined();
    expect(viewer.inspect(page,transform,{ x: 80, y: 36 },"text")).toBeUndefined();
    await viewer.refresh({ ...request, mode: "reference", documentId: "source", draft: undefined, directDraft: undefined, mapPages: [1] });
    const source = viewer.inspect(viewer.state.page!.identity,transform,{ x: 80, y: 36 },"text")!;
    expect(source.fragment.kind).toBe("text");
    expect(viewer.currentTarget(source,transform)).toBeUndefined();
    viewer.close();
  });

  it("validates the complete native proof graph before publishing a direct page", async () => {
    const direct = { ...request, draft:undefined,
      directDraft:{ effectiveProfile:BUILTIN_STYLE_PRESETS[0] } } as RenderStudioPagesRequest;
    const viewer = new StudioWordPages();
    const key = "f_"+"a".repeat(32);
    const definition = { key,label:"姓名",initial:"预填" };
    const a = { blockId:"p",occurrenceId:"o_"+"1".repeat(32),key,start:0,end:2 };
    const b = { ...a,key:"f_"+"b".repeat(32),occurrenceId:"o_"+"2".repeat(32),start:2,end:4 };
    const c = { ...a,blockId:"t",occurrenceId:"o_"+"3".repeat(32),start:0,end:0,cell:{row:1,col:0} };
    const definitions = [definition,{key:b.key,label:definition.label}];
    const occurrences = [a,b,c];
    const paragraph = { id:"p",type:"paragraph" as const,runs:[{text:"💡e\u0301\tEnd"}] };
    const table = { id:"t",type:"table" as const,headers:["姓名","信息"],rows:[["示例",""]],
      grid:{ cells:[{row:1,col:0,colSpan:2}] },rowRuns:[[[{text:"示例",bold:true}],[]]] };
    const valid: StudioDirectContent = {
      blocks:[paragraph,table],baseHash:"a".repeat(64),form:{definitions,occurrences},
    };
    const page = await pagination(direct);
    renderPages.mockResolvedValueOnce({...page,directContent:valid});
    await viewer.refresh(direct);
    expect(viewer.state.status,viewer.state.error).toBe("ready");
    expect(viewer.state.directContent).toBe(valid);
    const wrong = (item: object) => ({ form:{ definitions, occurrences:[{ ...a,...item },b,c] } });
    const wrongCell = (row: number,col: number) => ({
      form:{ definitions, occurrences:[a,b,{ ...c,cell:{ row,col } }] },
    });
    for (const change of [
      {form:null}, {form:{}}, {form:{definitions,occurrences,unknown:"x"}},
      {form:{definitions:[],occurrences:[]}}, {form:{definitions:[...definitions,definition],occurrences}},
      {form:{definitions,occurrences:[a,c]}}, {form:{definitions,occurrences:[a,b,c,c]}},
      {form:{definitions,occurrences:[a,b,c,{ ...a,occurrenceId:"o_"+"4".repeat(32),start:2,end:2 }]}},
      ...[{ label:"" },{ label:" 姓名" },{ label:"姓名\ufeff" },{ label:"A".repeat(81) },{ initial:"" },{ initial:null },
        {initial:"\n"},{ initial:"\u0081" },{ initial:"A".repeat(4097) },{ extra:true }]
        .map(patch => ({form:{ definitions:[{...definition,...patch},definitions[1]],occurrences }})),
      {protection:{prefixIds:["p"],suffixIds:[],editableFieldKeys:[key]}},
      {blocks:[paragraph,table,{type:"section_break",id:"s"}]},
      {blocks:[paragraph,table,{type:"page_break",id:"\ufeffpage"}]},
      {blocks:[paragraph,table,{type:"page_break",id:"字".repeat(43)}]},
      wrong({key:"f_"+"c".repeat(32)}),wrong({blockId:"other"}),wrong({blockId:"t"}),
      wrong({occurrenceId:"o_"+"F".repeat(32)}),wrong({occurrenceId:b.occurrenceId}),
      wrong({start:-1}),wrong({start:2.2}),wrong({end:0,start:2}),wrong({end:1}),wrong({end:3}),
      wrong({end:4}),wrong({start:4,end:5}),wrong({end:900}),wrong({extra:0}),
      wrong({cell:{row:0,col:0}}),wrongCell(1,1),wrongCell(2,0),wrongCell(1.5,0),wrongCell(1,-1),
      {blocks:[{...paragraph,runs:[{text:"💡e\u0301",math:"x"}]},table]},
      {blocks:[{...paragraph,artwork:{}},table]}, {blocks:[{...paragraph,type:"heading"},table]},
      {blocks:[{...paragraph,runs:[{text:"💡e\u0301",fieldRef:a.occurrenceId}]},table]},
      {blocks:[paragraph,{...table,caption:"说明"}]}, {blocks:[paragraph,{...table,grid:undefined}]},
      {blocks:[paragraph,{...table,rowRuns:undefined,rows:[["多\n段",""]],
        grid:{cells:[{row:1,col:0,paragraphs:true}]}}]},
    ]) {
      renderPages.mockResolvedValueOnce({...page,directContent:{ ...valid,...change } as StudioDirectContent});
      await viewer.refresh(direct);
      expect(viewer.state.status,JSON.stringify(change).slice(0,240)).toBe("failed");
      expect(viewer.state.directContent).toBeUndefined();
      expect(viewer.state.stale).toBe(true);
    }
    viewer.close();
  });

  it("pairs each authoring print with its native snapshot without putting content on the page identity", async () => {
    const content = { baseHash: "a".repeat(64), blocks: [
      { id: "p", type: "paragraph" as const, runs: [{ text: "Changed" }] },
    ] };
    const direct = {
      ...request, draft: undefined, mode: "authoring", directDraft: {
        effectiveProfile: BUILTIN_STYLE_PRESETS[0],
        changes: { baseHash: content.baseHash,
          operations: [{ type: "update", index: 0, id: "p", block: content.blocks[0] }] },
      },
    } as RenderStudioPagesRequest;
    const viewer = new StudioWordPages();
    renderPages.mockResolvedValueOnce({ ...await pagination(direct), directContent: content });
    await viewer.refresh(direct);
    expect(viewer.state.directContent).toBe(content);
    expect(viewer.state.page?.identity).not.toHaveProperty("directContent");
    await viewer.show(2);
    expect(viewer.state.directContent).toBe(content);
    for (const malformed of [undefined, { ...content, baseHash: "b".repeat(64) },
      { ...content, blocks: [...content.blocks,...content.blocks] }]) {
      renderPages.mockResolvedValueOnce({ ...await pagination(direct), directContent: malformed });
      await viewer.refresh(direct);
      expect(viewer.state.status).toBe("failed");
      expect(viewer.state.directContent).toBeUndefined();
    }
    const reference = { ...request, documentId: "source", mode: "reference", draft: undefined } as RenderStudioPagesRequest;
    renderPages.mockResolvedValueOnce({ ...await pagination(reference), directContent: content });
    await viewer.refresh(reference);
    expect(viewer.state.status).toBe("failed");
    expect(viewer.state.directContent).toBeUndefined();
    viewer.close();
  });

  it("rejects missing, duplicate and unrelated native evidence before publishing pixels", async () => {
    const viewer = new StudioWordPages();
    for (const mapPages of [[1], [1,1], [2]]) {
      renderPages.mockResolvedValueOnce(await pagination({ ...request, mapPages: [2,3] }));
      await viewer.refresh({ ...request, mapPages });
      expect(viewer.state.status).toBe("failed");
      expect(viewer.capture(1,1)).toBeUndefined();
    }
  });

  it.each([
    { sessionId: "different" }, { documentId: "other" }, { fieldRevision: 3 },
    { revision: 0 }, { mode: "starting" }, { engine: "wps" }, { engine: "approximate" },
    { pdfSha256: "c".repeat(64) },
  ])("refuses unpaired data %o", async (overrides) => {
    const viewer = new StudioWordPages();
    renderPages.mockResolvedValueOnce({ ...await pagination(request), ...overrides } as StudioPagination);
    await viewer.refresh(request);
    expect(viewer.state.status).toBe("failed");
    expect(viewer.state.page).toBeUndefined();
    expect(raster).not.toHaveBeenCalled();
  });

  it("discards an old mapping request and canvas when switching reference sessions", async () => {
    const session = { sessionId: "s", sourceDocKey: "studio-src:s" } as StudioDraftSessionInfo;
    const ui = render(<StudioWordInspection session={session} fieldRevision={0} initialPage={3} />);
    fireEvent.click(screen.getByTestId("studio-word-inspect"));
    await screen.findByLabelText("Word 参考范文第 3 页");
    renderPages.mockRejectedValueOnce(new Error("Mapping failed"));
    fireEvent.click(screen.getByTestId("studio-word-locate"));
    await screen.findByText(/Mapping failed/);
    const next = { ...session, sessionId: "new", sourceDocKey: "studio-src:new" };
    ui.rerender(<StudioWordInspection session={next} fieldRevision={0} initialPage={1} />);
    expect(screen.queryByLabelText("Word 参考范文第 3 页")).toBeNull();
    await screen.findByLabelText("Word 参考范文第 1 页");
    const request = renderPages.mock.calls.at(-1)![0];
    expect(request.sessionId).toBe("new");
    expect(request.mapPages).toBeUndefined();
    fireEvent.click(screen.getByTestId("studio-word-close"));
  });

  it("shows a read-only reference and retains the old canvas during retry", async () => {
    const session = { sessionId: "s", sourceDocKey: "studio-src:s" } as StudioDraftSessionInfo;
    render(<StudioWordInspection session={session} fieldRevision={0} initialPage={3} />);
    fireEvent.click(screen.getByTestId("studio-word-inspect"));
    await waitFor(() => expect(screen.getByLabelText("Word 参考范文第 3 页")).toBeTruthy());
    const canvas = screen.getByLabelText("Word 参考范文第 3 页");
    renderPages.mockRejectedValueOnce(new Error("Word 不可用"));
    fireEvent.click(screen.getByTestId("studio-word-refresh"));
    await screen.findByText(/Word 不可用/);
    expect(screen.getByLabelText("Word 参考范文第 3 页")).toBe(canvas);
    fireEvent.click(screen.getByText("重试"));
    await waitFor(() => expect(screen.getByLabelText("Word 参考范文第 3 页")).not.toBe(canvas));
    fireEvent.click(screen.getByTestId("studio-word-close"));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("direct Studio print surface", () => {
  const session = { sessionId: "new", draftDocKey: "draft-a", sourceDocKey: "ref-a", fieldRevision: 0 } as StudioDraftSessionInfo;
  const profile = BUILTIN_STYLE_PRESETS[0];
  async function mappedPage(label = "Word 模板第 1 页") {
    await screen.findByLabelText(label);
    await screen.findByTestId("studio-word-location");
    return screen.getByLabelText(label);
  }

  it("prints each proof from the pinned draft, skips metadata reprints and switches to the separate original", async () => {
    const ui = render(<DirectStudioCanvas session={session} profile={profile} view="authoring" />);
    const paper = await mappedPage();
    const req = renderPages.mock.calls[0][0];
    expect(req).toMatchObject({ mode: "authoring", documentId: "draft-a", directDraft: { effectiveProfile: profile } });
    expect(req.draft).toBeUndefined();
    ui.rerender(<DirectStudioCanvas session={session} profile={{ ...profile, name: "changed" }} view="authoring" />);
    expect(screen.getByLabelText("Word 模板第 1 页")).toBe(paper);
    expect(renderPages).toHaveBeenCalledTimes(2);
    for (const [view, label] of [["complete","完整示例"], ["starting","新建文档效果"]] as const) {
      ui.rerender(<DirectStudioCanvas session={session} profile={profile} view={view} />);
      await screen.findByLabelText("Word " + label + "第 1 页");
      const proof = renderPages.mock.calls.at(-1)![0];
      expect(proof).toMatchObject({ mode: view, documentId: "draft-a", directDraft: { effectiveProfile: profile } });
      expect(proof.mapPages).toBeUndefined();
      expect(screen.queryByTestId("studio-word-locate")).toBeNull();
    }

    ui.rerender(<DirectStudioCanvas session={session} profile={profile} view="reference" />);
    await mappedPage("Word 参考范文第 1 页");
    expect(screen.queryByLabelText("Word 模板第 1 页")).toBeNull();
    expect(screen.queryByLabelText("Word 新建文档效果第 1 页")).toBeNull();
    expect(renderPages.mock.calls[4][0].directDraft).toBeUndefined();
    ui.rerender(<DirectStudioCanvas session={session} profile={profile} view="authoring" />);
    await mappedPage();
    expect(renderPages.mock.calls.map(([q]) => q.revision - req.revision)).toEqual([0,1,2,3,4,5,6,7]);
  });

  it("retries a failed render with the same content and retires the target map for preview", async () => {
    renderPages.mockRejectedValueOnce(new Error("Word connection failed"));
    const ui = render(<DirectStudioCanvas session={session} profile={profile} view="authoring" />);
    await screen.findByText(/Word connection failed/);
    fireEvent.click(screen.getByText("重试"));
    await mappedPage();
    fireEvent.click(screen.getByTestId("studio-word-locate"));
    await screen.findByLabelText("Word 模板第 5 页");
    expect(renderPages.mock.calls.at(-1)![0].window).toEqual({ startPage:1,count:5,map:true });
    ui.rerender(<DirectStudioCanvas session={session} profile={profile} view="complete" />);
    await waitFor(() => expect(renderPages).toHaveBeenCalledTimes(5));
    await waitFor(() => expect(screen.getByTestId("studio-word-raster").getAttribute("aria-busy")).toBe("false"));
    ui.rerender(<DirectStudioCanvas session={session} profile={profile} view="authoring" />);
    await mappedPage();
    expect(renderPages.mock.calls.at(-1)![0].window).toEqual({ startPage:1,count:1,map:true });
  });

  it("keeps the nearest page and zoom on edited proofs and never borrows editing authority", async () => {
    const block = { type: "paragraph" as const, id: "shared", runs: [{ text: "Example" }] };
    const changes = { baseHash: "a".repeat(64), operations: [
      { type: "update" as const, index: 0, id: block.id, block },
    ] };
    const config = { session, profile, changes, onCommit: vi.fn(), onPageSource: vi.fn() };
    const ui = render(<DirectStudioCanvas {...config} view="complete" />);
    await screen.findByLabelText("Word 完整示例第 1 页");
    const field = screen.getByTestId<HTMLInputElement>("studio-word-current");
    field.value = "8";
    fireEvent.submit(field.form!);
    await screen.findByLabelText("Word 完整示例第 8 页");
    fireEvent.change(screen.getByLabelText("页面缩放"), { target: { value: "125" } });
    pageCount.mockReturnValueOnce(3);
    ui.rerender(<DirectStudioCanvas {...config} view="starting" />);
    await screen.findByLabelText("Word 新建文档效果第 3 页");
    expect(screen.getByTestId<HTMLInputElement>("studio-word-current").max).toBe("3");
    expect(screen.getByLabelText<HTMLSelectElement>("页面缩放").value).toBe("125");
    expect(screen.queryByTestId("studio-word-locate")).toBeNull();
    expect(screen.queryByTestId("studio-rail-strip")).toBeNull();
    const changed = { ...config, changes: undefined };
    ui.rerender(<DirectStudioCanvas {...changed} view="starting" />);
    await waitFor(() => expect(screen.getByTestId<HTMLInputElement>("studio-word-current").max).toBe("81"));
    expect(renderPages.mock.calls.map(([r]) => r.directDraft?.changes)).toEqual([changes, changes, undefined]);
    expect(config.onCommit).not.toHaveBeenCalled();
    expect(config.onPageSource).not.toHaveBeenCalled();
    ui.rerender(<DirectStudioCanvas {...config} view="authoring" />);
    await screen.findByLabelText("Word 模板第 3 页");
    await screen.findByTestId("studio-word-location");
    expect(renderPages.mock.calls.every(([r]) => !r.mapPages)).toBe(true);
  });

  it("keeps the visible sheet and normalized offset when leaving a scrolled editing window", async () => {
    const box = vi.spyOn(HTMLCanvasElement.prototype, "getBoundingClientRect")
      .mockImplementation(function(this: HTMLCanvasElement) {
        const port = this.closest<HTMLDivElement>('[data-testid="studio-word-raster"]');
        const sheet = this.closest('[data-testid="studio-rail-page"]');
        const start = sheet ? (Number(this.dataset.pageNumber) - 1) * 620 : 0;
        return new DOMRect(0, 20 + start - (port?.scrollTop ?? 0), 800, 600);
      });
    try {
      const ui = render(<DirectStudioCanvas session={session} profile={profile} view="authoring" />);
      await mappedPage();
      fireEvent.click(screen.getByTestId("studio-word-locate"));
      await screen.findByLabelText("Word 模板第 3 页");
      const port = screen.getByTestId("studio-word-raster");
      port.scrollTop = 1300;
      fireEvent.scroll(port);
      expect(screen.getByTestId<HTMLInputElement>("studio-word-current").value).toBe("3");
      ui.rerender(<DirectStudioCanvas session={session} profile={profile} view="complete" />);
      await screen.findByLabelText("Word 完整示例第 3 页");
      expect(port.scrollTop).toBe(60);
    } finally {
      box.mockRestore();
    }
  });

  it("retires a switched proof, cancels a refresh and ignores both late replies", async () => {
    const ready = vi.fn();
    const config = { session, profile, onReadyChange: ready };
    const ui = render(<DirectStudioCanvas {...config} view="authoring" />);
    const original = await mappedPage();
    let finish!: (p: StudioPagination) => void;
    renderPages.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    ui.rerender(<DirectStudioCanvas {...config} view="complete" />);
    await waitFor(() => expect(renderPages).toHaveBeenCalledTimes(3));
    const complete = renderPages.mock.calls[2][0];
    const surface = screen.getByTestId("studio-direct-canvas");
    expect(surface.dataset.freshness).toBe("stale");
    expect(screen.getByTestId("studio-word-proof-status").textContent).toContain("上次「模板」");
    expect(screen.getByLabelText("Word 模板第 1 页")).toBe(original);
    expect(ready).toHaveBeenLastCalledWith(false);
    expect(screen.getByTestId<HTMLInputElement>("studio-word-current").disabled).toBe(true);
    ui.rerender(<DirectStudioCanvas {...config} view="starting" />);
    const fresh = await screen.findByLabelText("Word 新建文档效果第 1 页");
    expect(cancel).toHaveBeenCalledWith("studio-pages:new", complete.revision);
    expect(ready).toHaveBeenLastCalledWith(true);
    finish(await pagination(complete));
    let fail!: (reason: Error) => void;
    renderPages.mockReturnValueOnce(new Promise((_resolve,reject) => { fail = reject; }));
    fireEvent.click(screen.getByTestId("studio-word-refresh"));
    const job = renderPages.mock.calls.at(-1)![0];
    fireEvent.click(screen.getByTestId("studio-word-cancel"));
    expect(cancel).toHaveBeenLastCalledWith("studio-pages:new", job.revision);
    expect(surface.dataset.freshness).toBe("cancelled");
    expect(screen.getByLabelText("Word 新建文档效果第 1 页")).toBe(fresh);
    expect(screen.queryByTestId("studio-word-locate")).toBeNull();
    expect(ready).toHaveBeenLastCalledWith(false);
    fireEvent.click(screen.getByTestId("studio-word-retry"));
    await waitFor(() => expect(surface.dataset.freshness).toBe("current"));
    fail(Error("old failure"));
    await Promise.resolve();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByLabelText("Word 新建文档效果第 1 页")).not.toBe(fresh);
    expect(screen.queryByLabelText("Word 完整示例第 1 页")).toBeNull();
  });

  it("does not verify missing Word or substitute engines, and retries the same content", async () => {
    renderPages.mockRejectedValueOnce(Error("未安装 Word"));
    const config = { session, profile, view:"starting" as const };
    render(<DirectStudioCanvas {...config} />);
    await screen.findByText(/未安装 Word/);
    const status = screen.getByTestId("studio-word-proof-status");
    expect(status.textContent).toContain("未验证");
    expect(screen.queryByTestId("studio-word-current")).toBeNull();
    renderPages.mockImplementationOnce(async req => ({
      ...await pagination(req), engine: "wps" as StudioPagination["engine"],
    }));
    fireEvent.click(screen.getByTestId("studio-word-retry"));
    await screen.findByText(/其他引擎/);
    expect(status.textContent).toContain("未验证");
    expect(raster).not.toHaveBeenCalled();
    renderPages.mockImplementationOnce(async req => ({ ...await pagination(req), engineVersion: "16.0" }));
    fireEvent.click(screen.getByTestId("studio-word-retry"));
    await screen.findByLabelText("Word 新建文档效果第 1 页");
    expect(status.textContent).toContain("Microsoft Word 16.0");
    expect(status.textContent).toContain("最新");
    expect(renderPages.mock.calls.map(([r]) => r.mode)).toEqual(["starting","starting","starting"]);
  });

  it("never publishes missing authoring content or unsolicited proof edit data", async () => {
    const data = { sessionId:"s", documentId:"d", directDraft:{ effectiveProfile: profile },
      expectedFieldRevision:0, revision:1, engine:"word" as const };
    const edit = { ...data, mode:"authoring" as const };
    const viewer = new StudioWordPages();
    renderPages.mockResolvedValueOnce(await pagination(edit));
    await viewer.refresh(edit);
    expect(viewer.state.status).toBe("failed");
    const proof = { ...data, mode:"starting" as const };
    const output = await pagination(proof);
    for (const forbidden of [{ directContent:{ baseHash:"a".repeat(64), blocks:[] } }, { layout:{ pageCount:81, pages:[] } }]) {
      renderPages.mockResolvedValueOnce({ ...output, ...forbidden });
      await viewer.refresh(proof);
      expect(viewer.state.status).toBe("failed");
      expect(viewer.state.directContent).toBeUndefined();
    }
    await viewer.refresh(proof, 1, true);
    expect(viewer.state.status).toBe("failed");
    expect(renderPages).toHaveBeenCalledTimes(3);
    expect(raster).not.toHaveBeenCalled();
  });

  it("toggles formatting and example overlays independently without reprinting or recording edits", async () => {
    const onCommit = vi.fn();
    const block = { type:"paragraph" as const, id:"shared", runs:[{ text:"x" }] };
    const directContent = { baseHash:"a".repeat(64), blocks:[block], exampleIds:["shared"] };
    renderPages.mockImplementation(async req => ({ ...await pagination(req), directContent }));
    render(<DirectStudioCanvas session={session} profile={profile} view="authoring" onCommit={onCommit} />);
    await mappedPage();
    fireEvent.click(screen.getByTestId("studio-word-locate"));
    const purpose = await screen.findByTestId("studio-rail-toggle-purpose");
    const marks = screen.getByTestId("studio-rail-toggle-marks");
    expect(screen.getAllByLabelText("仅作示例").length).toBeGreaterThan(0);
    fireEvent.click(marks);
    fireEvent.click(purpose);
    expect(screen.queryByLabelText("仅作示例")).toBeNull();
    expect(screen.getAllByTestId("studio-rail-marks")).toHaveLength(5);
    fireEvent.click(marks);
    fireEvent.click(purpose);
    expect(screen.getAllByLabelText("仅作示例").length).toBeGreaterThan(0);
    expect(screen.queryByTestId("studio-rail-marks")).toBeNull();
    expect(onCommit).not.toHaveBeenCalled();
    expect(renderPages).toHaveBeenCalledTimes(3);
  });

  it("restores the edited block only on the automatic map, never on a later overlapping request", async () => {
    const gesture = vi.spyOn(gestures, "useWordRailGesture");
    const config = { session, profile, view: "authoring" as const, onCommit: vi.fn() };
    const block = { type: "paragraph" as const, id: "shared", runs: [{ text: "x" }] };
    const directContent = { baseHash: "a".repeat(64), blocks: [block] };
    const changes = {
      baseHash: directContent.baseHash, operations: [{ type: "update" as const, index: 0, id: block.id, block }],
    };
    renderPages.mockImplementation(async req => ({ ...await pagination(req), directContent }));
    try {
      const ui = render(<DirectStudioCanvas {...config} />);
      await mappedPage();
      ui.rerender(<DirectStudioCanvas {...config} changes={changes} restoreId={block.id} />);
      // A single sheet sees only the first part of this split block.
      // Restore it only when all surviving pieces have been printed.
      await screen.findByLabelText("Word 模板第 5 页");
      expect(gesture.mock.calls.at(-1)![6]).toBe(block.id);
      fireEvent.click(screen.getByTestId("studio-word-refresh"));
      await screen.findByLabelText("Word 模板第 5 页");
      await screen.findByTestId("studio-word-location");
      expect(gesture.mock.calls.at(-1)![6]).toBeUndefined();
      expect(renderPages.mock.calls.at(-1)![0].window).toEqual({ startPage:1,count:5,map:true });
    } finally {
      gesture.mockRestore();
    }
  });

  it("starts a fixed-range remap at the original window even when the user ended on page three", async () => {
    const config = { session, profile, view: "authoring" as const, onCommit: vi.fn() };
    const block = { type: "paragraph" as const, id: "shared", runs: [{ text: "x" }] };
    const directContent = { baseHash: "a".repeat(64), blocks: [block] };
    const changes = { baseHash: directContent.baseHash, operations: [{
      type: "setFixed" as const, edge: "prefix" as const, index: 0, id: "shared", ids: ["shared"],
    }] };
    const restoreRange = { ids: ["shared","shared"] as const, firstPage: 1 };
    renderPages.mockImplementation(async req => ({ ...await pagination(req), directContent }));
    const ui = render(<DirectStudioCanvas {...config} />);
    await mappedPage();
    const field = screen.getByTestId<HTMLInputElement>("studio-word-current");
    field.value = "3";
    fireEvent.submit(field.form!);
    await mappedPage("Word 模板第 3 页");
    ui.rerender(<DirectStudioCanvas {...config} restoreRange={restoreRange} changes={changes} />);
    await screen.findByTestId("studio-word-location");
    expect(renderPages.mock.calls.at(-1)![0].window).toEqual({ startPage:1,count:5,map:true });
    ui.rerender(<DirectStudioCanvas {...config} restoreRange={restoreRange} />);
    await waitFor(() => expect(renderPages).toHaveBeenCalledTimes(8));
    expect(renderPages.mock.calls.at(-1)![0].window).toEqual({ startPage:1,count:5,map:true });
  });

  it("uses a clamped single-page print and its mapping pass for each edited plan", async () => {
    const config = { session, profile, view: "authoring" as const };
    const block = { type: "paragraph" as const, id: "p", runs: [{ text: "New" }] };
    const directContent = { baseHash: "a".repeat(64), blocks: [block] };
    const changes = {
      baseHash: directContent.baseHash, operations: [{ type: "update" as const, index: 0, id: "p", block }],
    };
    renderPages.mockImplementation(async req => ({ ...await pagination(req), directContent }));
    const ui = render(<DirectStudioCanvas {...config} />);
    await mappedPage();
    ui.rerender(<DirectStudioCanvas {...config} changes={changes} />);
    await screen.findByTestId("studio-word-location");
    expect(renderPages.mock.calls.map(([r]) => r.directDraft?.changes)).toEqual([undefined,undefined,changes,changes]);
    expect(renderPages.mock.calls.map(([r]) => r.window)).toEqual([false,true,false,true].map(map => ({ startPage:1,count:1,map })));
    ui.rerender(<DirectStudioCanvas {...config} changes={changes} profile={{ ...profile, name: "Metadata" }} />);
    expect(renderPages).toHaveBeenCalledTimes(4);
    ui.rerender(<DirectStudioCanvas {...config} />);
    await waitFor(() => expect(renderPages).toHaveBeenCalledTimes(6));
    expect(renderPages.mock.calls.at(-1)![0].directDraft?.changes).toBeUndefined();
    const firstRevision = renderPages.mock.calls[0][0].revision;
    expect(renderPages.mock.calls.map(([r]) => r.revision - firstRevision)).toEqual([0,1,2,3,4,5]);
  });

  it("coalesces a pending jump and reuses a complete visit until a manual reprint", async () => {
    render(<DirectStudioCanvas session={session} profile={profile} view="reference" />);
    await screen.findByTestId("studio-word-location");
    const jump = (n:number) => {
      const input = screen.getByTestId<HTMLInputElement>("studio-word-current");
      input.value = String(n);
      fireEvent.submit(input.form!);
    };
    let resolve!: (p:StudioPagination) => void;
    renderPages.mockReturnValueOnce(new Promise(done => { resolve=done; }));
    jump(40);
    jump(40);
    expect(renderPages).toHaveBeenCalledTimes(3);
    expect(screen.getByLabelText("Word 参考范文第 1 页")).toBeTruthy();
    resolve(await pagination(renderPages.mock.calls.at(-1)![0]));
    await screen.findByTestId("studio-word-location");
    expect(renderPages).toHaveBeenCalledTimes(4);
    jump(1);
    jump(40);
    expect(renderPages).toHaveBeenCalledTimes(4);
    expect(screen.getByLabelText("Word 参考范文第 40 页")).toBeTruthy();
    fireEvent.click(screen.getByTestId("studio-word-refresh"));
    await screen.findByTestId("studio-word-location");
    expect(renderPages.mock.calls.at(-2)![0].window).toEqual({ startPage:40,count:1,map:false,refresh:true });
    jump(1);
    await waitFor(() => expect(renderPages).toHaveBeenCalledTimes(8));
  });

  it("reports only a current authoring sheet as ready for save review", async () => {
    const change = vi.fn();
    const props = { session, profile, onReadyChange: change };
    const respond = renderPages.getMockImplementation()!;
    let finish!: () => void;
    const map = new Promise<void>(done => { finish = done; });
    renderPages.mockImplementationOnce(respond).mockImplementationOnce(req => map.then(() => respond(req)));
    const ui = render(<DirectStudioCanvas {...props} view="authoring" />);
    await screen.findByLabelText("Word 模板第 1 页");
    expect(change).not.toHaveBeenCalledWith(true);
    expect(screen.queryByTestId("studio-word-location")).toBeNull();
    finish();
    await mappedPage();
    expect(change).toHaveBeenLastCalledWith(true);
    ui.rerender(<DirectStudioCanvas {...props} view="reference" />);
    await mappedPage("Word 参考范文第 1 页");
    expect(change).toHaveBeenLastCalledWith(false);
    renderPages.mockRejectedValueOnce(new Error("Print failed"));
    ui.rerender(<DirectStudioCanvas {...props} view="authoring" />);
    await screen.findByText(/Print failed/);
    expect(change).toHaveBeenLastCalledWith(false);
    fireEvent.click(screen.getByText("重试"));
    await mappedPage();
    expect(change).toHaveBeenLastCalledWith(true);
    ui.unmount();
    expect(change).toHaveBeenLastCalledWith(false);
  });

  it("ignores the former document's late error after a template switch", async () => {
    let reject!: (reason: Error) => void;
    renderPages.mockReturnValueOnce(new Promise((_resolve, fail) => { reject = fail; }));
    const ui = render(<DirectStudioCanvas session={session} profile={profile} view="reference" />);
    await waitFor(() => expect(renderPages).toHaveBeenCalledTimes(1));
    const next = { ...session, sessionId: "next", draftDocKey: "draft-b" };
    ui.rerender(<DirectStudioCanvas session={next} profile={profile} view="authoring" />);
    const canvas = await mappedPage();
    reject(new Error("late failure"));
    await Promise.resolve();
    expect(screen.getByLabelText("Word 模板第 1 页")).toBe(canvas);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(renderPages.mock.calls.at(-1)![0].documentId).toBe("draft-b");
  });
});
