import { useCallback, useEffect, useRef, useState } from "react";
import { renderAsync } from "docx-preview";
import {
  paginateDocxContainer,
  type PaginationResult,
  waitForDocxResources,
} from "../../lib/paginator";

export const APPROX_DOCX_RENDER_OPTIONS = {
  inWrapper: true,
  ignoreWidth: false,
  ignoreHeight: false,
  breakPages: true,
  renderHeaders: true,
  renderFooters: true,
  useBase64URL: true,
} as const;

export async function renderApproxDocxIntoTarget(
  bytes: Uint8Array,
  target: HTMLElement,
  isCancelled?: () => boolean
): Promise<PaginationResult | null> {
  target.innerHTML = "";
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  await renderAsync(copy.buffer, target, undefined, {
    ...APPROX_DOCX_RENDER_OPTIONS,
  });
  if (isCancelled?.()) {
    target.innerHTML = "";
    return null;
  }
  await waitForDocxResources(target);
  if (isCancelled?.()) {
    target.innerHTML = "";
    return null;
  }
  const result = paginateDocxContainer(target);
  if (isCancelled?.()) {
    target.innerHTML = "";
    return null;
  }
  return result;
}

export const MIN_DOCX_ZOOM = 0.5;
export const MAX_DOCX_ZOOM = 1.5;
export const DOCX_ZOOM_STEP = 0.1;

export function clampDocxZoom(value: number): number {
  return Math.max(
    MIN_DOCX_ZOOM,
    Math.min(MAX_DOCX_ZOOM, Math.round(value * 100) / 100)
  );
}

export interface UseDocxViewportOptions {
  visible: boolean;
  pageCount: number;
}

export function useDocxViewport({
  visible,
  pageCount,
}: UseDocxViewportOptions) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const hasInitializedZoomRef = useRef(false);
  const userAdjustedZoomRef = useRef(false);

  const [zoom, setZoom] = useState(0.9);
  const [currentPage, setCurrentPage] = useState(1);
  const [naturalSize, setNaturalSize] = useState<{
    width: number;
    height: number;
  }>({ width: 0, height: 0 });

  const measureNaturalSize = useCallback(() => {
    const host = hostRef.current;
    if (!host) return { width: 0, height: 0 };
    const wrapper = host.querySelector<HTMLElement>(".docx-wrapper");
    const target = wrapper ?? host;
    const sections = target.querySelectorAll<HTMLElement>(
      ":scope > section.docx"
    );
    let maxSectionWidth = 0;
    sections.forEach((sec) => {
      if (sec.offsetWidth > maxSectionWidth) {
        maxSectionWidth = sec.offsetWidth;
      }
    });
    const width =
      maxSectionWidth > 0
        ? maxSectionWidth
        : Math.max(target.offsetWidth, target.scrollWidth);
    const height = Math.max(target.offsetHeight, target.scrollHeight);
    if (width > 0 && height > 0) {
      setNaturalSize((prev) =>
        Math.abs(prev.width - width) < 1 && Math.abs(prev.height - height) < 1
          ? prev
          : { width, height }
      );
    }
    return { width, height };
  }, []);

  const fitToWidth = useCallback(
    (explicitDocWidth?: number) => {
      const viewport = scrollRef.current;
      const docWidth = explicitDocWidth ?? naturalSize.width;
      if (!viewport || docWidth <= 0) return;
      const availableWidth = Math.max(240, viewport.clientWidth - 64);
      const fitted = clampDocxZoom(Math.min(1, availableWidth / docWidth));
      setZoom(fitted);
    },
    [naturalSize.width]
  );

  const initializeZoomIfNeeded = useCallback((docWidth: number) => {
    if (!hasInitializedZoomRef.current && scrollRef.current && docWidth > 0) {
      hasInitializedZoomRef.current = true;
      const availableWidth = Math.max(240, scrollRef.current.clientWidth - 64);
      const fitRatio = availableWidth / docWidth;
      setZoom(fitRatio < 0.9 ? clampDocxZoom(fitRatio) : 0.9);
    }
  }, []);

  const resetViewportForDocSwitch = useCallback(() => {
    hasInitializedZoomRef.current = false;
    userAdjustedZoomRef.current = false;
    setCurrentPage(1);
    setNaturalSize({ width: 0, height: 0 });
    if (scrollRef.current) {
      scrollRef.current.scrollTop = 0;
      scrollRef.current.scrollLeft = 0;
    }
  }, []);

  useEffect(() => {
    if (!visible) return;
    const host = hostRef.current;
    if (!host || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      measureNaturalSize();
    });
    observer.observe(host);
    return () => observer.disconnect();
  }, [visible, measureNaturalSize]);

  // Mount scroll page tracking ONLY when visible && pageCount > 0
  useEffect(() => {
    const scrollEl = scrollRef.current;
    if (!visible || !scrollEl || pageCount <= 0) return;

    let rafId = 0;
    const updateVisiblePage = () => {
      rafId = 0;
      const host = hostRef.current;
      if (!host) return;
      const pages = host.querySelectorAll<HTMLElement>(
        ".docx-wrapper > section.docx"
      );
      if (pages.length === 0) return;

      const viewportRect = scrollEl.getBoundingClientRect();
      const focalY = viewportRect.top + viewportRect.height * 0.35;

      let activeIdx = 0;
      let bestDist = Number.POSITIVE_INFINITY;

      pages.forEach((pageEl, idx) => {
        const rect = pageEl.getBoundingClientRect();
        if (rect.top <= focalY && rect.bottom >= focalY) {
          activeIdx = idx;
          bestDist = 0;
          return;
        }
        const dist = Math.min(
          Math.abs(rect.top - focalY),
          Math.abs(rect.bottom - focalY)
        );
        if (dist < bestDist) {
          bestDist = dist;
          activeIdx = idx;
        }
      });

      setCurrentPage(activeIdx + 1);
    };

    const onScroll = () => {
      if (rafId === 0) {
        rafId = requestAnimationFrame(updateVisiblePage);
      }
    };

    scrollEl.addEventListener("scroll", onScroll, { passive: true });
    updateVisiblePage();

    return () => {
      scrollEl.removeEventListener("scroll", onScroll);
      if (rafId !== 0) cancelAnimationFrame(rafId);
    };
  }, [visible, pageCount, zoom]);

  const zoomOut = useCallback(() => {
    userAdjustedZoomRef.current = true;
    setZoom((z) => clampDocxZoom(z - DOCX_ZOOM_STEP));
  }, []);

  const zoomReset = useCallback(() => {
    userAdjustedZoomRef.current = true;
    setZoom(1);
  }, []);

  const zoomIn = useCallback(() => {
    userAdjustedZoomRef.current = true;
    setZoom((z) => clampDocxZoom(z + DOCX_ZOOM_STEP));
  }, []);

  const fitWidthAction = useCallback(() => {
    userAdjustedZoomRef.current = false;
    fitToWidth();
  }, [fitToWidth]);

  return {
    scrollRef,
    hostRef,
    userAdjustedZoomRef,
    zoom,
    currentPage,
    setCurrentPage,
    naturalSize,
    measureNaturalSize,
    fitToWidth,
    initializeZoomIfNeeded,
    resetViewportForDocSwitch,
    zoomOut,
    zoomReset,
    zoomIn,
    fitWidthAction,
  };
}
