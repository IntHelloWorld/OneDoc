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
        className={`pointer-events-auto animate-toast-in flex items-center gap-2.5 pl-2.5 pr-2 py-2 rounded-xl bg-zinc-900/95 backdrop-blur-md text-zinc-50 border shadow-[0_12px_32px_-8px_rgba(15,23,42,0.35),0_1px_3px_rgba(15,23,42,0.2)] text-xs font-medium ${
          toast.type === "error"
            ? "border-rose-500/35"
            : toast.type === "success"
            ? "border-emerald-500/25"
            : "border-zinc-700/80"
        }`}
      >
        <span
          className={`w-5 h-5 rounded-full flex items-center justify-center shrink-0 ${
            toast.type === "success"
              ? "bg-emerald-500/15 text-emerald-400"
              : toast.type === "error"
              ? "bg-rose-500/15 text-rose-400"
              : "bg-indigo-500/20 text-indigo-300"
          }`}
        >
          {toast.type === "success" ? (
            <CheckCircle2 className="w-3.5 h-3.5" />
          ) : toast.type === "error" ? (
            <AlertCircle className="w-3.5 h-3.5" />
          ) : (
            <Info className="w-3.5 h-3.5" />
          )}
        </span>
        <span className="max-w-md truncate leading-snug text-zinc-100">
          {toast.text}
        </span>
        <button
          type="button"
          onClick={onDismiss}
          aria-label="关闭通知"
          className="ml-0.5 p-1 rounded-lg text-zinc-400 hover:text-white hover:bg-white/10 transition-colors cursor-pointer shrink-0"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
}
