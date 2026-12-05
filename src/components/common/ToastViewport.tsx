import { AlertCircle, CheckCircle2, Info, X } from "lucide-react";

export type ToastKind = "info" | "success" | "error";

export interface ToastNotice {
  id: string;
  type: ToastKind;
  text: string;
}

export interface ToastViewportProps {
  toast: ToastNotice | null;
  onDismiss: () => void;
  className?: string;
}

/**
 * Pure global toast notification viewport. Receives toast state & dismiss callback
 * purely via props (zero store dependencies).
 */
export function ToastViewport({
  toast,
  onDismiss,
  className,
}: ToastViewportProps) {
  if (!toast) return null;

  return (
    <div
      key={toast.id}
      role="status"
      aria-live="polite"
      className={`no-print fixed bottom-10 left-1/2 -translate-x-1/2 z-[60] pointer-events-none px-4 max-w-[92vw] ${
        className ?? ""
      }`}
    >
      <div
        className={`pointer-events-auto animate-toast-in flex items-center gap-2.5 pl-2.5 pr-2 py-2 rounded-xl bg-white text-[#0F172A] border shadow-[0_4px_16px_-2px_rgba(15,23,42,0.10),0_12px_28px_-8px_rgba(15,23,42,0.12)] text-xs font-medium ${
          toast.type === "error"
            ? "border-[#C2253A]/20"
            : toast.type === "success"
            ? "border-[#0E7A5F]/20"
            : "border-[rgba(15,23,42,0.08)]"
        }`}
      >
        <span
          className={`w-5 h-5 rounded-full flex items-center justify-center shrink-0 ${
            toast.type === "success"
              ? "bg-[#E3F6EF] text-[#0E7A5F]"
              : toast.type === "error"
              ? "bg-[#FDECEE] text-[#C2253A]"
              : "bg-[#EFF6FF] text-[#2563EB]"
          }`}
        >
          {toast.type === "success" ? (
            <CheckCircle2 className="w-3.5 h-3.5" strokeWidth={1.5} />
          ) : toast.type === "error" ? (
            <AlertCircle className="w-3.5 h-3.5" strokeWidth={1.5} />
          ) : (
            <Info className="w-3.5 h-3.5" strokeWidth={1.5} />
          )}
        </span>
        <span className="max-w-md truncate leading-snug text-[#0F172A]">
          {toast.text}
        </span>
        <button
          type="button"
          onClick={onDismiss}
          aria-label="关闭通知"
          className="ml-0.5 p-1 rounded-lg text-[#64748B] hover:text-[#0F172A] hover:bg-[#EEF1F5] transition-colors duration-150 cursor-pointer shrink-0"
        >
          <X className="w-3.5 h-3.5" strokeWidth={1.5} />
        </button>
      </div>
    </div>
  );
}
