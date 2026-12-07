import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, FileUp, Loader2 } from "lucide-react";
import {
  CURRENT_STYLE_SCHEMA_VERSION,
  cloneStyleProfile,
} from "../../presets/stylePresets";
import { sanitizeStyleId, validateStyleProfile } from "../../lib/style";
import {
  analyzeDocxStyles,
  applyRoleMappingToProfile,
  isTauriRuntime,
  pickDocxFile,
} from "../../lib/tauri";
import { useAppStore } from "../../store/useAppStore";
import type { DocxStyleAnalysis, DotxRoleMap, StyleProfile } from "../../types/style";
import {
  UI_BTN_COBALT_CLS,
  UI_BTN_SECONDARY_CLS,
  UI_INPUT_CLS,
} from "../common/FormControls";
import {
  StyleRoleMappingForm,
  buildRoleOverrideMapping,
} from "../common/StyleRoleMappingForm";

function getBaseName(filePath: string): string {
  const idx = Math.max(filePath.lastIndexOf("\\"), filePath.lastIndexOf("/"));
  return idx >= 0 ? filePath.slice(idx + 1) : filePath;
}

export interface StudioWordExtractPanelProps {
  baseProfile: StyleProfile;
  initialSourceDocxPath?: string;
  onApplyExtractedDraft: (params: {
    profile: StyleProfile;
    sourceDocxPath: string;
    roleMap?: DotxRoleMap;
  }) => void;
}

/**
 * In-Studio Word sample extractor panel (`create_from_word` / mapping tab):
 * analyzes a `.docx`/`.doc` sample, presents `<StyleRoleMappingForm />`, and applies
 * mapped roles directly into the Studio sandbox draft without mutating disk or active doc.
 */
export function StudioWordExtractPanel({
  baseProfile,
  initialSourceDocxPath,
  onApplyExtractedDraft,
}: StudioWordExtractPanelProps) {
  const showToast = useAppStore((s) => s.showToast);

  const [sourcePath, setSourcePath] = useState<string>(
    initialSourceDocxPath ?? ""
  );
  const [analyzing, setAnalyzing] = useState(false);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [analysis, setAnalysis] = useState<DocxStyleAnalysis | null>(null);
  const [roleSelections, setRoleSelections] = useState<Record<string, string>>(
    {}
  );
  const [templateName, setTemplateName] = useState("");
  const [appliedOnce, setAppliedOnce] = useState(false);

  const runAnalysis = useCallback(
    async (docxPath: string) => {
      if (!docxPath.trim()) return;
      setSourcePath(docxPath);
      setAnalyzing(true);
      setError(null);
      setAppliedOnce(false);
      try {
        const res = await analyzeDocxStyles(
          docxPath,
          cloneStyleProfile(baseProfile)
        );
        const initialMap: Record<string, string> = {};
        for (const c of res.clusters) {
          initialMap[c.clusterId] = c.suggestedRole || "body";
        }
        const stem =
          getBaseName(docxPath).replace(/\.(docx|doc)$/i, "") || "范文模板";
        setAnalysis(res);
        setRoleSelections(initialMap);
        setTemplateName(res.profile.name || `${stem} (范文提取)`);
      } catch (err) {
        const msg = String(err);
        setError(`分析 Word 范文失败: ${msg}`);
      } finally {
        setAnalyzing(false);
      }
    },
    [baseProfile]
  );

  useEffect(() => {
    if (initialSourceDocxPath && isTauriRuntime()) {
      void runAnalysis(initialSourceDocxPath);
    }
  }, [initialSourceDocxPath, runAnalysis]);

  const handlePickSample = async () => {
    if (!isTauriRuntime()) {
      showToast("info", "请在 Tauri 桌面端中选择 Word 范文 (.docx/.doc)");
      return;
    }
    const picked = await pickDocxFile();
    if (picked) {
      await runAnalysis(picked);
    }
  };

  const handleResetSuggestions = () => {
    if (!analysis) return;
    const resetMap: Record<string, string> = {};
    for (const c of analysis.clusters) {
      resetMap[c.clusterId] = c.suggestedRole || "body";
    }
    setRoleSelections(resetMap);
  };

  const handleApplyToDraft = async () => {
    if (!analysis || applying) return;
    setApplying(true);
    setError(null);
    try {
      const overrideMapping = buildRoleOverrideMapping(
        analysis.clusters,
        roleSelections
      );
      const mapped = isTauriRuntime()
        ? await applyRoleMappingToProfile(analysis, overrideMapping)
        : cloneStyleProfile(analysis.profile);

      const cleanName =
        templateName.trim() || mapped.name || "范文提取模板";
      const finalProfile: StyleProfile = {
        ...cloneStyleProfile(mapped),
        schemaVersion: CURRENT_STYLE_SCHEMA_VERSION,
        id: sanitizeStyleId(`tpl-${Date.now().toString(36)}`),
        name: cleanName,
        category: "custom",
      };
      const validationErr = validateStyleProfile(finalProfile);
      if (validationErr) {
        setError(`提取样式校验失败：${validationErr}`);
        return;
      }

      onApplyExtractedDraft({
        profile: finalProfile,
        sourceDocxPath: sourcePath,
      });
      setAppliedOnce(true);
      showToast("success", "已将映射后的版式规范应用至模板草稿（尚未写入模板库）");
    } catch (err) {
      setError(`应用角色映射失败: ${String(err)}`);
    } finally {
      setApplying(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="p-3.5 rounded-xl border border-[rgba(15,23,42,0.06)] bg-[#FAFBFC] space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="text-xs font-semibold text-[#0F172A]">
              从 Word 范文提取样式规范
            </div>
            <p className="text-[11px] text-[#64748B] mt-0.5 truncate">
              {sourcePath
                ? `当前范文：${getBaseName(sourcePath)}`
                : "选择参考 .docx / .doc 文档，识别标题、正文、页边距与表格样式"}
            </p>
          </div>
          <button
            type="button"
            disabled={analyzing}
            onClick={() => void handlePickSample()}
            className={`${UI_BTN_SECONDARY_CLS} px-2.5 py-1.5 shrink-0`}
          >
            {analyzing ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" strokeWidth={1.5} />
            ) : (
              <FileUp className="w-3.5 h-3.5 text-[#2563EB]" strokeWidth={1.5} />
            )}
            <span>{sourcePath ? "更换范文" : "选择范文"}</span>
          </button>
        </div>
      </div>

      {error && (
        <div className="p-3 rounded-xl bg-[#FDECEE] border border-[#F5C2C8] text-xs text-[#C2253A] flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" strokeWidth={1.5} />
          <span className="break-all">{error}</span>
        </div>
      )}

      {analyzing && (
        <div className="p-6 rounded-xl border border-[rgba(15,23,42,0.06)] bg-white flex items-center justify-center gap-2 text-xs text-[#475569]">
          <Loader2 className="w-4 h-4 animate-spin text-[#2563EB]" strokeWidth={1.5} />
          <span>正在聚类分析 Word 范文排版特征...</span>
        </div>
      )}

      {!analyzing && analysis && (
        <div className="space-y-3">
          <div>
            <label className="block text-[11px] font-medium text-[#475569] mb-1">
              新模板名称
            </label>
            <input
              type="text"
              disabled={applying}
              value={templateName}
              onChange={(e) => setTemplateName(e.target.value)}
              placeholder="输入新模板名称"
              className={UI_INPUT_CLS}
            />
          </div>

          <StyleRoleMappingForm
            analysis={analysis}
            roleSelections={roleSelections}
            onChangeRole={(clusterId, nextRole) =>
              setRoleSelections((prev) => ({ ...prev, [clusterId]: nextRole }))
            }
            onResetSuggestions={handleResetSuggestions}
            disabled={applying}
            compact={true}
          />

          <div className="flex items-center justify-between gap-2 pt-1">
            {appliedOnce ? (
              <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[#0E7A5F]">
                <CheckCircle2 className="w-3.5 h-3.5" strokeWidth={1.5} />
                <span>已应用到工作室草稿</span>
              </span>
            ) : (
              <span className="text-[11px] text-[#64748B]">
                应用后可在左侧实时预览，确认后点右上角「保存模板」
              </span>
            )}
            <button
              type="button"
              disabled={applying}
              onClick={() => void handleApplyToDraft()}
              className={`${UI_BTN_COBALT_CLS} px-3.5 shrink-0`}
            >
              {applying && (
                <Loader2 className="w-3.5 h-3.5 animate-spin" strokeWidth={1.5} />
              )}
              <span>应用到工作室草稿</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
