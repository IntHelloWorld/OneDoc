import { useEffect, useRef, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import * as pdfjsLib from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import {
  EventBus,
  FindState,
  GenericL10n,
  PDFFindController,
  PDFLinkService,
  PDFViewer,
} from "pdfjs-dist/web/pdf_viewer.mjs";
import "pdfjs-dist/web/pdf_viewer.css";
import { extractLayoutMap, type LayoutMap } from "../../lib/pdf/layoutMap";
import { isTauriRuntime } from "../../lib/tauri";
import "./pdf-surface.css";

// Configure offline Vite-bundled PDF.js worker once without external CDN URLs.
if (typeof window !== "undefined" && pdfjsLib.GlobalWorkerOptions) {
  pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;
}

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

export interface PdfJsSurfaceProps {
  pdfPath: string | null;
  resetKey?: string;
  reloadNonce?: number;
  visible?: boolean;
  scaleMode?: PdfZoomMode;
  fitWidthNonce?: number;
  searchQuery?: string;
  searchNonce?: number;
  searchBackward?: boolean;
  layoutMapBlockIds?: readonly string[];
  externalLayoutMap?: boolean;
  onLayoutMapChange?: (layoutMap: LayoutMap | null) => void;
  onScaleChange?: (scale: number) => void;
  onPagesCountChange?: (pagesCount: number) => void;
  onCurrentPageChange?: (page: number) => void;
  onFindStateChange?: (info: PdfFindSummary) => void;
  onLoadStateChange?: (state: PdfSurfaceLoadState) => void;
  onFirstVisualReady?: () => void;
}

interface ViewerSlot {
  containerEl: HTMLDivElement;
  viewerEl: HTMLDivElement;
  eventBus: EventBus;
  linkService: PDFLinkService;
  findController: PDFFindController;
  viewer: PDFViewer;
  abortController: AbortController;
  pdfDocument: pdfjsLib.PDFDocumentProxy | null;
}

const TEXT_LAYER_ENABLE = 1;
const ANNOTATION_ENABLE_FORMS = 2;
const LINK_TARGET_BLANK = 2;
const VISUAL_SWAP_TIMEOUT_MS = 1500;

export function resolvePdfSourceUrl(pdfPath: string): string {
  return isTauriRuntime() ? convertFileSrc(pdfPath) : pdfPath;
}

function createViewerSlot(
  containerEl: HTMLDivElement,
  viewerEl: HTMLDivElement,
  slotIndex: 0 | 1,
  activeSlotRef: { current: 0 | 1 },
  callbacksRef: {
    current: {
      onScaleChange?: (scale: number) => void;
      onPagesCountChange?: (pagesCount: number) => void;
      onCurrentPageChange?: (page: number) => void;
      onFindStateChange?: (info: PdfFindSummary) => void;
    };
  }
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
    textLayerMode: TEXT_LAYER_ENABLE,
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

function clearSlotDocument(slot: ViewerSlot | null): void {
  if (!slot) return;
  const oldDoc = slot.pdfDocument;
  slot.pdfDocument = null;
  slot.viewer.setDocument(null);
  slot.linkService.setDocument(null, null);
  destroyPdfDocument(oldDoc);
}

function applyScaleToViewer(viewer: PDFViewer, mode: PdfZoomMode): void {
  if (typeof mode === "number") {
    viewer.currentScale = mode;
  } else {
    viewer.currentScaleValue = mode;
  }
}

function waitForViewerVisualReady(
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

function buildLayoutExtractOpts(
  blockIds?: readonly string[],
  external?: boolean
) {
  if (external) {
    return { mode: "external" as const };
  }
  if (blockIds !== undefined) {
    return { mode: "od" as const, blockIds };
  }
  return { mode: "external" as const };
}

export function PdfJsSurface({
  pdfPath,
  resetKey,
  reloadNonce = 0,
  visible = true,
  scaleMode = "auto",
  fitWidthNonce = 0,
  searchQuery = "",
  searchNonce = 0,
  searchBackward = false,
  layoutMapBlockIds,
  externalLayoutMap,
  onLayoutMapChange,
  onScaleChange,
  onPagesCountChange,
  onCurrentPageChange,
  onFindStateChange,
  onLoadStateChange,
  onFirstVisualReady,
}: PdfJsSurfaceProps) {
  const slot0ContainerRef = useRef<HTMLDivElement | null>(null);
  const slot0ViewerRef = useRef<HTMLDivElement | null>(null);
  const slot1ContainerRef = useRef<HTMLDivElement | null>(null);
  const slot1ViewerRef = useRef<HTMLDivElement | null>(null);

  const slotsRef = useRef<[ViewerSlot | null, ViewerSlot | null]>([null, null]);
  const activeSlotRef = useRef<0 | 1>(0);
  const hasRenderedRef = useRef(false);
  const prevResetKeyRef = useRef<string | undefined>(resetKey);
  const loadGenRef = useRef(0);
  const layoutGenRef = useRef(0);
  const loadingTaskRef = useRef<pdfjsLib.PDFDocumentLoadingTask | null>(null);
  const readyPdfDocRef = useRef<pdfjsLib.PDFDocumentProxy | null>(null);
  const desiredScaleRef = useRef<PdfZoomMode>(scaleMode);
  const prevSearchQueryRef = useRef("");
  const layoutOptionsRef = useRef({
    blockIds: layoutMapBlockIds,
    external: externalLayoutMap,
  });
  layoutOptionsRef.current = {
    blockIds: layoutMapBlockIds,
    external: externalLayoutMap,
  };

  const [activeSlot, setActiveSlot] = useState<0 | 1>(0);

  const callbacksRef = useRef({
    onLayoutMapChange,
    onScaleChange,
    onPagesCountChange,
    onCurrentPageChange,
    onFindStateChange,
    onLoadStateChange,
    onFirstVisualReady,
  });
  callbacksRef.current = {
    onLayoutMapChange,
    onScaleChange,
    onPagesCountChange,
    onCurrentPageChange,
    onFindStateChange,
    onLoadStateChange,
    onFirstVisualReady,
  };

  // Initialize double-buffered PDFViewer slots once on mount.
  useEffect(() => {
    const c0 = slot0ContainerRef.current;
    const v0 = slot0ViewerRef.current;
    const c1 = slot1ContainerRef.current;
    const v1 = slot1ViewerRef.current;
    if (!c0 || !v0 || !c1 || !v1) return;

    const slot0 = createViewerSlot(c0, v0, 0, activeSlotRef, callbacksRef);
    const slot1 = createViewerSlot(c1, v1, 1, activeSlotRef, callbacksRef);
    slotsRef.current = [slot0, slot1];

    return () => {
      loadGenRef.current += 1;
      layoutGenRef.current += 1;
      readyPdfDocRef.current = null;
      if (loadingTaskRef.current) {
        void loadingTaskRef.current.destroy().catch(() => {});
        loadingTaskRef.current = null;
      }
      clearSlotDocument(slot0);
      clearSlotDocument(slot1);
      slot0.abortController.abort();
      slot1.abortController.abort();
      slotsRef.current = [null, null];
      hasRenderedRef.current = false;
    };
  }, []);

  // Load PDF into active slot (cold/reset) or standby slot (double-buffered update).
  useEffect(() => {
    const isCrossDocSwitch = prevResetKeyRef.current !== resetKey;
    prevResetKeyRef.current = resetKey;

    if (isCrossDocSwitch) {
      loadGenRef.current += 1;
      layoutGenRef.current += 1;
      readyPdfDocRef.current = null;
      if (loadingTaskRef.current) {
        void loadingTaskRef.current.destroy().catch(() => {});
        loadingTaskRef.current = null;
      }
      clearSlotDocument(slotsRef.current[0]);
      clearSlotDocument(slotsRef.current[1]);
      hasRenderedRef.current = false;
      activeSlotRef.current = 0;
      setActiveSlot(0);
      desiredScaleRef.current = scaleMode;
      prevSearchQueryRef.current = "";
      callbacksRef.current.onPagesCountChange?.(0);
      callbacksRef.current.onCurrentPageChange?.(1);
      callbacksRef.current.onLayoutMapChange?.(null);
    }

    if (!pdfPath) {
      loadGenRef.current += 1;
      layoutGenRef.current += 1;
      readyPdfDocRef.current = null;
      if (loadingTaskRef.current) {
        void loadingTaskRef.current.destroy().catch(() => {});
        loadingTaskRef.current = null;
      }
      clearSlotDocument(slotsRef.current[0]);
      clearSlotDocument(slotsRef.current[1]);
      hasRenderedRef.current = false;
      callbacksRef.current.onLayoutMapChange?.(null);
      callbacksRef.current.onLoadStateChange?.({
        loading: false,
        updating: false,
        error: null,
      });
      return;
    }

    const gen = ++loadGenRef.current;
    if (loadingTaskRef.current) {
      void loadingTaskRef.current.destroy().catch(() => {});
      loadingTaskRef.current = null;
    }

    const useStandby = hasRenderedRef.current;
    const prevActiveIdx = activeSlotRef.current;
    const targetIdx: 0 | 1 = useStandby ? (prevActiveIdx === 0 ? 1 : 0) : prevActiveIdx;
    const targetSlot = slotsRef.current[targetIdx];
    const prevSlot = slotsRef.current[prevActiveIdx];
    if (!targetSlot) return;

    const savedScrollTop = useStandby && prevSlot ? prevSlot.containerEl.scrollTop : 0;
    const savedScrollLeft = useStandby && prevSlot ? prevSlot.containerEl.scrollLeft : 0;
    const targetScale = desiredScaleRef.current;

    callbacksRef.current.onLoadStateChange?.({
      loading: !useStandby,
      updating: useStandby,
      error: null,
    });

    let cancelled = false;

    const runLoad = async () => {
      const task = pdfjsLib.getDocument({
        url: resolvePdfSourceUrl(pdfPath),
      });
      loadingTaskRef.current = task;

      try {
        const pdfDoc = await task.promise;
        if (cancelled || loadGenRef.current !== gen) {
          destroyPdfDocument(pdfDoc);
          return;
        }
        if (loadingTaskRef.current === task) {
          loadingTaskRef.current = null;
        }

        clearSlotDocument(targetSlot);
        targetSlot.pdfDocument = pdfDoc;
        targetSlot.eventBus.on(
          "pagesinit",
          () => {
            if (cancelled || loadGenRef.current !== gen) return;
            applyScaleToViewer(targetSlot.viewer, targetScale);
          },
          { once: true }
        );

        targetSlot.linkService.setDocument(pdfDoc, null);
        targetSlot.viewer.setDocument(pdfDoc);

        const initialOpts = layoutOptionsRef.current;
        const shouldExtract = Boolean(callbacksRef.current.onLayoutMapChange);
        const initialLayoutPromise = shouldExtract
          ? extractLayoutMap(
              pdfDoc,
              buildLayoutExtractOpts(initialOpts.blockIds, initialOpts.external)
            ).catch(() => null)
          : Promise.resolve(null);

        await waitForViewerVisualReady(targetSlot, pdfDoc.numPages);
        let hasExtracted = shouldExtract;
        let extractedOpts = initialOpts;
        let resolvedLayout = await initialLayoutPromise;
        if (cancelled || loadGenRef.current !== gen) {
          clearSlotDocument(targetSlot);
          return;
        }

        while (
          callbacksRef.current.onLayoutMapChange &&
          (!hasExtracted ||
            layoutOptionsRef.current.blockIds !== extractedOpts.blockIds ||
            layoutOptionsRef.current.external !== extractedOpts.external)
        ) {
          const nextOpts = layoutOptionsRef.current;
          resolvedLayout = await extractLayoutMap(
            pdfDoc,
            buildLayoutExtractOpts(nextOpts.blockIds, nextOpts.external)
          ).catch(() => null);
          if (cancelled || loadGenRef.current !== gen) {
            clearSlotDocument(targetSlot);
            return;
          }
          extractedOpts = nextOpts;
          hasExtracted = true;
        }

        if (useStandby) {
          targetSlot.containerEl.scrollTop = savedScrollTop;
          targetSlot.containerEl.scrollLeft = savedScrollLeft;
        }

        readyPdfDocRef.current = pdfDoc;
        activeSlotRef.current = targetIdx;
        hasRenderedRef.current = true;
        const committedLayoutGen = ++layoutGenRef.current;
        setActiveSlot(targetIdx);

        callbacksRef.current.onPagesCountChange?.(pdfDoc.numPages);
        callbacksRef.current.onCurrentPageChange?.(
          targetSlot.viewer.currentPageNumber || 1
        );
        if (
          typeof targetSlot.viewer.currentScale === "number" &&
          targetSlot.viewer.currentScale > 0
        ) {
          callbacksRef.current.onScaleChange?.(targetSlot.viewer.currentScale);
        }
        if (hasExtracted && layoutGenRef.current === committedLayoutGen) {
          callbacksRef.current.onLayoutMapChange?.(resolvedLayout);
        }
        callbacksRef.current.onLoadStateChange?.({
          loading: false,
          updating: false,
          error: null,
        });
        callbacksRef.current.onFirstVisualReady?.();

        if (useStandby && prevSlot && prevSlot !== targetSlot) {
          requestAnimationFrame(() => {
            if (
              loadGenRef.current === gen &&
              activeSlotRef.current !== prevActiveIdx
            ) {
              clearSlotDocument(prevSlot);
            }
          });
        }

        const trimmedQuery = prevSearchQueryRef.current.trim();
        if (trimmedQuery) {
          targetSlot.eventBus.dispatch("find", {
            source: window,
            type: "",
            query: trimmedQuery,
            caseSensitive: false,
            entireWord: false,
            highlightAll: true,
            findPrevious: false,
          });
        }
      } catch (err) {
        if (cancelled || loadGenRef.current !== gen) return;
        const msg = err instanceof Error ? err.message : String(err);
        callbacksRef.current.onLoadStateChange?.({
          loading: false,
          updating: false,
          error: `加载 PDF 渲染表面失败: ${msg}`,
        });
      }
    };

    void runLoad();

    return () => {
      cancelled = true;
    };
  }, [pdfPath, resetKey, reloadNonce]);

  // Re-extract LayoutMap when block IDs or external mode change for an already-loaded document.
  useEffect(() => {
    const pdfDoc = readyPdfDocRef.current;
    if (!pdfDoc || !callbacksRef.current.onLayoutMapChange) return;
    const layoutGen = ++layoutGenRef.current;
    const loadGen = loadGenRef.current;
    void extractLayoutMap(
      pdfDoc,
      buildLayoutExtractOpts(layoutMapBlockIds, externalLayoutMap)
    )
      .then((map) => {
        if (
          loadGenRef.current === loadGen &&
          layoutGenRef.current === layoutGen &&
          readyPdfDocRef.current === pdfDoc
        ) {
          callbacksRef.current.onLayoutMapChange?.(map);
        }
      })
      .catch(() => {
        if (
          loadGenRef.current === loadGen &&
          layoutGenRef.current === layoutGen &&
          readyPdfDocRef.current === pdfDoc
        ) {
          callbacksRef.current.onLayoutMapChange?.(null);
        }
      });
  }, [layoutMapBlockIds, externalLayoutMap]);

  // Apply zoom/fit-width changes to active viewer and re-fit when becoming visible.
  useEffect(() => {
    desiredScaleRef.current = scaleMode;
    const slot = slotsRef.current[activeSlotRef.current];
    if (!slot?.pdfDocument || !visible) return;
    applyScaleToViewer(slot.viewer, scaleMode);
  }, [scaleMode, fitWidthNonce, visible]);

  // Wire search query / next / previous actions to PDFFindController via EventBus.
  useEffect(() => {
    const trimmed = searchQuery.trim();
    const prev = prevSearchQueryRef.current;
    const queryChanged = trimmed !== prev;
    prevSearchQueryRef.current = trimmed;

    const slot = slotsRef.current[activeSlotRef.current];
    if (!slot) return;

    if (!trimmed) {
      slot.eventBus.dispatch("findbarclose", { source: window });
      callbacksRef.current.onFindStateChange?.({
        current: 0,
        total: 0,
        pending: false,
        notFound: false,
      });
      return;
    }

    if (!slot.pdfDocument) return;
    slot.eventBus.dispatch("find", {
      source: window,
      type: queryChanged ? "" : "again",
      query: trimmed,
      caseSensitive: false,
      entireWord: false,
      highlightAll: true,
      findPrevious: searchBackward,
    });
  }, [searchQuery, searchNonce, searchBackward]);

  const slotStyle = (idx: 0 | 1) =>
    ({
      position: "absolute",
      inset: 0,
      overflow: "auto",
      opacity: activeSlot === idx ? 1 : 0,
      zIndex: activeSlot === idx ? 1 : 0,
      pointerEvents: activeSlot === idx ? "auto" : "none",
    }) as const;

  return (
    <div className="onedoc-pdf-surface" data-active-slot={activeSlot}>
      <div
        ref={slot0ContainerRef}
        className="onedoc-pdf-slot"
        style={slotStyle(0)}
        aria-hidden={activeSlot !== 0}
      >
        <div ref={slot0ViewerRef} className="pdfViewer" />
      </div>
      <div
        ref={slot1ContainerRef}
        className="onedoc-pdf-slot"
        style={slotStyle(1)}
        aria-hidden={activeSlot !== 1}
      >
        <div ref={slot1ViewerRef} className="pdfViewer" />
      </div>
    </div>
  );
}
