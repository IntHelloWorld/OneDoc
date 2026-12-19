import { assertNever } from "./assertNever";
import type {
  DotxTemplateEntry,
  TemplateFieldDef,
  TemplateFieldLocation,
} from "../types/style";

export function compareCodePoint(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Clearing typed text restores a template token. An explicit blank is stored in ODXML. */
export type DocumentFieldInput = string | { leaveBlank: true };

export interface NormalizeDocumentFieldsOptions {
  dropEmptyValues?: boolean;
}

/**
 * Normalize document-level template field values:
 * - trim keys and drop empty/whitespace-only keys (last-write-wins on collision)
 * - optionally drop empty string values (e.g. when user clears a UI form input)
 * - return keys sorted deterministically by Unicode code point, or undefined when empty
 */
export function normalizeDocumentFields(
  fields?: Record<string, string> | null,
  options?: NormalizeDocumentFieldsOptions
): Record<string, string> | undefined {
  if (!fields) {
    return undefined;
  }

  const dropEmptyValues = options?.dropEmptyValues === true;
  const deduped = new Map<string, string>();
  for (const [rawKey, rawVal] of Object.entries(fields)) {
    const key = rawKey.trim();
    if (!key) {
      continue;
    }
    const val = typeof rawVal === "string" ? rawVal : String(rawVal ?? "");
    if (dropEmptyValues && val === "") {
      deduped.delete(key);
    } else {
      deduped.set(key, val);
    }
  }

  if (deduped.size === 0) {
    return undefined;
  }

  const out: Record<string, string> = {};
  const sortedKeys = Array.from(deduped.keys()).sort(compareCodePoint);
  for (const key of sortedKeys) {
    const val = deduped.get(key);
    if (val !== undefined) {
      out[key] = val;
    }
  }
  return out;
}

export function areDocumentFieldsEqual(
  a?: Record<string, string> | null,
  b?: Record<string, string> | null
): boolean {
  const na = normalizeDocumentFields(a);
  const nb = normalizeDocumentFields(b);
  if (!na && !nb) {
    return true;
  }
  if (!na || !nb) {
    return false;
  }
  const keysA = Object.keys(na);
  const keysB = Object.keys(nb);
  if (keysA.length !== keysB.length) {
    return false;
  }
  for (let i = 0; i < keysA.length; i += 1) {
    const k = keysA[i];
    if (k !== keysB[i] || na[k] !== nb[k]) {
      return false;
    }
  }
  return true;
}

export function formatFieldLocationLabel(location: TemplateFieldLocation): string {
  switch (location) {
    case "prefixBody":
    case "prefixTable":
      return "前置固定区";
    case "suffixBody":
    case "suffixTable":
      return "后置固定区";
    case "header":
      return "页眉";
    case "footer":
      return "页脚";
    case "textboxChoice":
    case "textboxFallback":
      return "文本框";
    default:
      return assertNever(location);
  }
}

export function collectFieldLocationBadges(
  locations: TemplateFieldLocation[] | undefined
): string[] {
  if (!locations || locations.length === 0) {
    return [];
  }
  const seen = new Set<string>();
  const labels: string[] = [];
  for (const loc of locations) {
    const label = formatFieldLocationLabel(loc);
    if (!seen.has(label)) {
      seen.add(label);
      labels.push(label);
    }
  }
  return labels;
}

export function collectMissingRequiredFields(
  fieldDefs: TemplateFieldDef[] | undefined,
  values?: Record<string, string> | null
): TemplateFieldDef[] {
  if (!fieldDefs || fieldDefs.length === 0) {
    return [];
  }
  const normalized = normalizeDocumentFields(values);
  return fieldDefs.filter((def) => {
    if (!def.required) {
      return false;
    }
    const key = def.key.trim();
    const raw = normalized?.[key] ?? values?.[def.key] ?? "";
    return raw.trim().length === 0;
  });
}

export interface FixedZonePageCacheKeyInput {
  pdfPath: string;
  truthCacheKey: string;
  templateId?: string | null;
  templateUpdatedAt?: string | null;
}

export function buildFixedZonePageCacheKey(input: FixedZonePageCacheKeyInput): string {
  return `${input.truthCacheKey}::${input.pdfPath}::${input.templateId ?? ""}::${
    input.templateUpdatedAt ?? ""
  }`;
}

export function hasNativeFixedZones(
  nativeTemplate?: DotxTemplateEntry | null
): boolean {
  return Boolean(
    nativeTemplate?.slotMeta?.hasPrefix || nativeTemplate?.slotMeta?.hasSuffix
  );
}

export function hasSharedStyleOverridesForFixedZones(
  nativeTemplate?: DotxTemplateEntry | null
): boolean {
  return hasNativeFixedZones(nativeTemplate);
}
