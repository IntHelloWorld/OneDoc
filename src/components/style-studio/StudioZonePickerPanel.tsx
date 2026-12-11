import { useState } from "react";
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Columns2,
  FileCode2,
  Layers,
  Loader2,
  Lock,
  Navigation,
  Sparkles,
} from "lucide-react";
import type {
  BodyChildRange,
  DocxBodyGroup,
  DocxBodyStructureReport,
} from "../../types/studioCompare";

export interface StudioZonePickerPanelProps {
  report: DocxBodyStructureReport | null;
  loading: boolean;
  error: string | null;
  styleOnly: boolean;
  selectedRange: BodyChildRange | null;
  boundaryNotice: string | null;
  onDismissBoundaryNotice: () => void;
  onToggleStyleOnly: () => void;
  onSetStartCut: (cutIdx: number) => void;
  onSetEndCut: (cutIdx: number) => void;
  onApplyGroupRange: (range: BodyChildRange) => void;
  onIncludeToc: (range: BodyChildRange) => void;
  isTocIncluded: (range: BodyChildRange) => boolean;
  onJumpToAnchor: (anchorBlockId?: string) => void;
  onSelectSegment?: (
    segment: import("../../lib/pdf/dualCompareSync").StudioActiveSegment
  ) => void;
}

const KIND_LABELS: Record<string, string> = {
  body_slot: "原插槽",
  toc: "目录 (TOC)",
  cover: "封面/前置",
  heading_section: "章节",
  page_section: "分页区",
  table: "表格",
  content: "段落",
};

function describeGroupZone(
  group: DocxBodyGroup,
  styleOnly: boolean,
  selectedRange: BodyChildRange | null
): { label: string; badgeClass: string } {
  if (styleOnly) {
    return {
      label: "仅样式参考",
      badgeClass: "bg-[#F1F5F9] text-[#475569] border-[#CBD5E1]",
    };
  }
  if (!selectedRange) {
    return {
      label: "自动判定",
      badgeClass: "bg-[#F1F5F9] text-[#475569] border-[#CBD5E1]",
    };
  }
  const gStart = group.range.startChildIdx;
  const gEnd = group.range.endChildIdxExclusive;
  if (gEnd <= selectedRange.startChildIdx) {
    return {
      label: "固定前置区",
      badgeClass: "bg-[#FEF3C7] text-[#B45309] border-[#FDE68A]",
    };
  }
  if (gStart >= selectedRange.endChildIdxExclusive) {
    return {
      label: "固定后缀区",
      badgeClass: "bg-[#FEF3C7] text-[#B45309] border-[#FDE68A]",
    };
  }
  return {
    label: "正文插槽（可写）",
    badgeClass: "bg-[#EFF6FF] text-[#1D4ED8] border-[#BFDBFE]",
  };
}

const MAX_INLINE_DISABLED_BOUNDARIES = 3;

export function StudioZonePickerPanel({
  report,
  loading,
  error,
  styleOnly,
  selectedRange,
  boundaryNotice,
  onDismissBoundaryNotice,
  onToggleStyleOnly,
  onSetStartCut,
  onSetEndCut,
  onApplyGroupRange,
  onIncludeToc,
  isTocIncluded,
  onJumpToAnchor,
  onSelectSegment,
}: StudioZonePickerPanelProps) {
  const [expanded, setExpanded] = useState(true);
  const [showAllDisabled, setShowAllDisabled] = useState(false);

  if (!loading && !error && !report) {
    return null;
  }

  const disabledBoundaries =
    report?.cutBoundaries.filter((b) => !b.allowed) ?? [];

  return (
    <div
      data-testid="studio-zone-picker-panel"
      className="border-b border-[rgba(15,23,42,0.08)] bg-[#FAFBFC] text-[11px] text-[#0F172A] shrink-0"
    >
      <div className="px-3 py-1.5 flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="inline-flex items-center gap-1 font-semibold text-[#0F172A] hover:text-[#1D4ED8] cursor-pointer"
          >
            <Layers className="w-3.5 h-3.5 text-[#2563EB]" strokeWidth={1.5} />
            <span>智能划区（固定版面 vs 正文插槽）</span>
            {expanded ? (
              <ChevronUp className="w-3.5 h-3.5" strokeWidth={1.5} />
            ) : (
              <ChevronDown className="w-3.5 h-3.5" strokeWidth={1.5} />
            )}
          </button>

          {loading && (
            <span className="inline-flex items-center gap-1 text-[#64748B]">
              <Loader2 className="w-3 h-3 animate-spin" strokeWidth={1.5} />
              <span>分析源文档结构中...</span>
            </span>
          )}

          {report && (
            <span className="text-[#475569] tabular-nums">
              {styleOnly
                ? "当前为仅样式模式（不保留源正文固定区）"
                : selectedRange
                ? `正文插槽：[${selectedRange.startChildIdx}, ${selectedRange.endChildIdxExclusive}) / 共 ${report.totalTopLevelChildren} 个顶层块`
                : `共 ${report.totalTopLevelChildren} 个顶层块`}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {report && (
            <button
              type="button"
              data-testid="studio-style-only-toggle"
              aria-pressed={styleOnly}
              onClick={onToggleStyleOnly}
              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border font-medium transition-colors cursor-pointer ${
                styleOnly
                  ? "bg-[#EFF6FF] text-[#1D4ED8] border-[#93C5FD]"
                  : "bg-white text-[#475569] border-[rgba(15,23,42,0.1)] hover:bg-[#F1F5F9]"
              }`}
            >
              <Sparkles className="w-3 h-3" strokeWidth={1.5} />
              <span>仅样式模式 (StyleOnly)</span>
            </button>
          )}
        </div>
      </div>

      {error && (
        <div
          role="alert"
          data-testid="studio-zone-error-banner"
          className="mx-3 mb-2 px-2.5 py-1.5 rounded bg-[#FDECEE] border border-[#F5C2C8] text-[#C2253A] flex items-center gap-1.5"
        >
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" strokeWidth={1.5} />
          <span>{error}</span>
        </div>
      )}

      {expanded && report && (
        <div className="px-3 pb-2.5 space-y-2 max-h-[210px] overflow-y-auto">
          {/* TOC recommendation notices */}
          {report.tocNotices.map((toc) => {
            const included = isTocIncluded(toc.range);
            return (
              <div
                key={`${toc.range.startChildIdx}-${toc.range.endChildIdxExclusive}`}
                data-testid="studio-stale-toc-notice"
                className="px-2.5 py-1.5 rounded-lg bg-[#FFFBEB] border border-[#FDE68A] text-[#92400E] flex items-center justify-between gap-2 flex-wrap"
              >
                <div className="flex items-center gap-1.5 min-w-0">
                  <AlertTriangle
                    className="w-3.5 h-3.5 shrink-0 text-[#D97706]"
                    strokeWidth={1.5}
                  />
                  <span>{toc.message}</span>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  {toc.anchorBlockId && (
                    <button
                      type="button"
                      onClick={() => onJumpToAnchor(toc.anchorBlockId)}
                      className="px-2 py-0.5 rounded bg-white border border-[#FCD34D] text-[10.5px] hover:bg-[#FEF3C7] cursor-pointer"
                    >
                      定位原文目录
                    </button>
                  )}
                  {included ? (
                    <span
                      data-testid="studio-toc-included-badge"
                      className="px-2 py-0.5 rounded bg-[#DCFCE7] border border-[#86EFAC] text-[#166534] font-medium"
                    >
                      已纳入正文区（&lt;od-toc/&gt; 自动重建）
                    </span>
                  ) : (
                    <button
                      type="button"
                      data-testid="studio-include-toc-btn"
                      onClick={() => onIncludeToc(toc.range)}
                      className="px-2 py-0.5 rounded bg-[#D97706] text-white font-medium hover:bg-[#B45309] cursor-pointer"
                    >
                      纳入正文区
                    </button>
                  )}
                </div>
              </div>
            );
          })}

          {boundaryNotice && (
            <div
              role="status"
              data-testid="studio-boundary-notice"
              className="px-2.5 py-1.5 rounded bg-[#FDECEE] border border-[#F5C2C8] text-[#C2253A] flex items-center justify-between gap-2"
            >
              <span>{boundaryNotice}</span>
              <button
                type="button"
                onClick={onDismissBoundaryNotice}
                className="underline cursor-pointer shrink-0"
              >
                关闭
              </button>
            </div>
          )}

          {/* Range boundary selectors & existing fields summary */}
          <div className="flex items-center justify-between gap-2 flex-wrap">
            {!styleOnly && report.totalTopLevelChildren > 0 && selectedRange && (
              <div className="flex items-center gap-2 flex-wrap">
                <label className="inline-flex items-center gap-1 text-[#475569]">
                  <span>正文起点：</span>
                  <select
                    aria-label="正文插槽起点边界"
                    value={selectedRange.startChildIdx}
                    onChange={(e) => onSetStartCut(Number(e.target.value))}
                    className="h-6 px-1.5 rounded border border-[rgba(15,23,42,0.12)] bg-white text-[#0F172A]"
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
                          {!b.allowed ? `（受限：${b.disabledReason}）` : ""}
                        </option>
                      ))}
                  </select>
                </label>

                <label className="inline-flex items-center gap-1 text-[#475569]">
                  <span>正文终点：</span>
                  <select
                    aria-label="正文插槽终点边界"
                    value={selectedRange.endChildIdxExclusive}
                    onChange={(e) => onSetEndCut(Number(e.target.value))}
                    className="h-6 px-1.5 rounded border border-[rgba(15,23,42,0.12)] bg-white text-[#0F172A]"
                  >
                    {report.cutBoundaries.slice(1).map((b) => (
                      <option
                        key={b.cutIdx}
                        value={b.cutIdx}
                        disabled={!b.allowed}
                        title={b.disabledReason}
                      >
                        #{b.cutIdx}
                        {!b.allowed ? `（受限：${b.disabledReason}）` : ""}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            )}

            {report.fieldsSummary.totalCount > 0 && (
              <div
                data-testid="studio-zone-fields-summary"
                className="flex items-center gap-1.5 flex-wrap text-[10.5px]"
              >
                <FileCode2
                  className="w-3.5 h-3.5 text-[#2563EB]"
                  strokeWidth={1.5}
                />
                <span className="text-[#475569]">识别字段：</span>
                {report.fieldsSummary.placeholderKeys.map((k) => (
                  <span
                    key={`ph-${k}`}
                    className="px-1.5 py-0.5 rounded bg-white border border-[rgba(15,23,42,0.1)] font-mono"
                  >
                    {`{{${k}}}`}
                  </span>
                ))}
                {report.fieldsSummary.docpropertyKeys.map((k) => (
                  <span
                    key={`dp-${k}`}
                    className="px-1.5 py-0.5 rounded bg-[#EFF6FF] border border-[#BFDBFE] text-[#1D4ED8]"
                  >
                    DOCPROPERTY:{k}
                  </span>
                ))}
                {report.fieldsSummary.corePropertyKeys.map((k) => (
                  <span
                    key={`cp-${k}`}
                    className="px-1.5 py-0.5 rounded bg-[#F1F5F9] border border-[#CBD5E1]"
                  >
                    {k}
                  </span>
                ))}
              </div>
            )}
          </div>

          {disabledBoundaries.length > 0 && (
            <div
              data-testid="studio-disabled-boundaries-summary"
              className="space-y-1 text-[10.5px] text-[#64748B]"
            >
              <div className="flex items-center gap-1.5 flex-wrap">
                <Lock className="w-3 h-3 shrink-0" strokeWidth={1.5} />
                <span>
                  受限切分点：
                  {(showAllDisabled
                    ? disabledBoundaries
                    : disabledBoundaries.slice(0, MAX_INLINE_DISABLED_BOUNDARIES)
                  )
                    .map((b) => `#${b.cutIdx}(${b.disabledReason})`)
                    .join("；")}
                  {disabledBoundaries.length > MAX_INLINE_DISABLED_BOUNDARIES &&
                    !showAllDisabled &&
                    ` 等共 ${disabledBoundaries.length} 处`}
                </span>
                {disabledBoundaries.length > MAX_INLINE_DISABLED_BOUNDARIES && (
                  <button
                    type="button"
                    data-testid="studio-disabled-boundaries-toggle"
                    onClick={() => setShowAllDisabled((v) => !v)}
                    className="px-1.5 py-0.5 rounded bg-white border border-[rgba(15,23,42,0.12)] text-[#1D4ED8] hover:bg-[#EFF6FF] cursor-pointer shrink-0"
                  >
                    {showAllDisabled ? "收起" : "展开全部"}
                  </button>
                )}
              </div>
              {showAllDisabled && (
                <div className="max-h-24 overflow-y-auto pl-4 text-[10px] text-[#64748B] leading-relaxed">
                  {disabledBoundaries
                    .map((b) => `#${b.cutIdx}(${b.disabledReason})`)
                    .join("；")}
                </div>
              )}
            </div>
          )}

          {/* Structure Group Cards (click to jump left source PDF via E03 LayoutMap) */}
          <div className="flex items-stretch gap-1.5 overflow-x-auto pb-0.5">
            {report.groups.map((group) => {
              const zoneMeta = describeGroupZone(group, styleOnly, selectedRange);
              return (
                <div
                  key={group.groupId}
                  data-testid={`studio-zone-group-${group.groupId}`}
                  className="min-w-[168px] max-w-[230px] shrink-0 rounded-lg bg-white border border-[rgba(15,23,42,0.08)] p-2 flex flex-col justify-between gap-1.5"
                >
                  <button
                    type="button"
                    onClick={() =>
                      onSelectSegment
                        ? onSelectSegment({
                            id: group.groupId,
                            label: group.title,
                            excluded:
                              styleOnly ||
                              (group.kind === "toc" && !isTocIncluded(group.range)),
                            sourceAnchorId: group.anchorBlockId,
                          })
                        : onJumpToAnchor(group.anchorBlockId)
                    }
                    title={
                      group.anchorBlockId
                        ? `点击跳转原稿 PDF 锚点 (${group.anchorBlockId})`
                        : group.title
                    }
                    className="text-left space-y-1 group cursor-pointer"
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="px-1.5 py-0.5 rounded bg-[#F1F5F9] text-[#334155] text-[10px] font-medium">
                        {KIND_LABELS[group.kind] ?? group.kind}
                      </span>
                      <span
                        className={`px-1.5 py-0.5 rounded border text-[10px] font-medium ${zoneMeta.badgeClass}`}
                      >
                        {zoneMeta.label}
                      </span>
                    </div>
                    <div className="font-semibold text-[#0F172A] truncate group-hover:text-[#1D4ED8] flex items-center gap-1">
                      <span className="truncate">{group.title}</span>
                      {group.anchorBlockId && (
                        <Navigation
                          className="w-3 h-3 shrink-0 opacity-65 group-hover:opacity-100"
                          strokeWidth={1.5}
                        />
                      )}
                    </div>
                  </button>

                  {!styleOnly && (
                    <div className="flex items-center justify-between gap-1 pt-1 border-t border-[rgba(15,23,42,0.05)]">
                      <button
                        type="button"
                        onClick={() => onSetStartCut(group.range.startChildIdx)}
                        className="text-[10px] text-[#2563EB] hover:underline cursor-pointer"
                      >
                        从此作正文
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          onApplyGroupRange(group.range)
                        }
                        className="inline-flex items-center gap-0.5 text-[10px] text-[#475569] hover:text-[#0F172A] cursor-pointer"
                      >
                        <Columns2 className="w-2.5 h-2.5" strokeWidth={1.5} />
                        <span>仅此块</span>
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          onSetEndCut(group.range.endChildIdxExclusive)
                        }
                        className="text-[10px] text-[#2563EB] hover:underline cursor-pointer"
                      >
                        到此结束
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
