import { useEffect, useMemo, useState } from "react";
import { Check, ExternalLink, GitCompareArrows, Loader2, ShieldAlert, X } from "lucide-react";
import { detectTemplateUpgradeConflicts } from "../../lib/style";
import { useAppStore } from "../../store/useAppStore";
import type {
  FixedZoneReloadFieldDiffReport,
  FixedZoneReloadFieldItem,
  TemplateEditCopySessionInfo,
  TemplateReloadDiff,
} from "../../types/style";
import { UI_BTN_COBALT_CLS, UI_BTN_GHOST_CLS } from "../common/FormControls";
import { ModalDialog } from "../common/ModalDialog";
import { ReloadFieldClassificationList } from "./ReloadFieldClassificationList";

export interface FixedZoneReloadDiffModalProps {
  open: boolean;
  diff: TemplateReloadDiff | null;
  locatedKey?: string | null;
  pendingDraft?: boolean;
  onLocateItem: (item: FixedZoneReloadFieldItem) => void;
  onConfirmReload: (resolutions: Record<string, "override" | "template">) => Promise<void>;
  onCancelReload: () => Promise<void>;
}

function buildFallbackReport(diff: TemplateReloadDiff): FixedZoneReloadFieldDiffReport {
  const filledSet = new Set(diff.fieldDiff.affectedFilledKeys);
  const invalidated: FixedZoneReloadFieldItem[] = diff.fieldDiff.removed.map((f, idx) => ({
    key: f.key,
    label: f.label || f.key,
    status: "invalidated",
    part: "fixed",
    zone: "prefix",
    paraIndex: idx,
    beforeContext: "",
    afterContext: "",
    clueSummary: `字段 {{${f.key}}} 在外部编辑后已不可见，请核对是否恢复或移除`,
    hint: "可在固定区字段面板选中对应文本重新打标",
    affectedFilled: filledSet.has(f.key),
  }));
  const needsRelocation: FixedZoneReloadFieldItem[] = diff.fieldDiff.modified.map((m, idx) => ({
    key: m.key,
    label: m.after.label || m.key,
    status: "needsRelocation",
    part: "fixed",
    zone: "prefix",
    paraIndex: idx,
    beforeContext: "",
    afterContext: "",
    clueSummary: `字段 {{${m.key}}} 位置或上下文发生变更，请定位确认`,
    hint: "点击「定位核对」查看固定区上下文",
    affectedFilled: filledSet.has(m.key),
  }));
  const addedKeys = diff.fieldDiff.added.map((f) => f.key);
  return {
    matched: [],
    needsRelocation,
    invalidated,
    addedKeys,
    summary: `共检测 ${invalidated.length + needsRelocation.length} 项待核对字段变化`,
  };
}

export function FixedZoneReloadDiffModal({
  open,
  diff,
  pendingDraft = false,
  locatedKey,
  onLocateItem,
  onConfirmReload,
  onCancelReload,
}: FixedZoneReloadDiffModalProps) {
  const templateSnapshot = useAppStore((s) => s.templateSnapshot);
  const docOverrides = useAppStore((s) => s.docOverrides);

  const [discard, setDiscard] = useState(false);
  useEffect(() => { setDiscard(false); }, [open, diff, pendingDraft]);
  const needsDecision = pendingDraft && !discard;
  const [submitting, setSubmitting] = useState(false);
  const [resolutions, setResolutions] = useState<Record<string, "override" | "template">>({});

  const report = useMemo(() => {
    if (!diff) return null;
    return diff.fixedZoneFieldDiff ?? buildFallbackReport(diff);
  }, [diff]);

  const overrideConflicts = useMemo(
    () =>
      diff
        ? detectTemplateUpgradeConflicts(
            templateSnapshot,
            diff.candidateEntry.profile,
            docOverrides
          )
        : [],
    [templateSnapshot, diff, docOverrides]
  );

  useEffect(() => {
    const defaults: Record<string, "override" | "template"> = {};
    for (const c of overrideConflicts) {
      defaults[c.pointer] = "override";
    }
    setResolutions(defaults);
  }, [overrideConflicts]);

  if (!open || !diff || !report) return null;

  const handleConfirm = async () => {
    if (submitting || needsDecision) return;
    setSubmitting(true);
    try {
      await onConfirmReload(resolutions);
    } finally {
      setSubmitting(false);
    }
  };

  const handleCancel = () => {
    if (submitting) return;
    void onCancelReload();
  };

  return (
    <ModalDialog
      open={open}
      onClose={handleCancel}
      layer="stacked"
      size="lg"
      closeOnBackdropClick={false}
      closeDisabled={submitting}
      ariaLabelledBy="fixed-zone-reload-diff-title"
      panelClassName="flex flex-col max-h-[86vh] onedoc-modal-shadow"
    >
      <div
        data-testid="fixed-zone-reload-diff-modal"
        className="flex flex-col flex-1 min-h-0"
      >
        <div className="px-5 py-3.5 border-b border-[rgba(15,23,42,0.06)] bg-[#FAFBFC] flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-[#EFF6FF] border border-[#BFDBFE] flex items-center justify-center text-[#2563EB] shrink-0">
              <GitCompareArrows className="w-4 h-4" strokeWidth={1.6} />
            </div>
            <div className="min-w-0">
              <h2
                id="fixed-zone-reload-diff-title"
                className="text-sm font-semibold text-[#0F172A] truncate"
              >
                外部编辑重载校验与字段定位对比
              </h2>
              <p className="text-[11px] text-[#64748B] truncate">
                {`${diff.candidateEntry.name} 确认重载前不会覆盖磁盘模板与草稿`}
              </p>
            </div>
          </div>
          <button
            type="button"
            aria-label="取消重载"
            onClick={handleCancel}
            className="p-1.5 rounded-lg text-[#64748B] hover:text-[#0F172A] hover:bg-[#ECEEF1] cursor-pointer"
          >
            <X className="w-4 h-4" strokeWidth={1.5} />
          </button>
        </div>
        {pendingDraft && (
          <label className="flex gap-2 items-start mx-5 mt-3 p-3 text-xs bg-amber-50 text-amber-900 rounded-lg">
            <input type="checkbox" checked={discard} disabled={submitting}
              onChange={event => setDiscard(event.target.checked)} />
            确认放弃未保存的填写项、范围和样式，使用外部副本。更换原文后需重新核对填写项位置。
          </label>
        )}

        <div className="p-5 overflow-y-auto space-y-4 text-xs">
          <div className="rounded-xl border border-[#CBD5E1]/70 bg-[#F8FAFC] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2">
            <div className="text-[11.5px] font-medium text-[#0F172A]">{report.summary}</div>
            <div className="flex flex-wrap items-center gap-1.5 text-[10.5px]">
              <span className="rounded-full bg-[#D1FAE5] px-2 py-0.5 font-medium text-[#065F46] tabular-nums">
                {`仍匹配 ${report.matched.length}`}
              </span>
              <span className="rounded-full bg-[#FEF3C7] px-2 py-0.5 font-medium text-[#92400E] tabular-nums">
                {`需重定位 ${report.needsRelocation.length}`}
              </span>
              <span className="rounded-full bg-[#FFE4E6] px-2 py-0.5 font-medium text-[#9F1239] tabular-nums">
                {`已失效 ${report.invalidated.length}`}
              </span>
            </div>
          </div>

          {diff.warnings.length > 0 ? (
            <div className="rounded-xl border border-[#F5C2C8] bg-[#FDECEE] p-3 text-[#C2253A] space-y-1">
              <div className="font-semibold flex items-center gap-1.5">
                <ShieldAlert className="w-3.5 h-3.5 shrink-0" strokeWidth={1.75} />
                <span>外部编辑提醒</span>
              </div>
              {diff.warnings.map((w, idx) => (
                <p key={idx} className="text-[11px] leading-relaxed">
                  {w}
                </p>
              ))}
            </div>
          ) : null}

          <ReloadFieldClassificationList
            report={report}
            locatedKey={locatedKey}
            onLocateItem={onLocateItem}
          />

          {overrideConflicts.length > 0 ? (
            <div className="rounded-xl border border-[#FDE68A] bg-[#FFFBEB] p-3 space-y-2">
              <div className="font-semibold text-[#92400E]">
                发现 {overrideConflicts.length} 处样式参数冲突
              </div>
              {overrideConflicts.map((c) => (
                <div
                  key={c.pointer}
                  className="rounded-lg border border-[#FDE68A]/70 bg-white px-2.5 py-2 flex items-center justify-between gap-3"
                >
                  <span className="font-medium text-[#0F172A]">{c.label}</span>
                  <div className="flex items-center gap-1 bg-[#F1F5F9] p-0.5 rounded-md shrink-0">
                    <button
                      type="button"
                      onClick={() =>
                        setResolutions((prev) => ({ ...prev, [c.pointer]: "override" }))
                      }
                      className={`px-2 py-0.5 rounded text-[10.5px] cursor-pointer ${
                        resolutions[c.pointer] !== "template"
                          ? "bg-white text-[#1D4ED8] font-medium shadow-2xs"
                          : "text-[#475569]"
                      }`}
                    >
                      保留当前手调
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setResolutions((prev) => ({ ...prev, [c.pointer]: "template" }))
                      }
                      className={`px-2 py-0.5 rounded text-[10.5px] cursor-pointer ${
                        resolutions[c.pointer] === "template"
                          ? "bg-white text-[#0E7A5F] font-medium shadow-2xs"
                          : "text-[#475569]"
                      }`}
                    >
                      采用外部新值
                    </button>
                  </div>
                </div>
              ))}
            </div>
          ) : null}
        </div>

        <div className="px-5 py-3 border-t border-[rgba(15,23,42,0.06)] bg-[#FAFBFC] flex items-center justify-between gap-3 shrink-0">
          <span className="text-[11px] text-[#64748B]">
            点击「取消」将丢弃临时编辑副本，保持原母版零改动。
          </span>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              data-testid="fixed-zone-reload-cancel-btn"
              disabled={submitting}
              onClick={handleCancel}
              className={UI_BTN_GHOST_CLS}
            >
              取消
            </button>
            <button
              type="button"
              data-testid="fixed-zone-reload-confirm-btn"
              disabled={submitting || needsDecision}
              onClick={() => void handleConfirm()}
              className={`${UI_BTN_COBALT_CLS} px-4`}
            >
              {submitting ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" strokeWidth={1.5} />
              ) : (
                <Check className="w-3.5 h-3.5" strokeWidth={1.75} />
              )}
              <span>确认重载</span>
            </button>
          </div>
        </div>
      </div>
    </ModalDialog>
  );
}

export interface StudioEditCopyBannerProps {
  session: TemplateEditCopySessionInfo | null;
  hasPendingDiff: boolean;
  modalDismissed: boolean;
  onReloadDiff: () => void;
  onReopenModal: () => void;
  onCancelSession: () => void;
}

export function StudioEditCopyBanner({
  session,
  hasPendingDiff,
  modalDismissed,
  onReloadDiff,
  onReopenModal,
  onCancelSession,
}: StudioEditCopyBannerProps) {
  if (!session) return null;
  return (
    <div
      data-testid="studio-edit-copy-bar"
      className="px-4 py-1.5 bg-[#F0F9FF] border-b border-[#BAE6FD] text-[11.5px] text-[#0369A1] flex flex-wrap items-center justify-between gap-2 shrink-0"
    >
      <span className="flex items-center gap-1.5 min-w-0 truncate">
        <ExternalLink className="w-3.5 h-3.5 shrink-0" strokeWidth={1.6} />
        <span className="truncate">
          {`正在外部 Word/WPS 编辑模板「${session.templateName}」固定区，保存后点击重载对比字段差异`}
        </span>
      </span>
      <div className="flex items-center gap-1.5 shrink-0">
        {hasPendingDiff && modalDismissed ? (
          <button
            type="button"
            data-testid="studio-reopen-reload-diff-btn"
            onClick={onReopenModal}
            className="inline-flex items-center gap-1 h-6 px-2.5 rounded-md bg-[#2563EB] text-white text-[11px] font-medium hover:bg-[#1D4ED8] cursor-pointer"
          >
            <GitCompareArrows className="w-3 h-3" />
            <span>打开重载校验弹窗</span>
          </button>
        ) : (
          <button
            type="button"
            data-testid="studio-reload-edit-copy-btn"
            onClick={onReloadDiff}
            className="inline-flex items-center gap-1 h-6 px-2.5 rounded-md bg-[#2563EB] text-white text-[11px] font-medium hover:bg-[#1D4ED8] cursor-pointer"
          >
            <GitCompareArrows className="w-3 h-3" />
            <span>重载固定区 Diff</span>
          </button>
        )}
        <button
          type="button"
          data-testid="studio-cancel-edit-copy-btn"
          onClick={onCancelSession}
          className="inline-flex items-center gap-1 h-6 px-2 rounded-md border border-[#BAE6FD] bg-white text-[11px] text-[#0369A1] hover:bg-[#E0F2FE] cursor-pointer"
        >
          <X className="w-3 h-3" />
          <span>放弃外部编辑</span>
        </button>
      </div>
    </div>
  );
}
