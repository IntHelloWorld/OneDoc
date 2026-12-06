import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  FileOutput,
  Info,
  Layers,
  Loader2,
  RotateCcw,
  X,
} from "lucide-react";
import {
  CURRENT_STYLE_SCHEMA_VERSION,
  cloneStyleProfile,
} from "../../presets/stylePresets";
import { validateStyleProfile } from "../../lib/style";
import { applyRoleMappingToProfile } from "../../lib/tauri";
import { useAppStore } from "../../store/useAppStore";
import type { InferredRole, StyleProfile } from "../../types/style";
import {
  UI_BTN_COBALT_CLS,
  UI_BTN_GHOST_CLS,
  UI_INPUT_CLS,
  UI_SELECT_CLS,
} from "../common/FormControls";
import { ModalDialog } from "../common/ModalDialog";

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

function getBaseName(filePath: string): string {
  const idx = Math.max(filePath.lastIndexOf("\\"), filePath.lastIndexOf("/"));
  return idx >= 0 ? filePath.slice(idx + 1) : filePath;
}

function getConfidenceStyle(confidence: number): string {
  const pct = Math.round(confidence * 100);
  if (pct >= 80) {
    return "bg-[#E3F6EF] text-[#0E7A5F] border-[#A7F3D0]";
  }
  if (pct >= 55) {
    return "bg-[#FEF3C7] text-[#B45309] border-[#FDE68A]";
  }
  return "bg-[#EEF1F5] text-[#475569] border-[rgba(15,23,42,0.08)]";
}

export function StyleRoleMappingModal() {
  const pending = useAppStore((s) => s.pendingStyleAnalysis);
  const clearPendingStyleAnalysis = useAppStore(
    (s) => s.clearPendingStyleAnalysis
  );
  const consumePendingConvertOutputHint = useAppStore(
    (s) => s.consumePendingConvertOutputHint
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
    const stem = baseName.replace(/\.(docx|doc)$/i, "") || "转换文档";
    const hintedOutput =
      pending.mode === "convert"
        ? consumePendingConvertOutputHint(pending.sourcePath)
        : null;

    setRoleSelections(initialMap);
    setTemplateName(pending.analysis.profile.name || `${stem} (范文提取)`);
    setOutputName(hintedOutput || stem);
    setAlsoInstallTemplate(true);
    setSubmitting(false);
    setSubmitError(null);
  }, [pending, consumePendingConvertOutputHint]);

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
        const saved = await saveStyleProfile(targetProfile);
        if (!saved) {
          const errToast = useAppStore.getState().toast;
          setSubmitError(
            errToast?.type === "error"
              ? errToast.text
              : "保存本机样式模板 (.ods) 失败"
          );
          return;
        }
        targetProfile = saved;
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
    <ModalDialog
      open={Boolean(pending)}
      onClose={clearPendingStyleAnalysis}
      closeDisabled={submitting}
      size="xl"
      layer="stacked"
      ariaLabel="范文样式角色映射确认"
      backdropClassName="no-print"
      panelClassName="max-h-[88vh] flex flex-col onedoc-modal-shadow"
    >
        {/* Header */}
        <div className="px-5 py-4 border-b border-[rgba(15,23,42,0.06)] bg-white flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-[#EFF6FF] text-[#2563EB] flex items-center justify-center shrink-0">
              <Layers className="w-4 h-4" strokeWidth={1.5} />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-sm font-semibold text-[#0F172A]">
                  {mode === "extract"
                    ? "确认样式角色映射 · 提取为 .ods 模板"
                    : "确认样式角色映射 · 生成 .od 文档"}
                </h2>
                <span className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-[#EEF1F5] text-[#475569] tabular-nums">
                  {analysis.clusters.length} 组段落特征
                </span>
                {modifiedCount > 0 && (
                  <span className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-[#EFF6FF] text-[#1D4ED8] border border-[#BFDBFE] tabular-nums">
                    已手动调整 {modifiedCount} 组
                  </span>
                )}
              </div>
              <p className="text-[11.5px] text-[#475569] truncate mt-0.5">
                来源文件：{sourceFileName}
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={submitting}
            onClick={() => clearPendingStyleAnalysis()}
            title="关闭 (Esc)"
            aria-label="关闭样式角色映射弹窗"
            className="p-1.5 rounded-lg text-[#64748B] hover:text-[#0F172A] hover:bg-[#EEF1F5] disabled:opacity-40 transition-colors cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" strokeWidth={1.5} />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 min-h-0 overflow-y-auto p-5 space-y-4 bg-white">
          {/* Warnings banner (amber) */}
          {analysis.warnings.length > 0 && (
            <div className="p-3.5 rounded-xl bg-[#FEF3C7]/75 border border-[#FDE68A] text-[#92400E] space-y-1.5">
              <div className="flex items-center gap-2 text-xs font-semibold text-[#92400E]">
                <AlertTriangle className="w-4 h-4 text-[#B45309] shrink-0" strokeWidth={1.5} />
                <span>解析注意事项 ({analysis.warnings.length})</span>
              </div>
              <ul className="space-y-1 pl-6 list-disc text-[11.5px] text-[#B45309] leading-relaxed">
                {analysis.warnings.map((w, idx) => (
                  <li key={idx}>{w}</li>
                ))}
              </ul>
            </div>
          )}

          {/* Summary strip */}
          {analysis.summary.length > 0 && (
            <div className="p-3.5 rounded-xl bg-[#FAFBFC] border border-[rgba(15,23,42,0.06)] space-y-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-[#0F172A]">
                <Info className="w-3.5 h-3.5 text-[#2563EB] shrink-0" strokeWidth={1.5} />
                <span>版心、页眉页脚与表格推断摘要</span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {analysis.summary.map((item, idx) => (
                  <span
                    key={idx}
                    className="inline-flex items-center px-2.5 py-1 rounded-lg bg-white border border-[rgba(15,23,42,0.06)] text-[11.5px] text-[#475569] leading-snug"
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
              <div className="text-xs font-semibold text-[#0F172A]">
                段落样式聚类与语义角色映射
              </div>
              {modifiedCount > 0 && (
                <button
                  type="button"
                  disabled={submitting}
                  onClick={handleResetSuggestions}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium text-[#475569] hover:text-[#0F172A] hover:bg-[#EEF1F5] transition-colors cursor-pointer"
                >
                  <RotateCcw className="w-3 h-3" strokeWidth={1.5} />
                  <span>恢复自动建议</span>
                </button>
              )}
            </div>

            {analysis.clusters.length === 0 ? (
              <div className="p-6 rounded-xl border border-dashed border-[rgba(15,23,42,0.12)] text-center text-xs text-[#94A3B8]">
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
                      className={`p-3.5 rounded-xl border transition-all duration-150 space-y-2.5 ${
                        chosenRole === "ignore"
                          ? "bg-[#FAFBFC] border-[rgba(15,23,42,0.06)] opacity-70"
                          : isModified
                          ? "bg-[#EFF6FF]/45 border-[#93C5FD]"
                          : "bg-white border-[rgba(15,23,42,0.08)]"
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
                            style={{ paddingRight: "2rem" }}
                            className={`${UI_SELECT_CLS} w-auto font-medium ${
                              isModified
                                ? "bg-[#EFF6FF] text-[#1D4ED8] border-[#93C5FD]"
                                : ""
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

                          <span className="text-[10.5px] font-medium px-2 py-0.5 rounded-md bg-[#EEF1F5] text-[#475569] tabular-nums">
                            {cluster.paragraphCount} 段
                          </span>

                          {cluster.detectedNumberingPattern && (
                            <span
                              title="检测到的标题编号模式"
                              className="text-[10.5px] font-mono px-2 py-0.5 rounded-md bg-[#EFF6FF] text-[#1D4ED8] border border-[#BFDBFE]"
                            >
                              编号：{cluster.detectedNumberingPattern}
                            </span>
                          )}
                        </div>

                        {/* Right: Font / Size / Weight / Color */}
                        <div className="flex items-center gap-2 flex-wrap text-[11px] text-[#475569] tabular-nums">
                          <span
                            className="w-3 h-3 rounded-full p-[1px] bg-white border border-[#CBD5E1] shrink-0 flex items-center justify-center"
                            title={`颜色 ${cluster.spec.color}`}
                          >
                            <span
                              className="block w-full h-full rounded-full"
                              style={{ backgroundColor: cluster.spec.color }}
                            />
                          </span>
                          <span className="font-medium text-[#0F172A]">
                            {fontSummary}
                          </span>
                          <span className="text-[#CBD5E1]">·</span>
                          <span>{cluster.spec.sizePt}pt</span>
                          <span className="text-[#CBD5E1]">·</span>
                          <span>
                            {cluster.spec.bold ? "加粗" : "常规"}
                            {cluster.spec.italic ? " / 斜体" : ""}
                          </span>
                        </div>
                      </div>

                      {/* Sample paragraph texts (first 2) */}
                      {samples.length > 0 && (
                        <div className="space-y-1 pl-2.5 border-l-2 border-[rgba(15,23,42,0.10)]">
                          {samples.map((text, sIdx) => (
                            <p
                              key={sIdx}
                              title={text}
                              className="text-[11.5px] text-[#475569] truncate leading-relaxed"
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
            <div className="p-3 rounded-xl bg-[#FDECEE] border border-[#F5C2C8] text-xs text-[#C2253A] flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" strokeWidth={1.5} />
              <span className="break-all">{submitError}</span>
            </div>
          )}
        </div>

        {/* Footer: Mode-specific inputs & confirm button */}
        <div className="px-5 py-4 bg-[#FAFBFC] border-t border-[rgba(15,23,42,0.06)] space-y-3 shrink-0">
          {mode === "extract" ? (
            <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
              <div className="flex-1 min-w-0">
                <label className="block text-[11px] font-medium text-[#475569] mb-1">
                  安装后的 .ods 模板名称
                </label>
                <input
                  type="text"
                  disabled={submitting}
                  value={templateName}
                  onChange={(e) => setTemplateName(e.target.value)}
                  placeholder="输入样式模板名称"
                  className={UI_INPUT_CLS}
                />
              </div>

              <div className="flex items-center justify-end gap-2 shrink-0">
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => clearPendingStyleAnalysis()}
                  className={UI_BTN_GHOST_CLS}
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => void handleConfirmExtract()}
                  className={`${UI_BTN_COBALT_CLS} px-4`}
                >
                  {submitting ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" strokeWidth={1.5} />
                  ) : (
                    <CheckCircle2 className="w-3.5 h-3.5" strokeWidth={1.5} />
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
                  <label className="block text-[11px] font-medium text-[#475569] mb-1">
                    目标 .od 文档文件名
                  </label>
                  <div className="flex items-center bg-white border border-[rgba(15,23,42,0.10)] rounded-lg focus-within:border-[#2563EB] focus-within:ring-2 focus-within:ring-[#2563EB]/12 overflow-hidden">
                    <input
                      type="text"
                      disabled={submitting}
                      value={outputName}
                      onChange={(e) => setOutputName(e.target.value)}
                      placeholder="输入新 .od 文件名"
                      className="flex-1 min-w-0 px-3 py-1.5 text-xs text-[#0F172A] bg-transparent outline-none select-text"
                    />
                    <span className="px-2 py-1.5 text-[11px] font-mono text-[#64748B] bg-[#FAFBFC] border-l border-[rgba(15,23,42,0.06)] select-none">
                      .od
                    </span>
                  </div>
                </div>

                <div>
                  <label className="block text-[11px] font-medium text-[#475569] mb-1">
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
                    className={UI_INPUT_CLS}
                  />
                </div>
              </div>

              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <label className="inline-flex items-center gap-2 text-xs text-[#475569] cursor-pointer select-none">
                  <input
                    type="checkbox"
                    disabled={submitting}
                    checked={alsoInstallTemplate}
                    onChange={(e) => setAlsoInstallTemplate(e.target.checked)}
                    className="rounded accent-[#2563EB] cursor-pointer"
                  />
                  <span>同时将此样式安装到本机 .ods 模板库</span>
                </label>

                <div className="flex items-center justify-end gap-2 shrink-0">
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => clearPendingStyleAnalysis()}
                    className={UI_BTN_GHOST_CLS}
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    disabled={submitting || !outputName.trim()}
                    onClick={() => void handleConfirmConvert()}
                    className={`${UI_BTN_COBALT_CLS} px-4`}
                  >
                    {submitting ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" strokeWidth={1.5} />
                    ) : (
                      <FileOutput className="w-3.5 h-3.5" strokeWidth={1.5} />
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
    </ModalDialog>
  );
}
