import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  FileOutput,
  Info,
  Loader2,
  RotateCcw,
  Sparkles,
  X,
} from "lucide-react";
import {
  CURRENT_STYLE_SCHEMA_VERSION,
  cloneStyleProfile,
} from "../presets/stylePresets";
import { validateStyleProfile } from "../lib/styleOverrides";
import { applyRoleMappingToProfile } from "../lib/tauriBridge";
import { useAppStore } from "../store/useAppStore";
import type { InferredRole, StyleProfile } from "../types/style";

const ROLE_OPTIONS: { value: InferredRole; label: string }[] = [
  { value: "title", label: "主标题 (title)" },
  { value: "subtitle", label: "副标题 (subtitle)" },
  { value: "h1", label: "一级标题 (h1)" },
  { value: "h2", label: "二级标题 (h2)" },
  { value: "h3", label: "三级标题 (h3)" },
  { value: "h4", label: "四级标题 (h4)" },
  { value: "body", label: "正文 (body)" },
  { value: "quote", label: "引用 / 提示框 (quote)" },
  { value: "caption", label: "图表题注 (caption)" },
  { value: "ignore", label: "忽略 (ignore)" },
];

const ROLE_VALUE_SET = new Set<string>(ROLE_OPTIONS.map((o) => o.value));

let pendingConvertOutputHint: { sourcePath: string; outputName: string } | null =
  null;

export function setPendingConvertOutputName(
  sourcePath: string,
  outputName: string | null
): void {
  const clean = outputName?.trim() ?? "";
  pendingConvertOutputHint = clean ? { sourcePath, outputName: clean } : null;
}

function consumePendingConvertOutputName(sourcePath: string): string | null {
  if (
    pendingConvertOutputHint &&
    pendingConvertOutputHint.sourcePath === sourcePath
  ) {
    const value = pendingConvertOutputHint.outputName;
    pendingConvertOutputHint = null;
    return value;
  }
  return null;
}

function getBaseName(filePath: string): string {
  const idx = Math.max(filePath.lastIndexOf("\\"), filePath.lastIndexOf("/"));
  return idx >= 0 ? filePath.slice(idx + 1) : filePath;
}

function getConfidenceStyle(confidence: number): string {
  const pct = Math.round(confidence * 100);
  if (pct >= 80) {
    return "bg-emerald-50 text-emerald-700 border-emerald-200/80";
  }
  if (pct >= 55) {
    return "bg-amber-50 text-amber-800 border-amber-200/80";
  }
  return "bg-zinc-100 text-zinc-600 border-zinc-200/80";
}

export function StyleRoleMappingModal() {
  const pending = useAppStore((s) => s.pendingStyleAnalysis);
  const clearPendingStyleAnalysis = useAppStore(
    (s) => s.clearPendingStyleAnalysis
  );
  const confirmExtractStyleWithMapping = useAppStore(
    (s) => s.confirmExtractStyleWithMapping
  );
  const saveStyleProfile = useAppStore((s) => s.saveStyleProfile);
  const convertDocxToOd = useAppStore((s) => s.convertDocxToOd);
  const showToast = useAppStore((s) => s.showToast);

  const [roleSelections, setRoleSelections] = useState<Record<string, string>>(
    {}
  );
  const [templateName, setTemplateName] = useState("");
  const [outputName, setOutputName] = useState("");
  const [alsoInstallTemplate, setAlsoInstallTemplate] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  useEffect(() => {
    if (!pending) return;
    const initialMap: Record<string, string> = {};
    for (const cluster of pending.analysis.clusters) {
      initialMap[cluster.clusterId] = cluster.suggestedRole || "body";
    }
    const baseName = getBaseName(pending.sourcePath);
    const stem = baseName.replace(/\.docx$/i, "") || "转换文档";
    const hintedOutput =
      pending.mode === "convert"
        ? consumePendingConvertOutputName(pending.sourcePath)
        : null;

    setRoleSelections(initialMap);
    setTemplateName(pending.analysis.profile.name || `${stem} (范文提取)`);
    setOutputName(hintedOutput || stem);
    setAlsoInstallTemplate(true);
    setSubmitting(false);
    setSubmitError(null);
  }, [pending]);

  useEffect(() => {
    if (!pending) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !submitting) {
        clearPendingStyleAnalysis();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [pending, submitting, clearPendingStyleAnalysis]);

  const modifiedCount = useMemo(() => {
    if (!pending) return 0;
    let count = 0;
    for (const c of pending.analysis.clusters) {
      const selected = roleSelections[c.clusterId] ?? c.suggestedRole;
      if (selected !== c.suggestedRole) count++;
    }
    return count;
  }, [pending, roleSelections]);

  if (!pending) return null;

  const { sourcePath, mode, analysis } = pending;
  const sourceFileName = getBaseName(sourcePath);

  // Build explicit overrides map so Rust prioritizes user-changed roles cleanly
  const buildOverrideMapping = (): Record<string, string> => {
    const overrides: Record<string, string> = {};
    for (const cluster of analysis.clusters) {
      const chosen = roleSelections[cluster.clusterId] ?? cluster.suggestedRole;
      if (chosen !== cluster.suggestedRole) {
        overrides[cluster.clusterId] = chosen;
      }
    }
    return overrides;
  };

  const handleResetSuggestions = () => {
    const resetMap: Record<string, string> = {};
    for (const cluster of analysis.clusters) {
      resetMap[cluster.clusterId] = cluster.suggestedRole || "body";
    }
    setRoleSelections(resetMap);
  };

  const handleConfirmExtract = async () => {
    const cleanTemplateName =
      templateName.trim() || analysis.profile.name || "提取样式模板";
    setSubmitting(true);
    setSubmitError(null);
    try {
      const saved = await confirmExtractStyleWithMapping(
        cleanTemplateName,
        buildOverrideMapping()
      );
      if (!saved) {
        setSubmitError("安装 .ods 样式模板未完成，请检查模板参数或重试。");
      }
    } catch (e) {
      setSubmitError(String(e));
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmConvert = async () => {
    const cleanOutput = outputName.trim();
    if (!cleanOutput) {
      showToast("info", "请输入目标 .od 文档文件名");
      return;
    }

    setSubmitting(true);
    setSubmitError(null);
    try {
      const overrideMapping = buildOverrideMapping();
      const mapped = await applyRoleMappingToProfile(analysis, overrideMapping);
      const cleanName =
        templateName.trim() ||
        mapped.name ||
        `${cleanOutput.replace(/\.od$/i, "")} (范文提取)`;

      let targetProfile: StyleProfile = {
        ...cloneStyleProfile(mapped),
        schemaVersion: CURRENT_STYLE_SCHEMA_VERSION,
        id: mapped.id?.trim() || `custom-${Date.now().toString(36)}`,
        name: cleanName,
        category: "custom",
      };

      const validationErr = validateStyleProfile(targetProfile);
      if (validationErr) {
        setSubmitError(`提取样式校验失败：${validationErr}`);
        showToast("error", `提取样式校验失败：${validationErr}`);
        return;
      }

      if (alsoInstallTemplate) {
        const prevToastId = useAppStore.getState().toast?.id;
        await saveStyleProfile(targetProfile);
        const afterSave = useAppStore.getState();
        if (
          afterSave.toast?.id !== prevToastId &&
          afterSave.toast?.type === "error"
        ) {
          setSubmitError(afterSave.toast.text);
          return;
        }
        const installedMatch = afterSave.customStyles.find(
          (s) => s.id === targetProfile.id || s.name === targetProfile.name
        );
        if (installedMatch) {
          targetProfile = installedMatch;
        }
      }

      const outPath = await convertDocxToOd(
        sourcePath,
        targetProfile,
        overrideMapping,
        cleanOutput
      );
      if (!outPath) {
        setSubmitError("转换生成 .od 文档未完成，请重试。");
      }
    } catch (e) {
      const msg = String(e);
      setSubmitError(msg);
      showToast("error", `应用角色映射并转换 .od 失败: ${msg}`);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      onClick={() => !submitting && clearPendingStyleAnalysis()}
      className="no-print fixed inset-0 z-[55] bg-zinc-950/45 backdrop-blur-[2px] flex items-center justify-center p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-4xl max-h-[88vh] bg-white rounded-2xl border border-zinc-200/90 shadow-[0_24px_64px_-16px_rgba(15,23,42,0.28)] flex flex-col overflow-hidden"
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-zinc-200/80 bg-[#FAFAFB] flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-8 h-8 rounded-xl bg-indigo-600 text-white flex items-center justify-center shrink-0">
              <Sparkles className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-sm font-semibold text-zinc-900">
                  {mode === "extract"
                    ? "确认样式角色映射 · 提取为 .ods 模板"
                    : "确认样式角色映射 · 生成 .od 文档"}
                </h2>
                <span className="text-[10.5px] font-medium px-1.5 py-0.5 rounded-md bg-zinc-100 text-zinc-600 tabular-nums">
                  {analysis.clusters.length} 组段落特征
                </span>
                {modifiedCount > 0 && (
                  <span className="text-[10.5px] font-medium px-1.5 py-0.5 rounded-md bg-indigo-50 text-indigo-700 border border-indigo-200/70 tabular-nums">
                    已手动调整 {modifiedCount} 组
                  </span>
                )}
              </div>
              <p className="text-[11.5px] text-zinc-500 truncate mt-0.5">
                来源文件：{sourceFileName}
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={submitting}
            onClick={() => clearPendingStyleAnalysis()}
            title="关闭 (Esc)"
            className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-900 hover:bg-zinc-200/60 disabled:opacity-40 transition-colors cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 min-h-0 overflow-y-auto p-5 space-y-4">
          {/* Warnings banner (amber) */}
          {analysis.warnings.length > 0 && (
            <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200/90 text-amber-900 space-y-1.5">
              <div className="flex items-center gap-2 text-xs font-semibold text-amber-900">
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                <span>解析注意事项 ({analysis.warnings.length})</span>
              </div>
              <ul className="space-y-1 pl-6 list-disc text-[11.5px] text-amber-800 leading-relaxed">
                {analysis.warnings.map((w, idx) => (
                  <li key={idx}>{w}</li>
                ))}
              </ul>
            </div>
          )}

          {/* Summary strip */}
          {analysis.summary.length > 0 && (
            <div className="p-3.5 rounded-xl bg-[#FAFAFB] border border-zinc-200/80 space-y-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-800">
                <Info className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
                <span>版心、页眉页脚与表格推断摘要</span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {analysis.summary.map((item, idx) => (
                  <span
                    key={idx}
                    className="inline-flex items-center px-2.5 py-1 rounded-lg bg-white border border-zinc-200/80 text-[11.5px] text-zinc-700 leading-snug"
                  >
                    {item}
                  </span>
                ))}
              </div>
            </div>
          )}

          {/* Clusters mapping table/list */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="text-xs font-semibold text-zinc-800">
                段落样式聚类与语义角色映射
              </div>
              {modifiedCount > 0 && (
                <button
                  type="button"
                  disabled={submitting}
                  onClick={handleResetSuggestions}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium text-zinc-500 hover:text-zinc-900 hover:bg-zinc-100 transition-colors cursor-pointer"
                >
                  <RotateCcw className="w-3 h-3" />
                  <span>恢复自动建议</span>
                </button>
              )}
            </div>

            {analysis.clusters.length === 0 ? (
              <div className="p-6 rounded-xl border border-dashed border-zinc-200 text-center text-xs text-zinc-400">
                未在文档正文中聚类出显著段落特征，将使用已推断的版心、页眉页脚与默认排版规范继续。
              </div>
            ) : (
              <div className="space-y-2.5">
                {analysis.clusters.map((cluster) => {
                  const chosenRole =
                    roleSelections[cluster.clusterId] ?? cluster.suggestedRole;
                  const isModified = chosenRole !== cluster.suggestedRole;
                  const confPct = Math.round(cluster.confidence * 100);
                  const samples = cluster.sampleTexts.slice(0, 2);
                  const fontSummary =
                    cluster.spec.fontZh === cluster.spec.fontEn ||
                    !cluster.spec.fontEn
                      ? cluster.spec.fontZh || cluster.spec.fontEn || "默认字体"
                      : `${cluster.spec.fontZh} / ${cluster.spec.fontEn}`;

                  return (
                    <div
                      key={cluster.clusterId}
                      className={`p-3.5 rounded-xl border transition-all space-y-2.5 ${
                        chosenRole === "ignore"
                          ? "bg-zinc-50/75 border-zinc-200/70 opacity-75"
                          : isModified
                          ? "bg-indigo-50/25 border-indigo-300/90"
                          : "bg-white border-zinc-200/85"
                      }`}
                    >
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                        {/* Left: Role selector + Confidence + Paragraph count */}
                        <div className="flex items-center gap-2 flex-wrap">
                          <select
                            disabled={submitting}
                            value={chosenRole}
                            onChange={(e) =>
                              setRoleSelections((prev) => ({
                                ...prev,
                                [cluster.clusterId]: e.target.value,
                              }))
                            }
                            aria-label={`聚类 ${cluster.clusterId} 映射角色`}
                            className={`px-2.5 py-1.5 text-xs font-medium rounded-lg border outline-none transition-all cursor-pointer ${
                              isModified
                                ? "bg-indigo-50/70 text-indigo-900 border-indigo-300 focus:border-indigo-500"
                                : "bg-white text-zinc-900 border-zinc-200/90 focus:border-indigo-400"
                            }`}
                          >
                            {ROLE_OPTIONS.map((opt) => (
                              <option key={opt.value} value={opt.value}>
                                {opt.label}
                              </option>
                            ))}
                            {!ROLE_VALUE_SET.has(chosenRole) && (
                              <option value={chosenRole}>{chosenRole}</option>
                            )}
                          </select>

                          <span
                            title="自动角色推断置信度"
                            className={`text-[10.5px] font-medium px-2 py-0.5 rounded-md border tabular-nums ${getConfidenceStyle(
                              cluster.confidence
                            )}`}
                          >
                            置信度 {confPct}%
                          </span>

                          <span className="text-[10.5px] font-medium px-2 py-0.5 rounded-md bg-zinc-100 text-zinc-700 tabular-nums">
                            {cluster.paragraphCount} 段
                          </span>

                          {cluster.detectedNumberingPattern && (
                            <span
                              title="检测到的标题编号模式"
                              className="text-[10.5px] font-mono px-2 py-0.5 rounded-md bg-indigo-50 text-indigo-700 border border-indigo-200/60"
                            >
                              编号：{cluster.detectedNumberingPattern}
                            </span>
                          )}
                        </div>

                        {/* Right: Font / Size / Weight / Color */}
                        <div className="flex items-center gap-2 flex-wrap text-[11px] text-zinc-600 tabular-nums">
                          <span
                            className="w-2.5 h-2.5 rounded-full border border-black/15 shrink-0"
                            style={{ backgroundColor: cluster.spec.color }}
                            title={`颜色 ${cluster.spec.color}`}
                          />
                          <span className="font-medium text-zinc-800">
                            {fontSummary}
                          </span>
                          <span className="text-zinc-300">·</span>
                          <span>{cluster.spec.sizePt}pt</span>
                          <span className="text-zinc-300">·</span>
                          <span>
                            {cluster.spec.bold ? "加粗" : "常规"}
                            {cluster.spec.italic ? " / 斜体" : ""}
                          </span>
                        </div>
                      </div>

                      {/* Sample paragraph texts (first 2) */}
                      {samples.length > 0 && (
                        <div className="space-y-1 pl-2.5 border-l-2 border-zinc-200">
                          {samples.map((text, sIdx) => (
                            <p
                              key={sIdx}
                              title={text}
                              className="text-[11.5px] text-zinc-600 truncate leading-relaxed"
                            >
                              {text}
                            </p>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {submitError && (
            <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-700 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span className="break-all">{submitError}</span>
            </div>
          )}
        </div>

        {/* Footer: Mode-specific inputs & confirm button */}
        <div className="px-5 py-4 bg-[#FAFAFB] border-t border-zinc-200/80 space-y-3 shrink-0">
          {mode === "extract" ? (
            <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
              <div className="flex-1 min-w-0">
                <label className="block text-[11px] font-medium text-zinc-600 mb-1">
                  安装后的 .ods 模板名称
                </label>
                <input
                  type="text"
                  disabled={submitting}
                  value={templateName}
                  onChange={(e) => setTemplateName(e.target.value)}
                  placeholder="输入样式模板名称"
                  className="w-full px-3 py-1.5 text-xs text-zinc-900 bg-white border border-zinc-200/90 rounded-lg outline-none focus:border-indigo-400 focus:ring-2 focus:ring-indigo-500/10 select-text"
                />
              </div>

              <div className="flex items-center justify-end gap-2 shrink-0">
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => clearPendingStyleAnalysis()}
                  className="px-3.5 py-1.5 rounded-lg text-xs font-medium text-zinc-600 hover:text-zinc-900 hover:bg-zinc-200/60 disabled:opacity-45 transition-colors cursor-pointer"
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => void handleConfirmExtract()}
                  className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg text-xs font-medium bg-zinc-900 hover:bg-zinc-800 disabled:opacity-45 disabled:pointer-events-none text-white shadow-xs transition-colors cursor-pointer"
                >
                  {submitting ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <CheckCircle2 className="w-3.5 h-3.5" />
                  )}
                  <span>
                    {submitting ? "正在安装模板..." : "确认并安装为 .ods 模板"}
                  </span>
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-medium text-zinc-600 mb-1">
                    目标 .od 文档文件名
                  </label>
                  <div className="flex items-center bg-white border border-zinc-200/90 rounded-lg focus-within:border-indigo-400 focus-within:ring-2 focus-within:ring-indigo-500/10 overflow-hidden">
                    <input
                      type="text"
                      disabled={submitting}
                      value={outputName}
                      onChange={(e) => setOutputName(e.target.value)}
                      placeholder="输入新 .od 文件名"
                      className="flex-1 min-w-0 px-3 py-1.5 text-xs text-zinc-900 bg-transparent outline-none select-text"
                    />
                    <span className="px-2 py-1.5 text-[11px] font-mono text-zinc-500 bg-zinc-50 border-l border-zinc-200/75 select-none">
                      .od
                    </span>
                  </div>
                </div>

                <div>
                  <label className="block text-[11px] font-medium text-zinc-600 mb-1">
                    {alsoInstallTemplate
                      ? "同步安装的 .ods 模板名称"
                      : "内嵌样式快照名称"}
                  </label>
                  <input
                    type="text"
                    disabled={submitting}
                    value={templateName}
                    onChange={(e) => setTemplateName(e.target.value)}
                    placeholder="输入样式名称"
                    className="w-full px-3 py-1.5 text-xs text-zinc-900 bg-white border border-zinc-200/90 rounded-lg outline-none focus:border-indigo-400 focus:ring-2 focus:ring-indigo-500/10 select-text"
                  />
                </div>
              </div>

              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <label className="inline-flex items-center gap-2 text-xs text-zinc-700 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    disabled={submitting}
                    checked={alsoInstallTemplate}
                    onChange={(e) => setAlsoInstallTemplate(e.target.checked)}
                    className="rounded accent-zinc-900 cursor-pointer"
                  />
                  <span>同时将此样式安装到本机 .ods 模板库</span>
                </label>

                <div className="flex items-center justify-end gap-2 shrink-0">
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => clearPendingStyleAnalysis()}
                    className="px-3.5 py-1.5 rounded-lg text-xs font-medium text-zinc-600 hover:text-zinc-900 hover:bg-zinc-200/60 disabled:opacity-45 transition-colors cursor-pointer"
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    disabled={submitting || !outputName.trim()}
                    onClick={() => void handleConfirmConvert()}
                    className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg text-xs font-medium bg-zinc-900 hover:bg-zinc-800 disabled:opacity-45 disabled:pointer-events-none text-white shadow-xs transition-colors cursor-pointer"
                  >
                    {submitting ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <FileOutput className="w-3.5 h-3.5" />
                    )}
                    <span>
                      {submitting ? "正在生成 .od..." : "确认映射并生成 .od"}
                    </span>
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
