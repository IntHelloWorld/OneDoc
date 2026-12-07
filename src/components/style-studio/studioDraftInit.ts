import { BUILTIN_STYLE_PRESETS, cloneStyleProfile } from "../../presets/stylePresets";
import { areSkeletonsEqual, areSnippetsEqual } from "../../lib/templatePayload";
import type { AppState, TemplateStudioMode } from "../../store/types";
import type { DocBlock } from "../../types/document";
import type { DotxRoleMap, StyleProfile, TemplateSnippet } from "../../types/style";
import {
  resolveDefaultPreviewContentMode,
  type StudioPreviewContentMode,
} from "./studioPreviewDoc";
import type { StudioTab } from "./styleStudioHelpers";

export interface InitialStudioSnapshot {
  studioMode: TemplateStudioMode;
  initialTab: StudioTab;
  base: StyleProfile;
  draft: StyleProfile;
  isNew: boolean;
  switchedId: string | null;
  skeletonBlocks: DocBlock[];
  snippets: TemplateSnippet[];
  sourceDocxPath?: string;
  contentMode: StudioPreviewContentMode;
}

export function buildInitialStudioSnapshot(
  s: Pick<
    AppState,
    | "templateStudioContext"
    | "dotxTemplates"
    | "templateSnapshot"
    | "effectiveStyle"
    | "activeNativeTemplate"
  >
): InitialStudioSnapshot {
  const ctx = s.templateStudioContext;
  const studioMode: TemplateStudioMode = ctx?.mode ?? "tune_active_doc";
  const initialTab: StudioTab =
    ctx?.initialTab ??
    (studioMode === "create_from_word" ? "mapping" : "typography");

  if (ctx?.templateId) {
    const custom = s.dotxTemplates.find((d) => d.id === ctx.templateId);
    if (custom) {
      const skeletonBlocks = custom.skeleton?.blocks ?? [];
      const snippets = custom.snippets ?? [];
      const isActiveDocTemplate = custom.id === s.templateSnapshot.id;
      const draft =
        studioMode === "tune_active_doc" && isActiveDocTemplate
          ? cloneStyleProfile(s.effectiveStyle)
          : cloneStyleProfile(custom.profile);
      return {
        studioMode,
        initialTab,
        base: cloneStyleProfile(custom.profile),
        draft,
        isNew: false,
        switchedId: isActiveDocTemplate ? null : custom.id,
        skeletonBlocks,
        snippets,
        sourceDocxPath: ctx.sourceDocxPath,
        contentMode: resolveDefaultPreviewContentMode({
          hasFixedZones:
            custom.sourceKind === "external_dotx" ||
            Boolean(custom.slotMeta?.hasPrefix || custom.slotMeta?.hasSuffix),
          skeletonCount: skeletonBlocks.length,
        }),
      };
    }

    const builtin = BUILTIN_STYLE_PRESETS.find((b) => b.id === ctx.templateId);
    if (builtin) {
      const isActiveDocTemplate = builtin.id === s.templateSnapshot.id;
      const draft =
        studioMode === "tune_active_doc" && isActiveDocTemplate
          ? cloneStyleProfile(s.effectiveStyle)
          : cloneStyleProfile(builtin);
      return {
        studioMode,
        initialTab,
        base: cloneStyleProfile(builtin),
        draft,
        isNew: false,
        switchedId: isActiveDocTemplate ? null : builtin.id,
        skeletonBlocks: [],
        snippets: [],
        sourceDocxPath: ctx.sourceDocxPath,
        contentMode: resolveDefaultPreviewContentMode({
          hasFixedZones: false,
          skeletonCount: 0,
        }),
      };
    }
  }

  if (studioMode === "create_from_word") {
    const preset = BUILTIN_STYLE_PRESETS[0];
    return {
      studioMode,
      initialTab,
      base: cloneStyleProfile(preset),
      draft: {
        ...cloneStyleProfile(preset),
        id: `custom-${Date.now().toString(36)}`,
        name: "新建 Word 提取模板",
        category: "custom",
      },
      isNew: true,
      switchedId: null,
      skeletonBlocks: [],
      snippets: [],
      sourceDocxPath: ctx?.sourceDocxPath,
      contentMode: resolveDefaultPreviewContentMode({
        hasFixedZones: false,
        skeletonCount: 0,
      }),
    };
  }

  const matched =
    s.dotxTemplates.find((d) => d.id === s.templateSnapshot.id) ??
    (s.activeNativeTemplate?.id === s.templateSnapshot.id
      ? s.activeNativeTemplate
      : null);
  const skeletonBlocks = matched?.skeleton?.blocks ?? [];
  const snippets = matched?.snippets ?? [];
  const useBaseForEdit =
    studioMode === "edit_library" &&
    s.dotxTemplates.some((d) => d.id === s.templateSnapshot.id);

  return {
    studioMode,
    initialTab,
    base: cloneStyleProfile(s.templateSnapshot),
    draft: cloneStyleProfile(
      useBaseForEdit ? s.templateSnapshot : s.effectiveStyle
    ),
    isNew: false,
    switchedId: null,
    skeletonBlocks,
    snippets,
    sourceDocxPath: ctx?.sourceDocxPath,
    contentMode: resolveDefaultPreviewContentMode({
      hasFixedZones:
        matched?.sourceKind === "external_dotx" ||
        Boolean(matched?.slotMeta?.hasPrefix || matched?.slotMeta?.hasSuffix),
      skeletonCount: skeletonBlocks.length,
    }),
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

  const isDirtyDraft =
    draftModified ||
    skelDirty ||
    snipDirty ||
    Boolean(params.draftRoleMap) ||
    params.isPreviewingDifferentTemplate;

  return { hasStructuralChanges, isDirtyDraft };
}
