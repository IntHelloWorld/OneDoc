import {
  DEFAULT_UNNUMBERED_TITLES,
  BUILTIN_STYLE_PRESETS,
  cloneStyleProfile,
} from "../../presets/stylePresets";
import { isNonSemanticDocument } from "../../lib/docUtils";
import { documentLayoutIssue } from "../../lib/style/paragraphLayouts";
import {
  computeHeadingNumbers,
  resolveNumberingSchemeId,
} from "../../lib/numbering";
import { diffStyleToOverrides, validateStyleProfile } from "../../lib/style";
import { hasSharedStyleOverridesForFixedZones } from "../../lib/templateFields";
import type { StudioEntryIntent, TemplateStudioMode } from "../../store/types";
import type { StudioZoningController } from "./useStudioZoning";
import type { DocBlock } from "../../types/document";
import type {
  DotxRoleMap,
  DotxTemplateEntry,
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

// A base provides formatting. Its sample stories and description are not
// part of the Word source. Preserve explicitly authored text and leave the
// underlying legacy draft intact if the author later chooses a range.
export function directDraftProfile(
  draft: StyleProfile, base: StyleProfile, sourceBody?: StyleProfile["typography"]["body"],
): StyleProfile {
  const hf = draft.headerFooter;
  const inherited = base.headerFooter;
  const headerFooter = { ...hf };
  if (JSON.stringify(hf) === JSON.stringify(inherited)) {
    headerFooter.showHeader = false;
    headerFooter.headerBorderBottom = false;
    headerFooter.showFooter = false;
    headerFooter.showPageNumber = false;
    delete headerFooter.differentFirstPage;
    delete headerFooter.differentOddEven;
  }
  if (hf.headerText === inherited.headerText) headerFooter.headerText = "";
  if (hf.footerText === inherited.footerText) headerFooter.footerText = "";
  if (hf.evenHeaderText === inherited.evenHeaderText) delete headerFooter.evenHeaderText;
  if (hf.firstPageHeaderText === inherited.firstPageHeaderText) delete headerFooter.firstPageHeaderText;
  if (hf.firstPageFooterText === inherited.firstPageFooterText) delete headerFooter.firstPageFooterText;
  const typography = sourceBody ? { ...draft.typography, body: sourceBody } : draft.typography;
  return { ...draft, headerFooter, typography };
}

/** An unfinished legacy selection must never be interpreted as a choice to keep all content. */
export function resolveAuthoringSave(
  intent: StudioEntryIntent,
  isNew: boolean,
  libraryEntry: DotxTemplateEntry | undefined,
  zoning: StudioZoningController,
  hasLegacyPayload: boolean,
) {
  const directMaster = libraryEntry?.sourceKind === "direct_master";
  const fresh = intent === "from_exemplar" && isNew && !zoning.zoneSelection;
  const directAuthoring = directMaster || fresh;
  const issue = directMaster && zoning.zoneSelection
    ? "现有可写模板不能改用正文插槽。请新建模板。"
    : fresh && (zoning.pendingStart !== null || zoning.pendingEnd !== null)
    ? "请完成或取消正文范围。"
    : fresh && zoning.excludedRanges.length
    ? "请先恢复已排除内容，或选择正文范围。"
    : fresh && !zoning.report
    ? zoning.error ?? "请等待范文结构解析完成。"
    : directAuthoring && hasLegacyPayload
    ? "保留全文时无法另设初始大纲或常用内容，请清除这些设置或选择正文范围。"
    : undefined;
  return { directMaster, directAuthoring, issue };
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
}): {
  savedProfile: StyleProfile;
  savedSkeleton: DocBlock[];
  savedSnippets: TemplateSnippet[];
  stayInLibraryEdit: boolean;
  nextIntent: StudioEntryIntent;
  switchedId: string | null;
} {
  const { res, activeSnapshotId, studioMode, entryIntent } = params;
  const entry = res.entry;
  const savedProfile = cloneStyleProfile(entry.profile);
  const savedSkeleton = entry.skeleton?.blocks ?? [];
  const savedSnippets = entry.snippets ?? [];
  const stayInLibraryEdit = res.appliedToLibrary &&
    (studioMode !== "tune_active_doc" || !res.upgradedCurrentDocument);
  const nextIntent: StudioEntryIntent = stayInLibraryEdit ? "edit_saved_template" : entryIntent;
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
  openedRoleMap?: DotxRoleMap;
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
    openedRoleMap,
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
  const validationError = validateStyleProfile(draft) ?? documentLayoutIssue(
    studioMode === "tune_active_doc"
      ? activeDocBlocks
      : [...draftSkeletonBlocks, ...draftSnippets.flatMap(s => s.blocks)],
    draft
  );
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
    openedRoleMap,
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
