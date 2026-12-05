import { AlertTriangle } from "lucide-react";
import type { DotxTemplateEntry } from "../../types/style";
import {
  UI_BTN_COBALT_CLS,
  UI_BTN_SECONDARY_CLS,
} from "../common/FormControls";
import { ModalDialog } from "../common/ModalDialog";

export interface DotxDoubleNumberingDialogProps {
  entry: DotxTemplateEntry | null;
  onCancel: () => void;
  onChoose: (templateId: string, mode: "native" | "suppress") => void;
}

export function DotxDoubleNumberingDialog({
  entry,
  onCancel,
  onChoose,
}: DotxDoubleNumberingDialogProps) {
  const report = entry?.doubleNumbering;
  if (!entry || !report?.hasNativeHeadingNumbering) return null;

  return (
    <ModalDialog
      open
      onClose={onCancel}
      layer="confirm"
      size="md"
      ariaLabelledBy="dotx-double-numbering-title"
      panelClassName="p-5 space-y-4 onedoc-modal-shadow"
    >
      <div className="flex items-start gap-3">
        <div className="w-9 h-9 rounded-lg bg-[#FEF3C7] border border-[#FDE68A] text-[#B45309] flex items-center justify-center shrink-0">
          <AlertTriangle className="w-4 h-4" strokeWidth={1.5} />
        </div>
        <div className="space-y-1.5 min-w-0">
          <h3
            id="dotx-double-numbering-title"
            className="text-sm font-semibold text-[#0F172A]"
          >
            检测到原生母版标题包含 Word 自动编号
          </h3>
          <p className="text-xs text-[#475569] leading-relaxed">
            母版《{entry.name}》的以下标题样式已绑定 Word 原生{" "}
            <code className="font-mono text-[11px] bg-[#EEF1F5] text-[#0F172A] px-1 rounded">
              w:numPr
            </code>{" "}
            编号；为防止导出出现“第1章 第1章”双重编号，请选择本母版的导出编号策略：
          </p>
        </div>
      </div>

      {report.affectedRoles.length > 0 && (
        <div className="rounded-xl bg-[#FAFBFC] border border-[rgba(15,23,42,0.06)] p-3 space-y-1.5 max-h-36 overflow-y-auto">
          {report.affectedRoles.map((hit) => (
            <div
              key={`${hit.role}-${hit.styleId}`}
              className="flex items-center justify-between text-xs text-[#0F172A]"
            >
              <span className="font-medium">
                {hit.role.toUpperCase()} · {hit.styleName || hit.styleId}
              </span>
              <span className="text-[11px] text-[#64748B] font-mono tabular-nums">
                {hit.sampleFormat || `numId=${hit.numId ?? "-"}`}
                {hit.viaBasedOn ? ` (经 ${hit.viaBasedOn})` : ""}
              </span>
            </div>
          ))}
        </div>
      )}

      <div className="flex items-center justify-end gap-2 pt-1 flex-wrap">
        <button
          type="button"
          onClick={() => onChoose(entry.id, "suppress")}
          className={UI_BTN_SECONDARY_CLS}
        >
          抑制母版编号（使用 OneDoc 编号）
        </button>
        <button
          type="button"
          onClick={() => onChoose(entry.id, "native")}
          className={UI_BTN_COBALT_CLS}
        >
          采用母版原生编号 (native)
        </button>
      </div>
    </ModalDialog>
  );
}
