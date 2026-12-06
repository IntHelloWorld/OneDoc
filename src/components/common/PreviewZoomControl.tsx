import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { ChevronDown, Maximize2, ZoomIn, ZoomOut } from "lucide-react";
import { useAnchoredPopover } from "./useAnchoredPopover";

export interface PreviewZoomControlProps {
  zoom: number;
  minZoom: number;
  maxZoom: number;
  canFitWidth: boolean;
  inlineBreakpoint: "760" | "800";
  onZoomOut: () => void;
  onZoomReset: () => void;
  onZoomIn: () => void;
  onFitWidth: () => void;
}

const ZOOM_LAYOUT = {
  "760": {
    inlineBar: "hidden @min-[760px]:flex",
    compactTrigger: "inline-flex @min-[760px]:hidden",
    iconOnly: "@min-[630px]:hidden",
    compactLabel: "hidden @min-[630px]:inline",
    compactPadding: "px-1.5 @min-[630px]:px-2",
  },
  "800": {
    inlineBar: "hidden @min-[800px]:flex",
    compactTrigger: "inline-flex @min-[800px]:hidden",
    iconOnly: "@min-[670px]:hidden",
    compactLabel: "hidden @min-[670px]:inline",
    compactPadding: "px-1.5 @min-[670px]:px-2",
  },
} as const;

/**
 * Adaptive preview zoom control that renders an inline stepper bar when space
 * allows and degrades into a compact percentage pill or icon trigger with an
 * anchored popover on narrow panes so zoom actions remain accessible.
 */
export function PreviewZoomControl({
  zoom,
  minZoom,
  maxZoom,
  canFitWidth,
  inlineBreakpoint,
  onZoomOut,
  onZoomReset,
  onZoomIn,
  onFitWidth,
}: PreviewZoomControlProps) {
  const [open, setOpen] = useState(false);
  const layout = ZOOM_LAYOUT[inlineBreakpoint];
  const zoomPct = Math.round(zoom * 100);
  const canZoomOut = zoom > minZoom + 0.01;
  const canZoomIn = zoom < maxZoom - 0.01;

  const { triggerRef, popoverRef, position } =
    useAnchoredPopover<HTMLButtonElement>({
      open,
      onOpenChange: setOpen,
      estimatedWidth: 216,
      estimatedHeight: 114,
      align: "end",
      repositionDeps: [zoomPct, canFitWidth],
    });

  useEffect(() => {
    if (!open || typeof ResizeObserver === "undefined") return;
    const el = triggerRef.current;
    if (!el) return;
    const observer = new ResizeObserver(() => {
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) {
        setOpen(false);
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [open, triggerRef]);

  return (
    <>
      <div
        className={`${layout.inlineBar} items-center gap-0.5 bg-white border border-[rgba(15,23,42,0.08)] rounded-lg px-1 py-0.5 shrink-0`}
      >
        <button
          type="button"
          onClick={onZoomOut}
          disabled={!canZoomOut}
          title="缩小"
          className="p-1 rounded-md text-[#64748B] hover:text-[#0F172A] hover:bg-[#EEF1F5] disabled:opacity-35 transition-colors cursor-pointer"
        >
          <ZoomOut className="w-3.5 h-3.5" strokeWidth={1.5} />
        </button>
        <button
          type="button"
          onClick={onZoomReset}
          title="恢复 100% 缩放"
          className="px-1.5 text-[11px] font-medium text-[#475569] hover:text-[#0F172A] tabular-nums cursor-pointer"
        >
          {zoomPct}%
        </button>
        <button
          type="button"
          onClick={onZoomIn}
          disabled={!canZoomIn}
          title="放大"
          className="p-1 rounded-md text-[#64748B] hover:text-[#0F172A] hover:bg-[#EEF1F5] disabled:opacity-35 transition-colors cursor-pointer"
        >
          <ZoomIn className="w-3.5 h-3.5" strokeWidth={1.5} />
        </button>
        <button
          type="button"
          onClick={onFitWidth}
          disabled={!canFitWidth}
          title="适应宽度"
          className="p-1 rounded-md text-[#64748B] hover:text-[#0F172A] hover:bg-[#EEF1F5] disabled:opacity-35 transition-colors cursor-pointer"
        >
          <Maximize2 className="w-3 h-3" strokeWidth={1.5} />
        </button>
      </div>

      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-label="缩放控制"
        aria-haspopup="dialog"
        aria-expanded={open}
        title={`缩放控制（当前 ${zoomPct}%）`}
        className={`${layout.compactTrigger} items-center gap-1 py-1.5 ${layout.compactPadding} rounded-lg border text-[11px] font-medium whitespace-nowrap shrink-0 transition-colors duration-150 cursor-pointer ${
          open
            ? "bg-[#EFF6FF] text-[#1D4ED8] border-[#BFDBFE]"
            : "bg-white text-[#475569] hover:text-[#0F172A] hover:bg-[#EEF1F5] border-[rgba(15,23,42,0.08)]"
        }`}
      >
        <ZoomIn
          className={`w-3.5 h-3.5 shrink-0 ${layout.iconOnly}`}
          strokeWidth={1.5}
        />
        <span className={`${layout.compactLabel} tabular-nums`}>
          {zoomPct}%
        </span>
        <ChevronDown
          className={`w-3 h-3 opacity-75 shrink-0 ${layout.compactLabel}`}
          strokeWidth={1.5}
        />
      </button>

      {open &&
        position &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            ref={popoverRef}
            role="dialog"
            aria-label="页面缩放设置"
            data-tauri-drag-region="false"
            style={{
              position: "fixed",
              top: position.top,
              left: position.left,
              maxHeight: position.maxHeight,
            }}
            className="animate-float-in z-40 w-[216px] rounded-xl bg-white border border-[rgba(15,23,42,0.08)] onedoc-lens-elevation p-2 space-y-2 text-left"
          >
            <div className="flex items-center justify-between gap-1 bg-[#FAFBFC] border border-[rgba(15,23,42,0.06)] rounded-lg p-1">
              <button
                type="button"
                onClick={onZoomOut}
                disabled={!canZoomOut}
                aria-label="缩小"
                title="缩小"
                className="p-1.5 rounded-md text-[#475569] hover:text-[#0F172A] hover:bg-[#EEF1F5] disabled:opacity-35 transition-colors cursor-pointer"
              >
                <ZoomOut className="w-3.5 h-3.5" strokeWidth={1.5} />
              </button>
              <button
                type="button"
                onClick={onZoomReset}
                title="恢复 100% 缩放"
                className="flex-1 py-1 rounded-md text-xs font-medium text-[#0F172A] hover:bg-white tabular-nums transition-colors cursor-pointer"
              >
                {zoomPct}%
              </button>
              <button
                type="button"
                onClick={onZoomIn}
                disabled={!canZoomIn}
                aria-label="放大"
                title="放大"
                className="p-1.5 rounded-md text-[#475569] hover:text-[#0F172A] hover:bg-[#EEF1F5] disabled:opacity-35 transition-colors cursor-pointer"
              >
                <ZoomIn className="w-3.5 h-3.5" strokeWidth={1.5} />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={() => {
                  onZoomReset();
                  setOpen(false);
                }}
                className="inline-flex items-center justify-center px-2 py-1.5 rounded-lg text-[11px] font-medium text-[#0F172A] bg-[#FAFBFC] hover:bg-[#EEF1F5] border border-[rgba(15,23,42,0.08)] transition-colors cursor-pointer"
              >
                重置 100%
              </button>
              <button
                type="button"
                disabled={!canFitWidth}
                onClick={() => {
                  onFitWidth();
                  setOpen(false);
                }}
                className="inline-flex items-center justify-center gap-1 px-2 py-1.5 rounded-lg text-[11px] font-medium text-[#0F172A] bg-[#FAFBFC] hover:bg-[#EEF1F5] border border-[rgba(15,23,42,0.08)] disabled:opacity-40 disabled:pointer-events-none transition-colors cursor-pointer"
              >
                <Maximize2 className="w-3 h-3 shrink-0" strokeWidth={1.5} />
                <span>适应宽度</span>
              </button>
            </div>
          </div>,
          document.body
        )}
    </>
  );
}
