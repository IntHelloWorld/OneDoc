import { getDocument, GlobalWorkerOptions, type PDFDocumentLoadingTask, type PDFDocumentProxy } from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { hasAssignableHosts, hasRangeHosts, ParagraphRail, type RailRange } from "../../lib/studioPageMap/selection";
import { resolvePage } from "../../lib/studioPageMap";
import { findFragments, hitPage, pagePoint, sameScale, type PageFragment, type PageTransform,
  type TargetKind, type TargetMap } from "../../lib/studioPageMap/targets";
import type { Point, StudioDirectContent, StudioWordLayout } from "../../types/studioPageMap";
import { readPrintedPage } from "./studioPdfObjects";
import { checkNativeExamples, examplePlan, validateExamples } from "./directExamplePlan";
import { validateStudioOwners } from "./interiorRangePlan";
import { validateStudioFields } from "./directFieldPlan";
import { tableLayoutIssue, validateTableLayouts } from "../../lib/style/tableLayouts";
import { cancelRender, renderStudioPages } from "../../lib/tauri";
import type { RenderStudioPagesRequest, StudioPagination } from "../../types/studioCompare";

const DPI_SCALE = 2; // 144 DPI
const MAX_PIXELS = 6_000_000;
export const PAGE_LIMIT = 5;
const encoder = new TextEncoder();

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

/** A single Word export backs every page in this pool. PDF.js decodes the
 * requested page first. Never scan text or layout to display a page. */
class PagePool {
  private readonly pages = new Map<number, StudioWordPage>();
  private readonly pending = new Map<number, Promise<StudioWordPage>>();
  private readonly maps = new Map<number, PageMap>();
  private retired = false;

  constructor(
    private pdf: PDFDocumentProxy,
    private pagination: Pagination,
    private layout: StudioWordLayout | undefined,
    requested: number[] | undefined,
    readonly directContent?: StudioDirectContent,
  ) {
    const expected = new Set(requested);
    if (!expected.size && !layout && !requested) return;
    if (!layout || layout.pageCount !== pdf.numPages || !requested?.length
        || requested.length !== expected.size || expected.size > PAGE_LIMIT
        || expected.size !== layout.pages.length
        || !layout.pages.every(p => Number.isSafeInteger(p.pageNumber)
          && p.pageNumber >= 1 && p.pageNumber <= pdf.numPages && expected.delete(p.pageNumber))) {
      throw new Error("Word 定位信息与本次页面范围不一致");
    }
  }

  retire() {
    this.retired = true;
    this.pages.clear();
    this.maps.clear();
  }

  private async raster(pageNumber: number): Promise<StudioWordPage> {
    const page = await this.pdf.getPage(pageNumber);
    try {
      if (this.retired || page.pageNumber !== pageNumber) throw new Error("页面已失效");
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
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      await page.render({ canvas, viewport }).promise;
      if (this.retired) throw new Error("页面已失效");
      const box = Object.freeze({
        x, y, width: right - x, height: top - y, rotation: page.rotate,
        userUnit: page.userUnit, origin: "topLeft" as const,
      });
      const identity = Object.freeze({
        ...this.pagination, pageNumber, pageCount: this.pdf.numPages,
        outputId: crypto.randomUUID(), box,
      });
      const geometry = this.layout?.pages.find(p => p.pageNumber === pageNumber);
      const targets = geometry ? resolvePage(geometry, await readPrintedPage(page)) : undefined;
      if (this.retired) throw new Error("页面已失效");
      const result = Object.freeze({ identity, canvas, targets });
      if (this.pages.size >= PAGE_LIMIT) {
        const oldest = this.pages.keys().next().value!;
        this.maps.delete(oldest);
        this.pages.delete(oldest);
      }
      this.pages.set(pageNumber, result);
      if (targets && targets.fragments.length && this.pagination.mode === "authoring") {
        this.maps.set(pageNumber, Object.freeze({ output: identity, mapId: crypto.randomUUID() }));
      }
      return result;
    } finally {
      page.cleanup();
    }
  }

  async request(pageNumber: number, replace = false) {
    if (replace) {
      this.maps.delete(pageNumber);
      this.pages.delete(pageNumber);
    }
    if (!Number.isSafeInteger(pageNumber) || pageNumber < 1 || pageNumber > this.pdf.numPages) {
      throw new Error("页码超出 Word 排版范围");
    }
    const cached = this.pages.get(pageNumber);
    if (cached) {
      this.pages.delete(pageNumber);
      this.pages.set(pageNumber, cached);
      return cached;
    }
    const existing = this.pending.get(pageNumber);
    if (existing) return existing;
    if (this.pending.size >= PAGE_LIMIT) throw new Error("正在排版其他页面，请稍后重试");
    const task = this.raster(pageNumber);
    this.pending.set(pageNumber, task);
    try {
      return await task;
    } finally {
      this.pending.delete(pageNumber);
    }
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
      if (this.retired || !this.pages.has(pageNumber)) return;
      if (neighbor > 0 && neighbor <= this.pdf.numPages && !this.pages.has(neighbor)) {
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

export interface NativeLibraryProof {
  multiBody: boolean;
  exampleIds?: string[];
}

/** Session owner closes the native Studio session separately. A refresh
 * immediately retires all old map bindings, even if its render later fails. */
export class StudioWordPages {
  private serial = 0;
  private printing?: RenderStudioPagesRequest;
  private task?: PDFDocumentLoadingTask;
  private pool?: PagePool;
  private visible: StudioWordPageState = { status: "empty", stale: false };

  constructor(private readonly onChange?: (state: StudioWordPageState) => void,
    private readonly nativeLibrary?: NativeLibraryProof) {}

  get state() { return this.visible; }

  private publish(state: StudioWordPageState) {
    this.visible = Object.freeze(state);
    this.onChange?.(this.visible);
  }

  private async print(request: RenderStudioPagesRequest) {
    this.printing = request;
    try {
      return await renderStudioPages(request);
    } finally {
      if (this.printing === request) this.printing = undefined;
    }
  }

  private release() {
    const job = this.printing;
    this.printing = undefined;
    if (job) void cancelRender("studio-pages:" + job.sessionId, job.revision).catch(console.error);
    this.pool?.retire();
    this.pool = undefined;
    const task = this.task;
    this.task = undefined;
    if (task) void task.destroy().catch(console.error);
  }

  close() {
    ++this.serial;
    this.release();
    this.publish({ status: "empty", stale: false });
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

  async refresh(request: RenderStudioPagesRequest, pageNumber = 1, select = false) {
    const id = ++this.serial;
    this.release();
    const old = this.visible.railWindow?.pages.find(p => p.identity.pageNumber === pageNumber)
      ?? this.visible.page;
    // A direct proof can display the last print of this draft while Word
    // works. Keep its actual mode on the canvas and retire every old map.
    const page = old?.identity.sessionId === request.sessionId && old.identity.documentId === request.documentId
      && (old.identity.mode === request.mode || (request.directDraft && old.identity.mode !== "reference"))
      ? old : undefined;
    this.publish({ page, stale: !!page, status: "loading" });
    try {
      const snapshot = structuredClone(request);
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
            || ((this.nativeLibrary || snapshot.directDraft.changes?.sourceRange !== undefined) && directContent.nativeFixed !== true)
            || (directContent.nativeFixed !== undefined && typeof directContent.nativeFixed !== "boolean")
            || typeof directContent.baseHash !== "string" || !/^[0-9a-f]{64}$/.test(directContent.baseHash)
            || !Array.isArray(directContent.blocks) || directContent.blocks.some(b => typeof b?.id !== "string"
              || !b.id || b.id.trim() !== b.id || encoder.encode(b.id).length > 128)
            || new Set(directContent.blocks.map(b => b.id)).size !== directContent.blocks.length) {
          throw new Error("页面内容与模板草稿不一致");
        }
        validateStudioOwners(directContent);
        const changes = snapshot.directDraft.changes;
        if ((changes?.sourceRange && changes.sourceRegionCount !== directContent.owners?.filter(owner => !owner.fixed).length) ||
            (this.nativeLibrary && this.nativeLibrary.multiBody !== !!directContent.owners)) {
          throw new Error("页面的可写区数量与原稿选择不一致，请重新确认。");
        }
        validateStudioFields(directContent);
        validateExamples(directContent);
        if (directContent.nativeFixed) checkNativeExamples(directContent,this.nativeLibrary?.exampleIds,changes);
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
      GlobalWorkerOptions.workerSrc = workerUrl;
      const task = getDocument({ data });
      this.task = task;
      const pdf = await task.promise;
      if (id !== this.serial) return;
      this.pool = new PagePool(pdf, pagination, layout, snapshot.mapPages, directContent);
      if (select) {
        if (!snapshot.mapPages?.includes(pageNumber)) throw new Error("所选页面缺少定位信息");
        const railWindow = await this.pool.measureWindow(snapshot.mapPages);
        if (id !== this.serial) return;
        const page = railWindow.pages.find(p => p.identity.pageNumber === pageNumber)!;
        this.publish({ page, stale: false, status: "ready", railWindow, directContent });
      } else {
        await this.show(Math.min(pageNumber, pdf.numPages));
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
      this.publish({ page: mapped, stale: false, status: "ready", railWindow: window, directContent: pool.directContent });
      return;
    }
    const { page } = this.visible;
    this.publish({ page, stale: !!page, status: "loading" });
    try {
      const result = await pool.request(pageNumber, replace);
      if (id !== this.serial) return;
      this.publish({ page: result, stale: false, status: "ready", directContent: pool.directContent });
      void pool.prepareNeighbors(pageNumber);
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
    if (content.nativeFixed) return !interior && !!current && examplePlan(content,current).requests.length === 1;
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
