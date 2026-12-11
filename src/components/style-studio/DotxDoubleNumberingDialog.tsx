import { AlertTriangle } from "lucide-react";
import type { DotxTemplateEntry } from "../../types/style";
import {
  UI_BTN_COBALT_CLS,
  UI_BTN_GHOST_CLS,
  UI_BTN_SECONDARY_CLS,
} from "../common/FormControls";
import { ModalDialog } from "../common/ModalDialog";
import { buildDoubleNumberingComparisonTokens } from "./studioClaimModel";

export type DotxDoubleNumberingEntryLike = Pick<
  DotxTemplateEntry,
  "id" | "name" | "doubleNumbering"
>;

export interface DotxDoubleNumberingDialogProps {
  entry: DotxDoubleNumberingEntryLike | null;
  pendingActionLabel?: string;
  onCancel: () => void;
  onChoose: (templateId: string, mode: "native" | "suppress") => void;
  onInspectBatchClaim?: () => void;
}

export function DotxDoubleNumberingDialog({
  entry,
  pendingActionLabel,
  onCancel,
  onChoose,
  onInspectBatchClaim,
}: DotxDoubleNumberingDialogProps) {
  const report = entry?.doubleNumbering;
  if (!entry || !report?.hasNativeHeadingNumbering) return null;

  const comparison = buildDoubleNumberingComparisonTokens(report);
  const isConfirmed = report.severity === "confirmed";

  return (
    <ModalDialog
      open
      onClose={onCancel}
      layer="confirm"
      size="md"
      ariaLabelledBy="dotx-double-numbering-title"
      panelClassName="p-5 space-y-4 onedoc-modal-shadow"
    >
      <div
        data-testid="dotx-double-numbering-dialog"
        className="space-y-4"
      >
        <div className="flex items-start gap-3">
          <div
            className={`w-9 h-9 rounded-lg border flex items-center justify-center shrink-0 ${
              isConfirmed
                ? "bg-[#FEF2F2] border-[#FECACA] text-[#DC2626]"
                : "bg-[#FEF3C7] border-[#FDE68A] text-[#B45309]"
            }`}
          >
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
              {pendingActionLabel
                ? `执行「${pendingActionLabel}」前请先确认《${entry.name}》的编号策略，`
                : `母版《${entry.name}》的标题样式已绑定 Word 原生 `}
              {!pendingActionLabel ? (
                <>
                  <code className="font-mono text-[11px] bg-[#EEF1F5] text-[#0F172A] px-1 rounded">
                    w:numPr
                  </code>{" "}
                  编号；
                </>
              ) : null}
              为防止导出出现双重编号，请选择编号处理方式：
            </p>
          </div>
        </div>

        {(comparison.prefixToStrike ||
          comparison.actualCombinedPreview ||
          comparison.expectedHeading) && (
          <div
            data-testid="dotx-double-numbering-preview"
            className="rounded-xl bg-[#FEF2F2] border border-[#FECACA] p-3 space-y-1.5 text-xs"
          >
            <div className="text-[11px] font-medium text-[#B91C1C]">
              双编号冲突对比示例
            </div>
            {comparison.prefixToStrike ? (
              <div className="px-2.5 py-1.5 rounded-lg bg-white border border-[#FECACA] text-[#0F172A]">
                <del className="text-[#DC2626] line-through mr-1.5">
                  {comparison.prefixToStrike}
                </del>
                <span>{comparison.cleanHeading}</span>
              </div>
            ) : (
              <div className="px-2.5 py-1.5 rounded-lg bg-white border border-[#FECACA] space-y-1">
                {comparison.actualCombinedPreview ? (
                  <div className="text-[#DC2626]">
                    <span className="font-medium mr-1">冲突叠加：</span>
                    <del className="line-through">
                      {comparison.actualCombinedPreview}
                    </del>
                  </div>
                ) : null}
                {comparison.expectedHeading ? (
                  <div className="text-[#047857]">
                    <span className="font-medium mr-1">OneDoc 去重：</span>
                    <span>{comparison.expectedHeading}</span>
                  </div>
                ) : null}
              </div>
            )}
          </div>
        )}

        {report.affectedRoles.length > 0 && (
          <div className="rounded-xl bg-[#FAFBFC] border border-[rgba(15,23,42,0.06)] p-3 space-y-1.5 max-h-36 overflow-y-auto">
            {report.affectedRoles.map((hit) => (
              <div
                key={`${hit.role}-${hit.styleId}`}
                className="flex items-center justify-between text-xs text-[#0F172A] gap-2"
              >
                <span className="font-medium truncate">
                  {hit.role.toUpperCase()} ({hit.styleName || hit.styleId})
                </span>
                <span className="text-[11px] text-[#64748B] font-mono tabular-nums shrink-0">
                  {hit.sampleFormat || `numId=${hit.numId ?? "-"}`}
                  {hit.viaBasedOn ? ` (经 ${hit.viaBasedOn})` : ""}
                </span>
              </div>
            ))}
          </div>
        )}

        <div className="flex items-center justify-between gap-2 pt-1 flex-wrap">
          {onInspectBatchClaim ? (
            <button
              type="button"
              data-testid="double-numbering-inspect-claim-btn"
              onClick={onInspectBatchClaim}
              className={UI_BTN_GHOST_CLS}
            >
              打开批量认领检查
            </button>
          ) : (
            <span />
          )}

          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              data-testid="double-numbering-choose-suppress-btn"
              onClick={() => onChoose(entry.id, "suppress")}
              className={UI_BTN_SECONDARY_CLS}
            >
              用 OneDoc 编号
            </button>
            <button
              type="button"
              data-testid="double-numbering-choose-native-btn"
              onClick={() => onChoose(entry.id, "native")}
              className={UI_BTN_COBALT_CLS}
            >
              用模板编号
            </button>
          </div>
        </div>
      </div>
    </ModalDialog>
  );
}
