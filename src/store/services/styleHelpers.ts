import { isWritingSnapshot } from "../../lib/writingPolicy";
import {
  BUILTIN_STYLE_PRESETS,
  CURRENT_STYLE_SCHEMA_VERSION,
  cloneStyleProfile,
} from "../../presets/stylePresets";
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
import type { DocBlock } from "../../types/document";
import type {
  DocStyleOverrides,
  DotxTemplateEntry,
  StudioTemplateSaveRequest,
  StudioTemplateSaveResult,
  StyleProfile,
  TemplateLeakAuditReport,
  TemplateLeakAuditRequest,
  TemplateLeakHeadingItem,
} from "../../types/style";
import type { TemplateUpgradeBanner } from "../types";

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

export function canRefreshLegacyShell(current: DotxTemplateEntry | null, entry: DotxTemplateEntry) {
  return current?.id === entry.id && current.shellHash === entry.shellHash &&
    !isWritingSnapshot(current) && entry.sourceKind !== "direct_master";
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
  // A library master and its detached v2 writing snapshot deliberately share
  // a template ID. Their package revisions and purposes are never interchangeable.
  if (matchedDotx?.sourceKind === "direct_master" || isWritingSnapshot(currentNativeTemplate)) return null;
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

export function buildSyntheticLeakAuditReport(
  request: TemplateLeakAuditRequest
): TemplateLeakAuditReport {
  const outlineHeadings: TemplateLeakHeadingItem[] = (
    request.draftSkeleton?.blocks ?? []
  )
    .filter(
      (b): b is Extract<DocBlock, { type: "heading" }> => b.type === "heading"
    )
    .map((b) => ({
      blockId: b.id,
      level: b.level,
      text: b.text,
    }));
  return {
    ...(request.templateId?.trim()
      ? { templateId: request.templateId.trim() }
      : {}),
    fixedZoneTexts: [],
    embeddedImages: [],
    outlineHeadings,
    customProperties: [],
    sanitizationNotices: [],
    headerFooterLock: { locked: false, lockedParts: [], reasons: [] },
  };
}

export function buildSyntheticStudioSaveResult(
  request: StudioTemplateSaveRequest,
  existingList: readonly DotxTemplateEntry[]
):
  | { result: StudioTemplateSaveResult; error?: undefined }
  | { result: null; error: string } {
  const reqTid = request.templateId?.trim() || undefined;
  if (
    request.applyToLibrary &&
    reqTid &&
    BUILTIN_STYLE_PRESETS.some((b) => b.id === reqTid)
  ) {
    return {
      result: null,
      error: "[BUILTIN_READONLY] 内置预设模板仅允许另存为新模板，禁止就地覆盖",
    };
  }
  const existing = reqTid ? existingList.find((d) => d.id === reqTid) : undefined;
  const targetId =
    request.applyToLibrary && !reqTid
      ? `tpl-${Date.now().toString(36)}`
      : reqTid || request.effectiveProfile.id || `tpl-${Date.now().toString(36)}`;
  const trimmedName = request.name.trim();
  const nextProfile: StyleProfile = {
    ...cloneStyleProfile(normalizeProfileSchema(request.effectiveProfile)),
    id: targetId,
    name: trimmedName,
    description:
      request.description?.trim() ||
      request.effectiveProfile.description ||
      `模板工作室保存模板《${trimmedName}》`,
    category: request.category?.trim() || "custom",
  };
  const nextSkeleton = request.clearSkeleton
    ? undefined
    : request.skeleton ?? existing?.skeleton;
  const nextSnippets = request.clearSnippets
    ? undefined
    : request.snippets ?? existing?.snippets;
  const nextDoubleNumbering = existing?.doubleNumbering
    ? {
        ...existing.doubleNumbering,
        ...(request.headingNumberingMode
          ? { recommendedChoice: request.headingNumberingMode }
          : {}),
      }
    : undefined;
  const entry: DotxTemplateEntry = {
    id: targetId,
    name: nextProfile.name,
    description: nextProfile.description,
    category: nextProfile.category,
    shellHash: existing?.shellHash || `synth-${Date.now().toString(36)}`,
    templateRevision: `rev-${Date.now().toString(36)}`,
    sourceKind:
      existing?.sourceKind ??
      (BUILTIN_STYLE_PRESETS.some((b) => b.id === targetId)
        ? "builtin_preset"
        : "external_dotx"),
    profile: nextProfile,
    roleMap: request.roleMap ?? existing?.roleMap ?? {},
    fonts: existing?.fonts ?? [],
    warnings: [],
    ...(nextDoubleNumbering ? { doubleNumbering: nextDoubleNumbering } : {}),
    ...(existing?.slotMeta ? { slotMeta: existing.slotMeta } : {}),
    ...(existing?.fields ? { fields: existing.fields } : {}),
    ...(existing?.diagnostics ? { diagnostics: existing.diagnostics } : {}),
    ...(nextSkeleton ? { skeleton: nextSkeleton } : {}),
    ...(nextSnippets ? { snippets: nextSnippets } : {}),
  };
  return {
    result: {
      entry,
      appliedToLibrary: request.applyToLibrary,
      upgradedCurrentDocument: request.upgradeCurrentDocument,
      headerFooterLocked: false,
      splitRoles: [],
      warnings: [],
    },
  };
}
