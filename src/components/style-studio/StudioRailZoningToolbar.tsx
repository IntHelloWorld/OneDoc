import { useState } from "react";
import {
  AlertTriangle,
  FileCode2,
  Loader2,
  Lock,
  SlidersHorizontal,
} from "lucide-react";
import type { StudioZoneKind } from "./studioZoningModel";
import type { StudioZoningController } from "./useStudioZoning";

const MAX_INLINE_DISABLED_BOUNDARIES = 3;

export interface StudioRailZoningToolbarProps {
  zoning: StudioZoningController;
  selectedClipCount: number;
  selectedSegmentIds: string[];
  onJumpToAnchor?: (anchorBlockId?: string) => void;
}

export function StudioRailZoningToolbar({
  zoning,
  selectedClipCount,
  selectedSegmentIds,
  onJumpToAnchor,
}: StudioRailZoningToolbarProps) {
  const [showAllDisabled, setShowAllDisabled] = useState(false);
  const report = zoning.report;
  const disabledBoundaries = report?.cutBoundaries.filter((b) => !b.allowed) ?? [];

  const handleBatchZone = (zone: StudioZoneKind) => {
    if (selectedSegmentIds.length === 0) return;
    zoning.setClipZoneState(selectedSegmentIds, zone);
  };

  return (
    <div className="px-2.5 pb-2 space-y-1.5 shrink-0">
      {zoning.loading ? (
        <div className="flex items-center gap-1.5 text-[11px] text-[#64748B] px-1">
          <Loader2 className="w-3 h-3 animate-spin" strokeWidth={1.5} />
          <span>分析源文档结构中...</span>
        </div>
      ) : null}

      {zoning.error ? (
        <div
          role="alert"
          data-testid="studio-zone-error-banner"
          className="px-2 py-1 rounded bg-[#FDECEE] border border-[#F5C2C8] text-[10.5px] text-[#C2253A] flex items-center gap-1"
        >
          <AlertTriangle className="w-3 h-3 shrink-0" strokeWidth={1.5} />
          <span className="truncate">{zoning.error}</span>
        </div>
      ) : null}

      {report ? (
        <div className="flex items-center justify-between gap-1.5">
          <button
            type="button"
            data-testid="studio-style-only-toggle"
            aria-pressed={zoning.styleOnly}
            onClick={() => zoning.toggleStyleOnly()}
            title="一键清空模板内容，仅提取字体、段落与页面样式（空白正文槽）"
            className={`flex-1 inline-flex items-center justify-center gap-1 px-2 py-1 rounded-md border text-[10.5px] font-medium transition-colors cursor-pointer ${
              zoning.styleOnly
                ? "bg-[#EFF6FF] text-[#1D4ED8] border-[#93C5FD]"
                : "bg-white text-[#475569] border-[rgba(15,23,42,0.10)] hover:bg-[#F8FAFC]"
            }`}
          >
            <SlidersHorizontal className="w-3 h-3" strokeWidth={1.5} />
            <span>仅提取样式 (StyleOnly)</span>
          </button>
        </div>
      ) : null}

      {selectedClipCount > 1 && selectedSegmentIds.length > 0 ? (
        <div
          data-testid="studio-multi-select-bar"
          className="p-1.5 rounded-lg bg-[#EFF6FF] border border-[#93C5FD] space-y-1"
        >
          <div className="text-[10.5px] font-medium text-[#1E3A8A]">
            已选 {selectedClipCount} 个片段 批量设为
          </div>
          <div className="grid grid-cols-3 gap-1 text-[10.5px]">
            <button
              type="button"
              data-testid="studio-batch-zone-fixed"
              onClick={() => handleBatchZone("fixed")}
              className="py-0.5 rounded bg-white border border-amber-300 text-amber-900 hover:bg-amber-50 cursor-pointer"
            >
              固定
            </button>
            <button
              type="button"
              data-testid="studio-batch-zone-body"
              onClick={() => handleBatchZone("body")}
              className="py-0.5 rounded bg-[#2563EB] text-white hover:bg-[#1D4ED8] cursor-pointer"
            >
              正文
            </button>
            <button
              type="button"
              data-testid="studio-batch-zone-excluded"
              onClick={() => handleBatchZone("excluded")}
              className="py-0.5 rounded bg-white border border-slate-300 text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              剔除
            </button>
          </div>
        </div>
      ) : null}

      {!zoning.styleOnly &&
      report &&
      report.totalTopLevelChildren > 0 &&
      zoning.selectedRange ? (
        <div className="grid grid-cols-2 gap-1 text-[10.5px]">
          <label className="flex items-center gap-1 text-[#475569]">
            <span className="shrink-0">起点</span>
            <select
              aria-label="正文插槽起点边界"
              value={zoning.selectedRange.startChildIdx}
              onChange={(e) => zoning.setStartCut(Number(e.target.value))}
              style={{ paddingRight: "2rem" }}
              className="w-full h-6 pl-1.5 rounded-lg border border-[rgba(15,23,42,0.12)] bg-white text-[#0F172A] text-[10.5px]"
            >
              {report.cutBoundaries
                .slice(0, report.totalTopLevelChildren)
                .map((b) => (
                  <option
                    key={b.cutIdx}
                    value={b.cutIdx}
                    disabled={!b.allowed}
                    title={b.disabledReason}
                  >
                    #{b.cutIdx}
                    {!b.allowed ? `（${b.disabledReason}）` : ""}
                  </option>
                ))}
            </select>
          </label>

          <label className="flex items-center gap-1 text-[#475569]">
            <span className="shrink-0">终点</span>
            <select
              aria-label="正文插槽终点边界"
              value={zoning.selectedRange.endChildIdxExclusive}
              onChange={(e) => zoning.setEndCut(Number(e.target.value))}
              style={{ paddingRight: "2rem" }}
              className="w-full h-6 pl-1.5 rounded-lg border border-[rgba(15,23,42,0.12)] bg-white text-[#0F172A] text-[10.5px]"
            >
              {report.cutBoundaries.slice(1).map((b) => (
                <option
                  key={b.cutIdx}
                  value={b.cutIdx}
                  disabled={!b.allowed}
                  title={b.disabledReason}
                >
                  #{b.cutIdx}
                  {!b.allowed ? `（${b.disabledReason}）` : ""}
                </option>
              ))}
            </select>
          </label>
        </div>
      ) : null}

      {zoning.boundaryNotice ? (
        <div
          role="status"
          data-testid="studio-boundary-notice"
          className="px-2 py-1 rounded bg-[#FDECEE] border border-[#F5C2C8] text-[10.5px] text-[#C2253A] flex items-center justify-between gap-1"
        >
          <span className="leading-snug">{zoning.boundaryNotice}</span>
          <button
            type="button"
            onClick={zoning.clearBoundaryNotice}
            className="underline shrink-0 cursor-pointer"
          >
            关闭
          </button>
        </div>
      ) : null}

      {zoning.sectionWarning ? (
        <div
          role="status"
          data-testid="studio-section-warning-banner"
          className="px-2 py-1 rounded bg-[#FFFBEB] border border-[#FDE68A] text-[10.5px] text-[#92400E] flex items-center justify-between gap-1"
        >
          <span className="leading-snug">{zoning.sectionWarning}</span>
          <button
            type="button"
            onClick={zoning.clearSectionWarning}
            className="underline shrink-0 cursor-pointer"
          >
            关闭
          </button>
        </div>
      ) : null}

      {zoning.hasStaticTocWarning ? (
        <div
          role="status"
          data-testid="studio-static-toc-warning"
          className="px-2 py-1 rounded bg-[#FEF2F2] border border-[#FECACA] text-[10.5px] text-[#991B1B]"
        >
          {zoning.staticTocWarningText}
        </div>
      ) : null}

      {report?.tocNotices.map((toc) => {
        const included = zoning.isTocIncluded(toc.range);
        const matchingSegs = zoning.segments
          .filter(
            (s) =>
              s.containsToc &&
              s.range.startChildIdx < toc.range.endChildIdxExclusive &&
              toc.range.startChildIdx < s.range.endChildIdxExclusive
          )
          .map((s) => s.id);
        const keptStatic =
          !included &&
          matchingSegs.some(
            (id) =>
              zoning.segments.find((s) => s.id === id)?.zoneState === "fixed"
          );
        return (
          <div
            key={`${toc.range.startChildIdx}-${toc.range.endChildIdxExclusive}`}
            data-testid="studio-stale-toc-notice"
            className="px-2 py-1.5 rounded-lg bg-[#FFFBEB] border border-[#FDE68A] text-[10.5px] text-[#92400E] space-y-1"
          >
            <div className="leading-snug">{toc.message}</div>
            {keptStatic ? (
              <div className="text-[10px] text-[#991B1B] font-medium">
                {toc.staticWarning ?? zoning.staticTocWarningText}
              </div>
            ) : null}
            <div className="flex items-center gap-1 flex-wrap">
              {toc.anchorBlockId && onJumpToAnchor ? (
                <button
                  type="button"
                  onClick={() => onJumpToAnchor(toc.anchorBlockId)}
                  className="px-1.5 py-0.5 rounded bg-white border border-[#FCD34D] text-[10px] hover:bg-[#FEF3C7] cursor-pointer"
                >
                  定位原文目录
                </button>
              ) : null}
              {included ? (
                <span
                  data-testid="studio-toc-included-badge"
                  className="px-1.5 py-0.5 rounded bg-[#DCFCE7] border border-[#86EFAC] text-[#166534] text-[10px] font-medium"
                >
                  已纳入（&lt;od-toc/&gt;）
                </span>
              ) : (
                <>
                  <button
                    type="button"
                    data-testid="studio-include-toc-btn"
                    onClick={() => zoning.includeTocRange(toc.range)}
                    className="px-1.5 py-0.5 rounded bg-[#D97706] text-white text-[10px] font-medium hover:bg-[#B45309] cursor-pointer"
                  >
                    转为 &lt;od-toc/&gt; 动态目录
                  </button>
                  {matchingSegs.length > 0 && !keptStatic ? (
                    <button
                      type="button"
                      data-testid="studio-preserve-static-toc-btn"
                      onClick={() => zoning.preserveStaticToc(matchingSegs)}
                      className="px-1.5 py-0.5 rounded bg-white border border-[#FCD34D] text-[#92400E] text-[10px] hover:bg-[#FEF3C7] cursor-pointer"
                    >
                      保留静态目录
                    </button>
                  ) : null}
                </>
              )}
            </div>
          </div>
        );
      })}

      {report && report.fieldsSummary.totalCount > 0 ? (
        <div
          data-testid="studio-zone-fields-summary"
          className="flex items-center gap-1 flex-wrap text-[10px] text-[#475569]"
        >
          <FileCode2 className="w-3 h-3 text-[#2563EB] shrink-0" strokeWidth={1.5} />
          <span>字段:</span>
          {report.fieldsSummary.placeholderKeys.map((k) => (
            <span
              key={`ph-${k}`}
              className="px-1 py-0 rounded bg-white border border-[rgba(15,23,42,0.1)] font-mono"
            >
              {`{{${k}}}`}
            </span>
          ))}
          {report.fieldsSummary.docpropertyKeys.map((k) => (
            <span
              key={`dp-${k}`}
              className="px-1 py-0 rounded bg-[#EFF6FF] border border-[#BFDBFE] text-[#1D4ED8]"
            >
              {k}
            </span>
          ))}
        </div>
      ) : null}

      {disabledBoundaries.length > 0 ? (
        <div
          data-testid="studio-disabled-boundaries-summary"
          className="text-[10px] text-[#64748B] space-y-0.5"
        >
          <div className="flex items-center gap-1 flex-wrap">
            <Lock className="w-2.5 h-2.5 shrink-0" strokeWidth={1.5} />
            <span>
              受限切分点：
              {(showAllDisabled
                ? disabledBoundaries
                : disabledBoundaries.slice(0, MAX_INLINE_DISABLED_BOUNDARIES)
              )
                .map((b) =>
                  b.nearestLegalCutIndex !== undefined
                    ? `#${b.cutIdx}(${b.disabledReason} 最近合法 #${b.nearestLegalCutIndex})`
                    : `#${b.cutIdx}(${b.disabledReason})`
                )
                .join("；")}
              {disabledBoundaries.length > MAX_INLINE_DISABLED_BOUNDARIES &&
              !showAllDisabled
                ? ` 等共 ${disabledBoundaries.length} 处`
                : ""}
            </span>
            {disabledBoundaries.length > MAX_INLINE_DISABLED_BOUNDARIES ? (
              <button
                type="button"
                data-testid="studio-disabled-boundaries-toggle"
                onClick={() => setShowAllDisabled((v) => !v)}
                className="px-1 py-0 rounded bg-white border border-[rgba(15,23,42,0.12)] text-[#1D4ED8] cursor-pointer"
              >
                {showAllDisabled ? "收起" : "展开全部"}
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
