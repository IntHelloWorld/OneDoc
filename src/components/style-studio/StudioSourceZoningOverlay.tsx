import { type MouseEvent as ReactMouseEvent, useEffect, useMemo, useRef, useState } from "react";
import { ListTree, Lock, RotateCcw, Scissors } from "lucide-react";
import type { LayoutMap } from "../../lib/pdf/layoutMap";
import type { StudioActiveSegment } from "../../lib/pdf/dualCompareSync";
import type { DocxBodyStructureReport, DocxCutBoundary } from "../../types/studioCompare";
import { clipToActiveSegment } from "./studioTrackModel";
import {
  STATIC_TOC_WARNING_MSG,
  resolveDragCutPreview,
  type DragCutPreviewResult,
} from "./studioZoningModel";
import type { StudioZoningController } from "./useStudioZoning";

export interface StudioSourceZoningOverlayProps {
  zoning: StudioZoningController;
  leftLayoutMap: LayoutMap;
  getScrollContainer: () => HTMLElement | null;
  onSelectSegment: (segment: StudioActiveSegment) => void;
  onPassThroughClick?: (clientX: number, clientY: number) => void;
}

interface CutPosition {
  cutIdx: number;
  ratio: number; // 0..1 normalized across full document
  viewportTopPct: number; // 0..100 inside current overlay box
  boundary?: DocxCutBoundary;
}

interface DragState {
  edge: "start" | "end";
  originCutIdx: number;
  previewCutIdx: number;
  preview: DragCutPreviewResult;
}

const EXCLUDED_OVERLAY_HATCH = {
  backgroundImage:
    "repeating-linear-gradient(-45deg, rgba(115,118,134,0.14), rgba(115,118,134,0.14) 5px, rgba(255,255,255,0.22) 5px, rgba(255,255,255,0.22) 10px)",
};

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function buildCutRatios(
  report: DocxBodyStructureReport,
  layoutMap: LayoutMap
): number[] {
  const n = Math.max(1, report.totalTopLevelChildren);
  const totalPages = Math.max(1, layoutMap.totalPages);
  const ratios: number[] = new Array(n + 1).fill(0);
  ratios[0] = 0;
  ratios[n] = 1;

  const lookupAnchor = (id: string) =>
    layoutMap.byBlockId?.get(id) ??
    layoutMap.anchors.find((a) => a.blockId === id);

  const known: Array<{ idx: number; ratio: number }> = [{ idx: 0, ratio: 0 }];
  for (let c = 1; c < n; c++) {
    const b = report.cutBoundaries[c];
    const anchor = b?.anchorBlockId
      ? lookupAnchor(b.anchorBlockId)
      : lookupAnchor(`odp${c}`);
    if (anchor) {
      const r = clamp01(((anchor.page - 1) + clamp01(anchor.yRatio)) / totalPages);
      known.push({ idx: c, ratio: r });
    }
  }
  known.push({ idx: n, ratio: 1 });

  for (let k = 0; k < known.length - 1; k++) {
    const a = known[k];
    const b = known[k + 1];
    const span = Math.max(1, b.idx - a.idx);
    for (let idx = a.idx; idx <= b.idx; idx++) {
      const t = (idx - a.idx) / span;
      ratios[idx] = clamp01(a.ratio + (b.ratio - a.ratio) * t);
    }
  }
  // Ensure strict monotonic order
  for (let idx = 1; idx <= n; idx++) {
    if (ratios[idx] < ratios[idx - 1]) {
      ratios[idx] = ratios[idx - 1];
    }
  }
  return ratios;
}

function measureMountedPageBoxes(
  sc: HTMLElement
): Map<number, { top: number; height: number }> {
  const pageBoxes = new Map<number, { top: number; height: number }>();
  const scRect = sc.getBoundingClientRect();
  const pageEls = sc.querySelectorAll<HTMLElement>(".page[data-page-number]");
  for (let i = 0; i < pageEls.length; i += 1) {
    const pageEl = pageEls[i];
    const pageNum = Number.parseInt(
      pageEl.getAttribute("data-page-number") ?? "",
      10
    );
    if (!Number.isFinite(pageNum) || pageNum < 1) continue;
    const rect = pageEl.getBoundingClientRect();
    if (rect.height > 0) {
      pageBoxes.set(pageNum, {
        top: rect.top - scRect.top + sc.scrollTop,
        height: rect.height,
      });
    }
  }
  return pageBoxes;
}

function buildCutPositions(
  report: DocxBodyStructureReport,
  layoutMap: LayoutMap,
  cutRatios: readonly number[],
  sc: HTMLElement | null
): CutPosition[] {
  const hasDomViewport = sc !== null && sc.clientHeight > 0;
  const pageBoxes = hasDomViewport && sc ? measureMountedPageBoxes(sc) : null;

  if (!hasDomViewport || !sc || !pageBoxes || pageBoxes.size === 0) {
    const hasScrollMetric =
      sc !== null && sc.scrollHeight > 0 && sc.clientHeight > 0;
    return cutRatios.map((ratio, cutIdx) => {
      let viewportTopPct = ratio * 100;
      if (hasScrollMetric && sc) {
        const docY = ratio * sc.scrollHeight;
        viewportTopPct = ((docY - sc.scrollTop) / sc.clientHeight) * 100;
      }
      return {
        cutIdx,
        ratio,
        viewportTopPct,
        boundary: report.cutBoundaries[cutIdx],
      };
    });
  }

  const n = Math.max(1, report.totalTopLevelChildren);
  const sortedPages = Array.from(pageBoxes.entries()).sort((a, b) => a[0] - b[0]);
  const firstPageBox = pageBoxes.get(1) ?? sortedPages[0][1];
  const lastPageBox =
    pageBoxes.get(Math.max(1, layoutMap.totalPages)) ??
    sortedPages[sortedPages.length - 1][1];

  const lookupAnchor = (id: string) =>
    layoutMap.byBlockId?.get(id) ??
    layoutMap.anchors.find((a) => a.blockId === id);

  const measureAnchorDocY = (id: string): number | null => {
    const anchor = lookupAnchor(id);
    if (!anchor) return null;
    const box = pageBoxes.get(anchor.page);
    if (!box) return null;
    return box.top + clamp01(anchor.yRatio) * box.height;
  };

  const b0 = report.cutBoundaries[0];
  const y0 = measureAnchorDocY(b0?.anchorBlockId ?? "odp0");
  const known: Array<{ idx: number; docY: number }> = [
    { idx: 0, docY: y0 ?? firstPageBox.top },
  ];

  for (let c = 1; c < n; c++) {
    const b = report.cutBoundaries[c];
    const docY = measureAnchorDocY(b?.anchorBlockId ?? `odp${c}`);
    if (docY !== null) {
      known.push({ idx: c, docY });
    }
  }
  known.push({ idx: n, docY: lastPageBox.top + lastPageBox.height });

  const docYs: number[] = new Array(n + 1).fill(0);
  for (let k = 0; k < known.length - 1; k++) {
    const a = known[k];
    const b = known[k + 1];
    const span = Math.max(1, b.idx - a.idx);
    for (let idx = a.idx; idx <= b.idx; idx++) {
      const t = (idx - a.idx) / span;
      docYs[idx] = a.docY + (b.docY - a.docY) * t;
    }
  }
  for (let idx = 1; idx <= n; idx++) {
    if (docYs[idx] < docYs[idx - 1]) {
      docYs[idx] = docYs[idx - 1];
    }
  }

  const totalHeight = Math.max(
    1,
    sc.scrollHeight,
    lastPageBox.top + lastPageBox.height
  );
  return docYs.map((docY, cutIdx) => ({
    cutIdx,
    ratio: clamp01(docY / totalHeight),
    viewportTopPct: ((docY - sc.scrollTop) / sc.clientHeight) * 100,
    boundary: report.cutBoundaries[cutIdx],
  }));
}

export function StudioSourceZoningOverlay({
  zoning,
  leftLayoutMap,
  getScrollContainer,
  onSelectSegment,
  onPassThroughClick,
}: StudioSourceZoningOverlayProps) {
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const [scrollTick, setScrollTick] = useState(0);
  const [dragState, setDragState] = useState<DragState | null>(null);
  const dragStateRef = useRef<DragState | null>(null);
  dragStateRef.current = dragState;
  const isDragging = dragState !== null;
  const report = zoning.report;

  useEffect(() => {
    const el = getScrollContainer();
    if (!el) return;
    const bump = () => setScrollTick((n) => n + 1);
    el.addEventListener("scroll", bump, { passive: true });
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(bump);
      ro.observe(el);
      if (el.firstElementChild instanceof HTMLElement) {
        ro.observe(el.firstElementChild);
      }
    }
    return () => {
      el.removeEventListener("scroll", bump);
      ro?.disconnect();
    };
  }, [getScrollContainer]);

  const cutRatios = useMemo(() => {
    if (!report || report.totalTopLevelChildren === 0) return [];
    return buildCutRatios(report, leftLayoutMap);
  }, [report, leftLayoutMap]);

  const cutPositions: CutPosition[] = useMemo(() => {
    if (!report || cutRatios.length === 0) return [];
    return buildCutPositions(report, leftLayoutMap, cutRatios, getScrollContainer());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [report, leftLayoutMap, cutRatios, getScrollContainer, scrollTick]);

  const handlePassThroughClick = (e: ReactMouseEvent<HTMLElement>) => {
    const target = e.target as HTMLElement | null;
    if (target?.closest('button, a, [role="slider"]')) return;
    onPassThroughClick?.(e.clientX, e.clientY);
  };

  useEffect(() => {
    if (!isDragging || !report || cutPositions.length === 0) return;

    const pickCutFromClientY = (clientY: number): number => {
      const box = overlayRef.current?.getBoundingClientRect();
      const fallback = dragStateRef.current?.previewCutIdx ?? 0;
      if (!box || box.height <= 0) return fallback;
      const pct = ((clientY - box.top) / box.height) * 100;

      // Magnetic snap to <w:sectPr> boundary within 12px
      const thresholdPct = (12 / box.height) * 100;
      for (const pos of cutPositions) {
        if (
          pos.boundary?.sectionBreakAtBoundary &&
          Math.abs(pos.viewportTopPct - pct) <= thresholdPct
        ) {
          return pos.cutIdx;
        }
      }

      let bestIdx = 0;
      let bestDist = Infinity;
      for (const pos of cutPositions) {
        const d = Math.abs(pos.viewportTopPct - pct);
        if (d < bestDist) {
          bestDist = d;
          bestIdx = pos.cutIdx;
        }
      }
      return bestIdx;
    };

    const onMouseMove = (e: MouseEvent) => {
      const active = dragStateRef.current;
      if (!active) return;
      const rawIdx = pickCutFromClientY(e.clientY);
      const maxCuts = report.totalTopLevelChildren;
      const curRange = zoning.selectedRange;
      const dragBounds =
        active.edge === "start"
          ? {
              minCut: 0,
              maxCut: Math.max(
                0,
                Math.min(maxCuts - 1, (curRange?.endChildIdxExclusive ?? maxCuts) - 1)
              ),
            }
          : {
              minCut: Math.min(maxCuts, Math.max(1, (curRange?.startChildIdx ?? 0) + 1)),
              maxCut: maxCuts,
            };
      const preview = resolveDragCutPreview(
        report,
        rawIdx,
        active.originCutIdx,
        dragBounds
      );
      const next: DragState = {
        ...active,
        previewCutIdx: preview.effectiveCutIdx,
        preview,
      };
      dragStateRef.current = next;
      setDragState(next);
    };

    const onMouseUp = () => {
      const current = dragStateRef.current;
      dragStateRef.current = null;
      setDragState(null);
      if (!current) return;
      const maxCuts = report.totalTopLevelChildren;
      const curRange = zoning.selectedRange;
      if (current.edge === "start") {
        const clamped = Math.max(
          0,
          Math.min(
            maxCuts - 1,
            (curRange?.endChildIdxExclusive ?? maxCuts) - 1,
            current.previewCutIdx
          )
        );
        zoning.setStartCut(clamped);
      } else {
        const clamped = Math.min(
          maxCuts,
          Math.max(1, (curRange?.startChildIdx ?? 0) + 1, current.previewCutIdx)
        );
        zoning.setEndCut(clamped);
      }
    };

    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", onMouseUp);
    return () => {
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", onMouseUp);
    };
  }, [isDragging, report, cutPositions, zoning]);

  if (!report || report.totalTopLevelChildren === 0 || cutPositions.length === 0) {
    return null;
  }

  const totalCuts = report.totalTopLevelChildren;

  return (
    <div
      ref={overlayRef}
      data-testid="studio-source-zoning-overlay"
      className="absolute inset-0 z-10 pointer-events-none overflow-hidden select-none"
    >
      {/* Segment state overlays (hatched excluded blocks & focus targets) */}
      {!zoning.styleOnly
        ? zoning.segments.map((seg) => {
            const topPos = cutPositions[seg.range.startChildIdx];
            const botPos = cutPositions[seg.range.endChildIdxExclusive];
            if (!topPos || !botPos) return null;
            const topPct = topPos.viewportTopPct;
            const heightPct = Math.max(2, botPos.viewportTopPct - topPct);
            const isExcluded = seg.zoneState === "excluded";
            const isSelected = zoning.selectedClipIds.includes(seg.id);

            return (
              <div
                key={seg.id}
                data-testid={`studio-a-segment-band-${seg.id}`}
                data-zone-state={seg.zoneState}
                style={{
                  top: `${topPct}%`,
                  height: `${heightPct}%`,
                  ...(isExcluded ? EXCLUDED_OVERLAY_HATCH : {}),
                }}
                onClick={(e) => {
                  zoning.selectClip(seg.id, {
                    shiftKey: e.shiftKey,
                    ctrlOrMetaKey: e.ctrlKey || e.metaKey,
                  });
                  onSelectSegment(
                    clipToActiveSegment({
                      id: seg.id,
                      title: seg.title,
                      previewText: seg.previewText,
                      kind: seg.kind,
                      zoneState: seg.zoneState,
                      sectionIndex: seg.sectionIndex,
                      startPage: 1,
                      endPage: 1,
                      pageSpan: 1,
                      heightPx: 54,
                      range: seg.range,
                      anchorBlockId: seg.anchorBlockId,
                      markedCount: 0,
                      pendingCount: 0,
                      subHeadings: [],
                    })
                  );
                }}
                className={`absolute left-1 right-1 rounded transition-colors ${
                  isExcluded
                    ? "border border-dashed border-[#94A3B8]/80 pointer-events-auto"
                    : isSelected
                      ? "border border-[#2563EB]/45 bg-[#2563EB]/[0.03]"
                      : "border border-transparent"
                }`}
              >
                {isExcluded ? (
                  <div className="px-2 py-1 flex items-center justify-between gap-1 bg-white/85 border-b border-dashed border-[#CBD5E1] text-[10px]">
                    <span className="inline-flex items-center gap-1 text-[#475569] font-medium truncate">
                      {seg.containsToc ? (
                        <ListTree className="w-3 h-3 text-[#D97706]" strokeWidth={1.5} />
                      ) : null}
                      <span>
                        已剔除 {seg.title}
                        {seg.containsToc ? " (建议转为 <od-toc/> 动态目录)" : ""}
                      </span>
                    </span>
                    <div className="flex items-center gap-1 shrink-0">
                      {seg.containsToc ? (
                        <button
                          type="button"
                          data-testid={`studio-a-toc-dynamic-${seg.id}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            zoning.includeTocRange(seg.range);
                          }}
                          className="px-1.5 py-0.5 rounded bg-[#D97706] text-white hover:bg-[#B45309] cursor-pointer"
                        >
                          转为 &lt;od-toc/&gt; 动态目录
                        </button>
                      ) : null}
                      <button
                        type="button"
                        data-testid={`studio-a-restore-${seg.id}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          zoning.restoreClip([seg.id]);
                        }}
                        className="px-1.5 py-0.5 rounded bg-white border border-[#93C5FD] text-[#1D4ED8] hover:bg-[#EFF6FF] cursor-pointer inline-flex items-center gap-0.5"
                      >
                        <RotateCcw className="w-2.5 h-2.5" strokeWidth={1.5} />
                        <span>恢复片段</span>
                      </button>
                    </div>
                  </div>
                ) : null}

                {seg.containsToc && seg.zoneState === "fixed" ? (
                  <div className="px-2 py-0.5 bg-[#FEF2F2]/90 border-b border-[#FECACA] text-[10px] text-[#991B1B] font-medium">
                    {STATIC_TOC_WARNING_MSG}
                  </div>
                ) : null}
              </div>
            );
          })
        : null}

      {/* Inter-paragraph boundaries, <w:sectPr> section bands, and protected tooltips */}
      {!zoning.styleOnly &&
        cutPositions.slice(1, totalCuts).map((pos) => {
          const bound = pos.boundary;
          if (!bound) return null;
          if (pos.viewportTopPct < -5 || pos.viewportTopPct > 105) return null;

          if (bound.sectionBreakAtBoundary && bound.allowed) {
            return (
              <div
                key={`sec-${pos.cutIdx}`}
                data-testid={`studio-a-sectpr-divider-${pos.cutIdx}`}
                style={{ top: `${pos.viewportTopPct}%` }}
                onClick={handlePassThroughClick}
                className="absolute left-2 right-2 -translate-y-1/2 flex items-center gap-1 pointer-events-auto cursor-pointer"
              >
                <div className="flex-1 h-[1.5px] bg-[#D97706]/70" />
                <span className="px-1.5 py-0.5 rounded-full bg-[#FFFBEB] border border-[#FCD34D] text-[9.5px] text-[#92400E] whitespace-nowrap shadow-xs">
                  分节符 第 {bound.sectionIndexAfter ?? ""} 节{" "}
                  {bound.sectionChangeSummary ?? ""}
                </span>
                <div className="flex-1 h-[1.5px] bg-[#D97706]/70" />
              </div>
            );
          }

          if (!bound.allowed) {
            return (
              <div
                key={`prot-${pos.cutIdx}`}
                data-testid={
                  bound.sectionBreakAtBoundary
                    ? `studio-a-sectpr-divider-${pos.cutIdx}`
                    : `studio-a-protected-cut-${pos.cutIdx}`
                }
                style={{ top: `${pos.viewportTopPct}%` }}
                onClick={handlePassThroughClick}
                title={`${bound.disabledReason ?? "受保护边界"}${bound.nearestLegalCutIndex !== undefined ? ` 最近合法切点 #${bound.nearestLegalCutIndex}` : ""}`}
                className="group absolute left-3 right-3 -translate-y-1/2 h-3 flex items-center justify-end pointer-events-auto cursor-pointer"
              >
                <div
                  className={`w-full border-t ${
                    bound.sectionBreakAtBoundary
                      ? "border-[#D97706]/70 border-dashed"
                      : "border-dotted border-[#CBD5E1]/60 group-hover:border-[#EF4444]/70"
                  }`}
                />
                {bound.sectionBreakAtBoundary ? (
                  <span className="mr-1 px-1.5 py-0 rounded-full bg-[#FFFBEB] border border-[#FCD34D] text-[9.5px] text-[#92400E] whitespace-nowrap">
                    分节符 第 {bound.sectionIndexAfter ?? ""} 节
                  </span>
                ) : null}
                <div
                  data-testid={
                    bound.sectionBreakAtBoundary
                      ? `studio-a-protected-cut-${pos.cutIdx}`
                      : undefined
                  }
                  className={`${
                    bound.sectionBreakAtBoundary ? "flex" : "hidden group-hover:flex"
                  } items-center gap-1 bg-white border border-[#FECACA] text-[#991B1B] text-[9.5px] px-1.5 py-0.5 rounded shadow-xs whitespace-nowrap`}
                >
                  <Lock className="w-2.5 h-2.5" strokeWidth={1.5} />
                  <span>{bound.disabledReason ?? "受保护边界不可拆"}</span>
                  {bound.nearestLegalCutIndex !== undefined ? (
                    <button
                      type="button"
                      data-testid={`studio-a-snap-legal-${pos.cutIdx}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        zoning.splitAtCut(pos.cutIdx, {
                          snapToNearestLegal: true,
                        });
                      }}
                      className="text-[#1D4ED8] underline cursor-pointer ml-0.5"
                    >
                      吸附到 #{bound.nearestLegalCutIndex}
                    </button>
                  ) : null}
                </div>
              </div>
            );
          }

          return (
            <div
              key={`cut-${pos.cutIdx}`}
              data-testid={`studio-a-cut-strip-${pos.cutIdx}`}
              style={{ top: `${pos.viewportTopPct}%` }}
              onClick={handlePassThroughClick}
              className="group absolute left-3 right-3 -translate-y-1/2 h-2.5 cursor-pointer flex items-center justify-center pointer-events-auto"
            >
              <div className="w-full h-px bg-transparent group-hover:bg-[#2563EB]/55 transition-colors" />
              <div className="opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity flex items-center gap-1 bg-white/95 border border-[#BFDBFE] rounded-full px-2 py-0.5 shadow-sm text-[10px]">
                <button
                  type="button"
                  data-testid={`studio-a-split-cut-${pos.cutIdx}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    zoning.splitAtCut(pos.cutIdx);
                  }}
                  className="inline-flex items-center gap-0.5 text-[#1D4ED8] hover:underline cursor-pointer whitespace-nowrap"
                >
                  <Scissors className="w-2.5 h-2.5" strokeWidth={1.5} />
                  <span>在此处拆分</span>
                </button>
                <span className="text-[#CBD5E1]">|</span>
                <button
                  type="button"
                  data-testid={`studio-a-start-cut-${pos.cutIdx}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    zoning.setStartCut(pos.cutIdx);
                  }}
                  className="text-[#334155] hover:text-[#1D4ED8] cursor-pointer whitespace-nowrap"
                >
                  从此段开始
                </button>
              </div>
            </div>
          );
        })}

      {/* Draggable start / end body boundary handles */}
      {!zoning.styleOnly && zoning.selectedRange ? (
        <>
          {cutPositions[zoning.selectedRange.startChildIdx] ? (
            <div
              role="slider"
              tabIndex={0}
              aria-label="拖拽调整正文起点"
              aria-valuemin={0}
              aria-valuemax={totalCuts - 1}
              aria-valuenow={zoning.selectedRange.startChildIdx}
              data-testid="studio-a-drag-handle-start"
              style={{
                top: `${cutPositions[zoning.selectedRange.startChildIdx].viewportTopPct}%`,
              }}
              onMouseDown={(e) => {
                e.preventDefault();
                const cur = zoning.selectedRange!.startChildIdx;
                setDragState({
                  edge: "start",
                  originCutIdx: cur,
                  previewCutIdx: cur,
                  preview: resolveDragCutPreview(report, cur, cur),
                });
              }}
              className="absolute left-1 right-1 -translate-y-1/2 h-2 border-t-2 border-[#2563EB] flex items-center justify-start pointer-events-auto cursor-ns-resize"
            >
              <span className="px-1.5 py-0 rounded bg-[#2563EB] text-white text-[9.5px] font-medium shadow-xs">
                正文起点 #{zoning.selectedRange.startChildIdx}
              </span>
            </div>
          ) : null}

          {cutPositions[zoning.selectedRange.endChildIdxExclusive] ? (
            <div
              role="slider"
              tabIndex={0}
              aria-label="拖拽调整正文终点"
              aria-valuemin={1}
              aria-valuemax={totalCuts}
              aria-valuenow={zoning.selectedRange.endChildIdxExclusive}
              data-testid="studio-a-drag-handle-end"
              style={{
                top: `${cutPositions[zoning.selectedRange.endChildIdxExclusive].viewportTopPct}%`,
              }}
              onMouseDown={(e) => {
                e.preventDefault();
                const cur = zoning.selectedRange!.endChildIdxExclusive;
                setDragState({
                  edge: "end",
                  originCutIdx: cur,
                  previewCutIdx: cur,
                  preview: resolveDragCutPreview(report, cur, cur),
                });
              }}
              className="absolute left-1 right-1 -translate-y-1/2 h-2 border-b-2 border-[#2563EB] flex items-center justify-end pointer-events-auto cursor-ns-resize"
            >
              <span className="px-1.5 py-0 rounded bg-[#2563EB] text-white text-[9.5px] font-medium shadow-xs">
                正文终点 #{zoning.selectedRange.endChildIdxExclusive}
              </span>
            </div>
          ) : null}
        </>
      ) : null}

      {/* Lightweight local drag preview overlay (no IPC until mouse-up) */}
      {dragState && cutPositions[dragState.previewCutIdx] ? (
        <div
          data-testid="studio-a-drag-preview-line"
          style={{
            top: `${cutPositions[dragState.previewCutIdx].viewportTopPct}%`,
          }}
          className="absolute left-0 right-0 -translate-y-1/2 border-t-2 border-dashed border-[#0F172A] z-20 flex justify-center pointer-events-none"
        >
          <span
            data-testid="studio-a-drag-preview-tooltip"
            className="mt-1 px-2 py-0.5 rounded bg-[#0F172A] text-white text-[10px] shadow-md whitespace-nowrap"
          >
            {dragState.preview.illegalReason
              ? dragState.preview.illegalReason
              : dragState.preview.sectionWarning
                ? dragState.preview.sectionWarning
                : `松手提交切点 #${dragState.previewCutIdx}`}
          </span>
        </div>
      ) : null}
    </div>
  );
}
