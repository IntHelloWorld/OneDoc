import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";

export interface PopoverRect {
  top: number;
  left: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export interface AnchoredPopoverPosition {
  top: number;
  left: number;
  maxHeight: number;
  placement: "bottom" | "top";
}

export interface ComputeAnchoredPositionParams {
  triggerRect: PopoverRect;
  popoverWidth: number;
  popoverHeight: number;
  viewportWidth: number;
  viewportHeight: number;
  align?: "start" | "end";
  gap?: number;
  margin?: number;
}

const DEFAULT_MARGIN = 12;
const DEFAULT_GAP = 6;
const MIN_MAX_HEIGHT = 180;

/**
 * Pure viewport-clamped popover placement calculation with automatic above/below flipping.
 */
export function computeAnchoredPosition(
  params: ComputeAnchoredPositionParams
): AnchoredPopoverPosition {
  const {
    triggerRect,
    popoverWidth,
    popoverHeight,
    viewportWidth,
    viewportHeight,
    align = "start",
    gap = DEFAULT_GAP,
    margin = DEFAULT_MARGIN,
  } = params;

  const maxHeight = Math.max(MIN_MAX_HEIGHT, viewportHeight - margin * 2);
  const measuredHeight = Math.min(popoverHeight, maxHeight);

  const spaceBelow = viewportHeight - triggerRect.bottom - margin - gap;
  const spaceAbove = triggerRect.top - margin - gap;

  let placement: "bottom" | "top";
  let top: number;
  if (spaceBelow >= measuredHeight || spaceBelow >= spaceAbove) {
    placement = "bottom";
    top = triggerRect.bottom + gap;
  } else {
    placement = "top";
    top = triggerRect.top - gap - measuredHeight;
  }

  top = Math.max(margin, Math.min(top, viewportHeight - measuredHeight - margin));

  let left =
    align === "end" ? triggerRect.right - popoverWidth : triggerRect.left;
  if (left + popoverWidth > viewportWidth - margin) {
    left = viewportWidth - popoverWidth - margin;
  }
  left = Math.max(margin, left);

  return { top, left, maxHeight, placement };
}

export interface UseAnchoredPopoverOptions {
  open: boolean;
  onOpenChange: (next: boolean) => void;
  estimatedWidth?: number;
  estimatedHeight?: number;
  align?: "start" | "end";
  gap?: number;
  margin?: number;
  restoreFocusOnEscape?: boolean;
  repositionDeps?: readonly unknown[];
}

export interface UseAnchoredPopoverResult<
  TTrigger extends HTMLElement = HTMLElement,
  TPopover extends HTMLElement = HTMLDivElement,
> {
  triggerRef: RefObject<TTrigger | null>;
  popoverRef: RefObject<TPopover | null>;
  position: AnchoredPopoverPosition | null;
  updatePosition: () => void;
}

/**
 * Shared floating popover hook with automatic viewport flipping, outside pointerdown close,
 * capture-phase Escape handling (beats outer ModalDialog Escape), and scroll/resize updates.
 */
export function useAnchoredPopover<
  TTrigger extends HTMLElement = HTMLElement,
  TPopover extends HTMLElement = HTMLDivElement,
>(
  options: UseAnchoredPopoverOptions
): UseAnchoredPopoverResult<TTrigger, TPopover> {
  const {
    open,
    onOpenChange,
    estimatedWidth = 264,
    estimatedHeight = 320,
    align = "start",
    gap = DEFAULT_GAP,
    margin = DEFAULT_MARGIN,
    restoreFocusOnEscape = true,
    repositionDeps = [],
  } = options;

  const triggerRef = useRef<TTrigger | null>(null);
  const popoverRef = useRef<TPopover | null>(null);
  const onOpenChangeRef = useRef(onOpenChange);
  onOpenChangeRef.current = onOpenChange;

  const [position, setPosition] = useState<AnchoredPopoverPosition | null>(null);

  const updatePosition = useCallback(() => {
    const triggerEl = triggerRef.current;
    if (!triggerEl || typeof window === "undefined") return;

    const rect = triggerEl.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) {
      onOpenChangeRef.current(false);
      return;
    }

    const popoverEl = popoverRef.current;
    const next = computeAnchoredPosition({
      triggerRect: rect,
      popoverWidth: popoverEl?.offsetWidth || estimatedWidth,
      popoverHeight: popoverEl?.scrollHeight || estimatedHeight,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
      align,
      gap,
      margin,
    });

    setPosition(next);
  }, [estimatedWidth, estimatedHeight, align, gap, margin]);

  useLayoutEffect(() => {
    if (!open) {
      setPosition(null);
      return;
    }
    updatePosition();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, updatePosition, ...repositionDeps]);

  useEffect(() => {
    if (!open || typeof window === "undefined" || typeof document === "undefined") {
      return;
    }

    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (triggerRef.current?.contains(target)) return;
      if (popoverRef.current?.contains(target)) return;
      onOpenChangeRef.current(false);
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onOpenChangeRef.current(false);
        if (restoreFocusOnEscape) {
          triggerRef.current?.focus();
        }
      }
    };

    const handleReposition = () => {
      updatePosition();
    };

    document.addEventListener("pointerdown", handlePointerDown, true);
    window.addEventListener("keydown", handleKeyDown, true);
    window.addEventListener("scroll", handleReposition, true);
    window.addEventListener("resize", handleReposition);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown, true);
      window.removeEventListener("keydown", handleKeyDown, true);
      window.removeEventListener("scroll", handleReposition, true);
      window.removeEventListener("resize", handleReposition);
    };
  }, [open, updatePosition, restoreFocusOnEscape]);

  return { triggerRef, popoverRef, position, updatePosition };
}
