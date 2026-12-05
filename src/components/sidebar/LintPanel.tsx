import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Info,
  Loader2,
  MapPin,
  ShieldCheck,
  Wand2,
} from "lucide-react";
import { useJumpToBlock } from "../../hooks/useJumpToBlock";
import { sendAgentPrompt } from "../../lib/agent";
import { useAppStore } from "../../store/useAppStore";
import type { LintIssue } from "../../types/document";
import { OneDocAiPrismIcon } from "../common/BrandIcons";
import { UI_BTN_COBALT_CLS, UI_BTN_SOFT_COBALT_CLS } from "../common/FormControls";
import { ReadOnlyExternalNotice } from "../common/ReadOnlyExternalNotice";

function ScoreRing({ score }: { score: number }) {
  const radius = 19;
  const circumference = 2 * Math.PI * radius;
  const clamped = Math.max(0, Math.min(100, score));
  const offset = circumference * (1 - clamped / 100);
  const strokeColor =
    clamped >= 90 ? "#0E7A5F" : clamped >= 70 ? "#D97706" : "#C2253A";
  const textCls =
    clamped >= 90
      ? "text-[#0E7A5F]"
      : clamped >= 70
      ? "text-[#B45309]"
      : "text-[#C2253A]";

  return (
    <div className="relative w-12 h-12 shrink-0 flex items-center justify-center">
      <svg className="w-12 h-12 -rotate-90" viewBox="0 0 48 48">
        <circle
          cx="24"
          cy="24"
          r={radius}
          fill="none"
          stroke="#E2E8F0"
          strokeWidth="4"
        />
        <circle
          cx="24"
          cy="24"
          r={radius}
          fill="none"
          stroke={strokeColor}
          strokeWidth="4"
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={offset}
          className="transition-all duration-300"
        />
      </svg>
      <span
        className={`absolute text-xs font-mono font-bold tabular-nums ${textCls}`}
      >
        {clamped}
      </span>
    </div>
  );
}

function IssueCard({
  issue,
  isSelected,
  onJump,
  onFixSingle,
}: {
  issue: LintIssue;
  isSelected: boolean;
  onJump: (blockId: string) => void;
  onFixSingle: (issueId: string) => void;
}) {
  const isError = issue.severity === "error";
  const isWarning = issue.severity === "warning";

  const surfaceCls = isSelected
    ? "bg-[#EFF6FF]/65 ai-luminous-rim"
    : isError
    ? "bg-white border border-[#F5C2C8] hover:border-[#C2253A]/45"
    : isWarning
    ? "bg-white border border-[#FDE68A] hover:border-[#D97706]/50"
    : "bg-white border border-[rgba(15,23,42,0.06)] hover:border-[rgba(15,23,42,0.14)]";

  return (
    <div
      onClick={() => {
        if (issue.blockId) onJump(issue.blockId);
      }}
      className={`rounded-xl p-2.5 space-y-1.5 transition-all duration-150 ${
        issue.blockId ? "cursor-pointer" : ""
      } ${surfaceCls}`}
    >
      <div className="flex items-start justify-between gap-1.5">
        <div className="flex items-center gap-1.5 min-w-0">
          {isError ? (
            <AlertCircle className="w-3.5 h-3.5 text-[#C2253A] shrink-0" strokeWidth={1.5} />
          ) : isWarning ? (
            <AlertTriangle className="w-3.5 h-3.5 text-[#D97706] shrink-0" strokeWidth={1.5} />
          ) : (
            <Info className="w-3.5 h-3.5 text-[#2563EB] shrink-0" strokeWidth={1.5} />
          )}
          <span className="text-[10px] font-mono px-1.5 py-[1px] rounded bg-[#F1F5F9] text-[#475569] truncate">
            {issue.rule}
          </span>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {issue.autoFixable && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onFixSingle(issue.id);
              }}
              title="自动修复此项"
              className="px-1.5 py-0.5 rounded-md text-[10px] font-medium bg-[#E3F6EF] hover:bg-[#D1F0E5] text-[#0E7A5F] transition-colors cursor-pointer"
            >
              修复
            </button>
          )}
          {issue.blockId && (
            <span
              className="inline-flex items-center gap-0.5 text-[10px] text-[#2563EB] font-medium"
              title="点击跳转到对应区块"
            >
              <MapPin className="w-2.5 h-2.5" strokeWidth={1.5} />
              定位
            </span>
          )}
        </div>
      </div>

      <p className="text-[11.5px] leading-relaxed text-[#0F172A]">
        {issue.message}
      </p>

      {issue.suggestion && (
        <p className="text-[10.5px] text-[#475569] leading-relaxed bg-[#FAFBFC] rounded-lg px-2 py-1 border border-[rgba(15,23,42,0.06)]">
          建议：{issue.suggestion}
        </p>
      )}
    </div>
  );
}

export function LintPanel() {
  const lintReport = useAppStore((s) => s.lintReport);
  const lintRunning = useAppStore((s) => s.lintRunning);
  const activeFileKind = useAppStore((s) => s.activeFileKind);
  const isAgentRunning = useAppStore((s) => s.isAgentRunning);
  const selectedBlockIds = useAppStore((s) => s.selectedBlockIds);

  const runDocumentLint = useAppStore((s) => s.runDocumentLint);
  const applyLintAutoFix = useAppStore((s) => s.applyLintAutoFix);
  const handleJump = useJumpToBlock();

  if (activeFileKind === "docx" || activeFileKind === "pdf") {
    const extLabel = activeFileKind === "pdf" ? "PDF" : "DOCX";
    return (
      <div className="flex-1 flex flex-col items-center justify-center">
        <ReadOnlyExternalNotice
          title={`外部 ${extLabel} 只读预览模式`}
          description="点击文档顶部的「导入为可编辑文档」后，即可执行标题层级、编号、图注与公文合规定检。"
          icon={<ShieldCheck className="w-4 h-4" strokeWidth={1.5} />}
        />
      </div>
    );
  }

  const autoFixableCount =
    lintReport?.issues.filter((i) => i.autoFixable).length ?? 0;

  const handleAiFix = () => {
    if (!lintReport || lintReport.issues.length === 0 || isAgentRunning) return;
    const summaryLines = lintReport.issues
      .slice(0, 15)
      .map(
        (it, idx) =>
          `${idx + 1}. [${it.severity}/${it.rule}]${
            it.blockId ? ` (blockId: ${it.blockId})` : ""
          } ${it.message}${it.suggestion ? `（建议：${it.suggestion}）` : ""}`
      )
      .join("\n");
    const prompt = `请根据当前文档合规定检结果，在不改变原文事实与语义的前提下修复以下问题，并调用 lint_document 复检确认：\n${summaryLines}`;
    void sendAgentPrompt(prompt);
  };

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      {/* Action Header */}
      <div className="p-2.5 border-b border-[var(--border-hairline)] space-y-2 shrink-0">
        <button
          type="button"
          onClick={() => void runDocumentLint()}
          disabled={lintRunning}
          className={`w-full ${UI_BTN_COBALT_CLS}`}
        >
          {lintRunning ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin" strokeWidth={1.5} />
          ) : (
            <ShieldCheck className="w-3.5 h-3.5" strokeWidth={1.5} />
          )}
          <span>{lintRunning ? "正在定检..." : "运行合规定检"}</span>
        </button>

        {lintReport && (
          <div className="p-2.5 rounded-xl bg-white border border-[rgba(15,23,42,0.06)] space-y-2.5">
            <div className="flex items-center gap-3">
              <ScoreRing score={lintReport.score} />
              <div className="min-w-0 flex-1">
                <div className="text-xs font-semibold text-[#0F172A]">
                  {lintReport.score >= 95
                    ? "排版高度合规"
                    : lintReport.score >= 80
                    ? "整体规范良好"
                    : "存在待整改规范项"}
                </div>
                <div className="text-[10.5px] font-mono text-[#94A3B8] mt-0.5 tabular-nums">
                  检查于{" "}
                  {new Date(lintReport.checkedAt).toLocaleTimeString("zh-CN", {
                    hour12: false,
                  })}
                </div>
              </div>
            </div>

            <div className="grid grid-cols-3 gap-1.5 text-center">
              <div className="px-1.5 py-1 rounded-lg bg-[#FDECEE]">
                <div className="text-[11px] font-mono font-semibold text-[#C2253A] tabular-nums">
                  {lintReport.summary.errors}
                </div>
                <div className="text-[10px] text-[#C2253A]">错误</div>
              </div>
              <div className="px-1.5 py-1 rounded-lg bg-[#FEF3C7]">
                <div className="text-[11px] font-mono font-semibold text-[#B45309] tabular-nums">
                  {lintReport.summary.warnings}
                </div>
                <div className="text-[10px] text-[#B45309]">警告</div>
              </div>
              <div className="px-1.5 py-1 rounded-lg bg-[#EFF6FF]">
                <div className="text-[11px] font-mono font-semibold text-[#2563EB] tabular-nums">
                  {lintReport.summary.infos}
                </div>
                <div className="text-[10px] text-[#2563EB]">提示</div>
              </div>
            </div>

            {lintReport.issues.length > 0 && (
              <div className="flex flex-col gap-1.5 pt-0.5">
                {autoFixableCount > 0 && (
                  <button
                    type="button"
                    onClick={() => applyLintAutoFix()}
                    className="w-full flex items-center justify-center gap-1.5 py-1.5 px-2.5 rounded-lg text-[11.5px] font-medium bg-[#E3F6EF] hover:bg-[#D1F0E5] text-[#0E7A5F] border border-[#A7E3CE] transition-colors duration-150 cursor-pointer"
                  >
                    <Wand2 className="w-3.5 h-3.5" strokeWidth={1.5} />
                    <span>一键自动修复 ({autoFixableCount})</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleAiFix}
                  disabled={isAgentRunning}
                  className={`w-full ${UI_BTN_SOFT_COBALT_CLS} text-[11.5px]`}
                >
                  <OneDocAiPrismIcon size="xs" variant="plain" />
                  <span>让 AI 修复</span>
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Issues List */}
      <div className="flex-1 overflow-y-auto px-2.5 py-2.5 space-y-2">
        {!lintReport ? (
          <div className="p-4 rounded-xl bg-white border border-[rgba(15,23,42,0.06)] text-center space-y-2">
            <div className="w-8 h-8 rounded-lg bg-[#EFF6FF] text-[#2563EB] flex items-center justify-center mx-auto">
              <ShieldCheck className="w-4 h-4" strokeWidth={1.5} />
            </div>
            <p className="text-xs font-semibold text-[#0F172A]">
              排版与国标合规定检
            </p>
            <p className="text-[11px] text-[#475569] leading-relaxed">
              自动核验标题跳级、重复编号、图表题注序号、表格列对齐、空段落、公文 GB/T 9704 规范与系统字体安装情况。
            </p>
          </div>
        ) : lintReport.issues.length === 0 ? (
          <div className="p-4 rounded-xl bg-[#E3F6EF] text-center space-y-1.5">
            <CheckCircle2 className="w-6 h-6 text-[#0E7A5F] mx-auto" strokeWidth={1.5} />
            <p className="text-xs font-semibold text-[#0E7A5F]">
              合规定检全部通过
            </p>
            <p className="text-[11px] text-[#0E7A5F]/85">
              当前文档未发现标题层级、编号、表格或样式规范问题。
            </p>
          </div>
        ) : (
          lintReport.issues.map((issue) => (
            <IssueCard
              key={issue.id}
              issue={issue}
              isSelected={
                Boolean(issue.blockId) &&
                selectedBlockIds.includes(issue.blockId!)
              }
              onJump={handleJump}
              onFixSingle={(id) => applyLintAutoFix([id])}
            />
          ))
        )}
      </div>
    </div>
  );
}
