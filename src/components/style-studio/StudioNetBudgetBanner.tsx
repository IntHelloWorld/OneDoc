import { AlertCircle, AlertTriangle } from "lucide-react";
import type { OdtplNetBudgetReport } from "../../types/style";

export interface StudioNetBudgetBannerProps {
  report: OdtplNetBudgetReport | null;
}

function formatMiB(bytes: number): string {
  return (bytes / (1024 * 1024)).toFixed(2);
}

function formatMediaNames(paths: readonly string[] | undefined): string {
  if (!paths || paths.length === 0) return "";
  return paths
    .slice(0, 3)
    .map((p) => p.split("/").pop() || p)
    .join("、");
}

export function StudioNetBudgetBanner({ report }: StudioNetBudgetBannerProps) {
  if (!report || report.status === "ok") {
    return null;
  }

  const isExceeded = report.status === "exceeded";
  const topMedia = formatMediaNames(report.largestMediaPaths);
  const maxMiB = Math.round(report.maxArchiveBytes / (1024 * 1024));

  return (
    <div
      data-testid="studio-net-budget-banner"
      data-budget-status={report.status}
      role={isExceeded ? "alert" : "status"}
      className={
        isExceeded
          ? "px-4 py-2 bg-[#FEF2F2] border-b border-[#FECACA] text-xs text-[#991B1B] flex items-start gap-2.5 shrink-0"
          : "px-4 py-2 bg-[#FFFBEB] border-b border-[#FDE68A] text-xs text-[#92400E] flex items-start gap-2.5 shrink-0"
      }
    >
      {isExceeded ? (
        <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-[#DC2626]" strokeWidth={1.75} />
      ) : (
        <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-[#D97706]" strokeWidth={1.75} />
      )}
      <div className="min-w-0 flex-1 space-y-0.5">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 font-medium">
          <span>
            {isExceeded
              ? "净模板 (.odtpl) 预算超限，保存时将被安全拦截"
              : "净模板 (.odtpl) 体积或文件数接近上限"}
          </span>
          <span className="tabular-nums opacity-90">
            压缩体积：{formatMiB(report.estimatedArchiveBytes)} / {maxMiB} MiB (
            {report.bytesRatioPercent.toFixed(1)}%)
          </span>
          <span className="tabular-nums opacity-90">
            归档条目：{report.estimatedEntryCount} / {report.maxEntryCount} 文件 (
            {report.entriesRatioPercent.toFixed(1)}%)
          </span>
          {topMedia ? (
            <span className="opacity-85">主要媒体：{topMedia}</span>
          ) : null}
        </div>
        {report.warnings.length > 0 ? (
          <div className="text-[11px] opacity-90 leading-relaxed">
            {report.warnings[0]}
          </div>
        ) : (
          <div className="text-[11px] opacity-85">
            建议：缩小固定区保留范围、将示例页划入正文替换区或切换为「仅提取样式」并清理固定区大图。
          </div>
        )}
      </div>
    </div>
  );
}
