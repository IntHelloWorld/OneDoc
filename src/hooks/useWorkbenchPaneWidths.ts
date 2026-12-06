import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  clampPaneWidths,
  computeDragBounds,
  DEFAULT_LEFT_PANE_WIDTH,
  DEFAULT_RIGHT_PANE_WIDTH,
  parseStoredPaneWidths,
  type PaneWidths,
} from "../lib/paneLayout";

export const STORAGE_PANE_WIDTHS_KEY = "onedoc.paneWidths.v1";

function loadStoredPaneWidths(): PaneWidths {
  try {
    return parseStoredPaneWidths(localStorage.getItem(STORAGE_PANE_WIDTHS_KEY));
  } catch {
    return {
      leftWidth: DEFAULT_LEFT_PANE_WIDTH,
      rightWidth: DEFAULT_RIGHT_PANE_WIDTH,
    };
  }
}

function persistPaneWidths(widths: PaneWidths): void {
  try {
    localStorage.setItem(STORAGE_PANE_WIDTHS_KEY, JSON.stringify(widths));
  } catch {
    // Ignore storage errors in restricted environments.
  }
}

export interface UseWorkbenchPaneWidthsOptions {
  sidebarCollapsed: boolean;
  agentPanelOpen: boolean;
}

/**
 * Manages persisted user-preferred left/right workbench widths, tracks the
 * live workbench container width, and clamps sidebars dynamically so the center
 * document canvas preserves a usable minimum width.
 */
export function useWorkbenchPaneWidths({
  sidebarCollapsed,
  agentPanelOpen,
}: UseWorkbenchPaneWidthsOptions) {
  const workbenchRef = useRef<HTMLDivElement | null>(null);
  const [preferredWidths, setPreferredWidths] = useState<PaneWidths>(
    loadStoredPaneWidths
  );
  const preferredRef = useRef<PaneWidths>(preferredWidths);
  preferredRef.current = preferredWidths;

  const [containerWidth, setContainerWidth] = useState(0);

  useEffect(() => {
    const el = workbenchRef.current;
    if (!el || typeof window === "undefined") return;

    const readWidth = () => {
      const next = Math.round(el.getBoundingClientRect().width);
      setContainerWidth((prev) => (prev === next ? prev : next));
    };

    readWidth();

    if (typeof ResizeObserver !== "undefined") {
      const observer = new ResizeObserver((entries) => {
        const entryWidth = entries[0]?.contentRect.width;
        const next = Math.round(
          typeof entryWidth === "number"
            ? entryWidth
            : el.getBoundingClientRect().width
        );
        setContainerWidth((prev) => (prev === next ? prev : next));
      });
      observer.observe(el);
      return () => observer.disconnect();
    }

    window.addEventListener("resize", readWidth);
    return () => window.removeEventListener("resize", readWidth);
  }, []);

  const ctx = useMemo(
    () => ({ containerWidth, sidebarCollapsed, agentPanelOpen }),
    [containerWidth, sidebarCollapsed, agentPanelOpen]
  );

  const effectiveWidths = useMemo(
    () => clampPaneWidths(preferredWidths, ctx),
    [preferredWidths, ctx]
  );

  const leftBounds = useMemo(
    () => computeDragBounds("left", effectiveWidths, ctx),
    [effectiveWidths, ctx]
  );

  const rightBounds = useMemo(
    () => computeDragBounds("right", effectiveWidths, ctx),
    [effectiveWidths, ctx]
  );

  const setLeftWidth = useCallback(
    (next: number) => {
      const clamped = Math.round(
        Math.min(leftBounds.max, Math.max(leftBounds.min, next))
      );
      const nextWidths: PaneWidths = {
        ...preferredRef.current,
        leftWidth: clamped,
      };
      preferredRef.current = nextWidths;
      setPreferredWidths(nextWidths);
    },
    [leftBounds.min, leftBounds.max]
  );

  const setRightWidth = useCallback(
    (next: number) => {
      const clamped = Math.round(
        Math.min(rightBounds.max, Math.max(rightBounds.min, next))
      );
      const nextWidths: PaneWidths = {
        ...preferredRef.current,
        rightWidth: clamped,
      };
      preferredRef.current = nextWidths;
      setPreferredWidths(nextWidths);
    },
    [rightBounds.min, rightBounds.max]
  );

  const commitPaneWidths = useCallback(() => {
    persistPaneWidths(preferredRef.current);
  }, []);

  const resetLeftWidth = useCallback(() => {
    const clamped = Math.round(
      Math.min(
        leftBounds.max,
        Math.max(leftBounds.min, DEFAULT_LEFT_PANE_WIDTH)
      )
    );
    const nextWidths: PaneWidths = {
      ...preferredRef.current,
      leftWidth: clamped,
    };
    preferredRef.current = nextWidths;
    setPreferredWidths(nextWidths);
    persistPaneWidths(nextWidths);
  }, [leftBounds.min, leftBounds.max]);

  const resetRightWidth = useCallback(() => {
    const clamped = Math.round(
      Math.min(
        rightBounds.max,
        Math.max(rightBounds.min, DEFAULT_RIGHT_PANE_WIDTH)
      )
    );
    const nextWidths: PaneWidths = {
      ...preferredRef.current,
      rightWidth: clamped,
    };
    preferredRef.current = nextWidths;
    setPreferredWidths(nextWidths);
    persistPaneWidths(nextWidths);
  }, [rightBounds.min, rightBounds.max]);

  return {
    workbenchRef,
    leftWidth: effectiveWidths.leftWidth,
    rightWidth: effectiveWidths.rightWidth,
    leftBounds,
    rightBounds,
    setLeftWidth,
    setRightWidth,
    commitPaneWidths,
    resetLeftWidth,
    resetRightWidth,
  };
}
