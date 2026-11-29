import { CURRENT_STYLE_SCHEMA_VERSION } from "../../presets/stylePresets";
import {
  applyStyleOverrides,
  computeStyleFingerprint,
  detectTemplateUpgradeConflicts,
} from "../../lib/styleOverrides";
import type { DocStyleOverrides, StyleProfile } from "../../types/style";
import type { TemplateUpgradeBanner } from "../types";

export const STORAGE_CUSTOM_STYLES_KEY = "onedoc.customStyles.v1";
export const STORAGE_LEGACY_MIGRATED_KEY = "onedoc.legacyStylesMigrated.v1";
export const STORAGE_MIGRATED_WORKSPACES_KEY = "onedoc.migratedStyleWorkspaces.v1";

export const IDENTITY_OVERRIDE_POINTERS = new Set([
  "/id",
  "/name",
  "/description",
  "/category",
  "/schemaVersion",
]);

// Reference cache so getActiveStyle() returns a stable reference when templateSnapshot & docOverrides haven't changed
let cachedActiveSnap: StyleProfile | null = null;
let cachedActiveOverrides: DocStyleOverrides | null = null;
let cachedEffectiveStyle: StyleProfile | null = null;

export function computeCachedEffectiveStyle(
  templateSnapshot: StyleProfile,
  docOverrides: DocStyleOverrides
): StyleProfile {
  if (
    cachedActiveSnap === templateSnapshot &&
    cachedActiveOverrides === docOverrides &&
    cachedEffectiveStyle !== null
  ) {
    return cachedEffectiveStyle;
  }
  const keys = Object.keys(docOverrides);
  let effective: StyleProfile;
  if (keys.length === 0) {
    effective = templateSnapshot;
  } else {
    const applied = applyStyleOverrides(templateSnapshot, docOverrides);
    effective = applied.validationError ? templateSnapshot : applied.effective;
  }
  cachedActiveSnap = templateSnapshot;
  cachedActiveOverrides = docOverrides;
  cachedEffectiveStyle = effective;
  return effective;
}

export function loadLocalCustomStyles(): StyleProfile[] {
  try {
    const raw = localStorage.getItem(STORAGE_CUSTOM_STYLES_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed;
    }
  } catch {
    // ignore
  }
  return [];
}

export function loadMigratedWorkspaces(): Set<string> {
  try {
    const raw = localStorage.getItem(STORAGE_MIGRATED_WORKSPACES_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return new Set(parsed.map(String));
      }
    }
  } catch {
    // ignore
  }
  return new Set();
}

export function markWorkspaceStylesMigrated(wsPath: string): void {
  try {
    const set = loadMigratedWorkspaces();
    set.add(wsPath);
    localStorage.setItem(
      STORAGE_MIGRATED_WORKSPACES_KEY,
      JSON.stringify([...set])
    );
  } catch {
    // ignore
  }
}

export function normalizeProfileSchema(profile: StyleProfile): StyleProfile {
  return {
    ...profile,
    schemaVersion: profile.schemaVersion ?? CURRENT_STYLE_SCHEMA_VERSION,
  };
}

export function filterDocumentOverrides(overrides: DocStyleOverrides): DocStyleOverrides {
  const out: DocStyleOverrides = {};
  for (const [k, v] of Object.entries(overrides)) {
    if (!IDENTITY_OVERRIDE_POINTERS.has(k) && v !== undefined) {
      out[k] = v;
    }
  }
  return out;
}

export function computeTemplateUpgradeBanner(
  snapshot: StyleProfile,
  overrides: DocStyleOverrides,
  allStyles: StyleProfile[]
): TemplateUpgradeBanner | null {
  const installed = allStyles.find((s) => s.id === snapshot.id);
  if (!installed) return null;
  const snapFp = computeStyleFingerprint(normalizeProfileSchema(snapshot));
  const instFp = computeStyleFingerprint(normalizeProfileSchema(installed));
  if (snapFp === instFp) return null;
  const conflicts = detectTemplateUpgradeConflicts(snapshot, installed, overrides);
  return {
    templateId: installed.id,
    templateName: installed.name,
    conflicts,
  };
}
