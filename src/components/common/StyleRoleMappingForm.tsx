import { AlertTriangle, Info, RotateCcw } from "lucide-react";
import type {
  DocxStyleAnalysis,
  InferredRole,
  InferredRoleCluster,
} from "../../types/style";
import { UI_SELECT_CLS } from "./FormControls";

export const ROLE_OPTIONS: { value: InferredRole; label: string }[] = [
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

/**
 * Builds an explicit role override map containing only clusters whose selected role
 * differs from the automatically inferred suggestion.
 */
export function buildRoleOverrideMapping(
  clusters: readonly InferredRoleCluster[],
  roleSelections: Record<string, string>
): Record<string, string> {
  const overrides: Record<string, string> = {};
  for (const cluster of clusters) {
    const chosen = roleSelections[cluster.clusterId] ?? cluster.suggestedRole;
    if (chosen !== cluster.suggestedRole) {
      overrides[cluster.clusterId] = chosen;
    }
  }
  return overrides;
}

export interface StyleRoleMappingFormProps {
  analysis: DocxStyleAnalysis;
  roleSelections: Record<string, string>;
  onChangeRole: (clusterId: string, nextRole: string) => void;
  onResetSuggestions: () => void;
  disabled?: boolean;
  compact?: boolean;
}

/**
 * Pure presentation form for reviewing inferred DOCX style clusters, page/table
 * summaries, warnings, and manually adjusting semantic role mappings.
 */
export function StyleRoleMappingForm({
  analysis,
  roleSelections,
  onChangeRole,
  onResetSuggestions,
  disabled = false,
  compact = false,
}: StyleRoleMappingFormProps) {
  let modifiedCount = 0;
  for (const cluster of analysis.clusters) {
    const selected = roleSelections[cluster.clusterId] ?? cluster.suggestedRole;
    if (selected !== cluster.suggestedRole) modifiedCount += 1;
  }

  return (
    <div className={compact ? "space-y-3" : "space-y-4"}>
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

      <div className="space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="text-xs font-semibold text-[#0F172A]">
            段落样式聚类与语义角色映射
          </div>
          {modifiedCount > 0 && (
            <button
              type="button"
              disabled={disabled}
              onClick={onResetSuggestions}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium text-[#475569] hover:text-[#0F172A] hover:bg-[#EEF1F5] transition-colors cursor-pointer disabled:opacity-45"
            >
              <RotateCcw className="w-3 h-3" strokeWidth={1.5} />
              <span>恢复自动建议</span>
            </button>
          )}
        </div>

        {analysis.clusters.length === 0 ? (
          <div className="p-5 rounded-xl border border-dashed border-[rgba(15,23,42,0.12)] text-center text-xs text-[#94A3B8]">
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
                  className={`p-3 rounded-xl border transition-all duration-150 space-y-2 ${
                    chosenRole === "ignore"
                      ? "bg-[#FAFBFC] border-[rgba(15,23,42,0.06)] opacity-70"
                      : isModified
                      ? "bg-[#EFF6FF]/45 border-[#93C5FD]"
                      : "bg-white border-[rgba(15,23,42,0.08)]"
                  }`}
                >
                  <div
                    className={`flex flex-col ${
                      compact ? "" : "sm:flex-row sm:items-center"
                    } justify-between gap-2`}
                  >
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <select
                        disabled={disabled}
                        value={chosenRole}
                        onChange={(e) =>
                          onChangeRole(cluster.clusterId, e.target.value)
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
                      <span
                        className="h-2.5 w-px bg-[rgba(15,23,42,0.12)]"
                        aria-hidden="true"
                      />
                      <span>{cluster.spec.sizePt}pt</span>
                      <span
                        className="h-2.5 w-px bg-[rgba(15,23,42,0.12)]"
                        aria-hidden="true"
                      />
                      <span>
                        {cluster.spec.bold ? "加粗" : "常规"}
                        {cluster.spec.italic ? " / 斜体" : ""}
                      </span>
                    </div>
                  </div>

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
    </div>
  );
}
