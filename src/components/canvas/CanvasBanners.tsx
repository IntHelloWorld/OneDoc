import { useEffect, useState } from "react";
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Code2,
  Download,
  History,
  Loader2,
  RefreshCw,
  X,
} from "lucide-react";
import type {
  OdRecoveryDraft,
  TemplateUpgradeBanner,
} from "../../store/types";
import type { StyleProfile, TemplateEditCopySessionInfo } from "../../types/style";
import type { ViewMode } from "../../types/workspace";

function formatRecoveryTimestamp(iso: string): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(
    dt.getDate()
  )} ${pad(dt.getHours())}:${pad(dt.getMinutes())}:${pad(dt.getSeconds())}`;
}

function formatStyleValue(value: unknown): string {
  if (value === undefined) return "（未设置）";
  if (value === null) return "空";
  if (typeof value === "boolean") return value ? "开启" : "关闭";
  if (typeof value === "number" || typeof value === "string") {
    return String(value);
  }
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

export interface CanvasBannersProps {
  odCorruptError: string | null;
  viewMode: ViewMode;
  onSwitchToSource: () => void;
  pendingOdRecoveryDraft: OdRecoveryDraft | null;
  odDiskRevision?: string;
  onDiscardRecoveryDraft: () => void;
  onRestoreRecoveryDraft: () => void;
  templateUpgradeBanner: TemplateUpgradeBanner | null;
  onDismissTemplateUpgrade: () => void;
  onSyncUpgradedTemplate: (
    resolutions: Record<string, "override" | "template">
  ) => void;
  showUninstalledTemplateBanner: boolean;
  templateSnapshot: StyleProfile;
  installingEmbedded: boolean;
  onInstallEmbeddedTemplate: () => void;
  onDismissEmbeddedBanner: () => void;
  activeEditCopySession?: TemplateEditCopySessionInfo | null;
  onReloadEditCopy?: () => void;
  onCancelEditCopy?: () => void;
}

export function CanvasBanners({
  odCorruptError,
  viewMode,
  onSwitchToSource,
  pendingOdRecoveryDraft,
  odDiskRevision,
  onDiscardRecoveryDraft,
  onRestoreRecoveryDraft,
  templateUpgradeBanner,
  onDismissTemplateUpgrade,
  onSyncUpgradedTemplate,
  showUninstalledTemplateBanner,
  templateSnapshot,
  installingEmbedded,
  onInstallEmbeddedTemplate,
  onDismissEmbeddedBanner,
  activeEditCopySession,
  onReloadEditCopy,
  onCancelEditCopy,
}: CanvasBannersProps) {
  const [conflictsExpanded, setConflictsExpanded] = useState(true);
  const [conflictResolutions, setConflictResolutions] = useState<
    Record<string, "override" | "template">
  >({});

  useEffect(() => {
    if (!templateUpgradeBanner) {
      setConflictResolutions({});
      return;
    }
    const defaults: Record<string, "override" | "template"> = {};
    for (const c of templateUpgradeBanner.conflicts) {
      defaults[c.pointer] = "override";
    }
    setConflictResolutions(defaults);
    setConflictsExpanded(templateUpgradeBanner.conflicts.length > 0);
  }, [templateUpgradeBanner]);

  return (
    <>
      {odCorruptError && (
        <div
          role="alert"
          className="no-print shrink-0 bg-[#FDECEE] border-b border-[#F5C2C8] px-3.5 py-2 flex items-center justify-between gap-3 text-xs text-[#9F1239]"
        >
          <div className="flex items-start gap-2 min-w-0">
            <AlertTriangle
              className="w-3.5 h-3.5 text-[#C2253A] shrink-0 mt-0.5"
              strokeWidth={1.5}
            />
            <div className="min-w-0 leading-snug">
              <span className="font-semibold text-[#9F1239]">
                doc.xml 解析错误：
              </span>
              <span className="break-words">{odCorruptError}</span>
              <span className="text-[#C2253A]/90 ml-1.5">
                （请在 XML 源码视图修复后保存，当前修改已暂存为恢复草稿）
              </span>
            </div>
          </div>
          {viewMode !== "source" && (
            <button
              type="button"
              onClick={onSwitchToSource}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium bg-[#C2253A] hover:bg-[#9F1239] text-white transition-colors duration-150 shrink-0 cursor-pointer"
            >
              <Code2 className="w-3 h-3" strokeWidth={1.5} />
              <span>切到 XML 源码修复</span>
            </button>
          )}
        </div>
      )}

      {pendingOdRecoveryDraft && (
        <div className="no-print shrink-0 bg-[#FEF3C7]/85 border-b border-[#FDE68A] px-3.5 py-2 flex items-center justify-between gap-3 text-xs text-[#92400E]">
          <div className="flex items-center gap-2 min-w-0">
            <History
              className="w-3.5 h-3.5 text-[#B45309] shrink-0"
              strokeWidth={1.5}
            />
            <span className="truncate">
              {pendingOdRecoveryDraft.diskRevision === odDiskRevision
                ? "检测到较新的未保存 "
                : "磁盘版本已变化，无法直接恢复 "}
              <code className="font-mono text-[11px] bg-white/80 px-1 py-0.5 rounded">
                doc.xml
              </code>{" "}
              恢复草稿（保存于{" "}
              <span className="tabular-nums font-medium">
                {formatRecoveryTimestamp(pendingOdRecoveryDraft.savedAt)}
              </span>
              ）
            </span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={onDiscardRecoveryDraft}
              className="px-2.5 py-1 rounded-lg text-[11px] font-medium bg-white hover:bg-[#FAFBFC] text-[#92400E] border border-[#FDE68A] transition-colors duration-150 cursor-pointer"
            >
              丢弃
            </button>
            <button
              type="button"
              disabled={pendingOdRecoveryDraft.diskRevision !== odDiskRevision}
              onClick={onRestoreRecoveryDraft}
              className="px-2.5 py-1 rounded-lg text-[11px] font-medium bg-[#B45309] hover:bg-[#92400E] text-white transition-colors duration-150 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              恢复草稿
            </button>
          </div>
        </div>
      )}

      {activeEditCopySession && (
        <div
          data-testid="edit-copy-session-banner"
          className="no-print shrink-0 bg-[#EFF6FF] border-b border-[#BFDBFE] px-3.5 py-2 flex items-center justify-between gap-3 text-xs text-[#0F172A]"
        >
          <div className="flex items-center gap-2 min-w-0">
            <RefreshCw className="w-3.5 h-3.5 text-[#2563EB] shrink-0" strokeWidth={1.6} />
            <span className="truncate">
              正在外部 Word/WPS 编辑《
              <strong className="font-semibold">
                {activeEditCopySession.templateName}
              </strong>
              》的 Word 原生固定区（修改保存并关闭后请点击「重新读取」）
            </span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {onCancelEditCopy && (
              <button
                type="button"
                onClick={onCancelEditCopy}
                className="px-2.5 py-1 rounded-lg text-[11px] font-medium bg-white hover:bg-[#FAFBFC] text-[#475569] border border-[rgba(15,23,42,0.10)] cursor-pointer"
              >
                放弃编辑
              </button>
            )}
            {onReloadEditCopy && (
              <button
                type="button"
                onClick={onReloadEditCopy}
                className="onedoc-cobalt-cta px-2.5 py-1 rounded-lg text-[11px] font-semibold text-white cursor-pointer"
              >
                重新读取
              </button>
            )}
          </div>
        </div>
      )}

      {templateUpgradeBanner && (
        <div className="no-print shrink-0 bg-[#EFF6FF] border-b border-[#BFDBFE] px-3.5 py-2 text-xs text-[#0F172A]">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2 min-w-0 flex-wrap">
              <RefreshCw
                className="w-3.5 h-3.5 text-[#2563EB] shrink-0"
                strokeWidth={1.5}
              />
              <span className="truncate">
                关联样式模板《
                <strong className="font-semibold">
                  {templateUpgradeBanner.templateName}
                </strong>
                》已更新
                {templateUpgradeBanner.shellHashChanged && (
                  <span className="text-[#1D4ED8] ml-1">
                    （检测到 Word 原生固定区或母版版本变更）
                  </span>
                )}
                {templateUpgradeBanner.fieldDiff &&
                  (templateUpgradeBanner.fieldDiff.added.length > 0 ||
                    templateUpgradeBanner.fieldDiff.removed.length > 0 ||
                    templateUpgradeBanner.fieldDiff.modified.length > 0) && (
                    <span className="text-[#1D4ED8] ml-1">
                      （文档字段：+{templateUpgradeBanner.fieldDiff.added.length} / -
                      {templateUpgradeBanner.fieldDiff.removed.length} / ~
                      {templateUpgradeBanner.fieldDiff.modified.length}
                      {templateUpgradeBanner.fieldDiff.affectedFilledKeys.length > 0
                        ? `，受影响已填字段 ${templateUpgradeBanner.fieldDiff.affectedFilledKeys.join("、")}`
                        : ""}
                      ）
                    </span>
                  )}
                {templateUpgradeBanner.skeletonChanged && (
                  <span className="text-[#1D4ED8] ml-1">
                    （新建时的初始内容已更新）
                  </span>
                )}
                {templateUpgradeBanner.snippetsChanged && (
                  <span className="text-[#1D4ED8] ml-1">
                    （常用内容已更新）
                  </span>
                )}
                {templateUpgradeBanner.conflicts.length > 0 && (
                  <span className="text-[#1D4ED8] ml-1">
                    （含 {templateUpgradeBanner.conflicts.length} 项覆写冲突）
                  </span>
                )}
              </span>
              {templateUpgradeBanner.conflicts.length > 0 && (
                <button
                  type="button"
                  onClick={() => setConflictsExpanded((v) => !v)}
                  className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md text-[11px] font-medium text-[#1D4ED8] hover:bg-[#DBEAFE] transition-colors duration-150 shrink-0 cursor-pointer"
                >
                  {conflictsExpanded ? (
                    <ChevronDown className="w-3 h-3" strokeWidth={1.5} />
                  ) : (
                    <ChevronRight className="w-3 h-3" strokeWidth={1.5} />
                  )}
                  <span>{conflictsExpanded ? "收起冲突" : "查看冲突"}</span>
                </button>
              )}
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={onDismissTemplateUpgrade}
                className="px-2.5 py-1 rounded-lg text-[11px] font-medium bg-white hover:bg-[#FAFBFC] text-[#475569] border border-[rgba(15,23,42,0.10)] transition-colors duration-150 cursor-pointer"
              >
                忽略
              </button>
              <button
                type="button"
                onClick={() => onSyncUpgradedTemplate(conflictResolutions)}
                className="onedoc-cobalt-cta px-2.5 py-1 rounded-lg text-[11px] font-semibold text-white cursor-pointer"
              >
                同步最新模板
              </button>
            </div>
          </div>

          {conflictsExpanded && templateUpgradeBanner.conflicts.length > 0 && (
            <div className="mt-2 pt-2 border-t border-[#BFDBFE] space-y-1.5 max-h-40 overflow-y-auto">
              {templateUpgradeBanner.conflicts.map((conflict) => {
                const choice = conflictResolutions[conflict.pointer] ?? "override";
                return (
                  <div
                    key={conflict.pointer}
                    className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-white border border-[rgba(15,23,42,0.06)]"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="text-[11.5px] font-medium text-[#0F172A]">
                        {conflict.label}
                      </div>
                      <div className="text-[10.5px] text-[#475569] flex flex-wrap items-center gap-x-2.5 gap-y-0.5 mt-0.5">
                        <span>
                          本文档覆写：
                          <strong className="font-medium text-[#1D4ED8]">
                            {formatStyleValue(conflict.overrideValue)}
                          </strong>
                        </span>
                        <span>
                          新模板值：
                          <strong className="font-medium text-[#0E7A5F]">
                            {formatStyleValue(conflict.newTemplateValue)}
                          </strong>
                        </span>
                        <span className="text-[#94A3B8]">
                          原模板：{formatStyleValue(conflict.oldTemplateValue)}
                        </span>
                      </div>
                    </div>

                    <div className="inline-flex items-center bg-[#EEF1F5] p-0.5 rounded-lg shrink-0">
                      <button
                        type="button"
                        onClick={() =>
                          setConflictResolutions((prev) => ({
                            ...prev,
                            [conflict.pointer]: "override",
                          }))
                        }
                        className={`px-2 py-0.5 rounded-[5px] text-[10.5px] font-medium transition-colors cursor-pointer ${
                          choice === "override"
                            ? "bg-white text-[#1D4ED8] shadow-2xs"
                            : "text-[#475569] hover:text-[#0F172A]"
                        }`}
                      >
                        保留本文档覆写
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setConflictResolutions((prev) => ({
                            ...prev,
                            [conflict.pointer]: "template",
                          }))
                        }
                        className={`px-2 py-0.5 rounded-[5px] text-[10.5px] font-medium transition-colors cursor-pointer ${
                          choice === "template"
                            ? "bg-white text-[#0E7A5F] shadow-2xs"
                            : "text-[#475569] hover:text-[#0F172A]"
                        }`}
                      >
                        采用新模板值
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {showUninstalledTemplateBanner && (
        <div className="no-print shrink-0 bg-[#E0F2FE]/70 border-b border-[#BAE6FD] px-3.5 py-1.5 flex items-center justify-between gap-3 text-xs text-[#0F172A]">
          <div className="flex items-center gap-2 min-w-0">
            <Download
              className="w-3.5 h-3.5 text-[#0369A1] shrink-0"
              strokeWidth={1.5}
            />
            <span className="truncate">
              此文档使用未安装的样式模板《
              <strong className="font-semibold">{templateSnapshot.name}</strong>
              》（当前已通过文档内嵌快照正常排版）
            </span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={onInstallEmbeddedTemplate}
              disabled={installingEmbedded}
              className="onedoc-cobalt-cta inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-semibold text-white disabled:opacity-50 cursor-pointer"
            >
              {installingEmbedded && (
                <Loader2 className="w-3 h-3 animate-spin" strokeWidth={1.5} />
              )}
              <span>安装到本机模板库</span>
            </button>
            <button
              type="button"
              onClick={onDismissEmbeddedBanner}
              title="暂时隐藏提示"
              aria-label="关闭提示"
              className="p-1 rounded-md text-[#0369A1] hover:text-[#0F172A] hover:bg-white/70 transition-colors duration-150 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" strokeWidth={1.5} />
            </button>
          </div>
        </div>
      )}
    </>
  );
}
