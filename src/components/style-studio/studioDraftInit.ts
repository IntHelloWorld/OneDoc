import {
  detectManualHeadingPrefixes,
  planSolidifyHeadingNumbers,
  type ComputedHeadingDisplay,
  type ManualPrefixDetectionResult,
} from "../../lib/numbering";
import { diffStyleToOverrides, getStylePointerLabel } from "../../lib/style";
import {
  DEFAULT_UNNUMBERED_TITLES,
  BUILTIN_STYLE_PRESETS,
  cloneStyleProfile,
} from "../../presets/stylePresets";
import { areSkeletonsEqual, areSnippetsEqual } from "../../lib/templatePayload";
import type {
  AppState,
  StudioEntryIntent,
  TemplateStudioMode,
  TemplateStudioTab,
} from "../../store/types";
import type { DocBlock } from "../../types/document";
import type {
  DotxRoleMap,
  DotxTemplateEntry,
  HeadingNumbering,
  StyleProfile,
  TemplateSnippet,
} from "../../types/style";
import {
  IDENTITY_OVERRIDE_POINTERS,
  resolveStatusBadge,
  type LevelPatternKey,
  type NumberingLevelMeta,
  type StatusBadgeMeta,
  type StudioTab,
} from "./styleStudioHelpers";
import type { TemplateStudioContext } from "../../store/types";

// Generated OneDoc examples use these exact, authored style IDs. Never apply
// these bindings to an arbitrary file merely because it selected a built-in base.
export const BUILTIN_EXAMPLE_ROLE_MAP: Readonly<DotxRoleMap> = Object.freeze({
  body: "Normal",
  h1: "Heading1",
  h2: "Heading2",
  h3: "Heading3",
  h4: "Heading4",
  title: "OneDocTitle",
  subtitle: "OneDocSubtitle",
  quote: "OneDocQuote",
  caption: "OneDocCaption",
});

export interface InitialStudioSnapshot {
  studioMode: TemplateStudioMode;
  entryIntent: StudioEntryIntent;
  initialTab: StudioTab;
  base: StyleProfile;
  draft: StyleProfile;
  isNew: boolean;
  switchedId: string | null;
  skeletonBlocks: DocBlock[];
  snippets: TemplateSnippet[];
  sourceDocxPath?: string;
  roleMap?: DotxRoleMap;
}

export function resolveStudioEntryIntent(
  mode: TemplateStudioMode,
  opts: {
    explicitIntent?: StudioEntryIntent;
    sourceDocxPath?: string;
    isBuiltinTarget?: boolean;
    isNewDraft?: boolean;
  } = {}
): StudioEntryIntent {
  if (opts.explicitIntent) {
    return opts.explicitIntent;
  }
  if (mode === "create_from_word") {
    return "from_exemplar";
  }
  if (mode === "tune_active_doc") {
    return "tune_active_doc";
  }
  if (opts.sourceDocxPath?.trim()) {
    return opts.isNewDraft ? "from_exemplar" : "attach_exemplar";
  }
  if (opts.isBuiltinTarget) {
    return "browse_builtin";
  }
  return "edit_saved_template";
}

export function resolveTopBarObjectLabel(
  entryIntent: StudioEntryIntent,
  draftName: string,
  isNewDraft: boolean
): string {
  if (entryIntent === "tune_active_doc") {
    return "当前文档";
  }
  if (isNewDraft) {
    return "模板库 / 新建";
  }
  return `模板库 / ${draftName.trim() || "未命名模板"}`;
}

export function resolveMasterEntryIntent(
  isBuiltin: boolean
): StudioEntryIntent {
  return isBuiltin ? "browse_builtin" : "edit_saved_template";
}

export function findTemplateEntryInLibrary(
  id: string,
  dotxTemplates: readonly DotxTemplateEntry[],
  activeNativeTemplate: DotxTemplateEntry | null
): DotxTemplateEntry | null {
  const libraryMatch = dotxTemplates.find((d) => d.id === id);
  if (libraryMatch) return libraryMatch;
  if (activeNativeTemplate && activeNativeTemplate.id === id) {
    return activeNativeTemplate;
  }
  return null;
}

export function buildDuplicatedDraftProfile(
  source: StyleProfile
): StyleProfile {
  const next = cloneStyleProfile(source);
  next.id = `custom-${Date.now().toString(36)}`;
  const cleanName = source.name
    .replace(/\s*\(自定义\)$/, "")
    .replace(/\s*副本$/, "")
    .trim();
  next.name = `${cleanName || "自定义样式"} 副本`;
  next.category = "custom";
  return next;
}

const VALID_STUDIO_TABS = new Set<TemplateStudioTab>(["segment", "fields", "global"]);

function normalizeInitialTab(
  requested: TemplateStudioTab | undefined,
  studioMode: TemplateStudioMode,
  entryIntent?: StudioEntryIntent
): StudioTab {
  if (requested && VALID_STUDIO_TABS.has(requested)) {
    return requested;
  }
  if (
    entryIntent === "from_exemplar" ||
    entryIntent === "attach_exemplar" ||
    studioMode === "create_from_word"
  ) {
    return "segment";
  }
  return "global";
}

export function computeHeadingMigrationPlans(
  transitionDirection: "disable" | "enable" | null,
  activeBlocks: readonly DocBlock[],
  initialNumbering: HeadingNumbering,
  draftNumbering: HeadingNumbering
): {
  solidifyPlan: {
    count: number;
    samples: { id: string; before: string; after: string }[];
    displayMap: Map<string, ComputedHeadingDisplay>;
  };
  stripPlan: ManualPrefixDetectionResult;
} {
  const solidifyPlan =
    transitionDirection === "disable"
      ? planSolidifyHeadingNumbers([...activeBlocks], initialNumbering)
      : {
          count: 0,
          samples: [] as { id: string; before: string; after: string }[],
          displayMap: new Map<string, ComputedHeadingDisplay>(),
        };

  const stripPlan: ManualPrefixDetectionResult =
    transitionDirection === "enable"
      ? detectManualHeadingPrefixes([...activeBlocks], draftNumbering)
      : { count: 0, hitsById: new Map(), samples: [] };

  return { solidifyPlan, stripPlan };
}

export function computeDraftOverridesSummary(
  baseTemplate: StyleProfile,
  draft: StyleProfile
): {
  overrideCount: number;
  overrideTooltip: string;
} {
  const effectiveOverrideEntries = Object.entries(
    diffStyleToOverrides(baseTemplate, draft)
  ).filter(([ptr, val]) => !IDENTITY_OVERRIDE_POINTERS.has(ptr) && val !== undefined);
  const overrideCount = effectiveOverrideEntries.length;
  if (overrideCount === 0) {
    return { overrideCount: 0, overrideTooltip: "" };
  }
  const labels = effectiveOverrideEntries
    .slice(0, 6)
    .map(([ptr]) => getStylePointerLabel(ptr).replace(/\s*·\s*/g, " / "));
  const suffix = overrideCount > 6 ? ` 等共 ${overrideCount} 项` : "";
  return {
    overrideCount,
    overrideTooltip: `相对「${baseTemplate.name}」已微调：${labels.join("、")}${suffix}`,
  };
}

export function buildToggleLevelParticipate(
  prev: HeadingNumbering,
  meta: NumberingLevelMeta,
  participate: boolean,
  lastPatterns: Partial<Record<LevelPatternKey, string>>
): HeadingNumbering {
  if (!participate) {
    if (prev[meta.key].trim()) {
      lastPatterns[meta.key] = prev[meta.key];
    }
    return {
      ...prev,
      enabled: true,
      schemeId: "custom",
      [meta.key]: "",
    };
  }
  const restored = lastPatterns[meta.key] || meta.defaultPattern;
  return {
    ...prev,
    enabled: true,
    schemeId: "custom",
    [meta.key]: restored,
  };
}

export function buildResetUnnumberedTitles(
  prev: HeadingNumbering,
  baseTemplate: StyleProfile
): HeadingNumbering {
  return {
    ...prev,
    unnumberedTitles:
      baseTemplate.numbering.unnumberedTitles === undefined
        ? undefined
        : [...DEFAULT_UNNUMBERED_TITLES],
  };
}

export function resolveDraftTemplateFlags(params: {
  baseTemplate: StyleProfile;
  draft: StyleProfile;
  dotxTemplates: readonly DotxTemplateEntry[];
  templateSnapshotId: string;
  studioMode: TemplateStudioMode;
  switchedTemplateId: string | null;
  isNewDraft: boolean;
  overrideCount: number;
}): {
  isBuiltinBase: boolean;
  isInstalledCustomBase: boolean;
  isInstalledCustomDraft: boolean;
  isBuiltinDraft: boolean;
  hasEmbeddedSnapshotOnly: boolean;
  isPreviewingDifferentTemplate: boolean;
  hasMetadataEdits: boolean;
  canResetToBase: boolean;
  statusBadge: StatusBadgeMeta;
} {
  const {
    baseTemplate,
    draft,
    dotxTemplates,
    templateSnapshotId,
    studioMode,
    switchedTemplateId,
    isNewDraft,
    overrideCount,
  } = params;
  const isBuiltinBase = BUILTIN_STYLE_PRESETS.some(
    (b) => b.id === baseTemplate.id
  );
  const isInstalledCustomBase = dotxTemplates.some(
    (d) => d.id === baseTemplate.id
  );
  const isInstalledCustomDraft =
    !isNewDraft && dotxTemplates.some((d) => d.id === draft.id);
  const isBuiltinDraft =
    !isNewDraft && BUILTIN_STYLE_PRESETS.some((b) => b.id === draft.id);
  const hasEmbeddedSnapshotOnly =
    !BUILTIN_STYLE_PRESETS.some((b) => b.id === templateSnapshotId) &&
    !dotxTemplates.some((d) => d.id === templateSnapshotId);
  const isPreviewingDifferentTemplate =
    studioMode === "tune_active_doc" &&
    switchedTemplateId !== null &&
    switchedTemplateId !== templateSnapshotId;
  const hasMetadataEdits =
    draft.name !== baseTemplate.name ||
    draft.description !== baseTemplate.description;
  const canResetToBase = overrideCount > 0 || (!isNewDraft && hasMetadataEdits);
  const statusBadge = resolveStatusBadge({
    isNewDraft,
    isInstalledCustomDraft,
    isBuiltinDraft,
  });

  return {
    isBuiltinBase,
    isInstalledCustomBase,
    isInstalledCustomDraft,
    isBuiltinDraft,
    hasEmbeddedSnapshotOnly,
    isPreviewingDifferentTemplate,
    hasMetadataEdits,
    canResetToBase,
    statusBadge,
  };
}

export function resolveMasterTarget(params: {
  templateSnapshot: StyleProfile;
  dotxTemplates: readonly DotxTemplateEntry[];
  activeNativeTemplate: DotxTemplateEntry | null;
}): {
  profile: StyleProfile;
  intent: StudioEntryIntent;
  matchedEntry: DotxTemplateEntry | null;
} {
  const { templateSnapshot, dotxTemplates, activeNativeTemplate } = params;
  const matchedEntry = findTemplateEntryInLibrary(
    templateSnapshot.id,
    dotxTemplates,
    activeNativeTemplate
  );
  if (matchedEntry) {
    return {
      profile: cloneStyleProfile(matchedEntry.profile),
      intent: "edit_saved_template",
      matchedEntry,
    };
  }
  const builtinMatch = BUILTIN_STYLE_PRESETS.find(
    (preset) => preset.id === templateSnapshot.id
  );
  if (builtinMatch) {
    return {
      profile: cloneStyleProfile(builtinMatch),
      intent: "browse_builtin",
      matchedEntry: null,
    };
  }
  return {
    profile: cloneStyleProfile(templateSnapshot),
    intent: "edit_saved_template",
    matchedEntry: null,
  };
}

// The active document supplies typography when no base was chosen. Its
// private layout IDs belong to its own blocks and must not occupy slots
// needed by the new Word source. Explicitly chosen bases retain their library.
export function implicitWordBase(active: StyleProfile): StyleProfile {
  const base = cloneStyleProfile(active);
  delete base.paragraphLayouts;
  delete base.headingLayouts;
  delete base.tableLayouts;
  delete base.picturePlacement;
  return base;
}

export function buildWordDraft(base: StyleProfile, sourceDocxPath?: string): StyleProfile {
  const profile = cloneStyleProfile(base);
  return {
    ...profile,
    id: "custom-" + crypto.randomUUID(),
    name: sourceDocxPath?.split(/[\\/]/).pop()?.replace(/\.(docx?|dotx)$/i, "") || "新建模板",
    description: "",
    category: "custom",
  };
}

export function buildInitialStudioSnapshot(
  s: Pick<
    AppState,
    | "templateStudioContext"
    | "dotxTemplates"
    | "templateSnapshot"
    | "effectiveStyle"
    | "activeNativeTemplate"
  >,
  contextOverride?: TemplateStudioContext
): InitialStudioSnapshot {
  const ctx = contextOverride ?? s.templateStudioContext;
  const studioMode: TemplateStudioMode = ctx?.mode ?? "tune_active_doc";

  if (studioMode === "create_from_word") {
    // An explicit base provides typography only. Never copy its shell, field data,
    // or role bindings into the new exemplar session.
    const base = ctx?.templateId
      ? BUILTIN_STYLE_PRESETS.find((p) => p.id === ctx.templateId) ??
        findTemplateEntryInLibrary(ctx.templateId, s.dotxTemplates, s.activeNativeTemplate)?.profile
      : implicitWordBase(s.templateSnapshot);
    if (!base) throw new Error("所选基准模板不存在，请重新选择。");
    const entryIntent = resolveStudioEntryIntent(studioMode, {
      explicitIntent: ctx?.intent,
      sourceDocxPath: ctx?.sourceDocxPath,
      isNewDraft: true,
    });
    return {
      studioMode,
      entryIntent,
      initialTab: normalizeInitialTab(ctx?.initialTab, studioMode, entryIntent),
      base: cloneStyleProfile(base),
      draft: buildWordDraft(base, ctx?.sourceDocxPath),
      isNew: true,
      switchedId: null,
      skeletonBlocks: [],
      snippets: [],
      sourceDocxPath: ctx?.sourceDocxPath,
    };
  }

  const embedded = studioMode === "tune_active_doc" && s.activeNativeTemplate?.id === s.templateSnapshot.id
    ? s.activeNativeTemplate : undefined;
  if (ctx?.templateId) {
    const custom = embedded?.id === ctx.templateId ? embedded
      : findTemplateEntryInLibrary(ctx.templateId, s.dotxTemplates, s.activeNativeTemplate);
    if (custom) {
      const skeletonBlocks = custom.skeleton?.blocks ?? [];
      const snippets = custom.snippets ?? [];
      const isActiveDocTemplate = custom.id === s.templateSnapshot.id;
      const entryIntent = resolveStudioEntryIntent(studioMode, {
        explicitIntent: ctx.intent,
        sourceDocxPath: ctx.sourceDocxPath,
        isBuiltinTarget: false,
        isNewDraft: false,
      });
      const initialTab = normalizeInitialTab(ctx.initialTab, studioMode, entryIntent);
      const draft =
        studioMode === "tune_active_doc" && isActiveDocTemplate
          ? cloneStyleProfile(s.effectiveStyle)
          : cloneStyleProfile(custom.profile);
      return {
        studioMode,
        entryIntent,
        initialTab,
        base: cloneStyleProfile(custom.profile),
        draft,
        isNew: false,
        switchedId: isActiveDocTemplate ? null : custom.id,
        skeletonBlocks: structuredClone(skeletonBlocks),
        snippets: structuredClone(snippets),
        roleMap: structuredClone(custom.roleMap),
        sourceDocxPath: ctx.sourceDocxPath,
      };
    }

    const builtin = BUILTIN_STYLE_PRESETS.find((b) => b.id === ctx.templateId);
    if (builtin) {
      const isActiveDocTemplate = builtin.id === s.templateSnapshot.id;
      const entryIntent = resolveStudioEntryIntent(studioMode, {
        explicitIntent: ctx.intent,
        sourceDocxPath: ctx.sourceDocxPath,
        isBuiltinTarget: true,
        isNewDraft: false,
      });
      const initialTab = normalizeInitialTab(ctx.initialTab, studioMode, entryIntent);
      const draft =
        studioMode === "tune_active_doc" && isActiveDocTemplate
          ? cloneStyleProfile(s.effectiveStyle)
          : cloneStyleProfile(builtin);
      return {
        studioMode,
        entryIntent,
        initialTab,
        base: cloneStyleProfile(builtin),
        draft,
        isNew: false,
        switchedId: isActiveDocTemplate ? null : builtin.id,
        skeletonBlocks: [],
        snippets: [],
        sourceDocxPath: ctx.sourceDocxPath,
      };
    }
  }

  const matched = embedded ??
    findTemplateEntryInLibrary(s.templateSnapshot.id, s.dotxTemplates, s.activeNativeTemplate);
  const skeletonBlocks = matched?.skeleton?.blocks ?? [];
  const snippets = matched?.snippets ?? [];
  const isBuiltinSnapshot =
    !matched &&
    BUILTIN_STYLE_PRESETS.some((b) => b.id === s.templateSnapshot.id);
  const useBaseForEdit =
    studioMode === "edit_library" &&
    s.dotxTemplates.some((d) => d.id === s.templateSnapshot.id);
  const entryIntent = resolveStudioEntryIntent(studioMode, {
    explicitIntent: ctx?.intent,
    sourceDocxPath: ctx?.sourceDocxPath,
    isBuiltinTarget: isBuiltinSnapshot,
    isNewDraft: false,
  });
  const initialTab = normalizeInitialTab(ctx?.initialTab, studioMode, entryIntent);

  return {
    studioMode,
    entryIntent,
    initialTab,
    base: cloneStyleProfile(s.templateSnapshot),
    draft: cloneStyleProfile(
      useBaseForEdit ? s.templateSnapshot : s.effectiveStyle
    ),
    isNew: false,
    switchedId: null,
    skeletonBlocks: structuredClone(skeletonBlocks),
    snippets: structuredClone(snippets),
    roleMap: structuredClone(matched?.roleMap),
    sourceDocxPath: ctx?.sourceDocxPath,
  };
}

export function computeStudioDraftStatus(params: {
  studioMode: TemplateStudioMode;
  draft: StyleProfile;
  baseTemplate: StyleProfile;
  openedDraftSnapshot: StyleProfile;
  selectedBaseSkeleton: readonly DocBlock[];
  openedSkeleton: readonly DocBlock[];
  draftSkeletonBlocks: readonly DocBlock[];
  selectedBaseSnippets: readonly TemplateSnippet[];
  openedSnippets: readonly TemplateSnippet[];
  draftSnippets: readonly TemplateSnippet[];
  isNewDraft: boolean;
  activeFileKind: string;
  switchedTemplateId: string | null;
  templateSnapshotId: string;
  draftRoleMap?: DotxRoleMap;
  openedRoleMap?: DotxRoleMap;
  isPreviewingDifferentTemplate: boolean;
}): {
  hasStructuralChanges: boolean;
  isDirtyDraft: boolean;
} {
  const skeletonChanged = !areSkeletonsEqual(
    params.selectedBaseSkeleton.length > 0
      ? { version: 1, blocks: [...params.selectedBaseSkeleton] }
      : undefined,
    params.draftSkeletonBlocks.length > 0
      ? { version: 1, blocks: [...params.draftSkeletonBlocks] }
      : undefined
  );
  const snippetsChanged = !areSnippetsEqual(
    params.selectedBaseSnippets.length > 0
      ? [...params.selectedBaseSnippets]
      : undefined,
    params.draftSnippets.length > 0 ? [...params.draftSnippets] : undefined
  );
  const nameChanged =
    params.draft.name.trim() !== params.baseTemplate.name.trim();
  const crossTemplateSwitch =
    params.studioMode === "tune_active_doc" &&
    params.activeFileKind === "od" &&
    params.switchedTemplateId !== null &&
    params.switchedTemplateId !== params.templateSnapshotId;

  const hasStructuralChanges =
    skeletonChanged ||
    snippetsChanged ||
    nameChanged ||
    params.isNewDraft ||
    crossTemplateSwitch;

  const draftModified =
    JSON.stringify(params.draft) !== JSON.stringify(params.openedDraftSnapshot);
  const skelDirty = !areSkeletonsEqual(
    params.openedSkeleton.length > 0
      ? { version: 1, blocks: [...params.openedSkeleton] }
      : undefined,
    params.draftSkeletonBlocks.length > 0
      ? { version: 1, blocks: [...params.draftSkeletonBlocks] }
      : undefined
  );
  const snipDirty = !areSnippetsEqual(
    params.openedSnippets.length > 0 ? [...params.openedSnippets] : undefined,
    params.draftSnippets.length > 0 ? [...params.draftSnippets] : undefined
  );
  const roleMapDirty =
    JSON.stringify(params.draftRoleMap ?? null) !==
    JSON.stringify(params.openedRoleMap ?? null);

  const isDirtyDraft =
    draftModified ||
    skelDirty ||
    snipDirty ||
    roleMapDirty ||
    params.isPreviewingDifferentTemplate;

  return { hasStructuralChanges, isDirtyDraft };
}
