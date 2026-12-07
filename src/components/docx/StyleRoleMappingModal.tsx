import { useEffect, useMemo, useState } from "react";
import { AlertTriangle, FileOutput, Layers, Loader2, X } from "lucide-react";
import {
  CURRENT_STYLE_SCHEMA_VERSION,
  cloneStyleProfile,
} from "../../presets/stylePresets";
import { validateStyleProfile } from "../../lib/style";
import { applyRoleMappingToProfile } from "../../lib/tauri";
import { useAppStore } from "../../store/useAppStore";
import type { StyleProfile } from "../../types/style";
import {
  UI_BTN_COBALT_CLS,
  UI_BTN_GHOST_CLS,
  UI_INPUT_CLS,
} from "../common/FormControls";
import { ModalDialog } from "../common/ModalDialog";
import {
  StyleRoleMappingForm,
  buildRoleOverrideMapping,
} from "../common/StyleRoleMappingForm";

function getBaseName(filePath: string): string {
  const idx = Math.max(filePath.lastIndexOf("\\"), filePath.lastIndexOf("/"));
  return idx >= 0 ? filePath.slice(idx + 1) : filePath;
}

/**
 * Mount-gated stacked dialog dedicated strictly to converting external `.docx`/`.doc`
 * prose into an independent `.od` document after reviewing inferred role mappings.
 */
export function StyleRoleMappingModal() {
  const pending = useAppStore((s) => s.pendingStyleAnalysis);
  const clearPendingStyleAnalysis = useAppStore(
    (s) => s.clearPendingStyleAnalysis
  );
  const consumePendingConvertOutputHint = useAppStore(
    (s) => s.consumePendingConvertOutputHint
  );
  const convertDocxToOd = useAppStore((s) => s.convertDocxToOd);
  const showToast = useAppStore((s) => s.showToast);

  const [roleSelections, setRoleSelections] = useState<Record<string, string>>(
    {}
  );
  const [templateName, setTemplateName] = useState("");
  const [outputName, setOutputName] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  useEffect(() => {
    if (!pending || pending.mode !== "convert") return;
    const initialMap: Record<string, string> = {};
    for (const cluster of pending.analysis.clusters) {
      initialMap[cluster.clusterId] = cluster.suggestedRole || "body";
    }
    const baseName = getBaseName(pending.sourcePath);
    const stem = baseName.replace(/\.(docx|doc)$/i, "") || "转换文档";
    const hintedOutput = consumePendingConvertOutputHint(pending.sourcePath);

    setRoleSelections(initialMap);
    setTemplateName(pending.analysis.profile.name || `${stem} (范文提取)`);
    setOutputName(hintedOutput || stem);
    setSubmitting(false);
    setSubmitError(null);
  }, [pending, consumePendingConvertOutputHint]);

  const modifiedCount = useMemo(() => {
    if (!pending || pending.mode !== "convert") return 0;
    let count = 0;
    for (const c of pending.analysis.clusters) {
      const selected = roleSelections[c.clusterId] ?? c.suggestedRole;
      if (selected !== c.suggestedRole) count += 1;
    }
    return count;
  }, [pending, roleSelections]);

  if (!pending || pending.mode !== "convert") return null;

  const { sourcePath, analysis } = pending;
  const sourceFileName = getBaseName(sourcePath);

  const handleResetSuggestions = () => {
    const resetMap: Record<string, string> = {};
    for (const cluster of analysis.clusters) {
      resetMap[cluster.clusterId] = cluster.suggestedRole || "body";
    }
    setRoleSelections(resetMap);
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
      const overrideMapping = buildRoleOverrideMapping(
        analysis.clusters,
        roleSelections
      );
      const mapped = await applyRoleMappingToProfile(analysis, overrideMapping);
      const cleanName =
        templateName.trim() ||
        mapped.name ||
        `${cleanOutput.replace(/\.od$/i, "")} (范文提取)`;

      const targetProfile: StyleProfile = {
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
      open
      onClose={clearPendingStyleAnalysis}
      closeDisabled={submitting}
      size="xl"
      layer="stacked"
      ariaLabel="范文样式角色映射确认"
      backdropClassName="no-print"
      panelClassName="max-h-[88vh] flex flex-col onedoc-modal-shadow"
    >
      <div className="px-5 py-4 border-b border-[rgba(15,23,42,0.06)] bg-white flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-8 h-8 rounded-lg bg-[#EFF6FF] text-[#2563EB] flex items-center justify-center shrink-0">
            <Layers className="w-4 h-4" strokeWidth={1.5} />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="text-sm font-semibold text-[#0F172A]">
                确认样式角色映射 · 生成 .od 文档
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

      <div className="flex-1 min-h-0 overflow-y-auto p-5 space-y-4 bg-white">
        <StyleRoleMappingForm
          analysis={analysis}
          roleSelections={roleSelections}
          onChangeRole={(clusterId, nextRole) =>
            setRoleSelections((prev) => ({ ...prev, [clusterId]: nextRole }))
          }
          onResetSuggestions={handleResetSuggestions}
          disabled={submitting}
        />

        {submitError && (
          <div className="p-3 rounded-xl bg-[#FDECEE] border border-[#F5C2C8] text-xs text-[#C2253A] flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" strokeWidth={1.5} />
            <span className="break-all">{submitError}</span>
          </div>
        )}
      </div>

      <div className="px-5 py-4 bg-[#FAFBFC] border-t border-[rgba(15,23,42,0.06)] space-y-3 shrink-0">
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
              内嵌样式快照名称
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

        <div className="flex items-center justify-end gap-2">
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
            <span>{submitting ? "正在生成 .od..." : "确认映射并生成 .od"}</span>
          </button>
        </div>
      </div>
    </ModalDialog>
  );
}
