import { AlertTriangle } from "lucide-react";
import {
  UI_BTN_COBALT_CLS,
  UI_BTN_GHOST_CLS,
  UI_BTN_SECONDARY_CLS,
} from "../common/FormControls";
import { ModalDialog } from "../common/ModalDialog";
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
    <ModalDialog
      open
      onClose={onCancel}
      layer="confirm"
      size="md"
      ariaLabelledBy="heading-migration-dialog-title"
      panelClassName="p-5 space-y-4 onedoc-modal-shadow"
    >
      <div className="flex items-start gap-3">
        <div className="w-9 h-9 rounded-lg bg-[#FEF3C7] border border-[#FDE68A] text-[#B45309] flex items-center justify-center shrink-0">
          <AlertTriangle className="w-4 h-4" strokeWidth={1.5} />
        </div>
        <div className="space-y-1 min-w-0">
          <h3
            id="heading-migration-dialog-title"
            className="text-sm font-semibold text-[#0F172A]"
          >
            {meta.title}
          </h3>
          <p className="text-xs text-[#475569] leading-relaxed">
            {meta.modalDesc}
          </p>
        </div>
      </div>

      <div className="p-2.5 rounded-lg bg-[#FAFBFC] border border-[rgba(15,23,42,0.06)] space-y-1">
        {meta.samples.map((sample) => (
          <div
            key={sample.id}
            className="text-[11px] text-[#475569] flex items-center gap-1.5 truncate"
          >
            <span className="text-[#94A3B8] truncate max-w-[44%]">
              {sample.before}
            </span>
            <span className="text-[#94A3B8] shrink-0">→</span>
            <span className="text-[#0F172A] font-medium truncate max-w-[48%]">
              {sample.after}
            </span>
          </div>
        ))}
      </div>

      <div className="flex items-center justify-end gap-2 pt-1">
        <button
          type="button"
          onClick={onCancel}
          className={UI_BTN_GHOST_CLS}
        >
          返回
        </button>
        <button
          type="button"
          onClick={() => onDecide("skip")}
          className={UI_BTN_SECONDARY_CLS}
        >
          {meta.skipModalLabel}
        </button>
        <button
          type="button"
          onClick={() => onDecide("apply")}
          className={UI_BTN_COBALT_CLS}
        >
          {meta.applyModalLabel}
        </button>
      </div>
    </ModalDialog>
  );
}
