import { ListTree, RotateCcw, SlidersHorizontal } from "lucide-react";
import type { StudioActiveSegment } from "../../lib/pdf/dualCompareSync";
import type { HeaderFooterConfig } from "../../types/style";
import type { StudioHeaderFooterSectionSummary } from "./studioTrackModel";
import { containsChild, describeIllegalCut, rangesOverlap, rebuiltToc } from "./studioRangeRules";
import { expandSelectedClipSegmentIds } from "./studioTrackModel";
import {
  STATIC_TOC_WARNING_MSG,
  type StudioZoneKind,
  type ZoningSegment,
} from "./studioZoningModel";
import type { StudioZoningController } from "./useStudioZoning";

export interface StudioSegmentFocusCardProps {
  zoning?: StudioZoningController;
  activeSegment: StudioActiveSegment | null;
  focusedHeaderSection: StudioHeaderFooterSectionSummary | null;
  headerFooter: HeaderFooterConfig;
  markedFieldCount: number;
  onInspectSource?: () => void;
  onEditHeaderFooter: () => void;
}

function resolveFocusedSegment(
  zoning: StudioZoningController | undefined,
  activeSegment: StudioActiveSegment | null
): ZoningSegment | null {
  if (!zoning || zoning.segments.length === 0) return null;
  const childIdx = zoning.selectedChildIdx;
  if (childIdx !== null) return zoning.segments.find(s => containsChild(s.range, childIdx)) ?? null;
  const primaryId = zoning.primarySelectedClipId ?? activeSegment?.id;
  if (primaryId) {
    const exact = zoning.segments.find((s) => s.id === primaryId);
    if (exact) return exact;
  }
  return null;
}

function resolveTargetSegmentIds(
  zoning: StudioZoningController,
  focused: ZoningSegment | null
): string[] {
  const baseIds =
    zoning.selectedClipIds.length > 1
      ? zoning.selectedClipIds
      : focused
        ? [focused.id]
        : [];
  if (baseIds.length === 0) return [];
  return expandSelectedClipSegmentIds(zoning.segments, baseIds, zoning.styleOnly);
}

export function StudioSegmentFocusCard({
  zoning,
  activeSegment,
  focusedHeaderSection,
  headerFooter,
  markedFieldCount,
  onInspectSource,
  onEditHeaderFooter,
}: StudioSegmentFocusCardProps) {
  const focusedSeg = focusedHeaderSection ? null : resolveFocusedSegment(zoning, activeSegment);

  if (!activeSegment && !focusedSeg && !focusedHeaderSection) {
    return null;
  }

  const focusedZoneState: StudioZoneKind = (() => {
    if (zoning?.styleOnly) return "excluded";
    if (focusedSeg) return focusedSeg.zoneState;
    return activeSegment?.excluded ? "excluded" : "fixed";
  })();

  const selectedCount = zoning?.selectedClipIds.length ?? 0;
  const child = !focusedHeaderSection && zoning?.selectedChildIdx != null
    ? zoning.report?.children[zoning.selectedChildIdx] : undefined;

  const rebuilt = focusedSeg?.containsToc && zoning?.report && !zoning.styleOnly
    ? rebuiltToc(zoning.report, zoning.selectedRange, zoning.excludedRanges)
    : undefined;
  const rebuilding = !!(rebuilt && focusedSeg && rangesOverlap(focusedSeg.range, rebuilt.range));
  const handleSetZone = (targetState: StudioZoneKind) => {
    if (!zoning) return;
    if (child) {
      zoning.setChildZoneState(child.childIdx, targetState);
      return;
    }
    const targetIds = resolveTargetSegmentIds(zoning, focusedSeg);
    if (targetIds.length === 0) return;

    if (
      targetState === "body" &&
      targetIds.length === 1 &&
      focusedSeg?.containsToc &&
      !rebuilding && !zoning.isTocIncluded(focusedSeg.range)
    ) {
      zoning.includeTocRange(focusedSeg.range);
      return;
    }
    zoning.setClipZoneState(targetIds, targetState);
  };

  return (
    <div
      data-testid="studio-segment-focus-card"
      className="rounded-xl border border-[rgba(15,23,42,0.08)] bg-white p-3 space-y-2.5"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="text-[12.5px] font-semibold text-[#0F172A] truncate flex items-center gap-1">
            {focusedSeg?.containsToc ? (
              <ListTree className="w-3.5 h-3.5 text-[#D97706] shrink-0" strokeWidth={1.5} />
            ) : null}
            <span className="truncate">
              {focusedHeaderSection
                ? `${focusedHeaderSection.label} 页眉与页脚`
                : selectedCount > 1
                  ? `已多选 ${selectedCount} 个结构片段`
                  : child ? child.previewText || `第 ${child.childIdx + 1} 块`
                  : activeSegment?.label ?? focusedSeg?.title ?? "当前片段"}
            </span>
          </div>
          <div className="text-[11px] text-[#64748B]">
            {focusedHeaderSection
              ? focusedHeaderSection.statusLabel
              : child ? `第 ${child.sectionIndex} 节  第 ${child.childIdx + 1} 块  ${child.kind === "table" ? "表格" : child.kind === "paragraph" ? "段落" : "结构块"}`
              : activeSegment?.startPage
                ? activeSegment.endPage &&
                  activeSegment.endPage > activeSegment.startPage
                  ? `第 ${activeSegment.startPage}–${activeSegment.endPage} 页`
                  : `第 ${activeSegment.startPage} 页`
                : "已选结构片段"}
          </div>
        </div>
        {onInspectSource && (
          <button type="button" data-testid="studio-show-source-format" onClick={onInspectSource}
            className="shrink-0 cursor-pointer text-xs font-medium text-blue-700 hover:underline">
            查看原文格式
          </button>
        )}
        {markedFieldCount > 0 ? (
          <span className="shrink-0 px-1.5 py-0.5 rounded-full bg-[#EFF6FF] text-[10.5px] text-[#1D4ED8] tabular-nums">
            已标 {markedFieldCount}
          </span>
        ) : null}
      </div>

      {focusedSeg &&
      (focusedSeg.sectionBreakAfter ||
        focusedSeg.sectionChangeSummary ||
        focusedSeg.pageNumberRestart !== undefined) ? (
        <div
          data-testid="studio-inspector-section-meta"
          className="px-2 py-1 rounded bg-[#F8FAFC] border border-[rgba(15,23,42,0.08)] text-[10.5px] text-[#475569]"
        >
          第 {focusedSeg.sectionIndex} 节{" "}
          {focusedSeg.sectionChangeSummary ??
            [
              focusedSeg.pageNumberFormat
                ? `页码格式 ${focusedSeg.pageNumberFormat}`
                : null,
              focusedSeg.pageNumberRestart !== undefined
                ? `第 ${focusedSeg.pageNumberRestart} 页重编`
                : null,
              focusedSeg.headerFooterChanged ? "独立页眉页脚" : null,
            ]
              .filter(Boolean)
              .join(" ")}
        </div>
      ) : null}

      {zoning?.report && focusedSeg && !focusedHeaderSection ? (
        <div className="space-y-2">
          <div
            data-testid="studio-segment-zone-control"
            className="grid grid-cols-3 p-0.5 rounded-lg bg-[#ECEEF1] border border-[rgba(15,23,42,0.08)] text-[11px]"
          >
            {(
              [
                { id: "fixed", label: "固定" },
                { id: "body", label: "正文" },
                { id: "excluded", label: "剔除" },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                data-testid={child && opt.id === "excluded" ? "studio-child-exclude" : undefined}
                type="button"
                aria-pressed={Boolean(zoning.selectedRange) && focusedZoneState === opt.id}
                onClick={() => handleSetZone(opt.id)}
                className={`py-1 rounded-md font-medium transition-colors cursor-pointer ${
                  zoning.selectedRange && focusedZoneState === opt.id
                    ? "bg-white text-[#0F172A] shadow-xs"
                    : "text-[#475569] hover:text-[#0F172A]"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {child && !zoning.styleOnly ? (
            <div data-testid="studio-focused-child" data-child-idx={child.childIdx} className="space-y-2 text-xs">
              {child.kind === "table" ? <p>划区整张表格生效，嵌套表格与单元格不能单独划分。</p> : null}
              {!child.anchorBlockId ? <p>此块没有独立的 PDF 定位点，请按文档结构选择。</p> : null}
              {child.fieldKeys?.length ? <p>涉及填写项 {child.fieldKeys.join("、")}</p> : null}
              {[child.childIdx, child.childIdx + 1].map(cut => zoning.report?.cutBoundaries[cut]?.allowed
                ? null : <p key={cut} className="text-amber-800">{describeIllegalCut(zoning.report!, cut)}</p>)}
              {focusedZoneState !== "excluded" ? (
                <div className="grid grid-cols-2 gap-2 text-slate-700">
                  <button type="button" className="py-1.5 border border-slate-200 rounded-md" data-testid="studio-child-start"
                    onClick={() => zoning.setStartChild(child.childIdx)}>设为起点</button>
                  <button type="button" className="py-1.5 border border-slate-200 rounded-md" data-testid="studio-child-end"
                    onClick={() => zoning.setEndChild(child.childIdx)}>设为终点</button>
                  <button type="button" className="col-span-2 text-blue-700" data-testid="studio-child-only"
                    onClick={() => zoning.applyRange({ startChildIdx: child.childIdx, endChildIdxExclusive: child.childIdx + 1 })}>
                    仅用此块作正文
                  </button>
                </div>
              ) : null}
            </div>
          ) : null}
          {rebuilding ? (
            <p className="rounded-lg bg-blue-50 p-2 text-xs text-blue-800">
              目录将在原位置按新文档标题重建。可在正文范围中查看旧条目的变更。
            </p>
          ) : focusedSeg.containsToc && !zoning.styleOnly ? (
            <div className="rounded-lg bg-[#FFFBEB] border border-[#FDE68A] p-2 space-y-1.5 text-[10.5px]">
              <div className="text-[#92400E] leading-snug">
                {focusedSeg.zoneState === "body"
                  ? "目录已纳入动态生成 (<od-toc/>)"
                  : focusedSeg.zoneState === "fixed"
                    ? STATIC_TOC_WARNING_MSG
                    : "检测到 Word 静态目录，建议转为 <od-toc/> 动态目录"}
              </div>
              <div className="flex items-center gap-1.5 flex-wrap">
                {focusedSeg.zoneState !== "body" ? (
                  <button
                    type="button"
                    data-testid="studio-inspector-toc-dynamic-btn"
                    onClick={() => zoning.includeTocRange(focusedSeg.range)}
                    className="px-2 py-0.5 rounded bg-[#D97706] text-white hover:bg-[#B45309] cursor-pointer"
                  >
                    转为 &lt;od-toc/&gt; 动态目录
                  </button>
                ) : null}
                {focusedSeg.zoneState !== "fixed" ? (
                  <button
                    type="button"
                    data-testid="studio-inspector-toc-static-btn"
                    onClick={() => zoning.preserveStaticToc([focusedSeg.id])}
                    className="px-2 py-0.5 rounded bg-white border border-[#FCD34D] text-[#92400E] hover:bg-[#FEF3C7] cursor-pointer"
                  >
                    保留静态目录
                  </button>
                ) : null}
              </div>
            </div>
          ) : null}

          <div className="flex items-center justify-between gap-2">
            {focusedZoneState === "excluded" && !zoning.styleOnly ? (
              <button
                type="button"
                data-testid={child ? "studio-child-restore" : "studio-inspector-restore-btn"}
                onClick={() =>
                  child ? zoning.setChildZoneState(child.childIdx, "fixed") : zoning.restoreClip(resolveTargetSegmentIds(zoning, focusedSeg))
                }
                className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-[#93C5FD] bg-[#EFF6FF] text-[#1D4ED8] text-[11px] font-medium hover:bg-[#DBEAFE] cursor-pointer"
              >
                <RotateCcw className="w-3 h-3" strokeWidth={1.5} />
                <span>恢复片段</span>
              </button>
            ) : (
              <span className="text-[10.5px] text-[#64748B]">
                快捷键 1 固定 2 正文 3 剔除
              </span>
            )}

            <button
              type="button"
              data-testid="studio-inspector-style-only-btn"
              aria-pressed={zoning.styleOnly}
              onClick={() => zoning.toggleStyleOnly()}
              className={`inline-flex items-center gap-1 px-2 py-1 rounded-md border text-[11px] font-medium cursor-pointer ${
                zoning.styleOnly
                  ? "bg-[#EFF6FF] border-[#93C5FD] text-[#1D4ED8]"
                  : "bg-white border-[rgba(15,23,42,0.12)] text-[#475569] hover:bg-[#F8FAFC]"
              }`}
            >
              <SlidersHorizontal className="w-3 h-3" strokeWidth={1.5} />
              <span>{zoning.styleOnly ? "已开启仅提取样式" : "仅提取样式"}</span>
            </button>
          </div>
        </div>
      ) : null}

      {focusedHeaderSection ? (
        <div className="pt-1 border-t border-[rgba(15,23,42,0.06)] flex items-center justify-between gap-2 text-[11px]">
          <span className="text-[#475569] truncate">
            {focusedHeaderSection.locked
              ? `${focusedHeaderSection.label} 已开启页眉页脚保护`
              : focusedHeaderSection.hfScopes?.[0]?.scopeLabel ??
                (headerFooter.showHeader
                  ? `页眉：${headerFooter.headerText || "已启用"}`
                  : "当前节未启用页眉")}
          </span>
          <button
            type="button"
            onClick={onEditHeaderFooter}
            className="text-[#2563EB] hover:underline shrink-0 cursor-pointer"
          >
            编辑页眉页脚
          </button>
        </div>
      ) : null}
    </div>
  );
}
