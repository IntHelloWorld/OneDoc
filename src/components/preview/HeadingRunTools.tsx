import type { RefObject } from "react";
import { Bold, Italic, Underline } from "lucide-react";
import { withHeadingRuns } from "../../lib/headingRuns";
import { sliceTextRuns } from "../../lib/odxml/inlineRuns";
import type { Heading } from "../../lib/style/headingLayouts";
import { renderRuns } from "./InlineRenderers";

const marks = [
  { name: "bold", label: "加粗", key: "B", Icon: Bold },
  { name: "italic", label: "斜体", key: "I", Icon: Italic },
  { name: "underline", label: "下划线", key: "U", Icon: Underline },
] as const;

// The textarea contains literal heading text. Formatting never inserts markup
// that might be confused with asterisks or punctuation in a technical heading.
export function applyHeadingMark(
  draft: Heading,
  input: HTMLTextAreaElement,
  mark: (typeof marks)[number]["name"]
): Heading {
  let { selectionStart: start, selectionEnd: end } = input;
  if (start === end) return draft;
  // Selection offsets are UTF-16 indexes. Keep astral characters in one run
  // even for programmatic selections ending inside a surrogate pair.
  if (/[\uDC00-\uDFFF]/.test(draft.text[start])) start--;
  if (/[\uDC00-\uDFFF]/.test(draft.text[end])) end++;
  const runs = draft.runs ?? [{ text: draft.text }];
  const selection = sliceTextRuns(runs, start, end);
  const remove = selection.every(run => run[mark]);
  for (const run of selection) {
    if (remove) delete run[mark];
    else run[mark] = true;
  }
  return withHeadingRuns(draft, [
    ...sliceTextRuns(runs, 0, start),
    ...selection,
    ...sliceTextRuns(runs, end, draft.text.length),
  ]);
}

interface Props {
  draft: Heading;
  input: RefObject<HTMLTextAreaElement | null>;
  onChange: (draft: Heading) => void;
}

export function HeadingRunTools({ draft, input, onChange }: Props) {
  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center gap-1" role="group" aria-label="标题文字格式">
        {marks.map(({ name, label, key, Icon }) => (
          <button
            key={name}
            type="button"
            title={`${label} (Ctrl+${key})`}
            aria-label={label}
            onMouseDown={event => event.preventDefault()}
            onClick={() => {
              const area = input.current;
              if (!area) return;
              onChange(applyHeadingMark(draft, area, name));
              area.focus();
            }}
            className="cursor-pointer rounded-md p-1 text-slate-600 hover:bg-slate-100 hover:text-slate-900"
          >
            <Icon size={15} strokeWidth={1.5} />
          </button>
        ))}
        <span className="ml-1 text-[11px] text-slate-500">选中文字设置格式，再次点击取消</span>
      </div>
      {draft.runs && (
        <div
          aria-label="标题文字预览"
          className="whitespace-pre-wrap break-words rounded bg-slate-50 px-2.5 py-1.5 text-sm text-slate-800"
        >
          {renderRuns(draft.runs)}
        </div>
      )}
    </div>
  );
}
