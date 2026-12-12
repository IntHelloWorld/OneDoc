import { useEffect, useMemo, useState } from "react";
import { AlertTriangle, Check, GitCompareArrows, Layers, Loader2, ShieldAlert, X } from "lucide-react";
import { detectTemplateUpgradeConflicts } from "../../lib/style";
import { useAppStore } from "../../store/useAppStore";
import type { TemplateReloadDiff, TemplateSlotFlowMode, TemplateSlotKind } from "../../types/style";
import { UI_BTN_COBALT_CLS, UI_BTN_GHOST_CLS } from "../common/FormControls";
import { ModalDialog } from "../common/ModalDialog";

function formatSlotKindLabel(kind?: TemplateSlotKind): string {
  switch (kind) {
    case "bodyTag":
      return "独立正文控件边界";
    case "bodyPlaceholder":
      return "正文占位符边界";
    case "userSelectedRange":
      return "选区拆分边界";
    case "styleOnly":
      return "纯样式规范（无固定区）";
    default:
      return "未指定";
  }
}

function formatFlowLabel(flow?: TemplateSlotFlowMode): string {
  if (flow === "independentPage") return "独立分页节";
  if (flow === "inlineFlow") return "与正文同节混排";
  return "无固定区";
}

/**
 * Mount-gated stacked confirmation dialog showing fixed-zone, style, field-schema,
 * and reuse-payload diffs returned by `reload_dotx_edit_copy`.
 */
export function TemplateUpgradeDiffModal() {
  const diff = useAppStore((s) => s.pendingTemplateReloadDiff);
  const styleStudioOpen = useAppStore((s) => s.styleStudioOpen);
  if (!diff || styleStudioOpen) return null;
  return <TemplateUpgradeDiffModalBody diff={diff} />;
}

function TemplateUpgradeDiffModalBody({ diff }: { diff: TemplateReloadDiff }) {
  const templateSnapshot = useAppStore((s) => s.templateSnapshot);
  const docOverrides = useAppStore((s) => s.docOverrides);
  const confirmDotxUpgradeDiff = useAppStore((s) => s.confirmDotxUpgradeDiff);
  const cancelPendingTemplateReload = useAppStore(
    (s) => s.cancelPendingTemplateReload
  );

  const [submitting, setSubmitting] = useState(false);
  const [resolutions, setResolutions] = useState<
    Record<string, "override" | "template">
  >({});

  const overrideConflicts = useMemo(
    () =>
      detectTemplateUpgradeConflicts(
        templateSnapshot,
        diff.candidateEntry.profile,
        docOverrides
      ),
    [templateSnapshot, diff.candidateEntry.profile, docOverrides]
  );

  useEffect(() => {
    const defaults: Record<string, "override" | "template"> = {};
    for (const c of overrideConflicts) {
      defaults[c.pointer] = "override";
    }
    setResolutions(defaults);
  }, [overrideConflicts]);

  const handleConfirm = async () => {
    if (submitting) return;
    setSubmitting(true);
    try {
      await confirmDotxUpgradeDiff(resolutions);
    } finally {
      setSubmitting(false);
    }
  };

  const handleCancel = () => {
    if (submitting) return;
    void cancelPendingTemplateReload();
  };

  const hasFieldChanges =
    diff.fieldDiff.added.length > 0 ||
    diff.fieldDiff.removed.length > 0 ||
    diff.fieldDiff.modified.length > 0;

  return (
    <ModalDialog
      open
      onClose={handleCancel}
      layer="stacked"
      size="lg"
      closeDisabled={submitting}
      ariaLabelledBy="template-upgrade-diff-title"
      panelClassName="flex flex-col max-h-[84vh] onedoc-modal-shadow"
    >
      <div
        data-testid="template-upgrade-diff-modal"
        className="flex flex-col flex-1 min-h-0"
      >
        <div className="px-5 py-3.5 border-b border-[rgba(15,23,42,0.06)] bg-[#FAFBFC] flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <GitCompareArrows className="w-4 h-4 text-[#2563EB] shrink-0" strokeWidth={1.6} />
            <div className="min-w-0">
              <h2
                id="template-upgrade-diff-title"
                className="text-sm font-semibold text-[#0F172A] truncate"
              >
                确认更新模板：{diff.candidateEntry.name}
              </h2>
              <p className="text-[11px] text-[#64748B] font-mono tabular-nums">
                快照 {diff.baseShellHash.slice(0, 12)} →{" "}
                {diff.candidateShellHash.slice(0, 12)}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleCancel}
            disabled={submitting}
            aria-label="关闭差异确认弹窗"
            className="p-1.5 rounded-lg text-[#64748B] hover:text-[#0F172A] hover:bg-[#EEF1F5] transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" strokeWidth={1.5} />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4 text-xs text-[#0F172A]">
          <div className="rounded-lg border border-[#BFDBFE] bg-[#EFF6FF]/70 px-3.5 py-2.5 text-[11.5px] text-[#1E3A8A] leading-relaxed">
            升级模板将更新本机模板库及新快照，但会
            <strong className="font-semibold">
              {" "}
              100% 保留当前文档的 OneDoc 可编辑正文与已填写的文档字段值
            </strong>
            ；未确认升级的已有文档仍按原钉死快照排版。
          </div>

          {diff.warnings.length > 0 && (
            <div className="rounded-lg border border-[#FDE68A] bg-[#FEF3C7]/70 px-3.5 py-2.5 space-y-1">
              <div className="flex items-center gap-1.5 font-semibold text-[#92400E]">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" strokeWidth={1.6} />
                <span>注意事项</span>
              </div>
              <ul className="list-disc pl-5 text-[11.5px] text-[#92400E] space-y-0.5">
                {diff.warnings.map((w, idx) => (
                  <li key={idx}>{w}</li>
                ))}
              </ul>
            </div>
          )}

          {/* Fixed Zones Diff */}
          <div className="rounded-xl border border-[rgba(15,23,42,0.08)] bg-white p-3.5 space-y-2">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-[#0F172A]">
                Word 原生固定区变更
              </span>
              <span className="text-[11px] text-[#64748B]">
                {diff.prefixChanged || diff.suffixChanged
                  ? "检测到固定区更新"
                  : "固定区版面无变更"}
              </span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11.5px]">
              <div className="px-2.5 py-2 rounded-lg bg-[#FAFBFC] border border-[rgba(15,23,42,0.06)]">
                <div className="font-medium text-[#334155]">
                  前置固定区：{diff.prefixChanged ? "已修改" : "无变更"}
                </div>
                <div className="text-[#64748B] mt-0.5">
                  排版模式：{formatFlowLabel(diff.prefixFlowBefore)} →{" "}
                  {formatFlowLabel(diff.prefixFlowAfter)}
                </div>
              </div>
              <div className="px-2.5 py-2 rounded-lg bg-[#FAFBFC] border border-[rgba(15,23,42,0.06)]">
                <div className="font-medium text-[#334155]">
                  后置固定区：{diff.suffixChanged ? "已修改" : "无变更"}
                </div>
                <div className="text-[#64748B] mt-0.5">
                  排版模式：{formatFlowLabel(diff.suffixFlowBefore)} →{" "}
                  {formatFlowLabel(diff.suffixFlowAfter)}
                </div>
              </div>
            </div>
            {diff.slotKindBefore !== diff.slotKindAfter && (
              <div className="text-[11px] text-[#B45309]">
                边界识别变化：{formatSlotKindLabel(diff.slotKindBefore)} →{" "}
                {formatSlotKindLabel(diff.slotKindAfter)}
              </div>
            )}
          </div>

          {/* Style Diff */}
          <div className="rounded-xl border border-[rgba(15,23,42,0.08)] bg-white p-3.5 space-y-2">
            <div className="font-semibold text-[#0F172A]">
              排版样式与角色映射变更
            </div>
            {diff.styleChanged && diff.styleDiffSummary.length > 0 ? (
              <ul className="list-disc pl-5 text-[11.5px] text-[#475569] space-y-0.5">
                {diff.styleDiffSummary.map((line, i) => (
                  <li key={i}>{line}</li>
                ))}
              </ul>
            ) : (
              <p className="text-[11.5px] text-[#64748B]">样式参数无变更</p>
            )}

            {overrideConflicts.length > 0 && (
              <div className="pt-2 border-t border-[rgba(15,23,42,0.06)] space-y-1.5">
                <div className="text-[11px] font-medium text-[#1D4ED8]">
                  当前文档有 {overrideConflicts.length} 项局部样式微调与新版本存在重叠：
                </div>
                {overrideConflicts.map((c) => (
                  <div
                    key={c.pointer}
                    className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-[#FAFBFC] border border-[rgba(15,23,42,0.06)]"
                  >
                    <span className="text-[11.5px] font-medium text-[#0F172A]">
                      {c.label}
                    </span>
                    <div className="inline-flex items-center bg-[#EEF1F5] p-0.5 rounded-lg shrink-0">
                      <button
                        type="button"
                        onClick={() =>
                          setResolutions((prev) => ({
                            ...prev,
                            [c.pointer]: "override",
                          }))
                        }
                        className={`px-2 py-0.5 rounded text-[10.5px] cursor-pointer ${
                          (resolutions[c.pointer] ?? "override") === "override"
                            ? "bg-white text-[#1D4ED8] font-medium shadow-2xs"
                            : "text-[#475569]"
                        }`}
                      >
                        保留本文档微调
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setResolutions((prev) => ({
                            ...prev,
                            [c.pointer]: "template",
                          }))
                        }
                        className={`px-2 py-0.5 rounded text-[10.5px] cursor-pointer ${
                          resolutions[c.pointer] === "template"
                            ? "bg-white text-[#0E7A5F] font-medium shadow-2xs"
                            : "text-[#475569]"
                        }`}
                      >
                        采用新模板值
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Document Fields Diff */}
          <div className="rounded-xl border border-[rgba(15,23,42,0.08)] bg-white p-3.5 space-y-2">
            <div className="font-semibold text-[#0F172A]">文档字段变化</div>
            {hasFieldChanges ? (
              <div className="space-y-1.5 text-[11.5px]">
                {diff.fieldDiff.added.length > 0 && (
                  <div className="text-[#0E7A5F]">
                    新增字段（{diff.fieldDiff.added.length}）：
                    {diff.fieldDiff.added.map((f) => f.label || f.key).join("、")}
                  </div>
                )}
                {diff.fieldDiff.removed.length > 0 && (
                  <div className="text-[#C2253A]">
                    移除字段（{diff.fieldDiff.removed.length}）：
                    {diff.fieldDiff.removed
                      .map((f) => f.label || f.key)
                      .join("、")}
                  </div>
                )}
                {diff.fieldDiff.modified.length > 0 && (
                  <div className="text-[#B45309]">
                    定义变更字段（{diff.fieldDiff.modified.length}）：
                    {diff.fieldDiff.modified
                      .map((m) => m.after.label || m.key)
                      .join("、")}
                  </div>
                )}
                {diff.fieldDiff.affectedFilledKeys.length > 0 && (
                  <div className="flex items-start gap-1.5 rounded-lg bg-[#FEF3C7]/80 px-2.5 py-1.5 text-[#92400E]">
                    <ShieldAlert className="w-3.5 h-3.5 shrink-0 mt-0.5" strokeWidth={1.6} />
                    <span>
                      受影响的已填写字段（升级后值保留，请复核）：
                      {diff.fieldDiff.affectedFilledKeys.join("、")}
                    </span>
                  </div>
                )}
              </div>
            ) : (
              <p className="text-[11.5px] text-[#64748B]">文档字段定义无变更</p>
            )}
          </div>

          {/* Initial Content & Snippets status */}
          {(diff.skeletonChanged || diff.snippetsChanged) && (
            <div className="rounded-xl border border-[rgba(15,23,42,0.08)] bg-white p-3.5 flex items-center gap-2 text-[11.5px] text-[#475569]">
              <Layers className="w-4 h-4 text-[#64748B] shrink-0" strokeWidth={1.5} />
              <span>
                {diff.skeletonChanged ? "「新建时的初始内容」已更新" : ""}
                {diff.skeletonChanged && diff.snippetsChanged ? "、" : ""}
                {diff.snippetsChanged ? "「常用内容」已更新" : ""}
              </span>
            </div>
          )}
        </div>

        <div className="px-5 py-3 border-t border-[rgba(15,23,42,0.06)] bg-[#FAFBFC] flex items-center justify-end gap-2 shrink-0">
          <button
            type="button"
            disabled={submitting}
            onClick={handleCancel}
            className={UI_BTN_GHOST_CLS}
          >
            取消升级
          </button>
          <button
            type="button"
            disabled={submitting}
            onClick={() => void handleConfirm()}
            className={`${UI_BTN_COBALT_CLS} px-4`}
          >
            {submitting ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" strokeWidth={1.5} />
            ) : (
              <Check className="w-3.5 h-3.5" strokeWidth={1.75} />
            )}
            <span>确认升级模板</span>
          </button>
        </div>
      </div>
    </ModalDialog>
  );
}
