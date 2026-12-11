import {
  DEFAULT_UNNUMBERED_TITLES,
  BUILTIN_STYLE_PRESETS,
  cloneStyleProfile,
} from "../../presets/stylePresets";
import { isNonSemanticDocument } from "../../lib/docUtils";
import {
  computeHeadingNumbers,
  resolveNumberingSchemeId,
} from "../../lib/numbering";
import { diffStyleToOverrides, validateStyleProfile } from "../../lib/style";
import { hasSharedStyleOverridesForFixedZones } from "../../lib/templateFields";
import type { StudioEntryIntent, TemplateStudioMode } from "../../store/types";
import type { DocBlock } from "../../types/document";
import type {
  DotxRoleMap,
  DotxTemplateEntry,
  ExemplarStylePool,
  HeadingNumbering,
  HeadingNumberingSchemeId,
  StudioTemplateSaveResult,
  StyleProfile,
  TemplateSnippet,
} from "../../types/style";
import {
  computeDraftOverridesSummary,
  computeHeadingMigrationPlans,
  computeStudioDraftStatus,
  findTemplateEntryInLibrary,
  resolveDraftTemplateFlags,
  resolveMasterEntryIntent,
  resolveStudioEntryIntent,
} from "./studioDraftInit";
import {
  SAMPLE_OUTLINE_BLOCKS,
  buildMigrationPromptMeta,
  collectDraftTemplateColors,
} from "./styleStudioHelpers";

export interface ProfileSelectionOptionsLike {
  isNew?: boolean;
  sourceDocxPath?: string;
  intent?: StudioEntryIntent;
  skeletonBlocks?: DocBlock[];
  snippets?: TemplateSnippet[];
  roleMap?: DotxRoleMap;
}

export function resolveProfileSelectionPlan(
  p: StyleProfile,
  optionsOrIsLibrary: boolean | ProfileSelectionOptionsLike,
  dotxTemplates: readonly DotxTemplateEntry[],
  activeNativeTemplate: DotxTemplateEntry | null
) {
  const opts: ProfileSelectionOptionsLike =
    typeof optionsOrIsLibrary === "boolean"
      ? {
          intent: resolveMasterEntryIntent(
            !optionsOrIsLibrary &&
              BUILTIN_STYLE_PRESETS.some((b) => b.id === p.id)
          ),
          ...(optionsOrIsLibrary ? { sourceDocxPath: "" } : {}),
        }
      : optionsOrIsLibrary;

  const isBuiltin = BUILTIN_STYLE_PRESETS.some((b) => b.id === p.id);
  const matched = !opts.isNew
    ? findTemplateEntryInLibrary(p.id, dotxTemplates, activeNativeTemplate)
    : null;
  const modeHint: TemplateStudioMode =
    opts.intent === "from_exemplar"
      ? "create_from_word"
      : opts.intent === "tune_active_doc"
        ? "tune_active_doc"
        : "edit_library";
  const nextIntent = resolveStudioEntryIntent(modeHint, {
    explicitIntent: opts.intent,
    sourceDocxPath: opts.sourceDocxPath,
    isBuiltinTarget: isBuiltin && !matched,
    isNewDraft: Boolean(opts.isNew),
  });
  const nextMode: TemplateStudioMode =
    nextIntent === "tune_active_doc"
      ? "tune_active_doc"
      : nextIntent === "from_exemplar"
        ? "create_from_word"
        : "edit_library";
  const nextSkeleton = opts.skeletonBlocks ?? matched?.skeleton?.blocks ?? [];
  const nextSnippets = opts.snippets ?? matched?.snippets ?? [];

  return { opts, nextIntent, nextMode, nextSkeleton, nextSnippets };
}

export function resolveSyncDraftSelectionState(params: {
  nextBase: StyleProfile;
  nextDraft: StyleProfile;
  isNew: boolean;
  skeletonBlocks?: DocBlock[];
  snippets?: TemplateSnippet[];
  dotxTemplates: readonly DotxTemplateEntry[];
  activeNativeTemplate: DotxTemplateEntry | null;
}): {
  clonedBase: StyleProfile;
  clonedDraft: StyleProfile;
  nextSkeleton: DocBlock[];
  nextSnippets: TemplateSnippet[];
  resolvedScheme: HeadingNumberingSchemeId;
} {
  const {
    nextBase,
    nextDraft,
    isNew,
    skeletonBlocks,
    snippets,
    dotxTemplates,
    activeNativeTemplate,
  } = params;
  const matchedEntry = !isNew
    ? findTemplateEntryInLibrary(nextDraft.id, dotxTemplates, activeNativeTemplate)
    : null;
  const nextSkeleton = skeletonBlocks ?? matchedEntry?.skeleton?.blocks ?? [];
  const nextSnippets = snippets ?? matchedEntry?.snippets ?? [];
  const resolvedScheme = resolveNumberingSchemeId(nextDraft.numbering);
  return {
    clonedBase: cloneStyleProfile(nextBase),
    clonedDraft: cloneStyleProfile(nextDraft),
    nextSkeleton,
    nextSnippets,
    resolvedScheme,
  };
}

export function resolveSavedTemplateSyncState(params: {
  res: StudioTemplateSaveResult;
  activeSnapshotId: string;
  studioMode: TemplateStudioMode;
  entryIntent: StudioEntryIntent;
  sourceDocxPath?: string;
}): {
  savedProfile: StyleProfile;
  savedSkeleton: DocBlock[];
  savedSnippets: TemplateSnippet[];
  stayInLibraryEdit: boolean;
  nextIntent: StudioEntryIntent;
  switchedId: string | null;
} {
  const { res, activeSnapshotId, studioMode, entryIntent, sourceDocxPath } = params;
  const entry = res.entry;
  const savedProfile = cloneStyleProfile(entry.profile);
  const savedSkeleton = entry.skeleton?.blocks ?? [];
  const savedSnippets = entry.snippets ?? [];
  const stayInLibraryEdit =
    studioMode === "create_from_word" ||
    (!res.upgradedCurrentDocument && entry.id !== activeSnapshotId);
  const nextIntent: StudioEntryIntent = stayInLibraryEdit
    ? sourceDocxPath
      ? "attach_exemplar"
      : "edit_saved_template"
    : entryIntent;
  return {
    savedProfile,
    savedSkeleton,
    savedSnippets,
    stayInLibraryEdit,
    nextIntent,
    switchedId: entry.id === activeSnapshotId ? null : entry.id,
  };
}

export function buildUnnumberedRemoval(
  prev: HeadingNumbering,
  idxToRemove: number
): HeadingNumbering {
  return {
    ...prev,
    unnumberedTitles: (
      prev.unnumberedTitles ?? [...DEFAULT_UNNUMBERED_TITLES]
    ).filter((_, idx) => idx !== idxToRemove),
  };
}

export function resolveResetDraftPayload(
  baseTemplate: StyleProfile,
  isNewDraft: boolean,
  draft: StyleProfile
): {
  nextDraft: StyleProfile;
  resolvedScheme: HeadingNumberingSchemeId;
} {
  const freshBase = cloneStyleProfile(baseTemplate);
  const resolvedScheme = resolveNumberingSchemeId(freshBase.numbering);
  const nextDraft = isNewDraft
    ? {
        ...freshBase,
        id: draft.id,
        name: draft.name,
        description: draft.description,
        category: "custom" as const,
      }
    : freshBase;
  return { nextDraft, resolvedScheme };
}

export interface StudioDraftDerivationsParams {
  activeFileKind: string | null;
  activeFileName: string | null;
  activeFilePath: string | null;
  activeDocBlocks: readonly DocBlock[];
  docOverrides: Record<string, unknown>;
  initialActiveStyle: StyleProfile;
  draft: StyleProfile;
  baseTemplate: StyleProfile;
  openedDraftSnapshot: StyleProfile;
  selectedBaseSkeleton: DocBlock[];
  openedSkeleton: DocBlock[];
  draftSkeletonBlocks: DocBlock[];
  selectedBaseSnippets: TemplateSnippet[];
  openedSnippets: TemplateSnippet[];
  draftSnippets: TemplateSnippet[];
  isNewDraft: boolean;
  switchedTemplateId: string | null;
  templateSnapshotId: string;
  studioMode: TemplateStudioMode;
  dotxTemplates: readonly DotxTemplateEntry[];
  draftRoleMap?: DotxRoleMap;
  matchedDraftNativeTemplate: DotxTemplateEntry | null;
}

export function resolveStudioDraftDerivations(
  params: StudioDraftDerivationsParams
) {
  const {
    activeFileKind,
    activeFileName,
    activeFilePath,
    activeDocBlocks,
    docOverrides,
    initialActiveStyle,
    draft,
    baseTemplate,
    openedDraftSnapshot,
    selectedBaseSkeleton,
    openedSkeleton,
    draftSkeletonBlocks,
    selectedBaseSnippets,
    openedSnippets,
    draftSnippets,
    isNewDraft,
    switchedTemplateId,
    templateSnapshotId,
    studioMode,
    dotxTemplates,
    draftRoleMap,
    matchedDraftNativeTemplate,
  } = params;

  const templateColors = collectDraftTemplateColors(draft);
  const sampleOutlineNumbers = computeHeadingNumbers(
    SAMPLE_OUTLINE_BLOCKS,
    draft.numbering
  );
  const transitionDirection: "disable" | "enable" | null =
    activeFileKind !== "od"
      ? null
      : initialActiveStyle.numbering.enabled && !draft.numbering.enabled
        ? "disable"
        : !initialActiveStyle.numbering.enabled && draft.numbering.enabled
          ? "enable"
          : null;

  const { solidifyPlan, stripPlan } = computeHeadingMigrationPlans(
    transitionDirection,
    activeDocBlocks,
    initialActiveStyle.numbering,
    draft.numbering
  );
  const { overrideCount, overrideTooltip } = computeDraftOverridesSummary(
    baseTemplate,
    draft
  );
  const validationError = validateStyleProfile(draft);
  const migrationPromptMeta = buildMigrationPromptMeta(
    transitionDirection,
    solidifyPlan,
    stripPlan
  );
  const hasMigrationWork = migrationPromptMeta !== null;

  const flags = resolveDraftTemplateFlags({
    baseTemplate,
    draft,
    dotxTemplates,
    templateSnapshotId,
    studioMode,
    switchedTemplateId,
    isNewDraft,
    overrideCount,
  });

  const { hasStructuralChanges, isDirtyDraft } = computeStudioDraftStatus({
    studioMode,
    draft,
    baseTemplate,
    openedDraftSnapshot,
    selectedBaseSkeleton,
    openedSkeleton,
    draftSkeletonBlocks,
    selectedBaseSnippets,
    openedSnippets,
    draftSnippets,
    isNewDraft,
    activeFileKind: activeFileKind ?? "",
    switchedTemplateId,
    templateSnapshotId,
    draftRoleMap,
    isPreviewingDifferentTemplate: flags.isPreviewingDifferentTemplate,
  });

  const hasFixedZoneStyleLinkage = hasSharedStyleOverridesForFixedZones(
    matchedDraftNativeTemplate
  );
  const canUpgradeCurrentDoc =
    activeFileKind === "od" && Boolean(activeFilePath?.trim());
  const isTuningActiveDocTemplate = !isNonSemanticDocument(
    activeFileKind as Parameters<typeof isNonSemanticDocument>[0],
    activeFileName ?? ""
  );
  const nextDocOverrides =
    isTuningActiveDocTemplate && !hasStructuralChanges
      ? overrideCount > 0
        ? diffStyleToOverrides(baseTemplate, draft)
        : Object.keys(docOverrides).length > 0
          ? {}
          : undefined
      : undefined;

  return {
    templateColors,
    sampleOutlineNumbers,
    transitionDirection,
    solidifyPlan,
    stripPlan,
    overrideCount,
    overrideTooltip,
    validationError,
    migrationPromptMeta,
    hasMigrationWork,
    ...flags,
    hasStructuralChanges,
    isDirtyDraft,
    hasFixedZoneStyleLinkage,
    canUpgradeCurrentDoc,
    isTuningActiveDocTemplate,
    nextDocOverrides,
  };
}

export function mergeExemplarPoolQuickClaims(
  pool: ExemplarStylePool | undefined,
  overrides: Record<string, string | null>
): ExemplarStylePool | undefined {
  if (!pool || Object.keys(overrides).length === 0) return pool;
  const roleSlots = pool.roleSlots.map((slot) => {
    if (!Object.prototype.hasOwnProperty.call(overrides, slot.role)) {
      return slot;
    }
    const sid = overrides[slot.role];
    return sid
      ? {
          ...slot,
          assignedSourceStyleIds: [sid],
          primarySourceStyleId: sid,
          presetFallback: false,
          needsConfirmation: false,
        }
      : {
          ...slot,
          assignedSourceStyleIds: [],
          primarySourceStyleId: undefined,
          presetFallback: true,
          needsConfirmation: false,
        };
  });
  const seen = new Set(roleSlots.map((s) => s.role));
  for (const [k, sid] of Object.entries(overrides)) {
    if (seen.has(k)) continue;
    roleSlots.push({
      role: k,
      assignedSourceStyleIds: sid ? [sid] : [],
      primarySourceStyleId: sid ?? undefined,
      presetFallback: !sid,
      needsConfirmation: false,
    });
  }
  return {
    ...pool,
    roleSlots,
    matchedRoleCount: roleSlots.filter((s) => Boolean(s.primarySourceStyleId)).length,
    pendingConfirmCount: roleSlots.filter((s) => s.needsConfirmation).length,
  };
}
