import { useEffect, useMemo, useRef, useState } from "react";
import {
  BUILTIN_STYLE_PRESETS,
  DEFAULT_UNNUMBERED_TITLES,
  cloneStyleProfile,
} from "../../presets/stylePresets";
import { isNonSemanticDocument } from "../../lib/docUtils";
import {
  computeHeadingNumbers,
  detectManualHeadingPrefixes,
  planSolidifyHeadingNumbers,
  resolveNumberingSchemeId,
  type ComputedHeadingDisplay,
  type ManualPrefixDetectionResult,
} from "../../lib/numbering";
import {
  diffStyleToOverrides,
  getStylePointerLabel,
  validateStyleProfile,
} from "../../lib/style";
import { isTauriRuntime } from "../../lib/tauri";
import { hasSharedStyleOverridesForFixedZones } from "../../lib/templateFields";
import type { TemplateStudioMode } from "../../store/types";
import { useAppStore } from "../../store/useAppStore";
import type { DocBlock } from "../../types/document";
import type {
  DotxRoleMap,
  DotxTemplateEntry,
  HeadingNumbering,
  HeadingNumberingSchemeId,
  StudioTemplateSaveResult,
  StyleProfile,
  TemplateHeaderFooterLockInfo,
  TemplateSnippet,
  TextStyleSpec,
} from "../../types/style";
import {
  buildInitialStudioSnapshot,
  computeStudioDraftStatus,
  type InitialStudioSnapshot,
} from "./studioDraftInit";
import {
  resolveDefaultPreviewContentMode,
  type StudioPreviewContentMode,
} from "./studioPreviewDoc";
import {
  IDENTITY_OVERRIDE_POINTERS,
  SAMPLE_OUTLINE_BLOCKS,
  buildAddedUnnumberedTitles,
  buildMigrationPromptMeta,
  buildSelectNumberingScheme,
  buildToggleNumberingEnabled,
  collectDraftTemplateColors,
  resolveStatusBadge,
  type LevelPatternKey,
  type NumberingLevelMeta,
  type StudioTab,
  type TypographyRole,
} from "./styleStudioHelpers";
import { useStyleStudioActions } from "./useStyleStudioActions";

/**
 * Mounted ONLY while `styleStudioOpen === true` (Mount-Gated by `TemplateStudioOverlay`).
 * Initializes a fresh sandbox snapshot on mount so closed state incurs zero subscriptions
 * or derivations and cancelling never mutates the background document.
 */
export function useStyleStudioDraft() {
  const closeTemplateStudio = useAppStore((s) => s.closeTemplateStudio);
  const setStyleStudioOpen = useAppStore((s) => s.setStyleStudioOpen);
  const templateSnapshot = useAppStore((s) => s.templateSnapshot);
  const dotxTemplates = useAppStore((s) => s.dotxTemplates);
  const activeNativeTemplate = useAppStore((s) => s.activeNativeTemplate);
  const activeFileKind = useAppStore((s) => s.activeFileKind);
  const activeFileName = useAppStore((s) => s.activeFileName);
  const activeFilePath = useAppStore((s) => s.activeFilePath);
  const activeDoc = useAppStore((s) => s.document);
  const docOverrides = useAppStore((s) => s.docOverrides);
  const pendingDoubleNumbering = useAppStore((s) => s.pendingDoubleNumbering);
  const resolveDoubleNumberingChoice = useAppStore(
    (s) => s.resolveDoubleNumberingChoice
  );
  const clearPendingDoubleNumbering = useAppStore(
    (s) => s.clearPendingDoubleNumbering
  );
  const pendingStyleAnalysis = useAppStore((s) => s.pendingStyleAnalysis);
  const auditStudioTemplateLeak = useAppStore((s) => s.auditStudioTemplateLeak);
  const startEditDotxInWord = useAppStore((s) => s.startEditDotxInWord);

  const [initSnap] = useState<InitialStudioSnapshot>(() =>
    buildInitialStudioSnapshot(useAppStore.getState())
  );
  const [studioMode, setStudioMode] = useState<TemplateStudioMode>(
    initSnap.studioMode
  );
  const [initialActiveStyle] = useState<StyleProfile>(() =>
    cloneStyleProfile(useAppStore.getState().effectiveStyle)
  );
  const [openedDraftSnapshot, setOpenedDraftSnapshot] = useState<StyleProfile>(
    () => cloneStyleProfile(initSnap.draft)
  );
  const [baseTemplate, setBaseTemplate] = useState<StyleProfile>(
    () => initSnap.base
  );
  const [draft, setDraft] = useState<StyleProfile>(() => initSnap.draft);
  const [isNewDraft, setIsNewDraft] = useState(initSnap.isNew);
  const [switchedTemplateId, setSwitchedTemplateId] = useState<string | null>(
    initSnap.switchedId
  );
  const [draftResetSeq, setDraftResetSeq] = useState(0);

  const [tab, setTab] = useState<StudioTab>(initSnap.initialTab);
  const [role, setRole] = useState<TypographyRole>("body");
  const [contentMode, setContentMode] = useState<StudioPreviewContentMode>(
    initSnap.contentMode
  );

  const [selectedBaseSkeleton, setSelectedBaseSkeleton] = useState<DocBlock[]>(
    () => initSnap.skeletonBlocks
  );
  const [draftSkeletonBlocks, setDraftSkeletonBlocks] = useState<DocBlock[]>(
    () => initSnap.skeletonBlocks
  );
  const [openedSkeleton, setOpenedSkeleton] = useState<DocBlock[]>(
    () => initSnap.skeletonBlocks
  );

  const [selectedBaseSnippets, setSelectedBaseSnippets] = useState<
    TemplateSnippet[]
  >(() => initSnap.snippets);
  const [draftSnippets, setDraftSnippets] = useState<TemplateSnippet[]>(
    () => initSnap.snippets
  );
  const [openedSnippets, setOpenedSnippets] = useState<TemplateSnippet[]>(
    () => initSnap.snippets
  );

  const [sourceDocxPath, setSourceDocxPath] = useState<string | undefined>(
    initSnap.sourceDocxPath
  );
  const [draftRoleMap, setDraftRoleMap] = useState<DotxRoleMap | undefined>(
    undefined
  );
  const [headerFooterLock, setHeaderFooterLock] = useState<
    TemplateHeaderFooterLockInfo | undefined
  >(undefined);

  const [headingMigrationChoice, setHeadingMigrationChoice] = useState<
    "apply" | "skip" | null
  >(null);
  const [confirmModalOpen, setConfirmModalOpen] = useState(false);
  const [pendingSubmitAction, setPendingSubmitAction] = useState<
    "apply_doc" | "save_template" | null
  >(null);

  const [leakAuditIntent, setLeakAuditIntent] = useState<
    "inspect" | "save" | "export" | null
  >(null);
  const [modeBModalOpen, setModeBModalOpen] = useState(false);
  const [unsavedExitOpen, setUnsavedExitOpen] = useState(false);

  const lastActiveSchemeRef = useRef<HeadingNumberingSchemeId>(
    (() => {
      const resolved = resolveNumberingSchemeId(initialActiveStyle.numbering);
      return resolved !== "none" ? resolved : "custom";
    })()
  );
  const lastLevelPatternsRef = useRef<Partial<Record<LevelPatternKey, string>>>(
    {}
  );
  const hfAuditSeqRef = useRef(0);

  const findTemplateEntry = (id: string): DotxTemplateEntry | null => {
    const libraryMatch = dotxTemplates.find((d) => d.id === id);
    if (libraryMatch) return libraryMatch;
    if (activeNativeTemplate && activeNativeTemplate.id === id) {
      return activeNativeTemplate;
    }
    return null;
  };

  const syncModalDraftSelection = (
    nextBase: StyleProfile,
    nextDraft: StyleProfile,
    opts: {
      isNew: boolean;
      switchedId: string | null;
      skeletonBlocks?: DocBlock[];
      snippets?: TemplateSnippet[];
      roleMap?: DotxRoleMap;
      sourceDocxPath?: string;
    }
  ) => {
    const matchedEntry = !opts.isNew ? findTemplateEntry(nextDraft.id) : null;
    const nextSkeleton =
      opts.skeletonBlocks ?? matchedEntry?.skeleton?.blocks ?? [];
    const nextSnippets = opts.snippets ?? matchedEntry?.snippets ?? [];

    setBaseTemplate(cloneStyleProfile(nextBase));
    setDraft(cloneStyleProfile(nextDraft));
    setIsNewDraft(opts.isNew);
    setSwitchedTemplateId(opts.switchedId);
    setSelectedBaseSkeleton(nextSkeleton);
    setDraftSkeletonBlocks(nextSkeleton);
    setSelectedBaseSnippets(nextSnippets);
    setDraftSnippets(nextSnippets);
    setDraftRoleMap(opts.roleMap);
    if (opts.sourceDocxPath !== undefined) {
      setSourceDocxPath(opts.sourceDocxPath || undefined);
    }
    setHeaderFooterLock(undefined);
    setHeadingMigrationChoice(null);
    setDraftResetSeq((n) => n + 1);
    lastLevelPatternsRef.current = {};
    const resolved = resolveNumberingSchemeId(nextDraft.numbering);
    if (resolved !== "none") {
      lastActiveSchemeRef.current = resolved;
    }
    setContentMode(
      resolveDefaultPreviewContentMode({
        hasFixedZones:
          matchedEntry?.sourceKind === "external_dotx" ||
          Boolean(
            matchedEntry?.slotMeta?.hasPrefix || matchedEntry?.slotMeta?.hasSuffix
          ),
        skeletonCount: nextSkeleton.length,
      })
    );
  };

  const matchedDraftNativeTemplate = useMemo(() => {
    if (isNewDraft) return null;
    const libraryMatch = dotxTemplates.find((d) => d.id === draft.id);
    if (libraryMatch) return libraryMatch;
    if (activeNativeTemplate && activeNativeTemplate.id === draft.id) {
      return activeNativeTemplate;
    }
    return null;
  }, [isNewDraft, dotxTemplates, activeNativeTemplate, draft.id]);

  // Populate Header/Footer fixed-zone lock info automatically for Word native templates.
  useEffect(() => {
    const seq = ++hfAuditSeqRef.current;
    if (!matchedDraftNativeTemplate || !isTauriRuntime()) {
      setHeaderFooterLock(undefined);
      return;
    }
    void auditStudioTemplateLeak({
      templateId: matchedDraftNativeTemplate.id,
      expectedShellHash: matchedDraftNativeTemplate.shellHash,
    })
      .then((report) => {
        if (hfAuditSeqRef.current === seq && report) {
          setHeaderFooterLock(report.headerFooterLock);
        }
      })
      .catch(() => {
        // Non-blocking metadata check; modal inspect surfaces explicit errors.
      });
  }, [
    auditStudioTemplateLeak,
    matchedDraftNativeTemplate?.id,
    matchedDraftNativeTemplate?.shellHash,
  ]);

  const templateColors = useMemo(
    () => collectDraftTemplateColors(draft),
    [draft]
  );

  const sampleOutlineNumbers = useMemo(
    () => computeHeadingNumbers(SAMPLE_OUTLINE_BLOCKS, draft.numbering),
    [draft.numbering]
  );

  const transitionDirection: "disable" | "enable" | null = useMemo(() => {
    if (activeFileKind !== "od") return null;
    const initialEnabled = initialActiveStyle.numbering.enabled;
    const draftEnabled = draft.numbering.enabled;
    if (initialEnabled && !draftEnabled) return "disable";
    if (!initialEnabled && draftEnabled) return "enable";
    return null;
  }, [
    activeFileKind,
    initialActiveStyle.numbering.enabled,
    draft.numbering.enabled,
  ]);

  useEffect(() => {
    setHeadingMigrationChoice(null);
    setConfirmModalOpen(false);
    setPendingSubmitAction(null);
  }, [transitionDirection]);

  const solidifyPlan = useMemo(() => {
    if (transitionDirection !== "disable") {
      return {
        count: 0,
        samples: [] as { id: string; before: string; after: string }[],
        displayMap: new Map<string, ComputedHeadingDisplay>(),
      };
    }
    return planSolidifyHeadingNumbers(
      activeDoc.blocks,
      initialActiveStyle.numbering
    );
  }, [transitionDirection, activeDoc.blocks, initialActiveStyle.numbering]);

  const stripPlan = useMemo<ManualPrefixDetectionResult>(() => {
    if (transitionDirection !== "enable") {
      return { count: 0, hitsById: new Map(), samples: [] };
    }
    return detectManualHeadingPrefixes(activeDoc.blocks, draft.numbering);
  }, [transitionDirection, activeDoc.blocks, draft.numbering]);

  const effectiveOverrideEntries = useMemo(() => {
    const raw = diffStyleToOverrides(baseTemplate, draft);
    return Object.entries(raw).filter(
      ([ptr, val]) => !IDENTITY_OVERRIDE_POINTERS.has(ptr) && val !== undefined
    );
  }, [baseTemplate, draft]);

  const overrideCount = effectiveOverrideEntries.length;

  const overrideTooltip = useMemo(() => {
    if (overrideCount === 0) return "";
    const labels = effectiveOverrideEntries
      .slice(0, 6)
      .map(([ptr]) => getStylePointerLabel(ptr));
    const suffix = overrideCount > 6 ? ` 等共 ${overrideCount} 项` : "";
    return `相对「${baseTemplate.name}」已微调：${labels.join("、")}${suffix}`;
  }, [effectiveOverrideEntries, overrideCount, baseTemplate.name]);

  const validationError = useMemo(() => validateStyleProfile(draft), [draft]);

  const migrationPromptMeta = useMemo(
    () => buildMigrationPromptMeta(transitionDirection, solidifyPlan, stripPlan),
    [transitionDirection, solidifyPlan, stripPlan]
  );

  const hasMigrationWork = migrationPromptMeta !== null;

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
    !BUILTIN_STYLE_PRESETS.some((b) => b.id === templateSnapshot.id) &&
    !dotxTemplates.some((d) => d.id === templateSnapshot.id);
  const isPreviewingDifferentTemplate =
    studioMode === "tune_active_doc" &&
    switchedTemplateId !== null &&
    switchedTemplateId !== templateSnapshot.id;
  const hasMetadataEdits =
    draft.name !== baseTemplate.name ||
    draft.description !== baseTemplate.description;
  const canResetToBase = overrideCount > 0 || (!isNewDraft && hasMetadataEdits);

  const { hasStructuralChanges, isDirtyDraft } = useMemo(
    () =>
      computeStudioDraftStatus({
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
        activeFileKind,
        switchedTemplateId,
        templateSnapshotId: templateSnapshot.id,
        draftRoleMap,
        isPreviewingDifferentTemplate,
      }),
    [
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
      activeFileKind,
      switchedTemplateId,
      templateSnapshot.id,
      draftRoleMap,
      isPreviewingDifferentTemplate,
    ]
  );

  const statusBadge = resolveStatusBadge({
    isNewDraft,
    isInstalledCustomDraft,
    isBuiltinDraft,
  });

  const hasFixedZoneStyleLinkage = useMemo(
    () => hasSharedStyleOverridesForFixedZones(matchedDraftNativeTemplate),
    [matchedDraftNativeTemplate]
  );

  const updateSpec = (patch: Partial<TextStyleSpec>) => {
    setDraft((prev) => ({
      ...prev,
      typography: {
        ...prev.typography,
        [role]: {
          ...prev.typography[role],
          ...patch,
        },
      },
    }));
  };

  const updateNumbering = (
    updater: (prev: HeadingNumbering) => HeadingNumbering
  ) => {
    setDraft((prev) => {
      const nextNum = updater(prev.numbering);
      const nextScheme = resolveNumberingSchemeId(nextNum);
      if (nextScheme !== "none") {
        lastActiveSchemeRef.current = nextScheme;
      }
      return {
        ...prev,
        numbering: nextNum,
      };
    });
  };

  const handleToggleNumberingEnabled = (enabled: boolean) => {
    updateNumbering((prev) => {
      const { next, nextLastActiveScheme } = buildToggleNumberingEnabled(
        prev,
        enabled,
        lastActiveSchemeRef.current
      );
      lastActiveSchemeRef.current = nextLastActiveScheme;
      return next;
    });
  };

  const handleSelectNumberingScheme = (schemeId: HeadingNumberingSchemeId) => {
    if (schemeId === "none") {
      handleToggleNumberingEnabled(false);
      return;
    }
    updateNumbering((prev) => buildSelectNumberingScheme(prev, schemeId));
  };

  const handleToggleLevelParticipate = (
    meta: NumberingLevelMeta,
    participate: boolean
  ) => {
    updateNumbering((prev) => {
      if (!participate) {
        if (prev[meta.key].trim()) {
          lastLevelPatternsRef.current[meta.key] = prev[meta.key];
        }
        return {
          ...prev,
          enabled: true,
          schemeId: "custom",
          [meta.key]: "",
        };
      }
      const restored =
        lastLevelPatternsRef.current[meta.key] || meta.defaultPattern;
      return {
        ...prev,
        enabled: true,
        schemeId: "custom",
        [meta.key]: restored,
      };
    });
  };

  const handleAddUnnumberedTitles = (rawText: string) => {
    updateNumbering(
      (prev) => buildAddedUnnumberedTitles(prev, rawText) ?? prev
    );
  };

  const handleRemoveUnnumberedTitle = (idxToRemove: number) => {
    updateNumbering((prev) => {
      const current = prev.unnumberedTitles ?? [...DEFAULT_UNNUMBERED_TITLES];
      return {
        ...prev,
        unnumberedTitles: current.filter((_, idx) => idx !== idxToRemove),
      };
    });
  };

  const handleResetUnnumberedTitles = () => {
    updateNumbering((prev) => ({
      ...prev,
      unnumberedTitles:
        baseTemplate.numbering.unnumberedTitles === undefined
          ? undefined
          : [...DEFAULT_UNNUMBERED_TITLES],
    }));
  };

  const handleSelectProfile = (p: StyleProfile, isLibraryTemplate: boolean) => {
    const matched = isLibraryTemplate ? findTemplateEntry(p.id) : null;
    syncModalDraftSelection(p, p, {
      isNew: false,
      switchedId: isLibraryTemplate ? p.id : null,
      skeletonBlocks: matched?.skeleton?.blocks ?? [],
      snippets: matched?.snippets ?? [],
      ...(isLibraryTemplate ? { sourceDocxPath: "" } : {}),
    });
    if (studioMode === "create_from_word") {
      setStudioMode("edit_library");
    }
  };

  const handleCreateBlankCustom = () => {
    const next = cloneStyleProfile(draft);
    next.id = `custom-${Date.now().toString(36)}`;
    const cleanName = draft.name
      .replace(/\s*\(自定义\)$/, "")
      .replace(/\s*副本$/, "")
      .trim();
    next.name = `${cleanName || "自定义样式"} 副本`;
    next.category = "custom";
    setDraft(next);
    setIsNewDraft(true);
    setDraftRoleMap(undefined);
    setHeaderFooterLock(undefined);
    setDraftResetSeq((n) => n + 1);
  };

  const handleApplyExtractedDraft = (params: {
    profile: StyleProfile;
    sourceDocxPath: string;
    roleMap?: DotxRoleMap;
  }) => {
    syncModalDraftSelection(baseTemplate, params.profile, {
      isNew: true,
      switchedId: null,
      skeletonBlocks: draftSkeletonBlocks,
      snippets: draftSnippets,
      roleMap: params.roleMap,
      sourceDocxPath: params.sourceDocxPath,
    });
  };

  const handleResetToTemplateDefault = () => {
    const freshBase = cloneStyleProfile(baseTemplate);
    lastLevelPatternsRef.current = {};
    setHeadingMigrationChoice(null);
    setDraftResetSeq((n) => n + 1);
    const resolved = resolveNumberingSchemeId(freshBase.numbering);
    if (resolved !== "none") {
      lastActiveSchemeRef.current = resolved;
    }
    if (isNewDraft) {
      setDraft({
        ...freshBase,
        id: draft.id,
        name: draft.name,
        description: draft.description,
        category: "custom",
      });
    } else {
      setDraft(freshBase);
    }
    setDraftSkeletonBlocks(selectedBaseSkeleton);
    setDraftSnippets(selectedBaseSnippets);
  };

  const handleSavedStudioTemplate = (res: StudioTemplateSaveResult) => {
    const entry = res.entry;
    const savedProfile = cloneStyleProfile(entry.profile);
    const savedSkeleton = entry.skeleton?.blocks ?? [];
    const savedSnippets = entry.snippets ?? [];
    const activeSnapshotId = useAppStore.getState().templateSnapshot.id;
    const stayInLibraryEdit =
      studioMode === "create_from_word" ||
      (!res.upgradedCurrentDocument && entry.id !== activeSnapshotId);

    setOpenedDraftSnapshot(cloneStyleProfile(savedProfile));
    setOpenedSkeleton(savedSkeleton);
    setOpenedSnippets(savedSnippets);
    setModeBModalOpen(false);
    setLeakAuditIntent(null);
    if (stayInLibraryEdit) {
      setStudioMode("edit_library");
    }
    syncModalDraftSelection(savedProfile, savedProfile, {
      isNew: false,
      switchedId:
        entry.id === activeSnapshotId ? null : entry.id,
      skeletonBlocks: savedSkeleton,
      snippets: savedSnippets,
    });
  };

  const requestReturnToWorkspace = () => {
    if (isDirtyDraft) {
      setUnsavedExitOpen(true);
      return;
    }
    closeTemplateStudio();
  };

  const handleDiscardAndExit = () => {
    setUnsavedExitOpen(false);
    closeTemplateStudio();
  };

  const handleEditFixedZonesInWord = () => {
    if (!matchedDraftNativeTemplate) return;
    void startEditDotxInWord(matchedDraftNativeTemplate.id);
  };

  const actions = useStyleStudioActions({
    baseTemplate,
    draft,
    setDraft,
    setBaseTemplate,
    isNewDraft,
    setIsNewDraft,
    switchedTemplateId,
    setSwitchedTemplateId,
    isBuiltinDraft,
    overrideCount,
    validationError,
    hasMigrationWork,
    transitionDirection,
    solidifyPlan,
    stripPlan,
    headingMigrationChoice,
    setHeadingMigrationChoice,
    setConfirmModalOpen,
    pendingSubmitAction,
    setPendingSubmitAction,
    hasStructuralChanges,
    matchedDraftNativeTemplate,
    draftSkeletonBlocks,
    draftSnippets,
    draftRoleMap,
    onRequestLeakAudit: (intent) => setLeakAuditIntent(intent),
    onSavedStudioTemplate: handleSavedStudioTemplate,
    syncModalDraftSelection,
    closeStudio: closeTemplateStudio,
  });

  const handleRefreshLibraryEntry = async () => {
    await actions.refreshDotxLibrary();
    const latestDotx = useAppStore
      .getState()
      .dotxTemplates.find((d) => d.id === draft.id);
    if (latestDotx) {
      const latestProfile = cloneStyleProfile(latestDotx.profile);
      const latestSkel = latestDotx.skeleton?.blocks ?? [];
      const latestSnip = latestDotx.snippets ?? [];
      const activeSnapshotId = useAppStore.getState().templateSnapshot.id;
      setOpenedDraftSnapshot(cloneStyleProfile(latestProfile));
      setOpenedSkeleton(latestSkel);
      setOpenedSnippets(latestSnip);
      syncModalDraftSelection(latestProfile, latestProfile, {
        isNew: false,
        switchedId:
          studioMode === "tune_active_doc" && latestDotx.id === activeSnapshotId
            ? null
            : latestDotx.id,
        skeletonBlocks: latestSkel,
        snippets: latestSnip,
      });
    }
  };

  const handleLeakAuditProceed = () => {
    const currentIntent = leakAuditIntent;
    setLeakAuditIntent(null);
    if (currentIntent === "save") {
      setModeBModalOpen(true);
    } else if (currentIntent === "export") {
      void actions.executeExportOdtpl();
    }
  };

  const canUpgradeCurrentDoc =
    activeFileKind === "od" && Boolean(activeFilePath?.trim());
  const isTuningActiveDocTemplate = !isNonSemanticDocument(
    activeFileKind,
    activeFileName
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
    setOpen: setStyleStudioOpen,
    studioMode,
    templateSnapshot,
    dotxTemplates,
    activeFileKind,
    activeFilePath,
    pendingDoubleNumbering,
    resolveDoubleNumberingChoice,
    clearPendingDoubleNumbering,
    pendingStyleAnalysis,
    baseTemplate,
    draft,
    setDraft,
    isNewDraft,
    switchedTemplateId,
    draftResetSeq,
    tab,
    setTab,
    role,
    setRole,
    contentMode,
    setContentMode,
    draftSkeletonBlocks,
    setDraftSkeletonBlocks,
    draftSnippets,
    setDraftSnippets,
    sourceDocxPath,
    setSourceDocxPath,
    draftRoleMap,
    headerFooterLock,
    setHeaderFooterLock,
    headingMigrationChoice,
    setHeadingMigrationChoice,
    confirmModalOpen,
    leakAuditIntent,
    setLeakAuditIntent,
    modeBModalOpen,
    setModeBModalOpen,
    unsavedExitOpen,
    setUnsavedExitOpen,
    templateColors,
    sampleOutlineNumbers,
    overrideCount,
    overrideTooltip,
    validationError,
    migrationPromptMeta,
    isBuiltinBase,
    isInstalledCustomBase,
    isInstalledCustomDraft,
    isBuiltinDraft,
    hasEmbeddedSnapshotOnly,
    isPreviewingDifferentTemplate,
    isTuningActiveDocTemplate,
    canUpgradeCurrentDoc,
    nextDocOverrides,
    hasStructuralChanges,
    isDirtyDraft,
    canResetToBase,
    statusBadge,
    matchedDraftNativeTemplate,
    hasFixedZoneStyleLinkage,
    updateSpec,
    updateNumbering,
    handleToggleNumberingEnabled,
    handleSelectNumberingScheme,
    handleToggleLevelParticipate,
    handleAddUnnumberedTitles,
    handleRemoveUnnumberedTitle,
    handleResetUnnumberedTitles,
    handleSelectProfile,
    handleCreateBlankCustom,
    handleApplyExtractedDraft,
    handleResetToTemplateDefault,
    handleLeakAuditProceed,
    requestReturnToWorkspace,
    handleDiscardAndExit,
    handleEditFixedZonesInWord,
    ...actions,
    refreshDotxLibrary: handleRefreshLibraryEntry,
  };
}
