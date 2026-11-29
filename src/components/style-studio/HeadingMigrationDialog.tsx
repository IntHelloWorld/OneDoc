import { AlertTriangle } from "lucide-react";
import type { MigrationPromptMeta } from "./styleStudioHelpers";

export interface HeadingMigrationDialogProps {
  open: boolean;
  meta: MigrationPromptMeta | null;
  onCancel: () => void;
  onDecide: (mode: "apply" | "skip") => void;
}

export function HeadingMigrationDialog({
  open,
  meta,
  onCancel,
  onDecide,
}: HeadingMigrationDialogProps) {
  if (!open || !meta) return null;

  return (
    <div
      onClick={(e) => {
        e.stopPropagation();
        onCancel();
      }}
      className="fixed inset-0 z-[60] bg-zinc-950/40 backdrop-blur-[1px] flex items-center justify-center p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md bg-white rounded-2xl border border-zinc-200/90 shadow-2xl p-5 space-y-4"
      >
        <div className="flex items-start gap-3">
          <div className="w-9 h-9 rounded-xl bg-amber-50 border border-amber-200/80 text-amber-600 flex items-center justify-center shrink-0">
            <AlertTriangle className="w-4 h-4" />
          </div>
          <div className="space-y-1 min-w-0">
            <h3 className="text-sm font-semibold text-zinc-900">
              {meta.title}
            </h3>
            <p className="text-xs text-zinc-500 leading-relaxed">
              {meta.modalDesc}
            </p>
          </div>
        </div>

        <div className="p-2.5 rounded-lg bg-zinc-50 border border-zinc-200/75 space-y-1">
          {meta.samples.map((sample) => (
            <div
              key={sample.id}
              className="text-[11px] text-zinc-600 flex items-center gap-1.5 truncate"
            >
              <span className="text-zinc-400 truncate max-w-[44%]">
                {sample.before}
              </span>
              <span className="text-zinc-400 shrink-0">→</span>
              <span className="text-zinc-900 font-medium truncate max-w-[48%]">
                {sample.after}
              </span>
            </div>
          ))}
        </div>

        <div className="flex items-center justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={onCancel}
            className="px-3 py-1.5 rounded-lg text-xs font-medium text-zinc-600 hover:text-zinc-900 hover:bg-zinc-100 transition-colors cursor-pointer"
          >
            返回
          </button>
          <button
            type="button"
            onClick={() => onDecide("skip")}
            className="px-3 py-1.5 rounded-lg text-xs font-medium bg-white hover:bg-zinc-100 text-zinc-700 border border-zinc-300/90 transition-colors cursor-pointer"
          >
            {meta.skipModalLabel}
          </button>
          <button
            type="button"
            onClick={() => onDecide("apply")}
            className="px-3.5 py-1.5 rounded-lg text-xs font-medium bg-zinc-900 hover:bg-zinc-800 text-white transition-colors cursor-pointer"
          >
            {meta.applyModalLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
