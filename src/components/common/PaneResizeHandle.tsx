import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";

export interface PaneResizeHandleProps {
  side: "left" | "right";
  ariaLabel: string;
  title?: string;
  value: number;
  min: number;
  max: number;
  onChange: (nextWidth: number) => void;
  onCommit?: () => void;
  onReset?: () => void;
}

/**
 * Zero-layout-footprint vertical resize separator with a 9px pointer hit zone,
 * subtle hover/active accent guide, double-click reset, and keyboard support.
 */
export function PaneResizeHandle({
  side,
  ariaLabel,
  title,
  value,
  min,
  max,
  onChange,
  onCommit,
  onReset,
}: PaneResizeHandleProps) {
  const [dragging, setDragging] = useState(false);
  const cleanupRef = useRef<(() => void) | null>(null);
  const onChangeRef = useRef(onChange);
  const onCommitRef = useRef(onCommit);
  onChangeRef.current = onChange;
  onCommitRef.current = onCommit;

  useEffect(() => {
    return () => {
      cleanupRef.current?.();
    };
  }, []);

  const direction = side === "left" ? 1 : -1;

  const handlePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    cleanupRef.current?.();

    const targetEl = e.currentTarget;
    try {
      targetEl.setPointerCapture?.(e.pointerId);
    } catch {
      // Ignore synthetic PointerEvents without active pointerId registration.
    }

    const startX = e.clientX;
    const startWidth = value;
    const boundMin = min;
    const boundMax = max;
    const prevCursor = document.body.style.cursor;
    const prevUserSelect = document.body.style.userSelect;
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    setDragging(true);

    let finished = false;
    const cleanup = (commit: boolean) => {
      if (finished) return;
      finished = true;
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerCancel);
      window.removeEventListener("blur", onWindowBlur);
      try {
        if (targetEl.hasPointerCapture?.(e.pointerId)) {
          targetEl.releasePointerCapture(e.pointerId);
        }
      } catch {
        // Ignore release errors when pointer capture was not active.
      }
      document.body.style.cursor = prevCursor;
      document.body.style.userSelect = prevUserSelect;
      cleanupRef.current = null;
      setDragging(false);
      if (commit) {
        onCommitRef.current?.();
      }
    };

    const onPointerMove = (ev: PointerEvent) => {
      const next = Math.round(
        Math.min(
          boundMax,
          Math.max(boundMin, startWidth + (ev.clientX - startX) * direction)
        )
      );
      onChangeRef.current(next);
    };

    const onPointerUp = () => cleanup(true);
    const onPointerCancel = () => cleanup(true);
    const onWindowBlur = () => cleanup(true);

    cleanupRef.current = () => cleanup(false);

    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerCancel);
    window.addEventListener("blur", onWindowBlur);
  };

  const handleKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault();
      const step = e.shiftKey ? 48 : 16;
      const sign = e.key === "ArrowRight" ? 1 : -1;
      const next = Math.round(
        Math.min(max, Math.max(min, value + sign * direction * step))
      );
      onChange(next);
      onCommit?.();
      return;
    }
    if (e.key === "Home") {
      e.preventDefault();
      onChange(min);
      onCommit?.();
      return;
    }
    if (e.key === "End") {
      e.preventDefault();
      onChange(max);
      onCommit?.();
      return;
    }
    if (e.key === "Enter" || e.key === "0") {
      e.preventDefault();
      onReset?.();
    }
  };

  return (
    <div className="no-print relative w-0 shrink-0 z-20 select-none">
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label={ariaLabel}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={Math.round(value)}
        tabIndex={0}
        title={title}
        onPointerDown={handlePointerDown}
        onDoubleClick={() => onReset?.()}
        onKeyDown={handleKeyDown}
        className="group absolute inset-y-0 -left-[4px] w-[9px] cursor-col-resize flex items-center justify-center focus-visible:outline-none"
      >
        <span
          aria-hidden="true"
          className={`w-[2px] h-full transition-colors duration-150 ${
            dragging
              ? "bg-[#2563EB] shadow-[0_0_0_2px_rgba(37,99,235,0.16)]"
              : "bg-transparent group-hover:bg-[#2563EB]/65 group-focus-visible:bg-[#2563EB]"
          }`}
        />
      </div>
    </div>
  );
}
