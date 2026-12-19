import { useRef, useState } from "react";
import { editTableGrid, replaceTableCellRanges, TableGridError } from "../../lib/tableGrid";
import type { DocBlock, TextRun } from "../../types/document";
import type { StyleProfile } from "../../types/style";
import { TableContent } from "./TableContent";

type Table = Extract<DocBlock, { type: "table" }>;

interface TableGridEditorProps {
  block: Table;
  style: StyleProfile;
  onCancel: () => void;
  onSave: (table: Table) => void;
}

// Preserve both ends of the edited text, even when an IME replaces multiple
// characters. The caret disambiguates insertions into repeated styled text.
function changeCell(runs: TextRun[], text: string, caret: number): TextRun[] {
  const old = runs.map((r) => r.text).join("");
  if (text === old) return runs;
  let suffix = text.length - caret;
  let start = Math.min(caret, old.length - suffix);
  if (start < 0 || old.slice(0, start) !== text.slice(0, start) ||
      old.slice(old.length - suffix) !== text.slice(caret)) {
    const limit = Math.min(old.length, text.length);
    start = 0;
    while (start < limit && old[start] === text[start]) start++;
    suffix = 0;
    while (suffix < limit - start && old.at(-1 - suffix) === text.at(-1 - suffix)) suffix++;
  }
  if (start && /[\uD800-\uDBFF]/.test(old[start - 1])) start--;
  if (suffix && /[\uDC00-\uDFFF]/.test(old[old.length - suffix])) suffix--;
  const range = { start, end: old.length - suffix };
  const value = text.slice(start, text.length - suffix);
  const changed = replaceTableCellRanges(runs, [range], value);
  return changed.length ? changed : [{ ...runs[0], text: "" }];
}

export function TableGridEditor({ block, style, onCancel, onSave }: TableGridEditorProps) {
  const [initial] = useState(block);
  const stale = initial !== block;
  const [error, setError] = useState("");
  // Keep only changed cells in memory. Keystrokes do not rerender the table
  // or update the document until the author commits the entire draft.
  const edits = useRef(new Map<string, TextRun[]>());
  const save = () => {
    if (stale) return;
    let updated: Table;
    try {
      updated = editTableGrid(initial, ({ row, col }) =>
        edits.current.get(row + ":" + col), "paragraph");
    } catch (e) {
      if (!(e instanceof TableGridError)) throw e;
      setError(e.message);
      return;
    }
    if (updated === initial) onCancel();
    else onSave(updated);
  };

  return (
    <div
      className="no-print my-1.5 space-y-2 rounded-lg bg-white p-2.5 ai-luminous-rim"
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === "Escape") {
          e.preventDefault();
          onCancel();
        } else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
          e.preventDefault();
          save();
        }
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
        <span>编辑单元格文字 · Ctrl+Enter 保存 · Esc 取消</span>
        <div className="flex items-center gap-2">
          <button type="button" onClick={onCancel} className="rounded-lg px-2.5 py-1 hover:bg-slate-100">
            取消
          </button>
          <button type="button" disabled={stale} onClick={save}
            className="onedoc-cobalt-cta rounded-lg px-3 py-1 font-semibold disabled:opacity-40">
            完成编辑
          </button>
        </div>
      </div>
      {error && <div role="alert" className="text-xs text-amber-800">{error}</div>}
      {stale && <div role="alert" className="text-xs text-amber-800">表格已更新，请取消后重新编辑。</div>}
      <div className="max-h-[60vh] overflow-auto">
        <TableContent block={initial} style={style} renderInput={({ row, col }, runs) => {
          const key = row + ":" + col;
          const text = runs.map((r) => r.text).join("");
          return (
            <textarea
              aria-label={"第 " + (row + 1) + " 行第 " + (col + 1) + " 列"}
              defaultValue={text}
              rows={Math.min(6, text.split("\n").length)}
              disabled={stale}
              className="block w-full min-w-0 resize-y rounded border border-slate-300 bg-white px-1 py-0.5 text-sm font-normal text-slate-900 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-100"
              onChange={(e) => {
                const { value, selectionStart } = e.currentTarget;
                if (value === text) edits.current.delete(key);
                else edits.current.set(key, changeCell(edits.current.get(key) ?? runs, value, selectionStart));
              }}
            />
          );
        }} />
      </div>
    </div>
  );
}
