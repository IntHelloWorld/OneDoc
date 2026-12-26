import { createContext, useContext, useMemo, useState, type ReactNode } from "react";
import { editTextRuns } from "../../lib/odxml/inlineRuns";
import { writingFieldRows } from "../../lib/writingFields";
import type { RepeatRow, TextRun } from "../../types/document";
import type { WritingFieldForm } from "../../types/style";

interface DisplayValue {
  key: string;
  label: string;
  readOnly: boolean;
  current: string;
  proposed: string;
}

const Rules = createContext<WritingFieldForm["repeatRows"]>(undefined);
const ValueMap = createContext<ReadonlyMap<string, DisplayValue> | undefined>(undefined);
export const ShowOriginalFields = createContext(false);

/** Values are only projected for presentation. Edits and undo always operate on the typed runs. */
export function WritingValues({
  form, fields, proposed, children, readOnly = false,
}: {
  form?: WritingFieldForm;
  fields?: Record<string, string>;
  proposed?: Record<string, string>;
  children: ReactNode;
  readOnly?: boolean;
}) {
  const values = useMemo(() => {
    if (!form) return;
    const map = new Map<string, DisplayValue>();
    for (const { label, key, occurrences } of writingFieldRows(form)) {
      const current = fields?.[key] ?? "";
      const value = { key, label, readOnly, current, proposed: proposed ? proposed[key] ?? "" : current };
      for (const occurrence of occurrences) map.set(occurrence.occurrenceId, value);
    }
    return map;
  }, [form, fields, proposed, readOnly]);
  return <Rules.Provider value={form?.repeatRows}>
    <ValueMap.Provider value={values}>{children}</ValueMap.Provider>
  </Rules.Provider>;
}

export function useRepeatRule(id: string) {
  return useContext(Rules)?.find(rule => rule.blockId === id);
}

/** Reuse the printed paragraph runs and the immutable occurrence order,
 * resolving each marker strictly inside this independent row. */
export function RowValues({ row, ids, children }: {
  row: RepeatRow;
  ids: string[];
  children: ReactNode;
}) {
  const base = useContext(ValueMap);
  const values = useMemo(() => new Map(ids.map(id => {
    const field = base?.get(id);
    if (!field) throw Error("Missing repeat row field");
    const value = row.values[field.key] ?? "";
    return [id,{ ...field, current:value, proposed:value }] as const;
  })),[base,ids,row]);
  return <ValueMap.Provider value={values}>{children}</ValueMap.Provider>;
}

export function WritingValue({ id, render }: { id: string; render?: (value: string) => ReactNode }) {
  const field = useContext(ValueMap)?.get(id);
  const original = useContext(ShowOriginalFields);
  if (!field) throw new Error("Missing validated field binding");
  const text = original ? field.current : field.proposed;
  return (
    <span title={field.readOnly ? field.label : field.label + " · 在文档字段表单中填写"}
      className="rounded-sm bg-sky-50 print:bg-transparent">
      {text ? (render ? render(text) : text) :
        <span data-writer-decoration="" className="no-print px-1 text-xs text-sky-800">〔{field.label}〕</span>}
    </span>
  );
}

/** Text edits on either side of a field or an equation never consume its run. */
export function WritingTextEditor({ runs, label, disabled, onChange }: {
  runs: TextRun[];
  label: string;
  disabled?: boolean;
  onChange: (runs: TextRun[]) => void;
}) {
  const [draft, setDraft] = useState(runs);
  const parts: TextRun[][] = [[]];
  for (const run of draft) {
    if (run.fieldRef || run.math) parts.push([run], []);
    else parts[parts.length - 1].push(run);
  }
  return (
    <div className="space-y-1 text-sm text-slate-800">
      {parts.map((part, index) => {
        const id = part[0]?.fieldRef;
        if (id) return <div key={id} className="break-all text-xs text-sky-800">
          <span className="mr-1 text-slate-500">填写项</span>
          <WritingValue id={id} />
        </div>;
        if (part[0]?.math) return <div key={index} className="break-all rounded bg-slate-50 px-2 py-1.5">
          <span className="mr-2 text-xs text-slate-500">行内公式 · 只读</span>
          <code>{part[0].text}</code>
        </div>;
        const value = part.map(run => run.text).join("");
        return (
          <textarea key={index} aria-label={label + " · 文字 " + (index / 2 + 1)}
            disabled={disabled} value={value} placeholder="可输入文字"
            rows={Math.min(5, Math.max(1, value.split("\n").length, Math.ceil(value.length / 42)))}
            className="block w-full min-w-0 resize-y rounded border border-slate-300 p-1.5 outline-none focus:border-blue-600"
            onChange={event => {
              const { value: next, selectionStart: caret } = event.currentTarget;
              parts[index] = editTextRuns(part, next, { caret });
              const changed = parts.flat();
              setDraft(changed);
              onChange(changed);
            }} />
        );
      })}
    </div>
  );
}
