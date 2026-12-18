import { Lock, RotateCcw } from "lucide-react";
import { positionAtCut, rangeBoxes, usePageGeometry, type SourceTargets } from "./studioSourceGeometry";
import { useStudioRangeDrag } from "./useStudioRangeDrag";
import type { StudioZoningController } from "./useStudioZoning";

export interface StudioSourceZoningOverlayProps {
  zoning: StudioZoningController;
  targets: SourceTargets;
  getScrollContainer: () => HTMLElement | null;
}

const hatch = "repeating-linear-gradient(135deg, rgb(100 116 139 / 17%) 0 2px, transparent 2px 7px)";

export function StudioSourceZoningOverlay({
  zoning, targets, getScrollContainer,
}: StudioSourceZoningOverlayProps) {
  const geometry = usePageGeometry(getScrollContainer);
  const { handlers, gesture, cut, preview } = useStudioRangeDrag(zoning, targets, geometry, getScrollContainer);
  const { selectedRange, selectedChildIdx, report, styleOnly } = zoning;
  if (!report) return null;

  const position = (index: number) => positionAtCut(geometry, targets, index);
  const visible = (top: number) => top >= 0 && top <= geometry.height;
  const tentative = preview && !preview.reason ? preview.range : selectedRange;
  const selected = selectedChildIdx === null ? undefined : report.children[selectedChildIdx];
  const focus = selected && position(selected.childIdx);
  const previewPoint = cut == null ? undefined : position(cut);
  const adjustable = !styleOnly && selectedRange && zoning.pendingStart === null && zoning.pendingEnd === null;

  return (
    <div data-testid="studio-source-zoning-overlay"
      className="pointer-events-none absolute inset-0 z-[2] select-none overflow-hidden">
      {!styleOnly && tentative && rangeBoxes(geometry, targets, tentative).map(({ page, ...box }) => (
        <div key={page} data-testid={`studio-a-body-page-${page}`} style={box}
          className="absolute border-l-[3px] border-blue-500 bg-blue-500/[0.07]" />
      ))}

      {!styleOnly && zoning.segments.filter(seg => seg.zoneState === "excluded").map(seg => {
        const anchor = position(seg.range.startChildIdx);
        return (
          <div key={seg.id} data-testid={`studio-a-segment-band-${seg.id}`}>
            {rangeBoxes(geometry, targets, seg.range).map(({ page, ...box }) => (
              <div key={page} className="absolute border-l-[3px] border-slate-500 bg-slate-400/10"
                style={{ ...box, backgroundImage: hatch }} />
            ))}
            {anchor && visible(anchor.top) && (
              <button type="button" data-testid={`studio-a-restore-${seg.id}`}
                className="pointer-events-auto absolute flex items-center gap-1 rounded border border-slate-300 bg-white px-1.5 py-1 text-[11px] text-slate-700 hover:bg-slate-100"
                style={{ top: anchor.top, left: Math.max(4, anchor.left) }}
                aria-label={`恢复${seg.title}`} onClick={() => zoning.restoreClip([seg.id])}>
                <RotateCcw className="h-3 w-3" /> 已排除 恢复
              </button>
            )}
          </div>
        );
      })}

      {selected && focus && (
        <div data-testid={`studio-a-focus-${selected.childIdx}`}>
          {rangeBoxes(geometry, targets, {
            startChildIdx: selected.childIdx, endChildIdxExclusive: selected.childIdx + 1,
          }).map(({ page, ...box }) => (
            <div key={page} className="absolute border border-blue-400 bg-blue-400/10" style={box} />
          ))}
          <div className="absolute border-t-2 border-blue-600" style={focus} />
        </div>
      )}

      {report.children.map(child => {
        const fields = child.fieldKeys;
        const anchor = position(child.childIdx);
        if (!anchor || !visible(anchor.top) || !fields?.length) return null;
        return (
          <span key={child.childIdx} data-testid={`studio-a-fields-${child.childIdx}`}
            className="absolute right-2 max-w-36 truncate rounded bg-violet-100 px-1.5 py-0.5 text-[10px] text-violet-800"
            style={{ top: anchor.top }}>字段 {fields.join("、")}</span>
        );
      })}

      {!styleOnly && report.cutBoundaries.map(boundary => {
        if (boundary.allowed && !boundary.sectionBreakAtBoundary) return null;
        const anchor = position(boundary.cutIdx);
        if (!anchor || !visible(anchor.top)) return null;
        return (
          <div key={boundary.cutIdx} style={anchor}
            data-testid={`studio-a-${boundary.sectionBreakAtBoundary ? "sectpr-divider" : "protected-cut"}-${boundary.cutIdx}`}
            className="absolute flex -translate-y-1/2 items-center gap-1 text-[10px] text-amber-900">
            <div className="grow border-t border-dashed border-amber-500" />
            <span className="flex items-center gap-1 rounded bg-amber-50 px-1 py-0.5">
              {!boundary.allowed && <Lock className="h-3 w-3" />}
              {boundary.sectionBreakAtBoundary && `分节符 第 ${boundary.sectionIndexAfter} 节 `}
              {boundary.allowed ? boundary.sectionChangeSummary : boundary.disabledReason ?? "不可拆分"}
            </span>
          </div>
        );
      })}

      {adjustable && (["start", "end"] as const).map(edge => {
        const start = edge === "start";
        const original = start ? selectedRange.startChildIdx : selectedRange.endChildIdxExclusive;
        if (!targets.cuts.has(original)) return null;
        const anchor = gesture?.edge === edge && previewPoint ? previewPoint : position(original);
        const current = gesture?.edge === edge && cut != null ? cut : original;
        const number = start ? current + 1 : current;
        const label = start ? "正文起点" : "正文终点";
        const inView = anchor && visible(anchor.top);
        // Keep the capturing element mounted while its original page scrolls out.
        return (
          <div key={edge} className="absolute inset-x-0"
            style={{ top: inView ? anchor.top : -80 }}>
            {anchor && <div className="absolute border-t-2 border-blue-600"
              style={{ left: anchor.left, width: anchor.width }} />}
            <button type="button" role="slider" aria-orientation="vertical"
              aria-label={label} aria-valuenow={current} aria-valuetext={`第 ${number} 块`}
              aria-valuemin={start ? 0 : selectedRange.startChildIdx + 1}
              aria-valuemax={start ? selectedRange.endChildIdxExclusive - 1 : report.totalTopLevelChildren}
              tabIndex={inView ? 0 : -1} data-testid={`studio-a-drag-handle-${edge}`}
              title="拖动或用方向键调整，松开确认，Esc 取消"
              className={`pointer-events-auto absolute -translate-y-1/2 cursor-ns-resize touch-none rounded bg-blue-700 px-2 py-1 text-[11px] font-medium text-white shadow-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-800 ${start ? "left-1" : "right-1"}`}
              {...handlers(edge)}>
              {label} {number}
            </button>
          </div>
        );
      })}

      {gesture && (
        <>
          {previewPoint && <div data-testid="studio-a-drag-preview-line" style={previewPoint}
            className={`absolute border-t-2 border-dashed ${preview?.reason ? "border-red-600" : "border-blue-600"}`} />}
          <div role="status" data-testid="studio-a-drag-preview-tooltip"
            className="absolute inset-x-4 bottom-6 mx-auto w-fit max-w-[90%] rounded bg-slate-900 px-3 py-1.5 text-[11px] leading-5 text-white shadow">
            {preview && cut != null ? (
              <>
                {gesture.edge === "start" ? `起点 第 ${cut + 1} 块` : `终点 第 ${cut} 块`}
                {preview.reason
                  ? ` ${preview.reason}`
                  : ` 正文第 ${preview.range.startChildIdx + 1}–${preview.range.endChildIdxExclusive} 块`}
                {preview.warning && ` ${preview.warning}`}
              </>
            ) : "没有可靠的边界，请在文档结构中选择"}
            {" Esc 取消"}
          </div>
        </>
      )}

      {!gesture && !styleOnly && selected && focus && visible(focus.top) && (
        <div className="absolute inset-x-2 bottom-2 mx-auto flex w-fit items-center gap-2 rounded-md border border-blue-200 bg-white px-2 py-1 text-[11px] text-slate-700 shadow">
          <span>第 {selected.childIdx + 1} 块{selected.kind === "table" && " 整表"}</span>
          <button type="button" className="pointer-events-auto rounded bg-blue-50 px-2 py-1 text-blue-800 hover:bg-blue-100"
            onClick={() => zoning.setStartChild(selected.childIdx)}>设为起点</button>
          <button type="button" className="pointer-events-auto rounded bg-blue-50 px-2 py-1 text-blue-800 hover:bg-blue-100"
            onClick={() => zoning.setEndChild(selected.childIdx)}>设为终点</button>
        </div>
      )}
    </div>
  );
}
