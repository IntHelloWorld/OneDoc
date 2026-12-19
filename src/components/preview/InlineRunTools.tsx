import { useState, type RefObject } from "react";
import { Bold, Code, Italic, Sigma, Superscript, Underline } from "lucide-react";
import { parseInlineRuns, runsToMarkdown } from "../../lib/markdown";
import { hasAnyRunFormatting, mergeRuns, runsListEqual, sliceTextRuns } from "../../lib/odxml/inlineRuns";
import type { TextRun } from "../../types/document";
import { insertEquation } from "./InlineEquationEditor";
import { renderRuns } from "./InlineRenderers";

const marks = [
  { name: "bold", label: "加粗", key: "B", Icon: Bold },
  { name: "italic", label: "斜体", key: "I", Icon: Italic },
  { name: "underline", label: "下划线", key: "U", Icon: Underline },
  { name: "superscript", label: "上标", key: "", Icon: Superscript },
  { name: "code", label: "行内代码", key: "", Icon: Code },
] as const;

type Mark = (typeof marks)[number]["name"];
const markdownMarks: Record<Mark, [string, string, string]> = {
  bold: ["**", "**", "粗体文本"],
  italic: ["*", "*", "斜体文本"],
  underline: ["<u>", "</u>", "下划线文本"],
  superscript: ["<sup>", "</sup>", "上标文本"],
  code: ["`", "`", "code"],
};

// A string draft contains Markdown. Native OD text uses literal selections
// so markers, spaces and punctuation can't be confused with typed markup.
export function applyRunMark(
  draft: string | TextRun[],
  input: HTMLTextAreaElement,
  mark: Mark
): string | TextRun[] {
  let { selectionStart: start, selectionEnd: end } = input;
  // Selection offsets are UTF-16 indexes. Keep astral characters in one run
  // even for programmatic selections ending inside a surrogate pair.
  if (/[\uDC00-\uDFFF]/.test(input.value[start])) start--;
  if (/[\uDC00-\uDFFF]/.test(input.value[end])) end++;
  if (typeof draft === "string") {
    const [prefix, suffix, placeholder] = markdownMarks[mark];
    const left = draft.slice(0, start);
    const right = draft.slice(end);
    const inner = draft.slice(start, end) || placeholder;
    const remove = mark === "superscript" && left.endsWith(prefix) && right.startsWith(suffix);
    const from = start + (remove ? -prefix.length : prefix.length);
    requestAnimationFrame(() => {
      input.focus();
      input.setSelectionRange(from, from + inner.length);
    });
    return remove
      ? left.slice(0, -prefix.length) + inner + right.slice(suffix.length)
      : left + prefix + inner + suffix + right;
  }

  if (start === end) return draft;
  const selection = sliceTextRuns(draft, start, end);
  const remove = selection.every(run => run[mark]);
  for (const run of selection) {
    if (remove) delete run[mark];
    else run[mark] = true;
  }
  return mergeRuns([
    ...sliceTextRuns(draft, 0, start),
    ...selection,
    ...sliceTextRuns(draft, end, input.value.length),
  ]);
}

interface Props {
  kind: "heading" | "paragraph";
  draft: string | TextRun[];
  input: RefObject<HTMLTextAreaElement | null>;
  onChange: (draft: string | TextRun[]) => void;
  onInsertEquation?: (rows: TextRun[][]) => void;
}

export function InlineRunTools({ kind, draft, input, onChange, onInsertEquation }: Props) {
  const [lossyDraft, setLossyDraft] = useState<TextRun[]>();
  const label = kind === "heading" ? "标题" : "段落";
  const markdown = typeof draft === "string";
  const runs = markdown ? parseInlineRuns(draft) : draft;
  const formatted = hasAnyRunFormatting(runs);
  const toggleMarkdown = () => {
    if (markdown) {
      onChange(runs);
    } else {
      const source = runsToMarkdown(draft);
      if (!runsListEqual(parseInlineRuns(source), draft)) {
        setLossyDraft(draft);
        return;
      }
      onChange(source);
    }
    input.current?.focus();
  };

  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center gap-1" role="group" aria-label={label + "文字格式"}>
        {marks.map(({ name, label, key, Icon }) => kind === "heading" && name === "code" ? null : (
          <button
            key={name}
            type="button"
            title={markdown
              ? `${label} (${markdownMarks[name][0]}...${markdownMarks[name][1]})`
              : key ? `${label} (Ctrl+${key})` : label}
            aria-label={label}
            onMouseDown={event => event.preventDefault()}
            onClick={() => {
              const area = input.current;
              if (!area) return;
              onChange(applyRunMark(draft, area, name));
              area.focus();
            }}
            className="cursor-pointer rounded-md p-1 text-slate-600 hover:bg-slate-100 hover:text-slate-900"
          >
            <Icon size={15} strokeWidth={1.5} />
          </button>
        ))}
        {onInsertEquation && (
          <button
            type="button"
            onClick={() => onInsertEquation(insertEquation(
              runs, !formatted && input.current ? input.current : undefined
            ))}
            title={formatted ? "在段落末尾添加公式" : "在光标处插入公式，或将选中文字转为公式"}
            className="inline-flex items-center gap-1 rounded-md p-1 text-xs text-[#2563EB] hover:bg-[#EFF6FF] cursor-pointer"
          >
            <Sigma size={14} />
            {formatted ? "末尾添加公式" : "插入公式"}
          </button>
        )}
        <span className="ml-1 text-[11px] text-slate-500">
          {markdown ? "支持行内 Markdown 格式" : "选中文字设置格式，再次点击取消"}
        </span>
        {onInsertEquation && (
          <button
            type="button"
            onClick={toggleMarkdown}
            className="ml-auto cursor-pointer rounded px-1.5 py-1 text-xs text-blue-700 hover:bg-blue-50"
          >
            {markdown ? "返回文字编辑" : "编辑 Markdown"}
          </button>
        )}
      </div>
      {lossyDraft === draft && (
        <div role="alert" className="text-xs text-amber-800">
          切换到 Markdown 会改变本段文字或格式，请直接选中文字编辑。
        </div>
      )}
      {formatted && (
        <div
          aria-label={label + "文字预览"}
          className="max-h-36 overflow-y-auto whitespace-pre-wrap break-words rounded bg-slate-50 px-2.5 py-1.5 text-sm text-slate-800"
        >
          {renderRuns(runs)}
        </div>
      )}
    </div>
  );
}
