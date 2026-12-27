import { useState } from "react";
import { mergeRuns, sliceTextRuns } from "../../lib/odxml/inlineRuns";
import { runTypographyError } from "../../lib/odxml/runTypography";
import type { RunTypography, TextRun } from "../../types/document";

type Field = keyof RunTypography;
type Edits = Partial<Record<Field, string>>;

const fields = [
  ["ascii", "西文字体 (ASCII)"],
  ["hAnsi", "扩展西文字体 (hAnsi)"],
  ["eastAsia", "东亚字体"],
  ["hint", "字体提示"],
  ["sizeHalfPt", "字号 (磅)"],
  ["spacingTwips", "字间距 (磅)"],
  ["snapToGrid", "对齐文档网格"],
  ["highlight", "文字高亮"],
  ["boldCs", "复杂文字加粗"],
  ["italicCs", "复杂文字斜体"],
] as const;

function initialValue(runs: TextRun[], field: Field): string | undefined {
  const value = runs[0].typography?.[field];
  if (runs.some(run => run.typography?.[field] !== value)) return undefined;
  if (value === undefined) return "";
  if (typeof value === "number") return String(value / (field === "sizeHalfPt" ? 2 : 20));
  return String(value);
}

function parseValue(field: Field, value: string) {
  if (field === "snapToGrid" && (value === "true" || value === "false")) return value === "true";
  if (field === "sizeHalfPt" || field === "spacingTwips") {
    if (!/^-?(?:\d+(?:\.\d{0,2})?|\.\d{1,2})$/.test(value)) return NaN;
    return Number(value) * (field === "sizeHalfPt" ? 2 : 20);
  }
  return value;
}

interface Props {
  selection: { draft: TextRun[]; start: number; end: number };
  onApply: (draft: TextRun[]) => void;
}

// Keep the actual selection and its formats independent of focus inside the
// controls. Only edited fields are applied, even when the selection is mixed.
export function InlineTypographyEditor({ selection: { draft, start, end }, onApply }: Props) {
  const [edits, setEdits] = useState<Edits>({});
  const [error, setError] = useState<{ field: Field; message: string }>();
  const selected = sliceTextRuns(draft, start, end);
  const sample = selected.map(run => run.text).join("").replace(/ /g, "·").replace(/\n/g, "↵");

  const apply = (reset: boolean) => {
    const patch: RunTypography = {};
    const remove: Field[] = [];
    if (!reset) {
      for (const [field, label] of fields) {
        const value = edits[field];
        if (value === undefined) continue;
        if (value === "") {
          remove.push(field);
          continue;
        }
        const setting = { [field]: parseValue(field, value) };
        const reason = runTypographyError(setting);
        if (reason) {
          setError({ field, message: label + " · " + reason });
          return;
        }
        Object.assign(patch, setting);
      }
    }
    for (const run of selected) {
      // A font reset leaves highlighting and script emphasis untouched.
      const next: RunTypography = { ...run.typography, ...patch };
      if (reset) {
        for (const [field] of fields) {
          if (field !== "highlight" && field !== "boldCs" && field !== "italicCs") delete next[field];
        }
      }
      for (const field of remove) delete next[field];
      if (Object.keys(next).length) run.typography = next;
      else delete run.typography;
    }
    onApply(mergeRuns([
      ...sliceTextRuns(draft, 0, start), ...selected, ...sliceTextRuns(draft, end, Infinity),
    ]));
  };

  return (
    <div
      role="group"
      aria-label="选区字体与间距"
      className="rounded-lg border border-slate-200 bg-slate-50 p-2.5 text-xs text-slate-700"
      onKeyDown={event => {
        if (event.key === "Enter" && !event.nativeEvent.isComposing &&
          event.target instanceof HTMLInputElement) {
          event.preventDefault();
          apply(false);
        }
      }}
    >
      <p className="mb-2 truncate text-slate-600">当前选区　<span className="font-medium text-blue-700">{sample}</span></p>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(130px,1fr))] gap-2">
        {fields.map(([field, label]) => {
          const initial = initialValue(selected, field);
          const value = edits[field] ?? initial;
          const script = field === "boldCs" || field === "italicCs";
          const update = (text: string) => {
            setError(undefined);
            setEdits({ ...edits, [field]: text });
          };
          const inputClass = "mt-1 w-full rounded-md border border-slate-300 bg-white px-2 py-1.5 focus:outline-blue-600";
          return (
            <label key={field} className="min-w-0">
              {label}
              {field === "hint" || field === "snapToGrid" || field === "highlight" || script ? (
                <select
                  aria-invalid={error?.field === field}
                  value={value ?? "mixed"}
                  className={inputClass}
                  onChange={event => update(event.target.value)}
                >
                  {initial === undefined && <option value="mixed" disabled>保留混合设置</option>}
                  <option value="">{script ? "跟随普通文字" : "继承"}</option>
                  {script ? <>
                    <option value="inherit">继承 Word 样式</option>
                    <option value="on">开启</option>
                    <option value="off">关闭</option>
                  </> : field === "highlight" ? <option value="none">取消高亮</option> : field === "hint" ? (
                    <>
                      <option value="default">默认</option>
                      <option value="eastAsia">东亚</option>
                    </>
                  ) : (
                    <>
                      <option value="true">对齐</option>
                      <option value="false">不对齐</option>
                    </>
                  )}
                </select>
              ) : (
                <input
                  aria-invalid={error?.field === field}
                  value={value ?? ""}
                  inputMode={field === "sizeHalfPt" || field === "spacingTwips" ? "decimal" : "text"}
                  className={inputClass}
                  placeholder={value === undefined ? "保留混合设置" : "继承"}
                  onChange={event => update(event.target.value)}
                />
              )}
            </label>
          );
        })}
      </div>
      {error && <p role="alert" className="mt-2 text-red-700">{error.message}</p>}
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <span className="mr-auto text-[11px] text-slate-500">清空输入可恢复继承。网格与复杂文字效果以 Word 排版为准。</span>
        <button type="button" className="cursor-pointer rounded px-2 py-1 hover:bg-slate-200" onClick={() => apply(true)}>
          清除选区字体设置
        </button>
        <button type="button" className="cursor-pointer rounded bg-blue-600 px-2 py-1 text-white hover:bg-blue-700" onClick={() => apply(false)}>
          应用到选区
        </button>
      </div>
    </div>
  );
}
