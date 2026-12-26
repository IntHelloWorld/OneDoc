import {
  forwardRef,
  type MouseEvent as ReactMouseEvent,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import * as pdfjsLib from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import "pdfjs-dist/web/pdf_viewer.css";
import { extractLayoutMap, type LayoutMap } from "../../lib/pdf/layoutMap";
import {
  applyScaleToViewer,
  buildLayoutExtractOpts,
  clearSlotDocument,
  createViewerSlot,
  destroyPdfDocument,
  getSlotViewportPagePosition,
  measureSlotAnchors,
  observeSurfaceContainerResize,
  resolveClickBlockInSlot,
  resolvePdfSourceUrl,
  restoreStandbyScrollPosition,
  scrollSlotToBlock,
  scrollSlotToPage,
  scrollSlotToPageRatio,
  waitForViewerVisualReady,
  type PdfClickTargetResult,
  type PdfFindSummary,
  type PdfJsSurfaceHandle,
  type PdfScrollTargetOptions,
  type PdfSurfaceAnchorMeasurement,
  type PdfSurfaceLoadState,
  type PdfTargetAnchorMeta,
  type PdfViewportPagePosition,
  type PdfZoomMode,
  type ViewerSlot,
} from "./pdfSurfaceHelpers";
import { trackStandbyPaint } from "./standbyViewport";
import "./pdf-surface.css";

export {
  destroyPdfDocument,
  resolvePdfSourceUrl,
  type PdfClickTargetResult,
  type PdfFindSummary,
  type PdfJsSurfaceHandle,
  type PdfScrollTargetOptions,
  type PdfSurfaceAnchorMeasurement,
  type PdfSurfaceLoadState,
  type PdfTargetAnchorMeta,
  type PdfViewportPagePosition,
  type PdfZoomMode,
};

// Configure offline Vite-bundled PDF.js worker once without external CDN URLs.
if (typeof window !== "undefined" && pdfjsLib.GlobalWorkerOptions) {
  pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;
}

export interface PdfJsSurfaceProps {
  pdfPath: string | null;
  /** Memory-only Word output. PDF.js can transfer its input buffer to a worker. */
  pdfData?: Uint8Array;
  resetKey?: string;
  reloadNonce?: number;
  /** Leave background page initialization to the viewport and layout reader. */
  loadPagesOnDemand?: boolean;
  visible?: boolean;
  scaleMode?: PdfZoomMode;
  fitWidthNonce?: number;
  searchQuery?: string;
  searchNonce?: number;
  searchBackward?: boolean;
  layoutMapBlockIds?: readonly string[];
  externalLayoutMap?: boolean;
  disableTextSelection?: boolean;
  onLayoutMapChange?: (layoutMap: LayoutMap | null) => void;
  onPdfBlockClick?: (blockId: string, page: number) => void;
  onSelectTargetAnchor?: (anchorId: string, meta: PdfTargetAnchorMeta) => void;
  onActiveScrollContainerChange?: (container: HTMLDivElement | null) => void;
  onScaleChange?: (scale: number) => void;
  onPagesCountChange?: (pagesCount: number) => void;
  onCurrentPageChange?: (page: number) => void;
  onFindStateChange?: (info: PdfFindSummary) => void;
  onLoadStateChange?: (state: PdfSurfaceLoadState) => void;
  onFirstVisualReady?: () => void;
}

export const PdfJsSurface = forwardRef<PdfJsSurfaceHandle, PdfJsSurfaceProps>(
  function PdfJsSurface(
    {
      pdfPath,
      pdfData,
      resetKey,
      reloadNonce = 0,
      loadPagesOnDemand = false,
      visible = true,
      scaleMode = "auto",
      fitWidthNonce = 0,
      searchQuery = "",
      searchNonce = 0,
      searchBackward = false,
      layoutMapBlockIds,
      externalLayoutMap,
      disableTextSelection = false,
      onLayoutMapChange,
      onPdfBlockClick,
      onSelectTargetAnchor,
      onActiveScrollContainerChange,
      onScaleChange,
      onPagesCountChange,
      onCurrentPageChange,
      onFindStateChange,
      onLoadStateChange,
      onFirstVisualReady,
    },
    ref
  ) {
    const rootRef = useRef<HTMLDivElement | null>(null);
    const slot0ContainerRef = useRef<HTMLDivElement | null>(null);
    const slot0ViewerRef = useRef<HTMLDivElement | null>(null);
    const slot1ContainerRef = useRef<HTMLDivElement | null>(null);
    const slot1ViewerRef = useRef<HTMLDivElement | null>(null);

    const slotsRef = useRef<[ViewerSlot | null, ViewerSlot | null]>([
      null,
      null,
    ]);
    const activeSlotRef = useRef<0 | 1>(0);
    const hasRenderedRef = useRef(false);
    const prevResetKeyRef = useRef<string | undefined>(resetKey);
    const loadGenRef = useRef(0);
    const layoutGenRef = useRef(0);
    const loadingTaskRef = useRef<pdfjsLib.PDFDocumentLoadingTask | null>(null);
    const readyPdfDocRef = useRef<pdfjsLib.PDFDocumentProxy | null>(null);
    const layoutMapRef = useRef<LayoutMap | null>(null);
    const desiredScaleRef = useRef<PdfZoomMode>(scaleMode);
    const paintRef = useRef<ReturnType<typeof trackStandbyPaint> | null>(null);
    const visibleRef = useRef(visible);
    visibleRef.current = visible;
    const disableTextSelectionRef = useRef(disableTextSelection);
    disableTextSelectionRef.current = disableTextSelection;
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
    const retiredSlotRef = useRef<{
      slot: ViewerSlot;
      document: pdfjsLib.PDFDocumentProxy | null;
      gen: number;
    } | null>(null);

    // A frame requested immediately after setState can precede the React
    // commit. Only retire a slot once the DOM has hidden it.
    useLayoutEffect(() => {
      const retired = retiredSlotRef.current;
      retiredSlotRef.current = null;
      if (!retired) return;
      requestAnimationFrame(() => {
        const { slot, document, gen } = retired;
        if (
          loadGenRef.current === gen &&
          slotsRef.current[activeSlotRef.current] !== slot &&
          slot.containerEl.getAttribute("aria-hidden") === "true" &&
          slot.pdfDocument === document
        ) {
          clearSlotDocument(slot);
        }
      });
    }, [activeSlot]);

    const callbacksRef = useRef({
      onLayoutMapChange,
      onPdfBlockClick,
      onSelectTargetAnchor,
      onActiveScrollContainerChange,
      onScaleChange,
      onPagesCountChange,
      onCurrentPageChange,
      onFindStateChange,
      onLoadStateChange,
      onFirstVisualReady,
    });
    callbacksRef.current = {
      onLayoutMapChange,
      onPdfBlockClick,
      onSelectTargetAnchor,
      onActiveScrollContainerChange,
      onScaleChange,
      onPagesCountChange,
      onCurrentPageChange,
      onFindStateChange,
      onLoadStateChange,
      onFirstVisualReady,
    };

    const dispatchHitTarget = (hit: PdfClickTargetResult | null) => {
      if (!hit) return;
      if (
        hit.blockId &&
        (!hit.zoneHint || !callbacksRef.current.onSelectTargetAnchor)
      ) {
        callbacksRef.current.onPdfBlockClick?.(hit.blockId, hit.page);
      }
      callbacksRef.current.onSelectTargetAnchor?.(hit.blockId, {
        page: hit.page,
        yRatio: hit.yRatio,
        zoneHint: hit.zoneHint,
        rowIndex: hit.rowIndex,
        nearestBlockId: hit.nearestBlockId,
      });
    };

    useImperativeHandle(
      ref,
      () => ({
        getScrollContainer: () =>
          slotsRef.current[activeSlotRef.current]?.containerEl ?? null,
        scrollToBlock: (blockId, opts) =>
          scrollSlotToBlock(
            slotsRef.current[activeSlotRef.current],
            layoutMapRef.current,
            blockId,
            opts
          ),
        scrollToPage: (page, opts) =>
          scrollSlotToPage(
            slotsRef.current[activeSlotRef.current],
            page,
            opts
          ),
        scrollToPageRatio: (page, yRatio, opts) =>
          scrollSlotToPageRatio(
            slotsRef.current[activeSlotRef.current],
            page,
            yRatio,
            opts
          ),
        getViewportPagePosition: () =>
          getSlotViewportPagePosition(
            slotsRef.current[activeSlotRef.current]
          ),
        measureAnchors: () =>
          measureSlotAnchors(
            slotsRef.current[activeSlotRef.current],
            layoutMapRef.current
          ),
      }),
      []
    );

    const resetLoadedSlots = () => {
      loadGenRef.current += 1;
      layoutGenRef.current += 1;
      readyPdfDocRef.current = null;
      layoutMapRef.current = null;
      if (loadingTaskRef.current) {
        void loadingTaskRef.current.destroy().catch(() => {});
        loadingTaskRef.current = null;
      }
      clearSlotDocument(slotsRef.current[0]);
      clearSlotDocument(slotsRef.current[1]);
      hasRenderedRef.current = false;
    };

    // Initialize double-buffered PDFViewer slots once on mount.
    useEffect(() => {
      const c0 = slot0ContainerRef.current;
      const v0 = slot0ViewerRef.current;
      const c1 = slot1ContainerRef.current;
      const v1 = slot1ViewerRef.current;
      if (!c0 || !v0 || !c1 || !v1) return;

      const slot0 = createViewerSlot(c0, v0, 0, activeSlotRef, callbacksRef, {
        disableTextSelection,
      });
      const slot1 = createViewerSlot(c1, v1, 1, activeSlotRef, callbacksRef, {
        disableTextSelection,
      });
      slotsRef.current = [slot0, slot1];

      return () => {
        resetLoadedSlots();
        slot0.abortController.abort();
        slot1.abortController.abort();
        slotsRef.current = [null, null];
        callbacksRef.current.onActiveScrollContainerChange?.(null);
      };
    }, [disableTextSelection]);

    useEffect(() => {
      const root = rootRef.current;
      if (!root || !disableTextSelection) return;
      const blockSelect = (ev: Event) => {
        ev.preventDefault();
      };
      root.addEventListener("selectstart", blockSelect);
      return () => root.removeEventListener("selectstart", blockSelect);
    }, [disableTextSelection]);

    // Keep parent sync hook informed of the currently active slot scroll container.
    useEffect(() => {
      const container = pdfPath || pdfData
        ? slotsRef.current[activeSlot]?.containerEl ?? null
        : null;
      callbacksRef.current.onActiveScrollContainerChange?.(container);
    }, [activeSlot, pdfPath, pdfData]);

    // Debounced ResizeObserver re-fits "page-width" / "auto" when pane width changes.
    useEffect(() => {
      const root = rootRef.current;
      if (!root) return;
      return observeSurfaceContainerResize(root, () => ({
        visible: visibleRef.current,
        scaleMode: desiredScaleRef.current,
        activeSlot: slotsRef.current[activeSlotRef.current],
      }));
    }, []);

    // Load PDF into active slot (cold/reset) or standby slot (double-buffered update).
    useEffect(() => {
      const isCrossDocSwitch = prevResetKeyRef.current !== resetKey;
      prevResetKeyRef.current = resetKey;

      if (isCrossDocSwitch) {
        resetLoadedSlots();
        activeSlotRef.current = 0;
        setActiveSlot(0);
        desiredScaleRef.current = scaleMode;
        prevSearchQueryRef.current = "";
        callbacksRef.current.onPagesCountChange?.(0);
        callbacksRef.current.onCurrentPageChange?.(1);
        callbacksRef.current.onLayoutMapChange?.(null);
      }

      if (!pdfPath && !pdfData) {
        resetLoadedSlots();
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
      const targetIdx: 0 | 1 = useStandby
        ? prevActiveIdx === 0
          ? 1
          : 0
        : prevActiveIdx;
      const targetSlot = slotsRef.current[targetIdx];
      const prevSlot = slotsRef.current[prevActiveIdx];
      if (!targetSlot) return;

      const targetScale = desiredScaleRef.current;

      callbacksRef.current.onLoadStateChange?.({
        loading: !useStandby,
        updating: useStandby,
        error: null,
      });

      let cancelled = false;
      const paintController = new AbortController();

      const runLoad = async () => {
        let paint: ReturnType<typeof trackStandbyPaint> | undefined;
        let candidate: pdfjsLib.PDFDocumentProxy | undefined;
        try {
          const task = pdfjsLib.getDocument({
            ...(pdfData ? { data: pdfData.slice(), stopAtErrors: true } : { url: resolvePdfSourceUrl(pdfPath!) }),
            // PDFViewer otherwise starts its own eager getPage loop after the
            // first paint. That loop can outlive a superseded writing preview.
            ...(loadPagesOnDemand && { disableAutoFetch: true }),
          });
          loadingTaskRef.current = task;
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
          if (pdfData) {
            targetSlot.eventBus.on("pagerendered", (event: { error?: Error }) => {
              if (event.error && !cancelled && loadGenRef.current === gen) {
                callbacksRef.current.onLoadStateChange?.({
                  loading: false, updating: false, error: "PDF 页面渲染失败：" + event.error.message,
                });
              }
            }, { signal: paintController.signal });
          }
          targetSlot.eventBus.on(
            "pagesinit",
            () => {
              if (cancelled || loadGenRef.current !== gen) return;
              applyScaleToViewer(targetSlot.viewer, targetScale);
            },
            { once: true }
          );

          if (useStandby) {
            candidate = pdfDoc;
            paint = trackStandbyPaint(targetSlot, paintController.signal);
            paintRef.current = paint;
          }
          targetSlot.linkService.setDocument(pdfDoc, null);
          targetSlot.viewer.setDocument(pdfDoc);

          const initialOpts = layoutOptionsRef.current;
          const wantsLayoutMap = Boolean(
            callbacksRef.current.onLayoutMapChange ||
              initialOpts.blockIds !== undefined ||
              initialOpts.external
          );
          const initialLayoutPromise = wantsLayoutMap
            ? extractLayoutMap(
                pdfDoc,
                buildLayoutExtractOpts(
                  initialOpts.blockIds,
                  initialOpts.external
                )
              ).catch(() => null)
            : Promise.resolve(null);

          if (pdfData) {
            // A verified in-memory projection cannot report readiness after a
            // standby timeout. Wait for PDF.js to actually paint a page.
            let timer: number | undefined;
            try {
              const failed = new Promise<never>((_, reject) => {
                const abort = () => reject(new Error("PDF 首次绘制未完成。"));
                timer = window.setTimeout(abort, 30_000);
                paintController.signal.addEventListener("abort", abort, { once: true });
              });
              await Promise.race([targetSlot.viewer.onePageRendered, failed]);
            } finally {
              window.clearTimeout(timer);
            }
          } else {
            await waitForViewerVisualReady(targetSlot, pdfDoc.numPages);
          }
          let hasExtracted = wantsLayoutMap;
          let extractedOpts = initialOpts;
          let resolvedLayout = await initialLayoutPromise;
          if (cancelled || loadGenRef.current !== gen) {
            // A newer load may have reused this slot while we awaited layout.
            if (targetSlot.pdfDocument === pdfDoc) clearSlotDocument(targetSlot);
            return;
          }

          const layoutChanged = () =>
            (callbacksRef.current.onLayoutMapChange ||
              layoutOptionsRef.current.blockIds !== undefined ||
              layoutOptionsRef.current.external) &&
            (!hasExtracted ||
              layoutOptionsRef.current.blockIds !== extractedOpts.blockIds ||
              layoutOptionsRef.current.external !== extractedOpts.external);

          for (;;) {
            if (layoutChanged()) {
              const nextOpts = layoutOptionsRef.current;
              resolvedLayout = await extractLayoutMap(
                pdfDoc,
                buildLayoutExtractOpts(nextOpts.blockIds, nextOpts.external)
              ).catch(() => null);
              if (cancelled || loadGenRef.current !== gen) {
                if (targetSlot.pdfDocument === pdfDoc) clearSlotDocument(targetSlot);
                return;
              }
              extractedOpts = nextOpts;
              hasExtracted = true;
              continue;
            }
            if (!paint || !prevSlot) break;

            const { scrollTop, scrollLeft } = prevSlot.containerEl;
            const width = targetSlot.containerEl.clientWidth;
            const scale = desiredScaleRef.current;
            // Live editing keeps an offscreen PDF sized for pagination. Only
            // suspend hidden panes whose layout has actually collapsed.
            const canRender = () => visibleRef.current ||
              (targetSlot.containerEl.clientWidth > 0 && targetSlot.containerEl.clientHeight > 0);
            const painted = await paint.wait(canRender(), () => {
              applyScaleToViewer(targetSlot.viewer, scale);
              restoreStandbyScrollPosition(
                prevSlot,
                targetSlot,
                layoutMapRef.current,
                resolvedLayout
              );
            });
            if (cancelled || loadGenRef.current !== gen || targetSlot.pdfDocument !== pdfDoc) {
              return;
            }
            if (
              painted &&
              canRender() &&
              targetSlot.containerEl.clientWidth === width &&
              desiredScaleRef.current === scale &&
              !layoutChanged() &&
              prevSlot.containerEl.scrollTop === scrollTop &&
              prevSlot.containerEl.scrollLeft === scrollLeft
            ) {
              retiredSlotRef.current = { slot: prevSlot, document: prevSlot.pdfDocument, gen };
              break;
            }
          }

          readyPdfDocRef.current = pdfDoc;
          layoutMapRef.current = hasExtracted ? resolvedLayout : null;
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
            callbacksRef.current.onScaleChange?.(
              targetSlot.viewer.currentScale
            );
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
        } finally {
          if (paintRef.current === paint) paintRef.current = null;
          paint?.stop();
          if (
            candidate &&
            targetSlot.pdfDocument === candidate &&
            activeSlotRef.current !== targetIdx
          ) {
            clearSlotDocument(targetSlot);
          }
        }
      };

      void runLoad();

      return () => {
        cancelled = true;
        paintController.abort();
      };
    }, [pdfPath, pdfData, resetKey, reloadNonce, loadPagesOnDemand]);

    // Re-extract LayoutMap when block IDs or external mode change for an already-loaded document.
    useEffect(() => {
      const pdfDoc = readyPdfDocRef.current;
      if (
        !pdfDoc ||
        (!callbacksRef.current.onLayoutMapChange &&
          layoutMapBlockIds === undefined &&
          !externalLayoutMap)
      ) {
        return;
      }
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
            layoutMapRef.current = map;
            callbacksRef.current.onLayoutMapChange?.(map);
          }
        })
        .catch(() => {
          if (
            loadGenRef.current === loadGen &&
            layoutGenRef.current === layoutGen &&
            readyPdfDocRef.current === pdfDoc
          ) {
            layoutMapRef.current = null;
            callbacksRef.current.onLayoutMapChange?.(null);
          }
        });
    }, [layoutMapBlockIds, externalLayoutMap]);

    // Apply zoom/fit-width changes to active viewer and re-fit when becoming visible.
    useEffect(() => {
      desiredScaleRef.current = scaleMode;
      paintRef.current?.invalidate();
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

    const handleSlotClick = (
      slotIdx: 0 | 1,
      e: ReactMouseEvent<HTMLDivElement>
    ) => {
      if (activeSlotRef.current !== slotIdx) return;
      const hasConsumer = Boolean(
        callbacksRef.current.onPdfBlockClick ||
          callbacksRef.current.onSelectTargetAnchor
      );
      if (!hasConsumer) return;
      const hit = resolveClickBlockInSlot(
        slotsRef.current[slotIdx],
        layoutMapRef.current,
        e.target,
        e.clientY,
        { ignoreSelection: disableTextSelectionRef.current }
      );
      dispatchHitTarget(hit);
    };

    const slotStyle = (idx: 0 | 1) =>
      ({
        position: "absolute",
        inset: 0,
        overflow: "auto",
        opacity: activeSlot === idx ? 1 : 0,
        zIndex: activeSlot === idx ? 1 : 0,
        pointerEvents: activeSlot === idx ? "auto" : "none",
      }) as const;

    const surfaceClasses = [
      "onedoc-pdf-surface",
      disableTextSelection ? "onedoc-pdf-surface--no-select" : "",
      disableTextSelection && (onPdfBlockClick || onSelectTargetAnchor)
        ? "onedoc-pdf-surface--targetable"
        : "",
    ]
      .filter(Boolean)
      .join(" ");

    return (
      <div
        ref={rootRef}
        className={surfaceClasses}
        data-active-slot={activeSlot}
        data-text-selection-disabled={disableTextSelection ? "true" : "false"}
        onMouseDown={(e) => {
          if (disableTextSelection && e.detail > 1) {
            e.preventDefault();
          }
        }}
      >
        <div
          ref={slot0ContainerRef}
          className="onedoc-pdf-slot"
          style={slotStyle(0)}
          aria-hidden={activeSlot !== 0}
          onClick={(e) => handleSlotClick(0, e)}
        >
          <div ref={slot0ViewerRef} className="pdfViewer" />
        </div>
        <div
          ref={slot1ContainerRef}
          className="onedoc-pdf-slot"
          style={slotStyle(1)}
          aria-hidden={activeSlot !== 1}
          onClick={(e) => handleSlotClick(1, e)}
        >
          <div ref={slot1ViewerRef} className="pdfViewer" />
        </div>
      </div>
    );
  }
);
