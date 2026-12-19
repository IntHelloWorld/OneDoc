import { useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { inlineMathError } from "../../lib/inlineMath";
import { parseInlineRuns, runsToMarkdown } from "../../lib/markdown";
import { mergeRuns } from "../../lib/odxml";
import type { DocBlock, TextRun } from "../../types/document";
import { renderRuns } from "./InlineRenderers";

export function equationRows(block: DocBlock): TextRun[][] | undefined {
  if (block.type === "paragraph" && block.runs.some((r) => r.math)) return [block.runs];
  if (block.type === "list" && block.items.some((item) => item.some((r) => r.math))) {
    return block.items;
  }
}

export function insertEquation(
  runs: TextRun[],
  draft: string,
  selection?: { selectionStart: number; selectionEnd: number }
): TextRun[][] {
  // Never split a Markdown delimiter or reparse untouched literal text as markup.
  const original = runsToMarkdown(runs);
  if (!selection) {
    const prefix = draft === original ? runs : parseInlineRuns(draft);
    return [[...prefix, { math: "omml", text: "x^{2}" }, { text: "" }]];
  }
  const { selectionStart: start, selectionEnd: end } = selection;
  return [[
    { text: draft.slice(0, start) },
    { math: "omml", text: start === end ? "x^{2}" : draft.slice(start, end) },
    { text: draft.slice(end) },
  ]];
}

interface Props {
  initial: TextRun[][];
  onCancel: () => void;
  onSave: (rows: TextRun[][]) => void;
}

export function InlineEquationEditor({ initial, onCancel, onSave }: Props) {
  const [rows, setRows] = useState(initial);
  const errors = rows.map((row) => row.map((run) => run.math && inlineMathError(run.text)));
  const invalid = errors.some((row) => row.some(Boolean));

  const changeRow = (index: number, row: TextRun[]) => {
    setRows(rows.map((item, i) => i === index ? row : item));
  };
  const commit = () => {
    if (invalid) return;
    onSave(rows.map((row, i) => {
      if (row === initial[i]) return row;
      const merged = mergeRuns(row);
      return merged.length ? merged : [{ text: "" }];
    }));
  };

  let formulaIndex = 0;
  let textIndex = 0;
  return (
    <div
      className="no-print my-1.5 rounded-lg bg-white p-3 ai-luminous-rim space-y-3 max-h-[55vh] overflow-y-auto"
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Escape") {
          event.preventDefault();
          onCancel();
        } else if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
          event.preventDefault();
          commit();
        }
      }}
    >
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <strong className="text-xs font-semibold text-[#1D4ED8]">Word 行内公式</strong>
        <span className="text-xs text-[#64748B]">
          {"示例　x_{1}^{2}　\\sqrt{x}　\\root{3}{x}　\\frac{a}{b}"}
        </span>
      </div>
      {rows.map((row, i) => {
        if (!initial[i].some((run) => run.math)) return null;
        return (
          <div key={i} className="space-y-2">
            {rows.length > 1 && (
              <div className="text-xs text-[#64748B]">列表第 {i + 1} 项</div>
            )}
            {!errors[i].some(Boolean) && (
              <div className="overflow-x-auto rounded-lg bg-[#F2F7FF] px-3 py-2 text-base text-[#0F172A] whitespace-pre-wrap break-words">
                {renderRuns(row)}
              </div>
            )}
            {row.map((run, j) => {
              const label = run.math ? "公式 " + ++formulaIndex : "文字 " + ++textIndex;
              return (
                <div key={j}>
                  <label className="flex items-center gap-2 text-xs text-[#475569]">
                    <span className="w-12 shrink-0">{label}</span>
                    <textarea
                      aria-label={label}
                      aria-invalid={!!errors[i][j]}
                      autoFocus={run.math === "omml" && formulaIndex === 1}
                      rows={Math.min(4, Math.max(1, Math.ceil(run.text.length / 45)))}
                      value={run.text}
                      className={"min-w-0 flex-1 rounded-md border border-[#CBD5E1] p-2 text-sm text-[#0F172A] focus:outline-[#2563EB] " +
                        (run.math ? "font-mono" : "")}
                      onChange={(event) => changeRow(i, row.map((part, k) =>
                        k === j ? { ...part, text: event.target.value } : part
                      ))}
                    />
                  </label>
                  {errors[i][j] && (
                    <p role="alert" className="mt-1 pl-14 text-xs text-[#B91C1C]">
                      {errors[i][j]}
                    </p>
                  )}
                  {run.math && (
                    <button
                      type="button"
                      aria-label={"删除" + label}
                      className="ml-14 mt-1 inline-flex items-center gap-1 text-xs text-[#64748B] hover:text-[#B91C1C]"
                      onClick={() => changeRow(i, row.filter((_, k) => k !== j))}
                    >
                      <Trash2 size={12} /> 删除公式
                    </button>
                  )}
                </div>
              );
            })}
            <button
              type="button"
              className="inline-flex items-center gap-1 text-xs font-medium text-[#2563EB]"
              onClick={() => changeRow(i, [...row, { math: "omml", text: "x^{2}" }, { text: "" }])}
            >
              <Plus size={14} /> 末尾添加公式
            </button>
          </div>
        );
      })}
      <div className="flex flex-wrap items-center gap-2 border-t border-[#E2E8F0] pt-2">
        <span className="mr-auto text-[11px] text-[#64748B]">Ctrl+Enter 保存 · Esc 取消</span>
        <button type="button" className="px-2 text-xs text-[#475569]" onClick={onCancel}>
          取消
        </button>
        <button
          type="button"
          disabled={invalid}
          className="onedoc-cobalt-cta rounded-lg px-3 py-1 text-xs font-semibold disabled:opacity-50"
          onClick={commit}
        >
          完成编辑
        </button>
      </div>
    </div>
  );
}
