import {
  forwardRef,
  type MouseEvent as ReactMouseEvent,
  useEffect,
  useImperativeHandle,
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
  findPageElementAtClientY,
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
        selectTargetAtClientPoint: (_clientX, clientY) => {
          const slot = slotsRef.current[activeSlotRef.current];
          if (!slot) return;
          const hasConsumer = Boolean(
            callbacksRef.current.onPdfBlockClick ||
              callbacksRef.current.onSelectTargetAnchor
          );
          if (!hasConsumer) return;
          const pageEl = findPageElementAtClientY(slot.viewerEl, clientY);
          if (!pageEl) return;
          const hit = resolveClickBlockInSlot(
            slot,
            layoutMapRef.current,
            pageEl,
            clientY,
            { ignoreSelection: disableTextSelectionRef.current }
          );
          dispatchHitTarget(hit);
        },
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
      const container = pdfPath
        ? slotsRef.current[activeSlot]?.containerEl ?? null
        : null;
      callbacksRef.current.onActiveScrollContainerChange?.(container);
    }, [activeSlot, pdfPath]);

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

      if (!pdfPath) {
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

          await waitForViewerVisualReady(targetSlot, pdfDoc.numPages);
          let hasExtracted = wantsLayoutMap;
          let extractedOpts = initialOpts;
          let resolvedLayout = await initialLayoutPromise;
          if (cancelled || loadGenRef.current !== gen) {
            clearSlotDocument(targetSlot);
            return;
          }

          while (
            (callbacksRef.current.onLayoutMapChange ||
              layoutOptionsRef.current.blockIds !== undefined ||
              layoutOptionsRef.current.external) &&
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

          if (useStandby && prevSlot) {
            restoreStandbyScrollPosition(
              prevSlot,
              targetSlot,
              layoutMapRef.current,
              resolvedLayout
            );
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
