import { convertFileSrc } from "@tauri-apps/api/core";
import * as pdfjsLib from "pdfjs-dist";
import {
  EventBus,
  FindState,
  GenericL10n,
  PDFFindController,
  PDFLinkService,
  PDFViewer,
} from "pdfjs-dist/web/pdf_viewer.mjs";
import {
  resolveBlockAtPdfPosition,
  type ExtractLayoutMapOptions,
  type LayoutMap,
} from "../../lib/pdf/layoutMap";
import type { ScrollAnchorPoint } from "../../lib/pdf/scrollSync";
import { isTauriRuntime } from "../../lib/tauri";

export type PdfZoomMode = number | "page-width" | "auto";

export interface PdfFindSummary {
  current: number;
  total: number;
  pending: boolean;
  notFound: boolean;
}

export interface PdfSurfaceLoadState {
  loading: boolean;
  updating: boolean;
  error: string | null;
}

export interface PdfScrollTargetOptions {
  behavior?: ScrollBehavior;
  align?: "start" | "center";
}

export interface PdfSurfaceAnchorMeasurement {
  anchors: ScrollAnchorPoint[];
  maxScrollY: number;
}

export interface PdfViewportPagePosition {
  page: number;
  yRatio: number;
}

export interface PdfTargetAnchorMeta {
  page: number;
  yRatio: number;
  zoneHint?: "header" | "footer";
  rowIndex?: number;
  nearestBlockId?: string;
}

export interface PdfClickTargetResult extends PdfTargetAnchorMeta {
  blockId: string;
}

export interface PdfJsSurfaceHandle {
  getScrollContainer: () => HTMLDivElement | null;
  scrollToBlock: (blockId: string, opts?: PdfScrollTargetOptions) => boolean;
  scrollToPage: (page: number, opts?: PdfScrollTargetOptions) => boolean;
  scrollToPageRatio: (
    page: number,
    yRatio: number,
    opts?: PdfScrollTargetOptions
  ) => boolean;
  getViewportPagePosition: () => PdfViewportPagePosition | null;
  measureAnchors: () => PdfSurfaceAnchorMeasurement;
  selectTargetAtClientPoint?: (clientX: number, clientY: number) => void;
}

export interface ViewerSlot {
  containerEl: HTMLDivElement;
  viewerEl: HTMLDivElement;
  eventBus: EventBus;
  linkService: PDFLinkService;
  findController: PDFFindController;
  viewer: PDFViewer;
  abortController: AbortController;
  pdfDocument: pdfjsLib.PDFDocumentProxy | null;
}

export interface ViewerSlotCallbacks {
  onScaleChange?: (scale: number) => void;
  onPagesCountChange?: (pagesCount: number) => void;
  onCurrentPageChange?: (page: number) => void;
  onFindStateChange?: (info: PdfFindSummary) => void;
}

export interface ViewportAnchorSnapshot {
  blockId: string;
  offsetPx: number;
}

const TEXT_LAYER_DISABLE = 0;
const TEXT_LAYER_ENABLE = 1;
const ANNOTATION_ENABLE_FORMS = 2;
const LINK_TARGET_BLANK = 2;
const VISUAL_SWAP_TIMEOUT_MS = 1500;

export function resolvePdfSourceUrl(pdfPath: string): string {
  return isTauriRuntime() ? convertFileSrc(pdfPath) : pdfPath;
}

export function createViewerSlot(
  containerEl: HTMLDivElement,
  viewerEl: HTMLDivElement,
  slotIndex: 0 | 1,
  activeSlotRef: { current: 0 | 1 },
  callbacksRef: { current: ViewerSlotCallbacks },
  options?: { disableTextSelection?: boolean }
): ViewerSlot {
  const eventBus = new EventBus();
  const linkService = new PDFLinkService({
    eventBus,
    externalLinkTarget: LINK_TARGET_BLANK,
  });
  const findController = new PDFFindController({ eventBus, linkService });
  const abortController = new AbortController();
  const viewerOptions: ConstructorParameters<typeof PDFViewer>[0] & {
    abortSignal?: AbortSignal;
  } = {
    container: containerEl,
    viewer: viewerEl,
    eventBus,
    linkService,
    findController,
    // Passing undefined uses PDF.js built-in fallback Fluent bundle completely offline.
    l10n: new GenericL10n(undefined),
    removePageBorders: true,
    textLayerMode: options?.disableTextSelection
      ? TEXT_LAYER_DISABLE
      : TEXT_LAYER_ENABLE,
    annotationMode: ANNOTATION_ENABLE_FORMS,
    abortSignal: abortController.signal,
  };
  const viewer = new PDFViewer(
    viewerOptions as ConstructorParameters<typeof PDFViewer>[0]
  );
  linkService.setViewer(viewer);

  const isActive = () => activeSlotRef.current === slotIndex;

  eventBus.on("pagechanging", (evt: { pageNumber: number }) => {
    if (isActive()) {
      callbacksRef.current.onCurrentPageChange?.(evt.pageNumber);
    }
  });
  eventBus.on("scalechanging", (evt: { scale: number }) => {
    if (isActive() && typeof evt.scale === "number" && evt.scale > 0) {
      callbacksRef.current.onScaleChange?.(evt.scale);
    }
  });
  eventBus.on("pagesloaded", (evt: { pagesCount: number }) => {
    if (isActive()) {
      callbacksRef.current.onPagesCountChange?.(evt.pagesCount);
    }
  });
  eventBus.on(
    "updatefindmatchescount",
    (evt: { matchesCount?: { current?: number; total?: number } }) => {
      if (!isActive()) return;
      const current = evt.matchesCount?.current ?? 0;
      const total = evt.matchesCount?.total ?? 0;
      callbacksRef.current.onFindStateChange?.({
        current,
        total,
        pending: false,
        notFound: total === 0,
      });
    }
  );
  eventBus.on(
    "updatefindcontrolstate",
    (evt: {
      state?: number;
      matchesCount?: { current?: number; total?: number };
    }) => {
      if (!isActive()) return;
      const current = evt.matchesCount?.current ?? 0;
      const total = evt.matchesCount?.total ?? 0;
      const pending = evt.state === FindState.PENDING;
      const notFound = evt.state === FindState.NOT_FOUND;
      callbacksRef.current.onFindStateChange?.({
        current,
        total,
        pending,
        notFound,
      });
    }
  );

  return {
    containerEl,
    viewerEl,
    eventBus,
    linkService,
    findController,
    viewer,
    abortController,
    pdfDocument: null,
  };
}

export function destroyPdfDocument(
  doc: pdfjsLib.PDFDocumentProxy | null | undefined
): void {
  if (!doc) return;
  const maybeTask = doc.loadingTask as
    | { destroy?: () => Promise<void> }
    | undefined;
  if (typeof maybeTask?.destroy === "function") {
    void maybeTask.destroy().catch(() => {});
    return;
  }
  const maybeLegacy = doc as unknown as { destroy?: () => Promise<void> };
  if (typeof maybeLegacy.destroy === "function") {
    void maybeLegacy.destroy().catch(() => {});
  }
}

export function clearSlotDocument(slot: ViewerSlot | null): void {
  if (!slot) return;
  const oldDoc = slot.pdfDocument;
  slot.pdfDocument = null;
  slot.viewer.setDocument(null);
  slot.linkService.setDocument(null, null);
  destroyPdfDocument(oldDoc);
}

export function applyScaleToViewer(viewer: PDFViewer, mode: PdfZoomMode): void {
  if (typeof mode === "number") {
    viewer.currentScale = mode;
  } else {
    viewer.currentScaleValue = mode;
  }
}

export function waitForViewerVisualReady(
  slot: ViewerSlot,
  numPages: number
): Promise<void> {
  if (numPages <= 0) return Promise.resolve();

  const pagesLoadedPromise = new Promise<void>((resolve) => {
    slot.eventBus.on("pagesloaded", () => resolve(), { once: true });
  });
  const firstPagePaint = Promise.resolve(slot.viewer.onePageRendered).catch(
    () => {}
  );
  const timeoutGuard = new Promise<void>((resolve) => {
    window.setTimeout(resolve, VISUAL_SWAP_TIMEOUT_MS);
  });

  return Promise.race([
    Promise.all([pagesLoadedPromise, firstPagePaint]).then(() => undefined),
    timeoutGuard,
  ]);
}

export function buildLayoutExtractOpts(
  blockIds?: readonly string[],
  external?: boolean
): ExtractLayoutMapOptions {
  if (external) {
    return { mode: "external" };
  }
  if (blockIds !== undefined) {
    return { mode: "od", blockIds };
  }
  return { mode: "external" };
}

function findPageElement(
  viewerEl: HTMLElement,
  page: number
): HTMLElement | null {
  if (!Number.isFinite(page) || page < 1) return null;
  const targetPage = Math.floor(page);
  const byAttr = viewerEl.querySelector<HTMLElement>(
    `.page[data-page-number="${targetPage}"]`
  );
  if (byAttr) return byAttr;
  const pages = viewerEl.querySelectorAll<HTMLElement>(".page");
  return pages[targetPage - 1] ?? null;
}

function getPageBoxInContainer(
  containerEl: HTMLElement,
  pageEl: HTMLElement
): { top: number; height: number } | null {
  const pageRect = pageEl.getBoundingClientRect();
  const containerRect = containerEl.getBoundingClientRect();
  if (pageRect.height > 0) {
    return {
      top: pageRect.top - containerRect.top + containerEl.scrollTop,
      height: pageRect.height,
    };
  }
  const fallbackHeight =
    pageEl.offsetHeight ||
    Number.parseFloat(pageEl.style.height || "") ||
    0;
  if (fallbackHeight > 0) {
    return {
      top: pageEl.offsetTop,
      height: fallbackHeight,
    };
  }
  return null;
}

export function computeAnchorPdfY(
  slot: ViewerSlot,
  page: number,
  yRatio: number
): number | null {
  const pageEl = findPageElement(slot.viewerEl, page);
  if (!pageEl) return null;
  const box = getPageBoxInContainer(slot.containerEl, pageEl);
  if (!box) return null;
  const clampedRatio = Number.isFinite(yRatio)
    ? Math.max(0, Math.min(1, yRatio))
    : 0;
  return Math.max(0, box.top + clampedRatio * box.height);
}

export function measureSlotAnchors(
  slot: ViewerSlot | null,
  layoutMap: LayoutMap | null
): PdfSurfaceAnchorMeasurement {
  if (!slot) return { anchors: [], maxScrollY: 0 };
  const containerEl = slot.containerEl;
  const maxScrollY = Math.max(
    0,
    containerEl.scrollHeight - containerEl.clientHeight
  );
  if (!layoutMap || layoutMap.anchors.length === 0) {
    return { anchors: [], maxScrollY };
  }
  const anchors: ScrollAnchorPoint[] = [];
  for (const anchor of layoutMap.anchors) {
    const y = computeAnchorPdfY(slot, anchor.page, anchor.yRatio);
    if (y !== null) {
      anchors.push({
        blockId: anchor.blockId,
        y,
        page: anchor.page,
        yRatio: anchor.yRatio,
      });
    }
  }
  return { anchors, maxScrollY };
}

export function captureViewportAnchor(
  slot: ViewerSlot | null,
  layoutMap: LayoutMap | null
): ViewportAnchorSnapshot | null {
  if (!slot || !layoutMap || layoutMap.anchors.length === 0) return null;
  const scrollTop = slot.containerEl.scrollTop;
  if (!Number.isFinite(scrollTop) || scrollTop <= 2) return null;

  const { anchors } = measureSlotAnchors(slot, layoutMap);
  if (anchors.length === 0) return null;

  let chosen = anchors[0];
  for (const anchor of anchors) {
    if (anchor.y <= scrollTop + 8) {
      chosen = anchor;
    } else {
      break;
    }
  }
  return {
    blockId: chosen.blockId,
    offsetPx: scrollTop - chosen.y,
  };
}

function scrollSlotToY(
  containerEl: HTMLElement,
  targetY: number,
  opts?: PdfScrollTargetOptions
): void {
  const maxScroll = Math.max(
    0,
    containerEl.scrollHeight - containerEl.clientHeight
  );
  const clamped =
    maxScroll > 0
      ? Math.max(0, Math.min(maxScroll, targetY))
      : Math.max(0, targetY);
  if (
    opts?.behavior === "smooth" &&
    typeof containerEl.scrollTo === "function"
  ) {
    containerEl.scrollTo({ top: clamped, behavior: "smooth" });
  } else {
    containerEl.scrollTop = clamped;
  }
}

export function scrollSlotToBlock(
  slot: ViewerSlot | null,
  layoutMap: LayoutMap | null,
  blockId: string,
  opts?: PdfScrollTargetOptions
): boolean {
  if (!slot || !layoutMap) return false;
  const anchor = layoutMap.byBlockId.get(blockId);
  if (!anchor) return false;
  const y = computeAnchorPdfY(slot, anchor.page, anchor.yRatio);
  if (y === null) return false;
  const alignOffset =
    opts?.align === "center"
      ? Math.round((slot.containerEl.clientHeight || 0) * 0.35)
      : 16;
  scrollSlotToY(slot.containerEl, Math.max(0, y - alignOffset), opts);
  return true;
}

export function scrollSlotToPage(
  slot: ViewerSlot | null,
  page: number,
  opts?: PdfScrollTargetOptions
): boolean {
  if (!slot) return false;
  const pageEl = findPageElement(slot.viewerEl, page);
  if (!pageEl) return false;
  const box = getPageBoxInContainer(slot.containerEl, pageEl);
  if (!box) return false;
  scrollSlotToY(slot.containerEl, Math.max(0, box.top - 12), opts);
  return true;
}

export function scrollSlotToPageRatio(
  slot: ViewerSlot | null,
  page: number,
  yRatio: number,
  opts?: PdfScrollTargetOptions
): boolean {
  if (!slot) return false;
  const pageEl = findPageElement(slot.viewerEl, page);
  if (!pageEl) return false;
  const box = getPageBoxInContainer(slot.containerEl, pageEl);
  if (!box) return false;
  const clamped = Number.isFinite(yRatio)
    ? Math.max(0, Math.min(1, yRatio))
    : 0;
  const targetY = Math.max(0, box.top + clamped * box.height - 12);
  scrollSlotToY(slot.containerEl, targetY, opts);
  return true;
}

export function getSlotViewportPagePosition(
  slot: ViewerSlot | null
): PdfViewportPagePosition | null {
  if (!slot) return null;
  const pages = slot.viewerEl.querySelectorAll<HTMLElement>(".page");
  if (pages.length === 0) return null;
  const anchorY = (slot.containerEl.scrollTop || 0) + 12;

  let chosenPage = 1;
  let chosenBox: { top: number; height: number } | null = null;
  for (let i = 0; i < pages.length; i += 1) {
    const pageEl = pages[i];
    const box = getPageBoxInContainer(slot.containerEl, pageEl);
    if (!box) continue;
    const rawNum = Number.parseInt(
      pageEl.getAttribute("data-page-number") ?? "",
      10
    );
    const pageNum = Number.isFinite(rawNum) && rawNum >= 1 ? rawNum : i + 1;
    if (chosenBox === null || box.top <= anchorY) {
      chosenPage = pageNum;
      chosenBox = box;
    } else {
      break;
    }
  }
  if (!chosenBox || chosenBox.height <= 0) {
    return null;
  }
  const yRatio = Math.max(
    0,
    Math.min(1, (anchorY - chosenBox.top) / chosenBox.height)
  );
  return { page: chosenPage, yRatio };
}

export function findPageElementAtClientY(
  viewerEl: HTMLElement,
  clientY: number
): HTMLElement | null {
  const pages = viewerEl.querySelectorAll<HTMLElement>(".page[data-page-number]");
  if (pages.length === 0) return null;
  let nearest: HTMLElement | null = null;
  let bestDist = Infinity;
  for (let i = 0; i < pages.length; i += 1) {
    const pageEl = pages[i];
    const rect = pageEl.getBoundingClientRect();
    if (rect.height <= 0) continue;
    if (clientY >= rect.top && clientY <= rect.bottom) {
      return pageEl;
    }
    const dist = clientY < rect.top ? rect.top - clientY : clientY - rect.bottom;
    if (dist < bestDist) {
      bestDist = dist;
      nearest = pageEl;
    }
  }
  return nearest ?? pages[0];
}

export function resolveClickBlockInSlot(
  slot: ViewerSlot | null,
  layoutMap: LayoutMap | null,
  target: EventTarget | null,
  clientY: number,
  options?: { ignoreSelection?: boolean }
): PdfClickTargetResult | null {
  if (!slot || !layoutMap) return null;
  if (!options?.ignoreSelection) {
    const selection =
      typeof window !== "undefined"
        ? window.getSelection()?.toString().trim() ?? ""
        : "";
    if (selection.length > 0) return null;
  }

  const el =
    target instanceof HTMLElement
      ? target
      : (target as Node | null)?.parentElement ?? null;
  if (!el || el.closest("a[href]")) return null;

  const pageEl = el.closest<HTMLElement>(".page[data-page-number]");
  if (!pageEl || !slot.viewerEl.contains(pageEl)) return null;

  const page = Number.parseInt(
    pageEl.getAttribute("data-page-number") || "",
    10
  );
  if (!Number.isFinite(page) || page < 1) return null;

  const rect = pageEl.getBoundingClientRect();
  let yRatio = 0;
  if (rect.height > 0) {
    yRatio = (clientY - rect.top) / rect.height;
  } else {
    const fallbackHeight =
      pageEl.offsetHeight ||
      Number.parseFloat(pageEl.style.height || "") ||
      0;
    if (fallbackHeight > 0) {
      yRatio = (clientY - pageEl.offsetTop) / fallbackHeight;
    }
  }
  const clampedRatio = Number.isFinite(yRatio)
    ? Math.max(0, Math.min(1, yRatio))
    : 0;

  const pageAnchors = layoutMap.anchors.filter((a) => a.page === page);
  const minTopOnPage =
    pageAnchors.length > 0
      ? Math.min(...pageAnchors.map((a) => a.yRatio))
      : null;
  const zoneHint: "header" | "footer" | undefined =
    clampedRatio <= 0.11 ||
    (minTopOnPage !== null &&
      clampedRatio < Math.max(0.06, minTopOnPage - 0.015) &&
      clampedRatio <= 0.22)
      ? "header"
      : clampedRatio >= 0.89
        ? "footer"
        : undefined;

  const resolved = resolveBlockAtPdfPosition(layoutMap, page, clampedRatio);
  const nearestBlockId = pageAnchors[0]?.blockId ?? resolved?.blockId;

  if (zoneHint) {
    return {
      blockId: resolved?.blockId ?? nearestBlockId ?? "",
      page,
      yRatio: clampedRatio,
      zoneHint,
      rowIndex: resolved?.rowIndex,
      nearestBlockId,
    };
  }
  if (!resolved) return null;
  return {
    blockId: resolved.blockId,
    page,
    yRatio: clampedRatio,
    rowIndex: resolved.rowIndex,
    nearestBlockId,
  };
}

export function restoreStandbyScrollPosition(
  prevSlot: ViewerSlot,
  targetSlot: ViewerSlot,
  prevLayoutMap: LayoutMap | null,
  nextLayoutMap: LayoutMap | null
): void {
  const savedScrollTop = prevSlot.containerEl.scrollTop;
  const savedScrollLeft = prevSlot.containerEl.scrollLeft;
  const capturedAnchor = captureViewportAnchor(prevSlot, prevLayoutMap);
  let restoredFromAnchor = false;
  if (
    capturedAnchor &&
    nextLayoutMap &&
    nextLayoutMap.byBlockId.has(capturedAnchor.blockId)
  ) {
    const targetAnchor = nextLayoutMap.byBlockId.get(capturedAnchor.blockId)!;
    const newY = computeAnchorPdfY(
      targetSlot,
      targetAnchor.page,
      targetAnchor.yRatio
    );
    if (newY !== null) {
      targetSlot.containerEl.scrollTop = Math.max(
        0,
        newY + capturedAnchor.offsetPx
      );
      restoredFromAnchor = true;
    }
  }
  if (!restoredFromAnchor) {
    targetSlot.containerEl.scrollTop = savedScrollTop;
  }
  targetSlot.containerEl.scrollLeft = savedScrollLeft;
}

export function observeSurfaceContainerResize(
  root: HTMLElement,
  getState: () => {
    visible: boolean;
    scaleMode: PdfZoomMode;
    activeSlot: ViewerSlot | null;
  }
): () => void {
  if (typeof ResizeObserver === "undefined") return () => {};
  let lastWidth = root.getBoundingClientRect().width;
  let timer: number | null = null;

  const observer = new ResizeObserver((entries) => {
    const entryWidth = entries[0]?.contentRect?.width;
    const width =
      typeof entryWidth === "number"
        ? entryWidth
        : root.getBoundingClientRect().width;
    const { visible, scaleMode } = getState();
    if (width <= 0 || !visible) {
      lastWidth = width;
      return;
    }
    if (Math.abs(width - lastWidth) < 2) return;
    lastWidth = width;

    if (scaleMode !== "page-width" && scaleMode !== "auto") return;
    if (timer !== null) window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      timer = null;
      const latest = getState();
      if (!latest.visible) return;
      if (latest.scaleMode !== "page-width" && latest.scaleMode !== "auto") {
        return;
      }
      if (!latest.activeSlot?.pdfDocument) return;
      applyScaleToViewer(latest.activeSlot.viewer, latest.scaleMode);
    }, 100);
  });

  observer.observe(root);
  return () => {
    if (timer !== null) window.clearTimeout(timer);
    observer.disconnect();
  };
}

