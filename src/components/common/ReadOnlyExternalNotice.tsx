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
  neutral: "bg-zinc-50 border-zinc-200/80 text-zinc-700",
  amber: "bg-amber-50/90 border-amber-200/85 text-amber-900",
  rose: "bg-rose-50/90 border-rose-200/85 text-rose-900",
};

const ICON_TONE_CLS: Record<NoticeTone, string> = {
  neutral: "bg-zinc-100 text-zinc-500",
  amber: "bg-amber-100/80 text-amber-600",
  rose: "bg-rose-100/80 text-rose-600",
};

function renderDefaultIcon(tone: NoticeTone, variant: NoticeVariant): ReactNode {
  if (tone === "amber" || tone === "rose") {
    return <AlertTriangle className="w-4 h-4 shrink-0" />;
  }
  return variant === "card" ? (
    <FileLock2 className="w-4 h-4 shrink-0" />
  ) : (
    <Info className="w-4 h-4 shrink-0" />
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
      className={`mx-3 my-4 p-4 rounded-xl border border-dashed border-zinc-200/90 bg-zinc-50/50 text-center space-y-2 ${
        className ?? ""
      }`}
    >
      <div
        className={`w-8 h-8 rounded-lg flex items-center justify-center mx-auto ${ICON_TONE_CLS[tone]}`}
      >
        {renderedIcon}
      </div>
      <p className="text-xs font-medium text-zinc-700">{title}</p>
      <p className="text-[11px] text-zinc-400 leading-relaxed">{description}</p>
      {action && <div className="pt-1 flex justify-center">{action}</div>}
    </div>
  );
}
