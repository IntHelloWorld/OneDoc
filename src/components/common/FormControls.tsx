import type { ReactNode } from "react";

export const UI_INPUT_CLS =
  "w-full px-2.5 py-1.5 text-xs text-[#0F172A] placeholder:text-[#94A3B8] bg-white border border-[rgba(15,23,42,0.10)] rounded-lg outline-none focus:border-[#2563EB] focus:ring-2 focus:ring-[#2563EB]/12 transition-all duration-150 select-text";

export const UI_SELECT_CLS =
  "w-full px-2.5 py-1.5 pr-7 text-xs text-[#0F172A] bg-white border border-[rgba(15,23,42,0.10)] rounded-lg outline-none focus:border-[#2563EB] focus:ring-2 focus:ring-[#2563EB]/12 transition-all duration-150 cursor-pointer";

export const UI_BTN_COBALT_CLS =
  "onedoc-cobalt-cta inline-flex items-center justify-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-semibold text-white bg-[linear-gradient(180deg,#3B82F6_0%,#2563EB_100%)] hover:bg-[linear-gradient(180deg,#2563EB_0%,#1D4ED8_100%)] shadow-[inset_0_1px_0_rgba(255,255,255,0.24),0_1px_2px_rgba(37,99,235,0.18),0_4px_12px_-2px_rgba(37,99,235,0.22)] disabled:opacity-45 disabled:pointer-events-none transition-all duration-150 cursor-pointer";

export const UI_BTN_PRIMARY_CLS = UI_BTN_COBALT_CLS;

export const UI_BTN_SOFT_COBALT_CLS =
  "inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium text-[#1D4ED8] bg-[#EFF6FF] hover:bg-[#DBEAFE] border border-[#BFDBFE] disabled:opacity-45 disabled:pointer-events-none transition-colors duration-150 cursor-pointer";

export const UI_BTN_GHOST_CLS =
  "inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium text-[#475569] hover:text-[#0F172A] hover:bg-[#EEF1F5] disabled:opacity-40 disabled:pointer-events-none transition-colors duration-150 cursor-pointer";

export const UI_BTN_SECONDARY_CLS =
  "inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium text-[#0F172A] bg-[#FAFBFC] hover:bg-[#EEF1F5] border border-[rgba(15,23,42,0.08)] disabled:opacity-40 disabled:pointer-events-none transition-colors duration-150 cursor-pointer";

export const UI_BTN_DANGER_CLS =
  "inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium text-[#C2253A] bg-[#FDECEE] hover:bg-[#FADADD] border border-[#F5C2C8] disabled:opacity-40 disabled:pointer-events-none transition-colors duration-150 cursor-pointer";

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
      className={`rounded-xl border border-[rgba(15,23,42,0.06)] bg-white p-4 space-y-3 ${
        className ?? ""
      }`}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-xs font-semibold text-[#0F172A] tracking-tight">
            {title}
          </h3>
          {description && (
            <p className="text-[11px] text-[#475569] mt-0.5 leading-relaxed">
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
        className="block text-[11px] font-medium text-[#475569]"
      >
        {label}
      </label>
      {children}
      {error ? (
        <p className="text-[11px] text-[#C2253A] leading-snug">{error}</p>
      ) : hint ? (
        <p className="text-[11px] text-[#94A3B8] leading-snug">{hint}</p>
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
              className="block text-xs font-medium text-[#0F172A] cursor-pointer"
            >
              {label}
            </label>
          )}
          {description && (
            <p className="text-[11px] text-[#475569] mt-0.5 leading-snug">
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
        className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB]/30 focus-visible:ring-offset-1 disabled:opacity-40 disabled:cursor-not-allowed ${
          checked
            ? "bg-[#2563EB] border-[#2563EB]"
            : "bg-[#E2E8F0] border-[#CBD5E1]"
        }`}
      >
        <span
          className={`inline-block h-3.5 w-3.5 rounded-full bg-white shadow-2xs transition-transform duration-150 ${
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
    <div className="flex items-center bg-white border border-[rgba(15,23,42,0.10)] rounded-lg focus-within:border-[#2563EB] focus-within:ring-2 focus-within:ring-[#2563EB]/12 transition-all duration-150 overflow-hidden">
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
        className="w-full min-w-0 px-2.5 py-1.5 text-xs text-[#0F172A] tabular-nums outline-none bg-transparent disabled:text-[#94A3B8]"
      />
      <span className="px-2 py-1.5 text-[10.5px] font-mono font-medium text-[#64748B] bg-[#FAFBFC] border-l border-[rgba(15,23,42,0.06)] select-none shrink-0">
        {unit}
      </span>
    </div>
  );
}
