import { AlertTriangle, CheckCircle2, Layers, Unlink, X } from "lucide-react";
import type { AttachExemplarAlignmentReport } from "../../types/studioCompare";

export interface StudioAttachAlignmentBannerProps {
  visible: boolean;
  report: AttachExemplarAlignmentReport | null;
  aligning: boolean;
  error: string | null;
  sourceFilePath?: string | null;
  hasPool: boolean;
  onOpenBatchClaim?: () => void;
  onDetachExemplar: () => void;
  onDismiss: () => void;
}

function getBaseName(filePath?: string | null): string {
  if (!filePath) return "";
  const idx = Math.max(filePath.lastIndexOf("\\"), filePath.lastIndexOf("/"));
  return idx >= 0 ? filePath.slice(idx + 1) : filePath;
}

export function StudioAttachAlignmentBanner({
  visible,
  report,
  aligning,
  error,
  sourceFilePath,
  hasPool,
  onOpenBatchClaim,
  onDetachExemplar,
  onDismiss,
}: StudioAttachAlignmentBannerProps) {
  if (!visible && !aligning && !error) return null;

  const statusTone =
    report?.status === "aligned"
      ? {
          box: "bg-[#ECFDF5] border-[#A7F3D0] text-[#065F46]",
          pill: "bg-[#D1FAE5] text-[#065F46]",
          label: "结构完全对齐",
          icon: <CheckCircle2 className="w-3.5 h-3.5 text-[#0E7A5F] shrink-0" strokeWidth={1.75} />,
        }
      : report?.status === "divergent"
        ? {
            box: "bg-[#FFFBEB] border-[#FDE68A] text-[#92400E]",
            pill: "bg-[#FEF3C7] text-[#92400E]",
            label: "结构差异较大",
            icon: <AlertTriangle className="w-3.5 h-3.5 text-[#B45309] shrink-0" strokeWidth={1.75} />,
          }
        : {
            box: "bg-[#EFF6FF] border-[#BFDBFE] text-[#1E3A8A]",
            pill: "bg-[#DBEAFE] text-[#1D4ED8]",
            label: "部分差异待核对",
            icon: <AlertTriangle className="w-3.5 h-3.5 text-[#2563EB] shrink-0" strokeWidth={1.75} />,
          };

  const fileName = getBaseName(sourceFilePath);

  return (
    <div
      data-testid="studio-attach-alignment-banner"
      className={`px-4 py-2 border-b text-[11.5px] flex flex-wrap items-center justify-between gap-2 shrink-0 ${
        error ? "bg-[#FDECEE] border-[#F5C2C8] text-[#C2253A]" : statusTone.box
      }`}
    >
      <div className="flex flex-wrap items-center gap-2 min-w-0">
        {aligning ? (
          <span>{`正在比对参考范文「${fileName || "已选文档"}」的固定区锚点与样式手调…`}</span>
        ) : error ? (
          <span>{`参考范文对齐检查失败：${error}`}</span>
        ) : report ? (
          <>
            {statusTone.icon}
            <span className={`px-2 py-0.5 rounded-full text-[10.5px] font-semibold ${statusTone.pill}`}>
              {statusTone.label}
            </span>
            <span className="font-medium truncate max-w-[540px]" title={report.summary}>
              {report.summary}
            </span>
            <span className="rounded bg-white/80 px-1.5 py-0.5 text-[10.5px] tabular-nums">
              {`手调保留 ${report.preservedOverrideCount} 项`}
            </span>
            <span className="rounded bg-white/80 px-1.5 py-0.5 text-[10.5px] tabular-nums">
              {`字段保留 ${report.preservedFieldKeys?.length ?? 0} / 待核对 ${report.unmatchedFieldKeys?.length ?? 0}`}
            </span>
            <span className="text-[10.5px] opacity-85">
              仅临时会话挂载，保存仍执行净模板裁剪
            </span>
          </>
        ) : null}
      </div>

      <div className="flex items-center gap-1.5 shrink-0">
        {hasPool && onOpenBatchClaim ? (
          <button
            type="button"
            data-testid="studio-attach-open-claim-btn"
            onClick={onOpenBatchClaim}
            className="inline-flex items-center gap-1 h-6 px-2 rounded-md border border-current/25 bg-white/80 text-[11px] font-medium hover:bg-white cursor-pointer"
          >
            <Layers className="w-3 h-3" strokeWidth={1.6} />
            <span>打开样式认领</span>
          </button>
        ) : null}

        <button
          type="button"
          data-testid="studio-detach-exemplar-btn"
          onClick={onDetachExemplar}
          className="inline-flex items-center gap-1 h-6 px-2 rounded-md border border-current/25 bg-white/80 text-[11px] font-medium hover:bg-white cursor-pointer"
        >
          <Unlink className="w-3 h-3" strokeWidth={1.6} />
          <span>恢复单栏净模板</span>
        </button>

        {!aligning ? (
          <button
            type="button"
            aria-label="收起对齐提示"
            onClick={onDismiss}
            className="p-1 rounded hover:bg-black/5 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" strokeWidth={1.5} />
          </button>
        ) : null}
      </div>
    </div>
  );
}
