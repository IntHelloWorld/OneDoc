import type { ReactNode } from "react";
import { UI_INPUT_CLS, UI_SELECT_CLS } from "../common/FormControls";

export type Edit<T> = { value: T; onChange: (next: T) => void };

export function setField<T extends object, K extends keyof T>(source: T, field: K, value: T[K]): T {
  const next = { ...source };
  if (value === undefined) delete next[field];
  else next[field] = value;
  return next;
}

export function nonempty<T extends object>(value: T): T | undefined {
  return Object.keys(value).length ? value : undefined;
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="block min-w-0 space-y-1 text-xs text-slate-600">
    <span>{label}</span>{children}
  </label>;
}

export function Metric({ label, value, onChange, placeholder = "继承", min = 0, max = 31680 }:
  Edit<number | undefined> & { label: string; placeholder?: string; min?: number; max?: number }) {
  return <Field label={label}>
    <input className={UI_INPUT_CLS} type="number" min={min} max={max} step={1}
      value={value ?? ""} placeholder={placeholder}
      onChange={e => onChange(e.target.value === "" ? undefined : e.target.valueAsNumber)} />
  </Field>;
}

export function Choice<T extends string>({ label, choices, value, onChange, emptyLabel = "继承" }:
  Edit<T | undefined> & { label: string; choices: Record<T, string>; emptyLabel?: string }) {
  return <Field label={label}>
    <select className={UI_SELECT_CLS} value={value ?? ""}
      onChange={e => onChange((Object.keys(choices) as T[]).find(key => e.target.value === key))}>
      <option value="">{emptyLabel}</option>
      {Object.keys(choices).map(k => <option key={k} value={k}>{choices[k as T]}</option>)}
    </select>
  </Field>;
}

export function Flag({ label, value, onChange }: Edit<boolean | undefined> & { label: string }) {
  return <Choice label={label} choices={{ on: "是", off: "否" }}
    value={value === undefined ? undefined : value ? "on" : "off"}
    onChange={next => onChange(next === undefined ? undefined : next === "on")} />;
}
