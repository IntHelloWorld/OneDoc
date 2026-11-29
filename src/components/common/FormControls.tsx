import type { ReactNode } from "react";

export const UI_INPUT_CLS =
  "w-full px-2.5 py-1.5 text-xs text-zinc-900 placeholder:text-zinc-400 bg-white border border-zinc-200/90 rounded-lg outline-none focus:border-indigo-400 focus:ring-2 focus:ring-indigo-500/10 transition-all select-text";

export const UI_SELECT_CLS =
  "w-full px-2.5 py-1.5 text-xs text-zinc-900 bg-white border border-zinc-200/90 rounded-lg outline-none focus:border-indigo-400 focus:ring-2 focus:ring-indigo-500/10 transition-all cursor-pointer";

export const UI_BTN_PRIMARY_CLS =
  "inline-flex items-center justify-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-medium bg-zinc-900 hover:bg-zinc-800 text-white disabled:opacity-50 transition-colors shadow-2xs cursor-pointer";

export const UI_BTN_SECONDARY_CLS =
  "inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium text-zinc-700 bg-white hover:bg-zinc-50 border border-zinc-200/90 disabled:opacity-40 transition-colors cursor-pointer";

export const UI_BTN_DANGER_CLS =
  "inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium text-rose-600 bg-rose-50/80 hover:bg-rose-100 border border-rose-200/75 disabled:opacity-40 transition-colors cursor-pointer";

export interface FormSectionProps {
  title: string;
  description?: string;
  action?: ReactNode;
  className?: string;
  children: ReactNode;
}

export function FormSection({
  title,
  description,
  action,
  className,
  children,
}: FormSectionProps) {
  return (
    <section
      className={`rounded-xl border border-zinc-200/80 bg-white p-4 space-y-3 ${
        className ?? ""
      }`}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-xs font-semibold text-zinc-900 tracking-tight">
            {title}
          </h3>
          {description && (
            <p className="text-[11px] text-zinc-500 mt-0.5 leading-relaxed">
              {description}
            </p>
          )}
        </div>
        {action && <div className="shrink-0">{action}</div>}
      </div>
      <div className="space-y-2.5">{children}</div>
    </section>
  );
}

export interface FormFieldProps {
  label: string;
  htmlFor?: string;
  hint?: string;
  error?: string;
  className?: string;
  children: ReactNode;
}

export function FormField({
  label,
  htmlFor,
  hint,
  error,
  className,
  children,
}: FormFieldProps) {
  return (
    <div className={`space-y-1 ${className ?? ""}`}>
      <label
        htmlFor={htmlFor}
        className="block text-[11px] font-medium text-zinc-600"
      >
        {label}
      </label>
      {children}
      {error ? (
        <p className="text-[11px] text-rose-600 leading-snug">{error}</p>
      ) : hint ? (
        <p className="text-[11px] text-zinc-400 leading-snug">{hint}</p>
      ) : null}
    </div>
  );
}

export interface ToggleSwitchProps {
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  label?: string;
  description?: string;
  id?: string;
}

export function ToggleSwitch({
  checked,
  onChange,
  disabled = false,
  label,
  description,
  id,
}: ToggleSwitchProps) {
  return (
    <div className="flex items-center justify-between gap-3">
      {(label || description) && (
        <div className="min-w-0">
          {label && (
            <label
              htmlFor={id}
              className="block text-xs font-medium text-zinc-800 cursor-pointer"
            >
              {label}
            </label>
          )}
          {description && (
            <p className="text-[11px] text-zinc-500 mt-0.5 leading-snug">
              {description}
            </p>
          )}
        </div>
      )}
      <button
        id={id}
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
          checked
            ? "bg-indigo-600 border-indigo-600"
            : "bg-zinc-200 border-zinc-300/80"
        }`}
      >
        <span
          className={`inline-block h-3.5 w-3.5 rounded-full bg-white shadow-2xs transition-transform ${
            checked ? "translate-x-4" : "translate-x-0.5"
          }`}
        />
      </button>
    </div>
  );
}

export interface UnitNumberInputProps {
  value: number;
  onChange: (next: number) => void;
  unit: string;
  step?: number | string;
  min?: number;
  max?: number;
  disabled?: boolean;
  id?: string;
  ariaLabel?: string;
}

export function UnitNumberInput({
  value,
  onChange,
  unit,
  step = 1,
  min,
  max,
  disabled = false,
  id,
  ariaLabel,
}: UnitNumberInputProps) {
  return (
    <div className="flex items-center bg-white border border-zinc-200/90 rounded-lg focus-within:border-indigo-400 focus-within:ring-2 focus-within:ring-indigo-500/10 transition-all overflow-hidden">
      <input
        id={id}
        type="number"
        step={step}
        min={min}
        max={max}
        disabled={disabled}
        aria-label={ariaLabel}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="w-full min-w-0 px-2.5 py-1.5 text-xs text-zinc-900 tabular-nums outline-none bg-transparent disabled:text-zinc-400"
      />
      <span className="px-2 py-1.5 text-[10.5px] font-medium text-zinc-400 bg-zinc-50/90 border-l border-zinc-200/60 select-none shrink-0">
        {unit}
      </span>
    </div>
  );
}
