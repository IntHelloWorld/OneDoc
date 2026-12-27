import { getDocument, GlobalWorkerOptions, type PDFDocumentLoadingTask, type PDFDocumentProxy } from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { hasAssignableHosts, hasRangeHosts, ParagraphRail, type RailRange } from "../../lib/studioPageMap/selection";
import { resolvePage } from "../../lib/studioPageMap";
import { findFragments, hitPage, pagePoint, sameScale, type PageFragment, type PageTransform,
  type TargetKind, type TargetMap } from "../../lib/studioPageMap/targets";
import type { Point, StudioDirectContent, StudioWordLayout } from "../../types/studioPageMap";
import { readPrintedPage } from "./studioPdfObjects";
import { validateExamples } from "./directExamplePlan";
import { validateStudioOwners } from "./interiorRangePlan";
import { validateStudioFields } from "./directFieldPlan";
import { tableLayoutIssue, validateTableLayouts } from "../../lib/style/tableLayouts";
import { cancelRender, renderStudioPages } from "../../lib/tauri";
import type { RenderStudioPagesRequest, StudioPagination } from "../../types/studioCompare";

const DPI_SCALE = 2; // 144 DPI
const MAX_PIXELS = 6_000_000;
export const PAGE_LIMIT = 5;
const encoder = new TextEncoder();
const invalidWindow = "Word 输出的页码范围与请求不一致，请重新排版。";

// Word jobs are cancelled by native session key and request ID. A dialog
// reopening in the same session must never reuse an earlier request ID.
let revision = 0;
export function nextStudioPageRevision() {
  return ++revision;
}

type Pagination = Readonly<Omit<StudioPagination, "pdfBase64" | "layout" | "directContent">>;

export type PageIdentity = Pagination & Readonly<{
  pageNumber: number;
  pageCount: number;
  outputId: string;
  box: Readonly<{
    x: number;
    y: number;
    width: number;
    height: number;
    rotation: number;
    userUnit: number;
    origin: "topLeft";
  }>;
}>;

export interface StudioWordPage {
  readonly identity: PageIdentity;
  readonly canvas: HTMLCanvasElement;
  readonly targets?: TargetMap;
}

type RailPage = StudioWordPage & { readonly targets: TargetMap };
export interface RailWindow {
  readonly pages: readonly RailPage[];
  readonly rail: ParagraphRail;
}

/** Measure from the requested page forward. The final window can be shorter. */
export function selectionPages(start: number, count: number) {
  return Array.from({ length: Math.min(PAGE_LIMIT, count - start + 1) }, (_, i) => start + i);
}

export interface StudioWordPageState {
  railWindow?: RailWindow;
  /** A previous print can be inspected, but cannot identify the latest native request. */
  cachedVisit?: true;
  directContent?: StudioDirectContent;
  status: "empty" | "loading" | "ready" | "failed" | "cancelled";
  stale: boolean;
  page?: StudioWordPage;
  error?: string;
}

interface PageMap {
  readonly output: PageIdentity;
  readonly mapId: string;
}

export interface PageHit {
  readonly output: PageIdentity;
  readonly fragment: PageFragment;
  readonly transform: PageTransform;
}

export interface PageInterval {
  readonly start: number;
  readonly end: number;
  readonly members: readonly PageMap[];
}

function accepts(request: RenderStudioPagesRequest, pagination: Pagination) {
  return request.engine === "word" && pagination.engine === "word"
    && pagination.sessionId === request.sessionId
    && pagination.documentId === request.documentId
    && pagination.revision === request.revision
    && pagination.fieldRevision === request.expectedFieldRevision
    && pagination.mode === request.mode
    && !!pagination.generation
    && [pagination.pdfSha256, pagination.inputSha256, pagination.environmentSha256]
      .every(value => /^[0-9a-f]{64}$/.test(value));
}

async function decodePdf(pdf: string, expected: string) {
  const raw = atob(pdf);
  if (raw.length > 32 * 1024 * 1024) throw new Error("预览 PDF 超过 32 MiB");
  const data = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) data[i] = raw.charCodeAt(i);
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
  if (Array.from(hash, byte => byte.toString(16).padStart(2, "0")).join("") !== expected) {
    throw new Error("Word 页面与渲染结果不一致");
  }
  return data;
}

const lostRaster = "Word 页面绘图已中断，请重新排版。";

function freeRaster(canvas: HTMLCanvasElement) {
  canvas.width = 0;
  canvas.height = 0;
}

/** A single Word export backs every page in this pool. PDF.js decodes the
 * requested page first. Never scan text or layout to display a page. */
class PagePool {
  private readonly pages = new Map<number, StudioWordPage>();
  private readonly pending = new Map<number, Promise<StudioWordPage>>();
  private readonly maps = new Map<number, PageMap>();
  private retired = false;
  private readonly painting = new Set<{ cancel():void }>();
  readonly first: number;
  readonly count: number;
  readonly measured?: number[];
  private pdf?: PDFDocumentProxy;

  constructor(
    pdf: PDFDocumentProxy,
    private pagination: Pagination,
    private layout: StudioWordLayout | undefined,
    snapshot: RenderStudioPagesRequest,
    private readonly rasters: Set<HTMLCanvasElement>,
    private readonly recycled: HTMLCanvasElement[],
    readonly directContent?: StudioDirectContent,
    private painted?: StudioWordPage,
  ) {
    this.pdf = pdf;
    const actual = pagination.window;
    const range = snapshot.window;
    if ((actual !== undefined) !== (range !== undefined)) throw Error(invalidWindow);
    this.first = 1;
    this.count = pdf.numPages;
    this.measured = snapshot.mapPages;
    if (range) {
      if (!actual || !Number.isSafeInteger(actual.pageCount) || actual.pageCount < 1 ||
          actual.pageCount > 0x7fffffff || actual.startPage !== Math.min(range.startPage,actual.pageCount) ||
          pdf.numPages !== Math.min(range.count,actual.pageCount-actual.startPage+1)) throw Error(invalidWindow);
      this.first = actual.startPage;
      this.count = actual.pageCount;
      if (range.map) this.measured = selectionPages(this.first,this.first+pdf.numPages-1);
    }
    const requested = this.measured;
    const expected = new Set(requested);
    if (!expected.size && !layout && !requested) return;
    if (!layout || layout.pageCount !== this.count || !requested?.length
        || requested.length !== expected.size || expected.size > PAGE_LIMIT
        || expected.size !== layout.pages.length
        || !layout.pages.every(p => Number.isSafeInteger(p.pageNumber)
          && p.pageNumber >= 1 && p.pageNumber <= this.count && expected.delete(p.pageNumber))) {
      throw new Error("Word 定位信息与本次页面范围不一致");
    }
  }

  retain(retained: Set<HTMLCanvasElement>) {
    if (this.painted) retained.add(this.painted.canvas);
    for (const page of this.pages.values()) retained.add(page.canvas);
  }

  forget(canvas: EventTarget | null) {
    for (const [n, page] of this.pages) {
      if (page.canvas === canvas) {
        this.pages.delete(n);
        this.maps.delete(n);
      }
    }
  }

  dropSource() {
    this.pdf = undefined;
    this.layout = undefined;
  }

  retire() {
    this.retired = true;
    this.dropSource();
    this.painted = undefined;
    for (const job of this.painting) job.cancel();
    this.pages.clear();
    this.maps.clear();
  }

  private async raster(pdf: PDFDocumentProxy, pageNumber: number): Promise<StudioWordPage> {
    const local = pageNumber - this.first + 1;
    const page = await pdf.getPage(local);
    let unpublished: HTMLCanvasElement | undefined;
    try {
      if (this.retired || page.pageNumber !== local) throw new Error("页面已失效");
      const viewport = page.getViewport({ scale: DPI_SCALE });
      const width = Math.ceil(viewport.width);
      const height = Math.ceil(viewport.height);
      const [x, y, right, top] = page.view;
      if (![x, y, right, top, page.userUnit, width, height].every(Number.isFinite)
        || ![0, 90, 180, 270].includes(page.rotate) || page.userUnit <= 0
        || right <= x || top <= y || width <= 0 || height <= 0
        || width * height > MAX_PIXELS || Math.max(width, height) > 8192) {
        throw new Error("页面尺寸无效或超出渲染限制");
      }
      const reuse = this.painted?.identity.pageNumber === pageNumber ? this.painted.canvas : undefined;
      if (reuse) this.painted = undefined;
      const existing = reuse ?? this.recycled.pop();
      const canvas = existing ?? document.createElement("canvas");
      if (!reuse) {
        unpublished = canvas;
        if (existing && existing.getContext("2d")?.isContextLost()) {
          throw new Error(lostRaster);
        }
        if (canvas.width !== width) canvas.width = width;
        if (canvas.height !== height) canvas.height = height;
        const job = page.render({ canvas, viewport });
        this.painting.add(job);
        try {
          await job.promise;
        } finally {
          this.painting.delete(job);
        }
      }
      if (this.retired) throw new Error("页面已失效");
      const box = Object.freeze({
        x, y, width: right - x, height: top - y, rotation: page.rotate,
        userUnit: page.userUnit, origin: "topLeft" as const,
      });
      const identity = Object.freeze({
        ...this.pagination, pageNumber, pageCount: this.count,
        outputId: crypto.randomUUID(), box,
      });
      const geometry = this.layout?.pages.find(p => p.pageNumber === pageNumber);
      const targets = geometry ? resolvePage(geometry, await readPrintedPage(page)) : undefined;
      if (this.retired) throw new Error("页面已失效");
      if (canvas.getContext("2d")?.isContextLost()) throw new Error(lostRaster);
      const result = Object.freeze({ identity, canvas, targets });
      if (this.pages.size >= PAGE_LIMIT) {
        const oldest = this.pages.keys().next().value!;
        this.maps.delete(oldest);
        this.pages.delete(oldest);
      }
      this.rasters.add(canvas);
      unpublished = undefined;
      this.pages.set(pageNumber, result);
      if (targets && targets.fragments.length && this.pagination.mode === "authoring") {
        this.maps.set(pageNumber, Object.freeze({ output: identity, mapId: crypto.randomUUID() }));
      }
      return result;
    } finally {
      if (unpublished) freeRaster(unpublished);
      page.cleanup();
    }
  }

  async request(pageNumber: number, replace = false) {
    if (replace) {
      this.maps.delete(pageNumber);
      this.pages.delete(pageNumber);
    }
    const cached = this.pages.get(pageNumber);
    if (cached) {
      this.pages.delete(pageNumber);
      this.pages.set(pageNumber, cached);
      return cached;
    }
    if (!this.pdf || !Number.isSafeInteger(pageNumber) || pageNumber < this.first ||
        pageNumber >= this.first + this.pdf.numPages) throw new Error("页码超出 Word 排版范围");
    const existing = this.pending.get(pageNumber);
    if (existing) return existing;
    if (this.pending.size >= PAGE_LIMIT) throw new Error("正在排版其他页面，请稍后重试");
    const task = this.raster(this.pdf,pageNumber);
    this.pending.set(pageNumber, task);
    try {
      return await task;
    } finally {
      this.pending.delete(pageNumber);
    }
  }

  /** Reissue every identity on a cached jump. A stale gesture must stay
   * stale even when the same bitmap is shown again. Never combine exports. */
  activate(page: RailPage) {
    this.pages.clear();
    this.maps.clear();
    const identity = Object.freeze({ ...page.identity, outputId: crypto.randomUUID() });
    const copy = Object.freeze({ ...page, identity });
    this.pages.set(identity.pageNumber, copy);
    if (identity.mode === "authoring" && page.targets.fragments.length) {
      this.maps.set(identity.pageNumber,Object.freeze({ output:identity,mapId:crypto.randomUUID() }));
    }
    return Object.freeze({
      pages: Object.freeze([copy]), rail: new ParagraphRail([copy.targets]),
    });
  }

  async measureWindow(numbers: readonly number[]) {
    if (this.pagination.mode !== "authoring" && this.pagination.mode !== "reference") {
      throw new Error("预览不能用于选择内容");
    }
    // Never prefetch outside this window. Speculation could evict a participating page.
    const pages: RailPage[] = [];
    for (const n of numbers) {
      if (this.retired) throw new Error("页面已失效");
      const page = await this.request(n);
      if (!page.targets) throw new Error("缺少段落定位信息");
      pages.push(page as RailPage);
    }
    if (pages.some(sheet => sheet.canvas.getContext("2d")?.isContextLost())) throw new Error(lostRaster);
    return Object.freeze({
      pages: Object.freeze(pages), rail: new ParagraphRail(pages.map(p => p.targets)),
    });
  }

  contains(window: RailWindow) {
    return !this.retired && window.pages.every(page => {
      const n = page.identity.pageNumber;
      return this.pages.get(n) === page && this.pages.get(n)?.targets === page.targets;
    });
  }

  async prepareNeighbors(pageNumber: number) {
    for (const neighbor of [pageNumber + 1, pageNumber - 1]) {
      if (!this.pdf || this.retired || !this.pages.has(pageNumber)) return;
      if (neighbor >= this.first && neighbor < this.first + this.pdf.numPages && !this.pages.has(neighbor)) {
        // A failed speculative page is never cached. A visible request retries
        // it independently and reports its error in the viewer.
        await Promise.allSettled([this.request(neighbor)]);
      }
    }
  }

  fragments(hit: PageHit) {
    if (this.pages.get(hit.output.pageNumber)?.identity !== hit.output) return [];
    return [...this.pages.values()].sort((a,b) => a.identity.pageNumber - b.identity.pageNumber)
      .flatMap(({ identity, targets }) => targets
        ? findFragments(targets, hit.fragment).map(fragment => ({ output: identity, fragment }))
        : []);
  }

  interval(start: number, end: number): PageInterval | undefined {
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)
      || Math.abs(end - start) >= PAGE_LIMIT) return;
    const members: PageMap[] = [];
    const direction = Math.sign(end - start);
    for (let n = start; ; n += direction) {
      const map = this.maps.get(n);
      if (!map || map.output !== this.pages.get(n)?.identity) return;
      members.push(map);
      if (n === end) break;
    }
    return Object.freeze({ start, end, members: Object.freeze(members) });
  }
}

/** Session owner closes the native Studio session separately. A refresh
 * immediately retires all old map bindings, even if its render later fails. */
export class StudioWordPages {
  private serial = 0;
  // A completed window job still owns a private Word document while
  // PDF.js paints or resolves its targets. Cached visits do not own it.
  private nativeJob?: Pick<RenderStudioPagesRequest, "sessionId" | "documentId" | "mode" | "revision">
    & { pending:boolean };
  private task?: PDFDocumentLoadingTask;
  private pool?: PagePool;
  private visible: StudioWordPageState = { status: "empty", stale: false };
  // Single-page visits retain rasters and resolved hits only. A multi-page
  // selection uses one generation and has its own five-page pool.
  private readonly visits = new Map<number,RailPage>();
  private readonly rasters = new Set<HTMLCanvasElement>();
  private committed = false;
  private readonly recycled: HTMLCanvasElement[] = [];
  private donors?: Set<HTMLCanvasElement>;

  constructor(private readonly onChange?: (state: StudioWordPageState) => void) {}

  get state() { return this.visible; }

  private readonly onContextLost = (event: Event) => {
    const { page, railWindow } = this.visible;
    if (!page) return;
    const canvas = event.currentTarget;
    if (page.canvas !== canvas && !railWindow?.pages.some(sheet => sheet.canvas === canvas)) {
      this.pool?.forget(canvas);
      for (const [number, visit] of this.visits) {
        if (visit.canvas === canvas) this.visits.delete(number);
      }
      if (this.committed) this.freeDetached();
      return;
    }
    // A restored 2D context has an empty backing surface. Its old target
    // map must never become active again, even on a cached return.
    ++this.serial;
    this.release();
    this.publish({ status: "failed", stale: false, error: lostRaster });
  };

  private publish(state: StudioWordPageState) {
    if (state.status !== "loading") this.clearRecycled();
    this.committed = false;
    state.page?.canvas.addEventListener("contextlost", this.onContextLost);
    for (const sheet of state.railWindow?.pages ?? []) {
      sheet.canvas.addEventListener("contextlost", this.onContextLost);
    }
    this.visible = Object.freeze(state);
    if (this.onChange) this.onChange(this.visible);
    else this.afterCommit(this.visible);
  }

  /** React can still be committing a previous state after a newer request starts.
   * Only the current commit can free detached surfaces. Identity alone is not
   * enough: paint, map and cached visits can share the same canvas. */
  afterCommit(state: StudioWordPageState) {
    if (state !== this.visible) return;
    this.committed = true;
    this.freeDetached();
  }

  private freeDetached() {
    const state = this.visible;
    const retained = new Set<HTMLCanvasElement>();
    if (state.page) retained.add(state.page.canvas);
    for (const page of state.railWindow?.pages ?? []) retained.add(page.canvas);
    for (const page of this.visits.values()) retained.add(page.canvas);
    this.pool?.retain(retained);
    for (const canvas of this.rasters) {
      if (retained.has(canvas) || canvas.parentNode || canvas.isConnected) continue;
      this.rasters.delete(canvas);
      canvas.removeEventListener("contextlost", this.onContextLost);
      // Only a sheet detached by this navigation may donate a backing
      // surface. Never lend pixels, identities or a mounted DOM node.
      const context = this.donors?.delete(canvas) && canvas.getContext("2d");
      if (context && !context.isContextLost()) {
        context.reset();
        canvas.removeAttribute("aria-label");
        delete canvas.dataset.mode;
        delete canvas.dataset.pageNumber;
        this.recycled.push(canvas);
      } else {
        freeRaster(canvas);
      }
    }
  }

  private async print(request: RenderStudioPagesRequest) {
    const { sessionId, documentId, mode, revision } = request;
    const job = { sessionId, documentId, mode, revision, pending:true };
    this.nativeJob = job;
    try {
      return await renderStudioPages(request);
    } finally {
      job.pending = false;
      if (!request.window && this.nativeJob === job) this.nativeJob = undefined;
    }
  }

  private clearRecycled() {
    this.donors = undefined;
    this.recycled.splice(0).forEach(freeRaster);
  }

  private release(keepVisits = false, next?: RenderStudioPagesRequest) {
    this.clearRecycled();
    if (!keepVisits) this.visits.clear();
    const job = this.nativeJob;
    const continuing = next?.window && job?.sessionId === next.sessionId
      && job.documentId === next.documentId && job.mode === next.mode;
    if (job && (job.pending || !continuing)) {
      this.nativeJob = undefined;
      void cancelRender("studio-pages:" + job.sessionId, job.revision).catch(console.error);
    }
    this.retirePdf();
  }

  private retirePdf() {
    this.pool?.retire();
    this.pool = undefined;
    this.destroyTask();
  }

  private destroyTask() {
    const task = this.task;
    this.task = undefined;
    if (task) void task.destroy().catch(console.error);
  }

  close() {
    ++this.serial;
    this.release();
    this.publish({ status: "empty", stale: false });
    // A parent can close before WordPaper detaches in the same unmount.
    const closed = this.visible;
    queueMicrotask(() => this.afterCommit(closed));
  }

  cancel() {
    if (this.visible.status !== "loading") return;
    ++this.serial;
    this.release();
    const { page } = this.visible;
    this.publish({ page, stale: !!page, status: "cancelled" });
  }

  private fail(error: unknown) {
    const { page } = this.visible;
    this.publish({ page, stale: !!page, status: "failed", error: error instanceof Error ? error.message : String(error) });
  }

  /** A single-page cache never grants a cross-page selection. Explicit
   * refresh, edits, mode and session changes drop the whole set. */
  showVisit(pageNumber: number) {
    const hit = this.visits.get(pageNumber);
    if (!hit || !this.pool || this.visible.status !== "ready") return false;
    const railWindow = this.pool.activate(hit);
    const page = railWindow.pages[0];
    this.visits.delete(pageNumber);
    this.visits.set(pageNumber,page);
    this.publish({ page,railWindow,status:"ready",stale:false,cachedVisit:true,directContent:this.pool.directContent });
    return true;
  }

  private remember(page: RailPage) {
    const id = page.identity;
    const previous = this.visits.values().next().value?.identity;
    if (previous && (previous.sessionId !== id.sessionId || previous.documentId !== id.documentId ||
        previous.mode !== id.mode || previous.fieldRevision !== id.fieldRevision ||
        previous.environmentSha256 !== id.environmentSha256 || previous.inputSha256 !== id.inputSha256 ||
        previous.pageCount !== id.pageCount)) this.visits.clear();
    this.visits.delete(id.pageNumber);
    if (this.visits.size >= PAGE_LIMIT) this.visits.delete(this.visits.keys().next().value!);
    this.visits.set(id.pageNumber,page);
  }

  /** Resolve the mapped PDF against its own evidence. The first pass can
   * supply pixels only when its bytes and physical window match exactly. */
  private async load(snapshot: RenderStudioPagesRequest, select: boolean, id: number,
    paint?: { pool:PagePool; page:StudioWordPage; pdf:PDFDocumentProxy }) {
    const range = snapshot.window;
    if (range && (snapshot.mapPages !== undefined || !Number.isSafeInteger(range.startPage) ||
        range.startPage < 1 || range.startPage > 0x7fffffff || !Number.isSafeInteger(range.count) ||
        range.count < 1 || range.count > PAGE_LIMIT || typeof range.map !== "boolean" ||
        (range.refresh !== undefined && typeof range.refresh !== "boolean") ||
        (snapshot.mode !== "reference" && !(snapshot.mode === "authoring" && snapshot.directDraft)))) {
      throw Error(invalidWindow);
    }
    const proof = snapshot.directDraft && snapshot.mode !== "authoring";
    if (proof && (snapshot.mapPages !== undefined || select)) throw Error("校样不支持编辑定位");
    const { pdfBase64, layout, directContent, ...pagination } = await this.print(snapshot);
    if (id !== this.serial) return;
    if (!accepts(snapshot, pagination)) {
      throw new Error("排版结果不是当前版本的 Word 页面，其他引擎或近似预览无法用于定位");
    }
    if (proof && (layout !== undefined || directContent !== undefined)) throw Error("校样含有意外的编辑信息");
    if (directContent !== undefined || (snapshot.directDraft && snapshot.mode === "authoring")) {
      if (!directContent || !snapshot.directDraft || pagination.mode !== "authoring"
          || typeof directContent.baseHash !== "string" || !/^[0-9a-f]{64}$/.test(directContent.baseHash)
          || !Array.isArray(directContent.blocks) || directContent.blocks.some(b => typeof b?.id !== "string"
            || !b.id || b.id.trim() !== b.id || encoder.encode(b.id).length > 128)
          || new Set(directContent.blocks.map(b => b.id)).size !== directContent.blocks.length) {
        throw new Error("页面内容与模板草稿不一致");
      }
      validateStudioOwners(directContent);
      validateStudioFields(directContent);
      validateExamples(directContent);
      const issue = validateTableLayouts(directContent.tableLayouts)
        ?? tableLayoutIssue(directContent.blocks, directContent.tableLayouts);
      if (issue) throw Error(issue);
    }
    if (snapshot.mode === "authoring" && snapshot.directDraft?.changes
        && snapshot.directDraft.changes.baseHash !== directContent?.baseHash) {
      throw new Error("编辑所用的模板版本已失效");
    }
    const data = await decodePdf(pdfBase64, pagination.pdfSha256);
    if (id !== this.serial) return;
    let pdf: PDFDocumentProxy;
    let painted: StudioWordPage | undefined;
    if (paint && paint.page.identity.pdfSha256 === pagination.pdfSha256 &&
        paint.pool.first === pagination.window?.startPage && paint.pool.count === pagination.window.pageCount) {
      pdf = paint.pdf;
      painted = paint.page;
      paint.pool.retire();
    } else {
      if (paint) this.retirePdf();
      GlobalWorkerOptions.workerSrc = workerUrl;
      const task = getDocument({ data, enableHWA: !!range });
      this.task = task;
      pdf = await task.promise;
      if (id !== this.serial) return;
    }
    this.pool = new PagePool(pdf,pagination,layout,snapshot,this.rasters,this.recycled,directContent,painted);
    return { pool:this.pool,pdf };
  }

  async refresh(request: RenderStudioPagesRequest, pageNumber = 1, select = false,
    options?: { paintRevision?: number; navigate?: boolean }) {
    const id = ++this.serial;
    const single = select && request.window?.map && request.window.count === 1;
    this.release(!!single && !!options?.navigate && !request.window?.refresh, request);
    const old = this.visible.railWindow?.pages.find(p => p.identity.pageNumber === pageNumber)
      ?? this.visible.page;
    // A direct proof can display the last print of this draft while Word
    // works. Keep its actual mode on the canvas and retire every old map.
    const page = old?.identity.sessionId === request.sessionId && old.identity.documentId === request.documentId
      && (old.identity.mode === request.mode || (request.directDraft && old.identity.mode !== "reference"))
      ? old : undefined;
    if (page && select && options?.navigate && request.window?.map && request.window.count > 1
        && !request.window.refresh && page.identity.mode === request.mode && this.visible.railWindow) {
      this.donors = new Set(this.visible.railWindow.pages.map(sheet => sheet.canvas));
    }
    this.publish({ page, stale: !!page, status: "loading" });
    try {
      const snapshot = structuredClone(request);
      let paint;
      if (options?.paintRevision !== undefined) {
        if (!snapshot.window?.map || !select || options.paintRevision >= snapshot.revision) throw Error(invalidWindow);
        const paintRequest = {
          ...snapshot, revision:options.paintRevision, window:{ ...snapshot.window,map:false },
        };
        delete snapshot.window.refresh;
        const first = await this.load(paintRequest,false,id);
        if (!first || id !== this.serial) return;
        const page = await first.pool.request(first.pool.first);
        if (id !== this.serial) return;
        paint = { ...first,page };
        this.publish({ page,status:"loading",stale:false });
        if (id !== this.serial) return;
      }
      const output = await this.load(snapshot,select,id,paint);
      if (!output || id !== this.serial) return;
      const { pool } = output;
      const { directContent, measured } = pool;
      const n = snapshot.window ? pool.first : Math.min(pageNumber, pool.count);
      if (select) {
        if (!measured?.includes(n)) throw new Error("所选页面缺少定位信息");
        const railWindow = await pool.measureWindow(measured);
        if (id !== this.serial) return;
        const page = railWindow.pages.find(p => p.identity.pageNumber === n)!;
        if (snapshot.window) {
          // Every physical page of this PDF now has independent pixels and
          // targets. Keep the native Word lease for the next window.
          pool.dropSource();
          this.destroyTask();
        }
        if (single) this.remember(page);
        this.publish({ page, stale: false, status: "ready", railWindow, directContent });
      } else {
        await this.show(n);
      }
    } catch (error) {
      if (id !== this.serial) return;
      this.release();
      this.fail(error);
    }
  }

  async show(pageNumber: number, replace = false) {
    const pool = this.pool;
    if (!pool) throw new Error("请先更新 Word 排版");
    const id = ++this.serial;
    const window = this.visible.railWindow;
    const mapped = window?.pages.find(p => p.identity.pageNumber === pageNumber);
    if (!replace && mapped && window && this.isLive(window)) {
      this.publish({ page: mapped, stale: false, status: "ready", railWindow: window,
        cachedVisit: this.visible.cachedVisit, directContent: pool.directContent });
      return;
    }
    const { page } = this.visible;
    this.publish({ page, stale: !!page, status: "loading" });
    try {
      const result = await pool.request(pageNumber, replace);
      if (id !== this.serial) return;
      this.publish({ page: result, stale: false, status: "ready", directContent: pool.directContent });
      // A full proof's speculative neighbors can evict pages without
      // publishing a new view. Finish their cleanup after the last raster.
      void pool.prepareNeighbors(pageNumber).then(() => {
        if (this.committed && this.pool === pool) this.freeDetached();
      });
    } catch (error) {
      if (id === this.serial) this.fail(error);
    }
  }

  isLive(window: RailWindow) {
    return this.visible.status === "ready" && this.visible.railWindow === window
      && !!this.pool?.contains(window);
  }

  /** Revalidate the exact endpoints and every participant, even for a click on
   * a single fragment of a multi-page table. Source windows are inspection only. */
  private currentRange(window: RailWindow, range: RailRange) {
    if (!this.isLive(window) || window.pages[0].identity.mode !== "authoring") return;
    const current = window.rail.range(range.anchor, range.focus);
    if (!current || current.units.length !== range.units.length
      || current.units.some((unit, i) => unit !== range.units[i])) return;
    const first = current.units[0].pieces[0].pageNumber;
    const last = current.units.at(-1)!.pieces.at(-1)!.pageNumber;
    const bound = this.capture(first, last);
    if (bound && bound.members.every(m => window.pages.some(p => p.identity === m.output))) return current;
  }

  canUse(window: RailWindow, range: RailRange) {
    return this.currentRange(window,range)?.editable === true;
  }

  canAssign(window: RailWindow, range: RailRange, content: StudioDirectContent, interior = false) {
    if (!content || this.visible.directContent !== content) return false;
    const current = this.currentRange(window,range);
    return !!current && (interior ? hasRangeHosts(current,content) : hasAssignableHosts(current,content));
  }

  /** References can be inspected. Proofs cannot be picked at all. */
  inspect(output: PageIdentity, transform: PageTransform, client: Point, kind: TargetKind): PageHit | undefined {
    const { page, status } = this.visible;
    if (status !== "ready" || page?.identity !== output || !page.targets
        || (output.mode !== "reference" && output.mode !== "authoring")) return;
    const at = pagePoint(page.targets,transform,client);
    if (!at) return;
    const result = hitPage(page.targets,kind,at,at.rounding);
    if (result) return { output, fragment: result, transform: { ...transform } };
  }

  fragments(hit: PageHit) {
    if (this.visible.status !== "ready") return [];
    return this.pool?.fragments(hit) ?? [];
  }

  /** Re-check after a gesture and again after any async editor work. The
   * store still validates permission and document revision on commit. */
  currentTarget(hit: PageHit, transform: PageTransform) {
    const { output, fragment } = hit;
    if (output.mode !== "authoring" || !sameScale(hit.transform,transform)
      || fragment.owner.zone !== "editable" || fragment.hint
      || ((fragment.kind === "text" || fragment.kind === "mark") && (!fragment.utf16 || fragment.owner.unit?.kind === "picture"))) return;
    const bound = this.capture(output.pageNumber,output.pageNumber);
    if (bound?.members[0].output !== output
      || !this.fragments(hit).some(f => f.output === output && f.fragment === fragment)) return;
    return fragment;
  }

  capture(start: number, end: number) {
    if (this.visible.status === "ready") return this.pool?.interval(start, end);
  }

  isCurrent(interval: PageInterval) {
    const current = this.capture(interval.start, interval.end);
    return !!current && interval.members.length === current.members.length
      && current.members.every((map, index) => map === interval.members[index]);
  }
}
