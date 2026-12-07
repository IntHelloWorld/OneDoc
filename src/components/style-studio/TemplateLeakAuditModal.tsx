import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  FileWarning,
  Image as ImageIcon,
  Loader2,
  Lock,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Wand2,
  X,
} from "lucide-react";
import { useAppStore } from "../../store/useAppStore";
import type { DocBlock } from "../../types/document";
import type {
  StudioZoneSelection,
  TemplateLeakAuditReport,
} from "../../types/style";
import {
  UI_BTN_COBALT_CLS,
  UI_BTN_GHOST_CLS,
  UI_BTN_SECONDARY_CLS,
  UI_INPUT_CLS,
} from "../common/FormControls";
import { ModalDialog } from "../common/ModalDialog";

export interface TemplateLeakAuditModalProps {
  open: boolean;
  intent: "inspect" | "save" | "export";
  templateId?: string;
  sourceOdPath?: string;
  sourceFilePath?: string;
  studioSessionId?: string;
  zoneSelection?: StudioZoneSelection;
  expectedShellHash?: string;
  expectedRevision?: string;
  draftSkeletonBlocks: readonly DocBlock[];
  hasNativeTemplate: boolean;
  onUpdateSkeletonBlocks: (next: DocBlock[]) => void;
  onEditFixedZonesInWord?: () => void;
  onAuditReportLoaded?: (report: TemplateLeakAuditReport) => void;
  onClose: () => void;
  onProceed: () => void;
}

const ZONE_LABELS: Record<"prefix" | "suffix" | "header" | "footer", string> = {
  prefix: "前置固定区",
  suffix: "后置固定区",
  header: "页眉",
  footer: "页脚",
};

function generalizeHeadingText(raw: string, index: number): string {
  const cleaned = raw
    .replace(/\d{4}[-年/.]\d{1,2}(?:[-月/.]\d{1,2}日?)?/g, "YYYY年MM月")
    .replace(/\d+(?:\.\d+)?/g, "X")
    .trim();
  if (!cleaned || cleaned === raw.trim()) {
    return `第 ${index + 1} 节 示例标题`;
  }
  return cleaned;
}

export function TemplateLeakAuditModal(props: TemplateLeakAuditModalProps) {
  if (!props.open) return null;
  return <TemplateLeakAuditModalBody {...props} />;
}

function TemplateLeakAuditModalBody({
  intent,
  templateId,
  sourceOdPath,
  sourceFilePath,
  studioSessionId,
  zoneSelection,
  expectedShellHash,
  expectedRevision,
  draftSkeletonBlocks,
  hasNativeTemplate,
  onUpdateSkeletonBlocks,
  onEditFixedZonesInWord,
  onAuditReportLoaded,
  onClose,
  onProceed,
}: TemplateLeakAuditModalProps) {
  const auditStudioTemplateLeak = useAppStore(
    (s) => s.auditStudioTemplateLeak
  );

  const [loading, setLoading] = useState(true);
  const [report, setReport] = useState<TemplateLeakAuditReport | null>(null);
  const [confirmed, setConfirmed] = useState(false);

  const runAudit = useCallback(async () => {
    setLoading(true);
    try {
      const skeletonBlocks = draftSkeletonBlocks.filter((b) => b.type === "heading");
      const res = await auditStudioTemplateLeak({
        ...(templateId ? { templateId } : {}),
        ...(sourceOdPath ? { sourceOdPath } : {}),
        ...(sourceFilePath ? { sourceFilePath } : {}),
        ...(studioSessionId ? { sessionId: studioSessionId } : {}),
        ...(zoneSelection ? { zoneSelection } : {}),
        ...(expectedShellHash ? { expectedShellHash } : {}),
        ...(expectedRevision ? { expectedRevision } : {}),
        ...(skeletonBlocks.length > 0
          ? { draftSkeleton: { version: 1, blocks: skeletonBlocks } }
          : {}),
      });
      setReport(res);
      if (res) {
        onAuditReportLoaded?.(res);
      }
    } finally {
      setLoading(false);
    }
  }, [
    auditStudioTemplateLeak,
    templateId,
    sourceOdPath,
    sourceFilePath,
    zoneSelection,
    expectedShellHash,
    expectedRevision,
    draftSkeletonBlocks,
    onAuditReportLoaded,
  ]);

  const zoneSig = JSON.stringify(zoneSelection ?? null);
  useEffect(() => {
    void runAudit();
    // Intentionally run on mount / target identity / zoneSelection change only so inline heading edits do not re-trigger fetch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [templateId, sourceOdPath, sourceFilePath, zoneSig]);

  const liveHeadings = draftSkeletonBlocks.filter(
    (b): b is Extract<DocBlock, { type: "heading" }> => b.type === "heading"
  );

  const hasRiskItems =
    (report?.fixedZoneTexts.length ?? 0) > 0 ||
    (report?.embeddedImages.length ?? 0) > 0 ||
    liveHeadings.length > 0 ||
    (report?.customProperties.length ?? 0) > 0 ||
    (report?.sanitizationNotices.length ?? 0) > 0;

  const canProceed =
    !loading && report !== null && (!hasRiskItems || confirmed);

  const handleHeadingEdit = (blockId: string, nextText: string) => {
    onUpdateSkeletonBlocks(
      draftSkeletonBlocks.map((b) =>
        b.id === blockId && b.type === "heading" ? { ...b, text: nextText } : b
      )
    );
  };

  const handleHeadingDelete = (blockId: string) => {
    onUpdateSkeletonBlocks(
      draftSkeletonBlocks.filter((b) => b.id !== blockId)
    );
  };

  return (
    <ModalDialog
      open
      onClose={onClose}
      layer="stacked"
      size="lg"
      closeDisabled={loading}
      ariaLabelledBy="leak-audit-modal-title"
      panelClassName="flex flex-col max-h-[86vh] onedoc-modal-shadow"
    >
      <div
        data-testid="template-leak-audit-modal"
        className="flex flex-col flex-1 min-h-0"
      >
        {/* Header */}
        <div className="px-5 py-3.5 border-b border-[rgba(15,23,42,0.06)] bg-[#FAFBFC] flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-[#EFF6FF] text-[#2563EB] flex items-center justify-center shrink-0">
              <ShieldCheck className="w-4 h-4" strokeWidth={1.5} />
            </div>
            <div className="min-w-0">
              <h2
                id="leak-audit-modal-title"
                className="text-sm font-semibold text-[#0F172A] truncate"
              >
                模板泄露检查与隐私核对
              </h2>
              <p className="text-[11px] text-[#64748B] truncate mt-0.5">
                {intent === "export"
                  ? "导出 .odtpl 前请确认固定区、初始大纲、图片与自定义属性均已脱敏"
                  : "保存或共享模板前检查潜在敏感字面文本，支持直接修改或删除章节标题"}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              disabled={loading}
              onClick={() => void runAudit()}
              title="重新扫描"
              className="p-1.5 rounded-lg text-[#64748B] hover:text-[#0F172A] hover:bg-[#EEF1F5] cursor-pointer"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`}
                strokeWidth={1.5}
              />
            </button>
            <button
              type="button"
              disabled={loading}
              onClick={onClose}
              aria-label="关闭泄露检查弹窗"
              className="p-1.5 rounded-lg text-[#64748B] hover:text-[#0F172A] hover:bg-[#EEF1F5] cursor-pointer"
            >
              <X className="w-4 h-4" strokeWidth={1.5} />
            </button>
          </div>
        </div>

        {/* Scrollable Audit Findings */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4 text-xs text-[#0F172A] bg-white">
          {loading ? (
            <div className="py-12 flex items-center justify-center gap-2 text-xs text-[#475569]">
              <Loader2 className="w-4 h-4 animate-spin text-[#2563EB]" strokeWidth={1.5} />
              <span>正在扫描模板壳体与初始大纲中的潜在隐私风险...</span>
            </div>
          ) : !report ? (
            <div className="p-4 rounded-xl bg-[#FDECEE] border border-[#F5C2C8] text-[#C2253A]">
              无法完成模板泄露扫描，请检查模板状态后重试。
            </div>
          ) : (
            <>
              {report.headerFooterLock.locked && (
                <div className="p-3.5 rounded-xl bg-[#FEF3C7]/80 border border-[#FDE68A] text-[#92400E] flex items-start gap-2.5">
                  <Lock className="w-4 h-4 text-[#B45309] shrink-0 mt-0.5" strokeWidth={1.5} />
                  <div className="space-y-1">
                    <div className="font-semibold">
                      检测到复杂页眉/页脚结构（已启用写入保护）
                    </div>
                    <p className="text-[11px] leading-relaxed">
                      受保护部件：{report.headerFooterLock.lockedParts.join("、")}。
                      {report.headerFooterLock.reasons.join("；")}
                    </p>
                  </div>
                </div>
              )}

              {/* 1. Interactive Heading Outline Review */}
              <div className="rounded-xl border border-[rgba(15,23,42,0.08)] bg-[#FAFBFC] p-3.5 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-[#0F172A]">
                    新建时的初始大纲（{liveHeadings.length} 个标题）
                  </span>
                  <span className="text-[11px] text-[#64748B]">
                    可直接改写泛化或删除含客户名称的章节标题
                  </span>
                </div>
                {liveHeadings.length === 0 ? (
                  <div className="text-[11px] text-[#0E7A5F] flex items-center gap-1.5">
                    <CheckCircle2 className="w-3.5 h-3.5" strokeWidth={1.5} />
                    <span>当前未配置初始大纲标题</span>
                  </div>
                ) : (
                  <div className="space-y-2">
                    {liveHeadings.map((h, idx) => (
                      <div
                        key={h.id}
                        className="flex items-center gap-2 bg-white px-2.5 py-1.5 rounded-lg border border-[rgba(15,23,42,0.06)]"
                      >
                        <span className="px-1.5 py-0.5 rounded bg-[#EEF1F5] text-[#475569] font-mono text-[10.5px] shrink-0">
                          H{h.level}
                        </span>
                        <input
                          type="text"
                          aria-label={`章节标题 ${idx + 1}`}
                          value={h.text}
                          onChange={(e) => handleHeadingEdit(h.id, e.target.value)}
                          className={`${UI_INPUT_CLS} py-1`}
                        />
                        <button
                          type="button"
                          onClick={() =>
                            handleHeadingEdit(
                              h.id,
                              generalizeHeadingText(h.text, idx)
                            )
                          }
                          title="将此标题脱敏泛化为通用示例"
                          className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] text-[#1D4ED8] bg-[#EFF6FF] hover:bg-[#DBEAFE] shrink-0 cursor-pointer"
                        >
                          <Wand2 className="w-3 h-3" strokeWidth={1.5} />
                          <span>泛化</span>
                        </button>
                        <button
                          type="button"
                          aria-label={`删除章节 ${h.text || idx + 1}`}
                          onClick={() => handleHeadingDelete(h.id)}
                          className="p-1 rounded text-[#94A3B8] hover:text-[#C2253A] hover:bg-[#FDECEE] shrink-0 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" strokeWidth={1.5} />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* 2. Fixed Zone Literal Texts */}
              <div className="rounded-xl border border-[rgba(15,23,42,0.08)] bg-[#FAFBFC] p-3.5 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-[#0F172A]">
                    原生固定区字面文本（{report.fixedZoneTexts.length} 处）
                  </span>
                  {hasNativeTemplate && onEditFixedZonesInWord && (
                    <button
                      type="button"
                      onClick={onEditFixedZonesInWord}
                      className={`${UI_BTN_SECONDARY_CLS} px-2.5 py-1 text-[11px]`}
                    >
                      <ExternalLink className="w-3 h-3" strokeWidth={1.5} />
                      <span>在 Word 中编辑固定区</span>
                    </button>
                  )}
                </div>
                {report.fixedZoneTexts.length === 0 ? (
                  <div className="text-[11px] text-[#0E7A5F] flex items-center gap-1.5">
                    <CheckCircle2 className="w-3.5 h-3.5" strokeWidth={1.5} />
                    <span>未发现需要核对的固定区字面文本</span>
                  </div>
                ) : (
                  <ul className="space-y-1.5 max-h-40 overflow-y-auto">
                    {report.fixedZoneTexts.map((item, idx) => (
                      <li
                        key={`${item.part}-${idx}`}
                        className="flex items-start gap-2 bg-white px-2.5 py-1.5 rounded-lg border border-[rgba(15,23,42,0.06)] text-[11.5px]"
                      >
                        <span className="px-1.5 py-0.5 rounded bg-[#EFF6FF] text-[#1D4ED8] text-[10px] font-medium shrink-0">
                          {ZONE_LABELS[item.zone]}
                        </span>
                        <span className="text-[#0F172A] break-all flex-1">
                          {item.text}
                        </span>
                        <span className="text-[10px] font-mono text-[#94A3B8] shrink-0">
                          {item.part}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              {/* 3. Embedded Images & Custom Properties */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="rounded-xl border border-[rgba(15,23,42,0.08)] bg-[#FAFBFC] p-3.5 space-y-2">
                  <div className="flex items-center gap-1.5 font-semibold text-[#0F172A]">
                    <ImageIcon className="w-3.5 h-3.5 text-[#2563EB]" strokeWidth={1.5} />
                    <span>固定区嵌入图片 ({report.embeddedImages.length})</span>
                  </div>
                  {report.embeddedImages.length === 0 ? (
                    <p className="text-[11px] text-[#64748B]">无固定区图片资产</p>
                  ) : (
                    <ul className="space-y-1 text-[11px] text-[#475569]">
                      {report.embeddedImages.map((img) => (
                        <li key={img.path} className="truncate">
                          {img.path} ({img.format}, {img.widthPx}×{img.heightPx})
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                <div className="rounded-xl border border-[rgba(15,23,42,0.08)] bg-[#FAFBFC] p-3.5 space-y-2">
                  <div className="flex items-center gap-1.5 font-semibold text-[#0F172A]">
                    <FileWarning className="w-3.5 h-3.5 text-[#B45309]" strokeWidth={1.5} />
                    <span>文档自定义属性 ({report.customProperties.length})</span>
                  </div>
                  {report.customProperties.length === 0 ? (
                    <p className="text-[11px] text-[#64748B]">无第三方自定义属性</p>
                  ) : (
                    <ul className="space-y-1 text-[11px]">
                      {report.customProperties.map((prop) => (
                        <li
                          key={prop.name}
                          className="flex items-center justify-between gap-2"
                        >
                          <span className="truncate text-[#0F172A]">
                            {prop.name}
                            {prop.valuePreview ? ` (${prop.valuePreview})` : ""}
                          </span>
                          <span
                            className={`px-1.5 py-px rounded text-[10px] shrink-0 ${
                              prop.willStripOnSave
                                ? "bg-[#E3F6EF] text-[#0E7A5F]"
                                : "bg-[#FEF3C7] text-[#B45309]"
                            }`}
                          >
                            {prop.willStripOnSave ? "保存时自动剥离" : "字段引用"}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>

              {/* 4. Sanitization Notices */}
              {report.sanitizationNotices.length > 0 && (
                <div className="rounded-xl border border-[#FDE68A] bg-[#FEF3C7]/60 p-3.5 space-y-1.5">
                  <div className="flex items-center gap-1.5 font-semibold text-[#92400E]">
                    <AlertTriangle className="w-3.5 h-3.5 text-[#B45309]" strokeWidth={1.5} />
                    <span>自动净化记录 ({report.sanitizationNotices.length})</span>
                  </div>
                  <ul className="space-y-1 list-disc pl-5 text-[11px] text-[#92400E]">
                    {report.sanitizationNotices.map((n, idx) => (
                      <li key={`${n.code}-${idx}`}>
                        [{n.code}] {n.message}
                        {n.part ? ` (${n.part})` : ""}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {/* Explicit Confirmation Checkbox when any risk item exists during save/export */}
              {intent !== "inspect" && hasRiskItems && (
                <label className="flex items-start gap-2.5 p-3 rounded-xl border border-[#BFDBFE] bg-[#EFF6FF]/70 text-xs text-[#1E3A8A] cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={confirmed}
                    onChange={(e) => setConfirmed(e.target.checked)}
                    className="mt-0.5 rounded accent-[#2563EB] cursor-pointer"
                  />
                  <span>
                    我已核对以上固定区文本、章节大纲、图片与自定义属性，确认不包含敏感隐私内容
                  </span>
                </label>
              )}
            </>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3 border-t border-[rgba(15,23,42,0.06)] bg-[#FAFBFC] flex items-center justify-end gap-2 shrink-0">
          {intent === "inspect" ? (
            <button
              type="button"
              disabled={loading}
              onClick={onClose}
              className={`${UI_BTN_COBALT_CLS} px-4`}
            >
              <span>关闭审查</span>
            </button>
          ) : (
            <>
              <button
                type="button"
                disabled={loading}
                onClick={onClose}
                className={UI_BTN_GHOST_CLS}
              >
                取消
              </button>
              <button
                type="button"
                disabled={!canProceed}
                onClick={onProceed}
                className={`${UI_BTN_COBALT_CLS} px-4`}
              >
                <ShieldCheck className="w-3.5 h-3.5" strokeWidth={1.5} />
                <span>
                  {intent === "export"
                    ? "确认并导出 .odtpl"
                    : "确认并保存"}
                </span>
              </button>
            </>
          )}
        </div>
      </div>
    </ModalDialog>
  );
}
