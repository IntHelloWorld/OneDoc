import { CURRENT_STYLE_SCHEMA_VERSION } from "../../presets/stylePresets";
import {
  applyStyleOverrides,
  computeStyleFingerprint,
  detectTemplateUpgradeConflicts,
} from "../../lib/style";
import {
  areSkeletonsEqual,
  areSnippetsEqual,
  computeFieldSchemaDiff,
} from "../../lib/templatePayload";
import type {
  DocStyleOverrides,
  DotxTemplateEntry,
  StyleProfile,
} from "../../types/style";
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

/**
 * Pure, stateless derivation of the effective style profile from a template snapshot
 * and RFC 6901 document overrides. Stored atomically in `AppState.effectiveStyle`.
 */
export function deriveEffectiveStyle(
  templateSnapshot: StyleProfile,
  docOverrides: DocStyleOverrides
): StyleProfile {
  if (Object.keys(docOverrides).length === 0) {
    return templateSnapshot;
  }
  const applied = applyStyleOverrides(templateSnapshot, docOverrides);
  return applied.validationError ? templateSnapshot : applied.effective;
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
  allStyles: StyleProfile[],
  dotxTemplates?: DotxTemplateEntry[],
  currentNativeTemplate?: DotxTemplateEntry | null,
  currentDocFields?: Record<string, string>
): TemplateUpgradeBanner | null {
  const matchedDotx = dotxTemplates?.find((d) => d.id === snapshot.id);
  const installed = allStyles.find((s) => s.id === snapshot.id) ?? matchedDotx?.profile;
  if (!installed) return null;

  const snapFp = computeStyleFingerprint(normalizeProfileSchema(snapshot));
  const instFp = computeStyleFingerprint(normalizeProfileSchema(installed));
  const fpChanged = snapFp !== instFp;
  const sameNativeDotx =
    Boolean(matchedDotx) &&
    Boolean(currentNativeTemplate) &&
    matchedDotx!.id === currentNativeTemplate!.id;
  const shellChanged = Boolean(
    sameNativeDotx && matchedDotx!.shellHash !== currentNativeTemplate!.shellHash
  );
  const fieldDiff = sameNativeDotx
    ? computeFieldSchemaDiff(
        currentNativeTemplate!.fields,
        matchedDotx!.fields,
        currentDocFields
      )
    : undefined;
  const hasFieldDiff = Boolean(
    fieldDiff &&
      (fieldDiff.added.length > 0 ||
        fieldDiff.removed.length > 0 ||
        fieldDiff.modified.length > 0)
  );
  const skeletonChanged = Boolean(
    sameNativeDotx &&
      !areSkeletonsEqual(currentNativeTemplate!.skeleton, matchedDotx!.skeleton)
  );
  const snippetsChanged = Boolean(
    sameNativeDotx &&
      !areSnippetsEqual(currentNativeTemplate!.snippets, matchedDotx!.snippets)
  );
  if (
    !fpChanged &&
    !shellChanged &&
    !hasFieldDiff &&
    !skeletonChanged &&
    !snippetsChanged
  ) {
    return null;
  }

  const conflicts = fpChanged
    ? detectTemplateUpgradeConflicts(snapshot, installed, overrides)
    : [];
  return {
    templateId: installed.id,
    templateName: installed.name,
    conflicts,
    ...(shellChanged ? { shellHashChanged: true } : {}),
    ...(hasFieldDiff && fieldDiff ? { fieldDiff } : {}),
    ...(skeletonChanged ? { skeletonChanged: true } : {}),
    ...(snippetsChanged ? { snippetsChanged: true } : {}),
    ...(matchedDotx ? { dotxEntry: matchedDotx } : {}),
  };
}
