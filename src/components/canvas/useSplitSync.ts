import { type RefObject, useCallback, useEffect, useRef } from "react";
import {
  buildSyncKnots,
  mapEditorYToPdfY,
  mapPdfYToEditorY,
  type ScrollAnchorPoint,
} from "../../lib/pdf/scrollSync";
import type { ViewMode } from "../../types/workspace";
import type {
  PdfJsSurfaceHandle,
  PdfScrollTargetOptions,
} from "../pdf/PdfJsSurface";

export const SPLIT_SYNC_LOCK_MS = 140;

export interface UseSplitSyncParams {
  viewMode: ViewMode;
  splitRightTab: "truth" | "source";
  isTruthMode: boolean;
  syncScrollEnabled: boolean;
  editorScrollEl: HTMLDivElement | null;
  pdfScrollEl: HTMLDivElement | null;
  pdfSurfaceRef: RefObject<PdfJsSurfaceHandle | null>;
  selectedBlockIds: readonly string[];
  scrollToBlockId: { id: string; nonce: number } | null;
  toggleBlockSelection: (blockId: string, multi?: boolean) => void;
  requestScrollToBlock: (blockId: string) => void;
}

interface SyncLockState {
  source: "editor" | "pdf";
  until: number;
}

function measureEditorBlockAnchors(editorEl: HTMLElement): {
  anchors: ScrollAnchorPoint[];
  maxScrollY: number;
} {
  const maxScrollY = Math.max(
    0,
    editorEl.scrollHeight - editorEl.clientHeight
  );
  const containerRect = editorEl.getBoundingClientRect();
  const blockEls = editorEl.querySelectorAll<HTMLElement>("[data-block-id]");
  const anchors: ScrollAnchorPoint[] = [];

  for (const el of blockEls) {
    const blockId = el.getAttribute("data-block-id");
    if (!blockId) continue;
    const rect = el.getBoundingClientRect();
    const y =
      rect.height > 0 || containerRect.height > 0
        ? Math.max(0, rect.top - containerRect.top + editorEl.scrollTop)
        : Math.max(0, el.offsetTop);
    anchors.push({ blockId, y });
  }

  return { anchors, maxScrollY };
}

function clampScrollTarget(target: number, maxScrollY: number): number {
  if (!Number.isFinite(target)) return 0;
  if (maxScrollY > 0) {
    return Math.max(0, Math.min(maxScrollY, target));
  }
  return Math.max(0, target);
}

/**
 * Coordinates rAF-throttled bidirectional piecewise-linear scroll sync with a
 * 140ms anti-loop lock, plus block/outline/page-break jump handlers across `split`
 * and `docx_preview` modes.
 */
export function useSplitSync({
  viewMode,
  splitRightTab,
  isTruthMode,
  syncScrollEnabled,
  editorScrollEl,
  pdfScrollEl,
  pdfSurfaceRef,
  selectedBlockIds,
  scrollToBlockId,
  toggleBlockSelection,
  requestScrollToBlock,
}: UseSplitSyncParams) {
  const isPdfVisible =
    isTruthMode &&
    (viewMode === "docx_preview" ||
      (viewMode === "split" && splitRightTab === "truth"));
  const isSplitTruthActive =
    isTruthMode && viewMode === "split" && splitRightTab === "truth";

  const lockRef = useRef<SyncLockState | null>(null);
  const editorRafRef = useRef<number | null>(null);
  const pdfRafRef = useRef<number | null>(null);
  const suppressPdfClickJumpRef = useRef<{
    blockId: string;
    expiresAt: number;
  } | null>(null);
  const ignoreNextSelectionBlockRef = useRef<string | null>(null);
  const lastPdfJumpRef = useRef<{ id: string; at: number } | null>(null);
  const prevScrollNonceRef = useRef<number | null>(
    scrollToBlockId?.nonce ?? null
  );
  const prevSelectedKeyRef = useRef<string>(selectedBlockIds.join(","));
  const prevPdfVisibleRef = useRef<boolean>(isPdfVisible);

  const selectedBlockIdsRef = useRef(selectedBlockIds);
  selectedBlockIdsRef.current = selectedBlockIds;

  const engageLock = useCallback(
    (source: "editor" | "pdf", durationMs = SPLIT_SYNC_LOCK_MS) => {
      lockRef.current = { source, until: Date.now() + durationMs };
    },
    []
  );

  const isLockedAgainst = useCallback((origin: "editor" | "pdf") => {
    const lock = lockRef.current;
    if (!lock) return false;
    return lock.source !== origin && Date.now() < lock.until;
  }, []);

  const scrollPdfToBlock = useCallback(
    (blockId: string, opts?: PdfScrollTargetOptions): boolean => {
      if (!isPdfVisible || !pdfSurfaceRef.current) return false;
      engageLock("editor");
      lastPdfJumpRef.current = { id: blockId, at: Date.now() };
      return pdfSurfaceRef.current.scrollToBlock(blockId, {
        behavior: "smooth",
        ...opts,
      });
    },
    [engageLock, isPdfVisible, pdfSurfaceRef]
  );

  const scrollPdfToPage = useCallback(
    (page: number, opts?: PdfScrollTargetOptions): boolean => {
      if (!isPdfVisible || !pdfSurfaceRef.current) return false;
      engageLock("editor");
      return pdfSurfaceRef.current.scrollToPage(page, {
        behavior: "smooth",
        ...opts,
      });
    },
    [engageLock, isPdfVisible, pdfSurfaceRef]
  );

  const handlePdfBlockClick = useCallback(
    (blockId: string, _page: number) => {
      const now = Date.now();
      suppressPdfClickJumpRef.current = { blockId, expiresAt: now + 500 };
      engageLock("pdf", SPLIT_SYNC_LOCK_MS);
      const currentSelected = selectedBlockIdsRef.current;
      if (!(currentSelected.length === 1 && currentSelected[0] === blockId)) {
        ignoreNextSelectionBlockRef.current = blockId;
        toggleBlockSelection(blockId, false);
      }
      requestScrollToBlock(blockId);
    },
    [engageLock, requestScrollToBlock, toggleBlockSelection]
  );

  // Bidirectional rAF-throttled piecewise-linear scroll listeners.
  useEffect(() => {
    if (
      !isSplitTruthActive ||
      !syncScrollEnabled ||
      !editorScrollEl ||
      !pdfScrollEl
    ) {
      return;
    }

    const computeKnots = () => {
      const editorMeas = measureEditorBlockAnchors(editorScrollEl);
      const pdfMeas = pdfSurfaceRef.current?.measureAnchors() ?? {
        anchors: [],
        maxScrollY: Math.max(
          0,
          pdfScrollEl.scrollHeight - pdfScrollEl.clientHeight
        ),
      };
      return {
        knots: buildSyncKnots(editorMeas.anchors, pdfMeas.anchors, {
          editorMaxScrollY: editorMeas.maxScrollY,
          pdfMaxScrollY: pdfMeas.maxScrollY,
        }),
        editorMaxScrollY: editorMeas.maxScrollY,
        pdfMaxScrollY: pdfMeas.maxScrollY,
      };
    };

    // Clearing a retired viewer resets its scrollTop while the parent may
    // still own its old listener or an already scheduled animation frame.
    const isCurrentSlot = () =>
      pdfSurfaceRef.current?.getScrollContainer() === pdfScrollEl;

    const onEditorScroll = () => {
      if (!isCurrentSlot() || isLockedAgainst("editor")) return;
      if (editorRafRef.current !== null) return;
      editorRafRef.current = requestAnimationFrame(() => {
        editorRafRef.current = null;
        if (!isCurrentSlot() || isLockedAgainst("editor")) return;
        const { knots, pdfMaxScrollY } = computeKnots();
        const target = clampScrollTarget(
          mapEditorYToPdfY(knots, editorScrollEl.scrollTop),
          pdfMaxScrollY
        );
        if (Math.abs(pdfScrollEl.scrollTop - target) < 0.5) return;
        engageLock("editor");
        pdfScrollEl.scrollTop = target;
      });
    };

    const onPdfScroll = () => {
      if (!isCurrentSlot() || isLockedAgainst("pdf")) return;
      if (pdfRafRef.current !== null) return;
      pdfRafRef.current = requestAnimationFrame(() => {
        pdfRafRef.current = null;
        if (!isCurrentSlot() || isLockedAgainst("pdf")) return;
        const { knots, editorMaxScrollY } = computeKnots();
        const target = clampScrollTarget(
          mapPdfYToEditorY(knots, pdfScrollEl.scrollTop),
          editorMaxScrollY
        );
        if (Math.abs(editorScrollEl.scrollTop - target) < 0.5) return;
        engageLock("pdf");
        editorScrollEl.scrollTop = target;
      });
    };

    editorScrollEl.addEventListener("scroll", onEditorScroll, { passive: true });
    pdfScrollEl.addEventListener("scroll", onPdfScroll, { passive: true });

    return () => {
      editorScrollEl.removeEventListener("scroll", onEditorScroll);
      pdfScrollEl.removeEventListener("scroll", onPdfScroll);
      if (editorRafRef.current !== null) {
        cancelAnimationFrame(editorRafRef.current);
        editorRafRef.current = null;
      }
      if (pdfRafRef.current !== null) {
        cancelAnimationFrame(pdfRafRef.current);
        pdfRafRef.current = null;
      }
    };
  }, [
    isSplitTruthActive,
    syncScrollEnabled,
    editorScrollEl,
    pdfScrollEl,
    pdfSurfaceRef,
    engageLock,
    isLockedAgainst,
  ]);

  // Outline / Lint / Find jump notifications (`scrollToBlockId`).
  useEffect(() => {
    if (!scrollToBlockId) return;
    if (scrollToBlockId.nonce === prevScrollNonceRef.current) return;
    prevScrollNonceRef.current = scrollToBlockId.nonce;

    const suppressed = suppressPdfClickJumpRef.current;
    if (
      suppressed &&
      suppressed.blockId === scrollToBlockId.id &&
      Date.now() <= suppressed.expiresAt
    ) {
      suppressPdfClickJumpRef.current = null;
      return;
    }

    if (!isPdfVisible) return;
    scrollPdfToBlock(scrollToBlockId.id, { behavior: "smooth" });
  }, [scrollToBlockId, isPdfVisible, scrollPdfToBlock]);

  // Clicking a block in the editor selects it; mirror to PDF in split / docx_preview.
  useEffect(() => {
    const nextKey = selectedBlockIds.join(",");
    const wasPdfVisible = prevPdfVisibleRef.current;
    prevPdfVisibleRef.current = isPdfVisible;

    if (!wasPdfVisible && isPdfVisible) {
      prevSelectedKeyRef.current = nextKey;
      return;
    }

    if (nextKey === prevSelectedKeyRef.current) return;
    prevSelectedKeyRef.current = nextKey;

    if (selectedBlockIds.length !== 1) return;
    const blockId = selectedBlockIds[0];

    if (ignoreNextSelectionBlockRef.current === blockId) {
      ignoreNextSelectionBlockRef.current = null;
      return;
    }
    if (!isPdfVisible) return;

    const recent = lastPdfJumpRef.current;
    if (recent && recent.id === blockId && Date.now() - recent.at < 30) {
      return;
    }
    scrollPdfToBlock(blockId, { behavior: "smooth" });
  }, [selectedBlockIds, isPdfVisible, scrollPdfToBlock]);

  return {
    handlePdfBlockClick,
    scrollPdfToBlock,
    scrollPdfToPage,
  };
}
