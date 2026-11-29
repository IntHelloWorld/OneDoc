import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Info,
  Loader2,
  MapPin,
  ShieldCheck,
  Sparkles,
  Wand2,
} from "lucide-react";
import { sendAgentPrompt } from "../../lib/agentEngine";
import { useAppStore } from "../../store/useAppStore";
import type { LintIssue } from "../../types/document";

function ScoreRing({ score }: { score: number }) {
  const radius = 19;
  const circumference = 2 * Math.PI * radius;
  const clamped = Math.max(0, Math.min(100, score));
  const offset = circumference * (1 - clamped / 100);
  const strokeColor =
    clamped >= 90 ? "#10b981" : clamped >= 70 ? "#f59e0b" : "#ef4444";
  const textCls =
    clamped >= 90
      ? "text-emerald-700"
      : clamped >= 70
      ? "text-amber-700"
      : "text-rose-700";

  return (
    <div className="relative w-12 h-12 shrink-0 flex items-center justify-center">
      <svg className="w-12 h-12 -rotate-90" viewBox="0 0 48 48">
        <circle
          cx="24"
          cy="24"
          r={radius}
          fill="none"
          stroke="#e4e4e7"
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
        className={`absolute text-xs font-bold tabular-nums ${textCls}`}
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

  const borderCls = isSelected
    ? "border-indigo-400 bg-indigo-50/40 ring-2 ring-indigo-500/10"
    : isError
    ? "border-rose-200/85 bg-white hover:border-rose-300"
    : isWarning
    ? "border-amber-200/85 bg-white hover:border-amber-300"
    : "border-zinc-200/85 bg-white hover:border-zinc-300";

  return (
    <div
      onClick={() => {
        if (issue.blockId) onJump(issue.blockId);
      }}
      className={`rounded-xl border p-2.5 space-y-1.5 transition-all ${
        issue.blockId ? "cursor-pointer" : ""
      } ${borderCls}`}
    >
      <div className="flex items-start justify-between gap-1.5">
        <div className="flex items-center gap-1.5 min-w-0">
          {isError ? (
            <AlertCircle className="w-3.5 h-3.5 text-rose-600 shrink-0" />
          ) : isWarning ? (
            <AlertTriangle className="w-3.5 h-3.5 text-amber-500 shrink-0" />
          ) : (
            <Info className="w-3.5 h-3.5 text-indigo-500 shrink-0" />
          )}
          <span className="text-[10px] font-mono px-1.5 py-[1px] rounded bg-zinc-100 text-zinc-600 border border-zinc-200/70 truncate">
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
              className="px-1.5 py-0.5 rounded-md text-[10px] font-medium bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200/80 transition-colors cursor-pointer"
            >
              修复
            </button>
          )}
          {issue.blockId && (
            <span
              className="inline-flex items-center gap-0.5 text-[10px] text-indigo-600 font-medium"
              title="点击跳转到对应区块"
            >
              <MapPin className="w-2.5 h-2.5" />
              定位
            </span>
          )}
        </div>
      </div>

      <p className="text-[11.5px] leading-relaxed text-zinc-800">
        {issue.message}
      </p>

      {issue.suggestion && (
        <p className="text-[10.5px] text-zinc-500 leading-relaxed bg-[#FAFAFB] rounded-lg px-2 py-1 border border-zinc-200/60">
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
  const requestScrollToBlock = useAppStore((s) => s.requestScrollToBlock);
  const toggleBlockSelection = useAppStore((s) => s.toggleBlockSelection);

  if (activeFileKind === "docx" || activeFileKind === "pdf") {
    const extLabel = activeFileKind === "pdf" ? "PDF" : "DOCX";
    return (
      <div className="flex-1 flex flex-col items-center justify-center px-4 text-center space-y-2.5">
        <div className="w-9 h-9 rounded-xl bg-zinc-100 border border-zinc-200/75 flex items-center justify-center text-zinc-400">
          <ShieldCheck className="w-4 h-4" />
        </div>
        <p className="text-xs font-medium text-zinc-700">
          外部 {extLabel} 只读预览模式
        </p>
        <p className="text-[11px] text-zinc-400 leading-relaxed">
          点击文档顶部的「导入为可编辑文档」后，即可执行标题层级、编号、图注与公文合规定检。
        </p>
      </div>
    );
  }

  const autoFixableCount =
    lintReport?.issues.filter((i) => i.autoFixable).length ?? 0;

  const handleJump = (blockId: string) => {
    if (!(selectedBlockIds.length === 1 && selectedBlockIds[0] === blockId)) {
      toggleBlockSelection(blockId, false);
    }
    requestScrollToBlock(blockId);
  };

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
      <div className="p-2.5 border-b border-zinc-200/70 space-y-2 shrink-0">
        <button
          type="button"
          onClick={() => void runDocumentLint()}
          disabled={lintRunning}
          className="w-full flex items-center justify-center gap-1.5 py-1.5 px-3 rounded-lg text-xs font-medium bg-zinc-900 hover:bg-zinc-800 text-white disabled:opacity-60 transition-colors shadow-2xs cursor-pointer"
        >
          {lintRunning ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
          ) : (
            <ShieldCheck className="w-3.5 h-3.5" />
          )}
          <span>{lintRunning ? "正在定检..." : "运行合规定检"}</span>
        </button>

        {lintReport && (
          <div className="p-2.5 rounded-xl bg-white border border-zinc-200/80 space-y-2.5">
            <div className="flex items-center gap-3">
              <ScoreRing score={lintReport.score} />
              <div className="min-w-0 flex-1">
                <div className="text-xs font-semibold text-zinc-900">
                  {lintReport.score >= 95
                    ? "排版高度合规"
                    : lintReport.score >= 80
                    ? "整体规范良好"
                    : "存在待整改规范项"}
                </div>
                <div className="text-[10.5px] text-zinc-400 mt-0.5 tabular-nums">
                  检查于{" "}
                  {new Date(lintReport.checkedAt).toLocaleTimeString("zh-CN", {
                    hour12: false,
                  })}
                </div>
              </div>
            </div>

            <div className="grid grid-cols-3 gap-1.5 text-center">
              <div className="px-1.5 py-1 rounded-lg bg-rose-50/80 border border-rose-200/60">
                <div className="text-[11px] font-semibold text-rose-700 tabular-nums">
                  {lintReport.summary.errors}
                </div>
                <div className="text-[10px] text-rose-600/85">错误</div>
              </div>
              <div className="px-1.5 py-1 rounded-lg bg-amber-50/80 border border-amber-200/60">
                <div className="text-[11px] font-semibold text-amber-700 tabular-nums">
                  {lintReport.summary.warnings}
                </div>
                <div className="text-[10px] text-amber-600/85">警告</div>
              </div>
              <div className="px-1.5 py-1 rounded-lg bg-indigo-50/75 border border-indigo-200/60">
                <div className="text-[11px] font-semibold text-indigo-700 tabular-nums">
                  {lintReport.summary.infos}
                </div>
                <div className="text-[10px] text-indigo-600/85">提示</div>
              </div>
            </div>

            {lintReport.issues.length > 0 && (
              <div className="flex flex-col gap-1.5 pt-0.5">
                {autoFixableCount > 0 && (
                  <button
                    type="button"
                    onClick={() => applyLintAutoFix()}
                    className="w-full flex items-center justify-center gap-1.5 py-1.5 px-2.5 rounded-lg text-[11.5px] font-medium bg-emerald-600 hover:bg-emerald-700 text-white transition-colors cursor-pointer"
                  >
                    <Wand2 className="w-3.5 h-3.5" />
                    <span>一键自动修复 ({autoFixableCount})</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleAiFix}
                  disabled={isAgentRunning}
                  className="w-full flex items-center justify-center gap-1.5 py-1.5 px-2.5 rounded-lg text-[11.5px] font-medium bg-indigo-50/85 hover:bg-indigo-100/85 text-indigo-700 border border-indigo-200/80 disabled:opacity-50 transition-colors cursor-pointer"
                >
                  <Sparkles className="w-3.5 h-3.5" />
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
          <div className="p-4 rounded-xl bg-white border border-zinc-200/80 text-center space-y-2">
            <div className="w-8 h-8 rounded-lg bg-indigo-50 border border-indigo-200/70 text-indigo-600 flex items-center justify-center mx-auto">
              <ShieldCheck className="w-4 h-4" />
            </div>
            <p className="text-xs font-semibold text-zinc-800">
              排版与国标合规定检
            </p>
            <p className="text-[11px] text-zinc-500 leading-relaxed">
              自动核验标题跳级、重复编号、图表题注序号、表格列对齐、空段落、公文 GB/T 9704 规范与系统字体安装情况。
            </p>
          </div>
        ) : lintReport.issues.length === 0 ? (
          <div className="p-4 rounded-xl bg-emerald-50/70 border border-emerald-200/80 text-center space-y-1.5">
            <CheckCircle2 className="w-6 h-6 text-emerald-600 mx-auto" />
            <p className="text-xs font-semibold text-emerald-800">
              合规定检全部通过
            </p>
            <p className="text-[11px] text-emerald-700/80">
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
