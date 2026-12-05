import type { ReactNode } from "react";
import { AlertTriangle, FileLock2, Info } from "lucide-react";

export type NoticeVariant = "card" | "banner";
export type NoticeTone = "neutral" | "amber" | "rose";

export interface ReadOnlyExternalNoticeProps {
  title: string;
  description: string;
  variant?: NoticeVariant;
  tone?: NoticeTone;
  icon?: ReactNode;
  action?: ReactNode;
  className?: string;
}

const BANNER_TONE_CLS: Record<NoticeTone, string> = {
  neutral: "bg-[#FAFBFC] border-[rgba(15,23,42,0.06)] text-[#475569]",
  amber: "bg-[#FEF3C7]/75 border-[#FDE68A] text-[#B45309]",
  rose: "bg-[#FDECEE] border-[#F5C2C8] text-[#C2253A]",
};

const ICON_TONE_CLS: Record<NoticeTone, string> = {
  neutral: "bg-[#EEF1F5] text-[#64748B]",
  amber: "bg-[#FEF3C7] text-[#B45309]",
  rose: "bg-[#FDECEE] text-[#C2253A]",
};

function renderDefaultIcon(tone: NoticeTone, variant: NoticeVariant): ReactNode {
  if (tone === "amber" || tone === "rose") {
    return <AlertTriangle className="w-4 h-4 shrink-0" strokeWidth={1.5} />;
  }
  return variant === "card" ? (
    <FileLock2 className="w-4 h-4 shrink-0" strokeWidth={1.5} />
  ) : (
    <Info className="w-4 h-4 shrink-0" strokeWidth={1.5} />
  );
}

/**
 * Pure presentational notice for read-only external files (.docx/.pdf) and
 * externally deleted/unsynced file banners. Zero store dependencies.
 */
export function ReadOnlyExternalNotice({
  title,
  description,
  variant = "card",
  tone = "neutral",
  icon,
  action,
  className,
}: ReadOnlyExternalNoticeProps) {
  const renderedIcon = icon ?? renderDefaultIcon(tone, variant);

  if (variant === "banner") {
    return (
      <div
        role="status"
        className={`flex items-center justify-between gap-3 px-3.5 py-2 border-b text-xs ${BANNER_TONE_CLS[tone]} ${
          className ?? ""
        }`}
      >
        <div className="flex items-start gap-2 min-w-0">
          <span className="mt-0.5 shrink-0">{renderedIcon}</span>
          <div className="min-w-0">
            <span className="font-medium">{title}</span>
            {description && (
              <span className="ml-1.5 opacity-85">{description}</span>
            )}
          </div>
        </div>
        {action && <div className="shrink-0">{action}</div>}
      </div>
    );
  }

  return (
    <div
      className={`mx-3 my-4 p-4 rounded-xl border border-dashed border-[rgba(15,23,42,0.10)] bg-[#FAFBFC] text-center space-y-2 ${
        className ?? ""
      }`}
    >
      <div
        className={`w-8 h-8 rounded-lg flex items-center justify-center mx-auto ${ICON_TONE_CLS[tone]}`}
      >
        {renderedIcon}
      </div>
      <p className="text-xs font-medium text-[#0F172A]">{title}</p>
      <p className="text-[11px] text-[#64748B] leading-relaxed">{description}</p>
      {action && <div className="pt-1 flex justify-center">{action}</div>}
    </div>
  );
}
