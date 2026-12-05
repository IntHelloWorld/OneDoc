import { useEffect, useState } from "react";
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Code2,
  Download,
  History,
  Loader2,
  Sparkles,
  X,
} from "lucide-react";
import type {
  OdRecoveryDraft,
  TemplateUpgradeBanner,
} from "../../store/types";
import type { StyleProfile } from "../../types/style";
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
}

export function CanvasBanners({
  odCorruptError,
  viewMode,
  onSwitchToSource,
  pendingOdRecoveryDraft,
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
          className="no-print shrink-0 bg-rose-50/95 border-b border-rose-200/80 px-3.5 py-2 flex items-center justify-between gap-3 text-xs text-rose-800"
        >
          <div className="flex items-start gap-2 min-w-0">
            <AlertTriangle className="w-3.5 h-3.5 text-rose-600 shrink-0 mt-0.5" />
            <div className="min-w-0 leading-snug">
              <span className="font-semibold text-rose-900">
                doc.xml 解析错误：
              </span>
              <span className="break-words">{odCorruptError}</span>
              <span className="text-rose-600/90 ml-1.5">
                （请在 XML 源码视图修复后保存，当前修改已暂存为恢复草稿）
              </span>
            </div>
          </div>
          {viewMode !== "source" && (
            <button
              type="button"
              onClick={onSwitchToSource}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium bg-rose-600 hover:bg-rose-700 text-white transition-colors shrink-0 cursor-pointer"
            >
              <Code2 className="w-3 h-3" />
              <span>切到 XML 源码修复</span>
            </button>
          )}
        </div>
      )}

      {pendingOdRecoveryDraft && (
        <div className="no-print shrink-0 bg-amber-50/95 border-b border-amber-200/80 px-3.5 py-2 flex items-center justify-between gap-3 text-xs text-amber-900">
          <div className="flex items-center gap-2 min-w-0">
            <History className="w-3.5 h-3.5 text-amber-600 shrink-0" />
            <span className="truncate">
              检测到较新的未保存{" "}
              <code className="font-mono text-[11px] bg-amber-100/80 px-1 py-0.5 rounded">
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
              className="px-2.5 py-1 rounded-lg text-[11px] font-medium bg-white/90 hover:bg-white text-amber-800 border border-amber-200/90 transition-colors cursor-pointer"
            >
              丢弃
            </button>
            <button
              type="button"
              onClick={onRestoreRecoveryDraft}
              className="px-2.5 py-1 rounded-lg text-[11px] font-medium bg-amber-600 hover:bg-amber-700 text-white transition-colors cursor-pointer"
            >
              恢复草稿
            </button>
          </div>
        </div>
      )}

      {templateUpgradeBanner && (
        <div className="no-print shrink-0 bg-indigo-50/90 border-b border-indigo-200/75 px-3.5 py-2 text-xs text-indigo-950">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2 min-w-0">
              <Sparkles className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
              <span className="truncate">
                关联样式模板《
                <strong className="font-semibold">
                  {templateUpgradeBanner.templateName}
                </strong>
                》已更新
                {templateUpgradeBanner.shellHashChanged && (
                  <span className="text-indigo-700 ml-1">
                    （检测到 .dotx 原生母版壳体变动）
                  </span>
                )}
                {templateUpgradeBanner.conflicts.length > 0 && (
                  <span className="text-indigo-700 ml-1">
                    （含 {templateUpgradeBanner.conflicts.length} 项覆写冲突）
                  </span>
                )}
              </span>
              {templateUpgradeBanner.conflicts.length > 0 && (
                <button
                  type="button"
                  onClick={() => setConflictsExpanded((v) => !v)}
                  className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md text-[11px] font-medium text-indigo-700 hover:bg-indigo-100/80 transition-colors shrink-0 cursor-pointer"
                >
                  {conflictsExpanded ? (
                    <ChevronDown className="w-3 h-3" />
                  ) : (
                    <ChevronRight className="w-3 h-3" />
                  )}
                  <span>{conflictsExpanded ? "收起冲突" : "查看冲突"}</span>
                </button>
              )}
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={onDismissTemplateUpgrade}
                className="px-2.5 py-1 rounded-lg text-[11px] font-medium bg-white/90 hover:bg-white text-zinc-600 border border-indigo-200/80 transition-colors cursor-pointer"
              >
                忽略
              </button>
              <button
                type="button"
                onClick={() => onSyncUpgradedTemplate(conflictResolutions)}
                className="px-2.5 py-1 rounded-lg text-[11px] font-medium bg-indigo-600 hover:bg-indigo-700 text-white transition-colors cursor-pointer"
              >
                同步最新模板
              </button>
            </div>
          </div>

          {conflictsExpanded && templateUpgradeBanner.conflicts.length > 0 && (
            <div className="mt-2 pt-2 border-t border-indigo-200/70 space-y-1.5 max-h-40 overflow-y-auto">
              {templateUpgradeBanner.conflicts.map((conflict) => {
                const choice = conflictResolutions[conflict.pointer] ?? "override";
                return (
                  <div
                    key={conflict.pointer}
                    className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-white/85 border border-indigo-200/60"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="text-[11.5px] font-medium text-zinc-900">
                        {conflict.label}
                      </div>
                      <div className="text-[10.5px] text-zinc-500 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 mt-0.5">
                        <span>
                          本文档覆写：
                          <strong className="font-medium text-indigo-700">
                            {formatStyleValue(conflict.overrideValue)}
                          </strong>
                        </span>
                        <span>
                          新模板值：
                          <strong className="font-medium text-emerald-700">
                            {formatStyleValue(conflict.newTemplateValue)}
                          </strong>
                        </span>
                        <span className="text-zinc-400">
                          原模板：{formatStyleValue(conflict.oldTemplateValue)}
                        </span>
                      </div>
                    </div>

                    <div className="inline-flex items-center bg-zinc-100/90 p-0.5 rounded-lg border border-zinc-200/70 shrink-0">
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
                            ? "bg-white text-indigo-700 shadow-2xs"
                            : "text-zinc-500 hover:text-zinc-800"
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
                            ? "bg-white text-emerald-700 shadow-2xs"
                            : "text-zinc-500 hover:text-zinc-800"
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
        <div className="no-print shrink-0 bg-sky-50/90 border-b border-sky-200/75 px-3.5 py-1.5 flex items-center justify-between gap-3 text-xs text-sky-950">
          <div className="flex items-center gap-2 min-w-0">
            <Download className="w-3.5 h-3.5 text-sky-600 shrink-0" />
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
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium bg-sky-700 hover:bg-sky-800 text-white disabled:opacity-50 transition-colors cursor-pointer"
            >
              {installingEmbedded && (
                <Loader2 className="w-3 h-3 animate-spin" />
              )}
              <span>安装到本机模板库</span>
            </button>
            <button
              type="button"
              onClick={onDismissEmbeddedBanner}
              title="暂时隐藏提示"
              aria-label="关闭提示"
              className="p-1 rounded-md text-sky-600/80 hover:text-sky-900 hover:bg-sky-100/80 transition-colors cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}
    </>
  );
}
