import { useState } from "react";
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Info,
  ShieldCheck,
} from "lucide-react";
import type { StudioConversionDiagnostic } from "../../types/studioCompare";

export interface StudioConversionDiagBarProps {
  diagnostics: StudioConversionDiagnostic[];
  sourceKind: string;
  dotxNormalizedInMemory: boolean;
  convertedFromLegacy: boolean;
  onJumpToAnchor?: (diag: StudioConversionDiagnostic) => void;
}

const CATEGORY_LABELS: Record<string, string> = {
  table_merge: "表格合并",
  image_fallback: "图片降级",
  direct_heading: "启发式标题",
  low_confidence_role: "低置信映射",
  toc_field: "目录重建",
  unsupported_construct: "复杂排版跳过",
};

export function StudioConversionDiagBar({
  diagnostics,
  sourceKind,
  dotxNormalizedInMemory,
  convertedFromLegacy,
  onJumpToAnchor,
}: StudioConversionDiagBarProps) {
  const [expanded, setExpanded] = useState(false);

  const warningCount = diagnostics.filter((d) => d.severity === "warning").length;
  const infoCount = diagnostics.length - warningCount;

  return (
    <div
      data-testid="studio-conversion-diag-bar"
      className="border-b border-[rgba(15,23,42,0.08)] bg-[#F8FAFC] shrink-0"
    >
      {/* Honest 1:1 Comparison Contract Header */}
      <div className="px-3 py-1.5 flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2 min-w-0">
          <ShieldCheck
            className="w-3.5 h-3.5 text-[#0E7A5F] shrink-0"
            strokeWidth={1.5}
          />
          <span
            data-testid="studio-honest-compare-contract"
            className="text-[11px] font-medium text-[#1E293B]"
          >
            诚实对比契约：同引擎下固定区（页眉页脚/封皮）追求像素级保真；正文区核对角色映射与实际转换输出
          </span>
          {dotxNormalizedInMemory && (
            <span className="px-1.5 py-0.5 rounded bg-[#EFF6FF] border border-[#BFDBFE] text-[10px] font-medium text-[#1D4ED8] whitespace-nowrap">
              .{sourceKind} 已内存规范渲染（原文件只读）
            </span>
          )}
          {convertedFromLegacy && (
            <span className="px-1.5 py-0.5 rounded bg-[#FEF3C7] border border-[#FDE68A] text-[10px] font-medium text-[#92400E] whitespace-nowrap">
              旧版 .{sourceKind} 已缓存转换
            </span>
          )}
        </div>

        <button
          type="button"
          data-testid="studio-diag-toggle-btn"
          onClick={() => setExpanded((prev) => !prev)}
          className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md border border-[rgba(15,23,42,0.10)] bg-white hover:bg-[#F1F5F9] text-[11px] font-medium text-[#334155] cursor-pointer whitespace-nowrap"
        >
          {warningCount > 0 ? (
            <AlertTriangle
              className="w-3 h-3 text-[#D97706] shrink-0"
              strokeWidth={1.5}
            />
          ) : (
            <Info className="w-3 h-3 text-[#2563EB] shrink-0" strokeWidth={1.5} />
          )}
          <span>
            正文转换损耗诊断：
            {diagnostics.length === 0
              ? "未发现转换损耗"
              : `${diagnostics.length} 项（${warningCount} 项注意 · ${infoCount} 项说明）`}
          </span>
          {diagnostics.length > 0 &&
            (expanded ? (
              <ChevronUp className="w-3 h-3" strokeWidth={1.5} />
            ) : (
              <ChevronDown className="w-3 h-3" strokeWidth={1.5} />
            ))}
        </button>
      </div>

      {/* Expandable Structured Loss Diagnostic Checklist */}
      {expanded && diagnostics.length > 0 && (
        <ul
          data-testid="studio-conversion-diag-list"
          className="px-3 pb-2 pt-1 space-y-1 max-h-40 overflow-y-auto border-t border-[rgba(15,23,42,0.06)] bg-white"
        >
          {diagnostics.map((diag, idx) => {
            const isWarn = diag.severity === "warning";
            const catLabel =
              CATEGORY_LABELS[diag.category] ?? diag.category;
            return (
              <li
                key={`${diag.code}-${idx}`}
                className="flex items-start justify-between gap-2 text-[11px] py-1 px-2 rounded border border-[rgba(15,23,42,0.06)] bg-[#FAFBFC]"
              >
                <div className="flex items-start gap-2 min-w-0">
                  <span
                    className={`px-1.5 py-0.5 rounded text-[10px] font-semibold shrink-0 ${
                      isWarn
                        ? "bg-[#FEF3C7] text-[#B45309] border border-[#FDE68A]"
                        : "bg-[#EFF6FF] text-[#1D4ED8] border border-[#BFDBFE]"
                    }`}
                  >
                    {catLabel}
                  </span>
                  <div className="min-w-0">
                    <div className="text-[#0F172A] leading-snug">
                      {diag.message}
                    </div>
                    {diag.detail && (
                      <div className="text-[10.5px] text-[#64748B] truncate mt-0.5">
                        示例：{diag.detail}
                      </div>
                    )}
                  </div>
                </div>
                {(diag.sourceBookmark || diag.blockId) && onJumpToAnchor && (
                  <button
                    type="button"
                    onClick={() => onJumpToAnchor(diag)}
                    className="px-1.5 py-0.5 rounded text-[10px] font-medium text-[#1D4ED8] hover:bg-[#EFF6FF] border border-[#BFDBFE] shrink-0 cursor-pointer"
                  >
                    定位对照
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
