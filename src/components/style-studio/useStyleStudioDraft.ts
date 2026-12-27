import { isProjectionMaster, isWritingSnapshot } from "../../lib/writingPolicy";
import { useCallback, useEffect, useMemo, useRef, useState, type SetStateAction } from "react";
import { cloneStyleProfile } from "../../presets/stylePresets";
import { resolveNumberingSchemeId } from "../../lib/numbering";
import { isTauriRuntime } from "../../lib/tauri";
import type { StudioEntryIntent, TemplateStudioMode } from "../../store/types";
import { useAppStore } from "../../store/useAppStore";
import type { DocBlock } from "../../types/document";
import type {
  DotxRoleMap,
  DotxTemplateEntry,
  FixedZoneReloadFieldItem,
  HeadingNumbering,
  HeadingNumberingSchemeId,
  StudioTemplateSaveResult,
  StyleProfile,
  TemplateHeaderFooterLockInfo,
  TemplateLeakAuditReport,
  TemplateSnippet,
  TextStyleSpec,
} from "../../types/style";
import {
  buildUnnumberedRemoval,
  resolveProfileSelectionPlan,
  resolveResetDraftPayload,
  resolveSavedTemplateSyncState,
  resolveStudioDraftDerivations,
  resolveSyncDraftSelectionState,
  type ProfileSelectionOptionsLike,
} from "./studioDraftDerived";
import {
  BUILTIN_EXAMPLE_ROLE_MAP,
  buildDuplicatedDraftProfile,
  buildInitialStudioSnapshot,
  buildWordDraft,
  implicitWordBase,
  buildResetUnnumberedTitles,
  buildToggleLevelParticipate,
  findTemplateEntryInLibrary,
  resolveMasterTarget,
  type InitialStudioSnapshot,
} from "./studioDraftInit";
import {
  buildAddedUnnumberedTitles,
  buildSelectNumberingScheme,
  buildToggleNumberingEnabled,
  isReviewedTemplate,
  type LevelPatternKey,
  type NumberingLevelMeta,
  type StudioTab,
  type TypographyRole,
} from "./styleStudioHelpers";
import { useStyleStudioActions, type ExportOdtplTarget } from "./useStyleStudioActions";
import { useStudioNumberingSafety } from "./useStudioNumberingSafety";

export interface StudioStyleSnapshot {
  draft: StyleProfile;
  draftSkeletonBlocks: DocBlock[];
  draftSnippets: TemplateSnippet[];
  draftRoleMap?: DotxRoleMap;
}

export type LeakAuditModalState =
  | { intent: "inspect" }
  | {
      intent: "export";
      initialReport: TemplateLeakAuditReport;
      target: ExportOdtplTarget;
    }
  | null;

export type SelectProfileOptions = ProfileSelectionOptionsLike;

/**
 * Mounted ONLY while `styleStudioOpen === true` (Mount-Gated by `TemplateStudioOverlay`).
 * Initializes a fresh sandbox snapshot on mount so closed state incurs zero subscriptions
 * or derivations and cancelling never mutates the background document.
 */
export function useStyleStudioDraft() {
  const closeTemplateStudio = useAppStore((s) => s.closeTemplateStudio);
  const templateSnapshot = useAppStore((s) => s.templateSnapshot);
  const stylesLoaded = useAppStore((s) => s.stylesLoaded);
  const dotxTemplates = useAppStore((s) => s.dotxTemplates);
  const activeNativeTemplate = useAppStore((s) => s.activeNativeTemplate);
  const activeFileKind = useAppStore((s) => s.activeFileKind);
  const activeFileName = useAppStore((s) => s.activeFileName);
  const activeFilePath = useAppStore((s) => s.activeFilePath);
  const activeDoc = useAppStore((s) => s.document);
  const docOverrides = useAppStore((s) => s.docOverrides);
  const pendingDoubleNumbering = useAppStore((s) => s.pendingDoubleNumbering);
  const clearPendingDoubleNumbering = useAppStore(
    (s) => s.clearPendingDoubleNumbering
  );
  const showToast = useAppStore((s) => s.showToast);
  const auditStudioTemplateLeak = useAppStore((s) => s.auditStudioTemplateLeak);
  const startEditDotxInWord = useAppStore((s) => s.startEditDotxInWord);
  const activeEditCopySession = useAppStore((s) => s.activeEditCopySession);
  const reloadDotxEditCopySession = useAppStore(
    (s) => s.reloadDotxEditCopySession
  );
  const pendingTemplateReloadDiff = useAppStore(
    (s) => s.pendingTemplateReloadDiff
  );
  const confirmDotxUpgradeDiff = useAppStore((s) => s.confirmDotxUpgradeDiff);
  const cancelPendingTemplateReload = useAppStore(
    (s) => s.cancelPendingTemplateReload
  );
  const cancelActiveEditCopySession = useAppStore(
    (s) => s.cancelActiveEditCopySession
  );
  const selectedBlockIds = useAppStore((s) => s.selectedBlockIds);

  const [initSnap] = useState<InitialStudioSnapshot>(() =>
    buildInitialStudioSnapshot(useAppStore.getState())
  );
  const [studioMode, setStudioMode] = useState<TemplateStudioMode>(
    initSnap.studioMode
  );
  const [entryIntent, setEntryIntent] = useState<StudioEntryIntent>(
    () => initSnap.entryIntent
  );
  const [compareBeforeActive, setCompareBeforeActive] = useState(false);
  const [libraryManagerOpen, setLibraryManagerOpen] = useState(false);
  const [initialActiveStyle] = useState<StyleProfile>(() =>
    cloneStyleProfile(useAppStore.getState().effectiveStyle)
  );
  const [openedDraftSnapshot, setOpenedDraftSnapshot] = useState<StyleProfile>(
    () => cloneStyleProfile(initSnap.draft)
  );
  const [baseTemplate, setBaseTemplate] = useState<StyleProfile>(() => initSnap.base);
  const [draft, setDraft] = useState<StyleProfile>(() => initSnap.draft);
  const [isNewDraft, setIsNewDraft] = useState(initSnap.isNew);
  const [switchedTemplateId, setSwitchedTemplateId] = useState<string | null>(initSnap.switchedId);
  const [sourceFirst, setSourceFirst] = useState(false);
  const [draftResetSeq, setDraftResetSeq] = useState(0);

  const [tab, setTab] = useState<StudioTab>(initSnap.initialTab);
  const [role, setRole] = useState<TypographyRole>("body");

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
    initSnap.roleMap
  );
  const [openedRoleMap, setOpenedRoleMap] = useState<DotxRoleMap | undefined>(
    initSnap.roleMap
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

  const [leakAuditState, setLeakAuditState] =
    useState<LeakAuditModalState>(null);
  const [saveDialog, setSaveDialog] = useState<"save" | "copy">();
  const [unsavedExitOpen, setUnsavedExitOpen] = useState(false);
  const [pendingSwitch, setPendingSwitch] = useState<{
    action: () => void;
    copy: "template" | "reference" | "window";
  } | null>(null);
  const externalDirtyRef = useRef(false);
  const draftEpoch = useRef(0);
  useEffect(() => () => { draftEpoch.current++; }, []);
  const [locatedReloadTarget, setLocatedReloadTarget] =
    useState<FixedZoneReloadFieldItem | null>(null);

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
  const draftRef = useRef(draft);
  draftRef.current = draft;

  const matchedDraftNativeTemplate = useMemo(
    () =>
      isNewDraft
        ? null
        : findTemplateEntryInLibrary(draft.id, dotxTemplates, activeNativeTemplate),
    [isNewDraft, dotxTemplates, activeNativeTemplate, draft.id]
  );

  const tuning = entryIntent === "tune_active_doc" && switchedTemplateId === null && !isNewDraft;
  const previewOdPath = tuning && activeFileKind === "od" ? activeFilePath : null;
  const previewTemplate = tuning && activeNativeTemplate?.id === draft.id
    ? activeNativeTemplate : matchedDraftNativeTemplate;
  const safety = useStudioNumberingSafety(previewTemplate, draft.numbering);
  const styleSnapshot = useMemo<StudioStyleSnapshot>(
    () => ({ draft, draftSkeletonBlocks, draftSnippets, draftRoleMap }),
    [draft, draftSkeletonBlocks, draftSnippets, draftRoleMap]
  );

  const restoreStyleSnapshot = useCallback((snapshot: StudioStyleSnapshot) => {
    draftEpoch.current++;
    draftRef.current = snapshot.draft;
    setDraft(snapshot.draft);
    setDraftSkeletonBlocks(snapshot.draftSkeletonBlocks);
    setDraftSnippets(snapshot.draftSnippets);
    setDraftRoleMap(snapshot.draftRoleMap);
    setHeadingMigrationChoice(null);
    lastLevelPatternsRef.current = {};
    const scheme = resolveNumberingSchemeId(snapshot.draft.numbering);
    if (scheme !== "none") lastActiveSchemeRef.current = scheme;
  }, []);

  const setDraftFromUser = useCallback(
    (updater: SetStateAction<StyleProfile>) => {
      const prev = draftRef.current;
      const next = typeof updater === "function" ? updater(prev) : updater;
      if (next === prev) return;
      draftRef.current = next;
      setDraft(next);
    },
    []
  );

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
      sourceFirst?: boolean;
      intent?: StudioEntryIntent;
      afterSave?: boolean;
    }
  ) => {
    const sync = resolveSyncDraftSelectionState({
      nextBase,
      nextDraft,
      isNew: opts.isNew,
      skeletonBlocks: opts.skeletonBlocks,
      snippets: opts.snippets,
      dotxTemplates,
      activeNativeTemplate,
    });
    externalDirtyRef.current = false;
    setBaseTemplate(sync.clonedBase);
    setOpenedDraftSnapshot(sync.clonedDraft);
    setIsNewDraft(opts.isNew);
    setSwitchedTemplateId(opts.switchedId);
    setSelectedBaseSkeleton(sync.nextSkeleton);
    setOpenedSkeleton(sync.nextSkeleton);
    setSelectedBaseSnippets(sync.nextSnippets);
    setOpenedSnippets(sync.nextSnippets);
    const bindings = structuredClone(opts.roleMap);
    setOpenedRoleMap(bindings);
    restoreStyleSnapshot({
      draft: sync.clonedDraft,
      draftSkeletonBlocks: sync.nextSkeleton,
      draftSnippets: sync.nextSnippets,
      draftRoleMap: bindings,
    });
    safety.setExemplarSession(null);
    setSourceFirst(!!opts.sourceFirst);
    if (!opts.afterSave) safety.clearNumberingDecision();
    if (opts.sourceDocxPath !== undefined) setSourceDocxPath(opts.sourceDocxPath || undefined);
    if (opts.intent) setEntryIntent(opts.intent);
    setCompareBeforeActive(false);
    if (opts.isNew || draft.id !== nextDraft.id) setHeaderFooterLock(undefined);
    setDraftResetSeq((n) => n + 1);
  };

  // Populate Header/Footer fixed-zone lock info automatically for Word native templates.
  useEffect(() => {
    const seq = ++hfAuditSeqRef.current;
    if (!previewTemplate || isProjectionMaster(previewTemplate) ||
        isWritingSnapshot(previewTemplate) || !isTauriRuntime()) {
      setHeaderFooterLock(undefined);
      return;
    }
    void auditStudioTemplateLeak({
      templateId: previewTemplate.id,
      sourceOdPath: previewOdPath ?? undefined,
      expectedShellHash: previewTemplate.shellHash,
    })
      .then((report) => {
        if (hfAuditSeqRef.current === seq && report) {
          setHeaderFooterLock(report.headerFooterLock);
        }
      })
      .catch((error) => {
        if (hfAuditSeqRef.current === seq) showToast("error", String(error));
      });
    return () => { hfAuditSeqRef.current++; };
  }, [
    auditStudioTemplateLeak, showToast, previewOdPath,
    previewTemplate?.id,
    previewTemplate?.sourceKind,
    previewTemplate?.shellHash,
  ]);

  const derived = useMemo(
    () =>
      resolveStudioDraftDerivations({
        activeFileKind, activeFileName, activeFilePath,
        activeDocBlocks: activeDoc.blocks, docOverrides, initialActiveStyle,
        draft, baseTemplate, openedDraftSnapshot,
        selectedBaseSkeleton, openedSkeleton, draftSkeletonBlocks,
        selectedBaseSnippets, openedSnippets, draftSnippets,
        isNewDraft, switchedTemplateId, templateSnapshotId: templateSnapshot.id,
        studioMode, dotxTemplates, draftRoleMap, openedRoleMap, matchedDraftNativeTemplate,
      }),
    [
      activeFileKind, activeFileName, activeFilePath, activeDoc.blocks,
      docOverrides, initialActiveStyle, draft, baseTemplate, openedDraftSnapshot,
      selectedBaseSkeleton, openedSkeleton, draftSkeletonBlocks,
      selectedBaseSnippets, openedSnippets, draftSnippets,
      isNewDraft, switchedTemplateId, templateSnapshot.id, studioMode,
      dotxTemplates, draftRoleMap, openedRoleMap, matchedDraftNativeTemplate,
    ]
  );

  const {
    transitionDirection,
    solidifyPlan,
    stripPlan,
    overrideCount,
    validationError,
    hasMigrationWork,
    isBuiltinDraft,
    hasStructuralChanges,
    isDirtyDraft,
    isTuningActiveDocTemplate,
  } = derived;
  // Import dialogs can remain open while the author edits the current draft.
  const dirtyRef = useRef(isDirtyDraft);
  dirtyRef.current = isDirtyDraft;

  useEffect(() => {
    setHeadingMigrationChoice(null);
    setConfirmModalOpen(false);
    setPendingSubmitAction(null);
  }, [transitionDirection]);

  const updateSpec = (patch: Partial<TextStyleSpec>) => {
    setDraftFromUser((prev) => ({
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
    setDraftFromUser((prev) => {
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
    updateNumbering((prev) =>
      buildToggleLevelParticipate(prev, meta, participate, lastLevelPatternsRef.current)
    );
  };

  const handleAddUnnumberedTitles = (rawText: string) => {
    updateNumbering(
      (prev) => buildAddedUnnumberedTitles(prev, rawText) ?? prev
    );
  };

  const handleRemoveUnnumberedTitle = (idxToRemove: number) => {
    updateNumbering((prev) => buildUnnumberedRemoval(prev, idxToRemove));
  };

  const handleResetUnnumberedTitles = () => {
    updateNumbering((prev) => buildResetUnnumberedTitles(prev, baseTemplate));
  };

  const handleSelectProfile = (
    p: StyleProfile,
    optionsOrIsLibrary: boolean | SelectProfileOptions = false
  ) => {
    const { opts, nextIntent, nextMode, nextSkeleton, nextSnippets } =
      resolveProfileSelectionPlan(
        p,
        optionsOrIsLibrary,
        dotxTemplates,
        activeNativeTemplate
      );
    setStudioMode(nextMode);
    setEntryIntent(nextIntent);
    const roleMap = opts.isNew ? undefined : opts.roleMap ??
      findTemplateEntryInLibrary(p.id, dotxTemplates, activeNativeTemplate)?.roleMap;
    setTab(nextIntent === "from_exemplar" || nextIntent === "attach_exemplar" ? "segment" : "global");
    syncModalDraftSelection(p, p, {
      isNew: Boolean(opts.isNew),
      switchedId: nextIntent === "tune_active_doc" ? null : p.id,
      skeletonBlocks: nextSkeleton,
      snippets: nextSnippets,
      roleMap,
      sourceDocxPath: opts.sourceDocxPath ?? "",
      intent: nextIntent,
    });
  };

  const handleSelectCurrentDoc = () => {
    const snap = buildInitialStudioSnapshot(useAppStore.getState(), {
      mode: "tune_active_doc",
      intent: "tune_active_doc",
    });
    setStudioMode("tune_active_doc");
    setEntryIntent("tune_active_doc");
    setTab(snap.initialTab);
    syncModalDraftSelection(snap.base, snap.draft, {
      isNew: snap.isNew,
      switchedId: snap.switchedId,
      skeletonBlocks: snap.skeletonBlocks,
      snippets: snap.snippets,
      roleMap: snap.roleMap,
      sourceDocxPath: snap.sourceDocxPath ?? "",
      intent: "tune_active_doc",
    });
  };

  const requestSwitch = (action: () => void, copy: "template" | "reference" | "window" = "template") => {
    if (dirtyRef.current || externalDirtyRef.current) {
      setPendingSwitch({ action, copy });
      setUnsavedExitOpen(true);
    } else {
      action();
    }
  };

  const handleChooseBase = (profile: StyleProfile) => {
    if (!isNewDraft || entryIntent !== "from_exemplar" || profile.id === baseTemplate.id) return;
    requestSwitch(() => {
      syncModalDraftSelection(profile, buildWordDraft(profile, sourceDocxPath), {
        isNew: true,
        switchedId: null,
        skeletonBlocks: [],
        snippets: [],
        sourceDocxPath,
      });
    });
  };

  const switchToMasterTemplate = () => requestSwitch(() => {
    const target = resolveMasterTarget({
      templateSnapshot,
      dotxTemplates,
      activeNativeTemplate,
    });
    handleSelectProfile(target.profile, {
      intent: target.intent,
      skeletonBlocks: target.matchedEntry?.skeleton?.blocks,
      snippets: target.matchedEntry?.snippets,
    });
  });

  const handleCreateBlankCustom = () => requestSwitch(() => {
    const next = buildDuplicatedDraftProfile(draft);
    const nextIntent = sourceDocxPath ? "attach_exemplar" : "edit_saved_template";
    setStudioMode("edit_library");
    setEntryIntent(nextIntent);
    setCompareBeforeActive(false);
    setSwitchedTemplateId(null);
    draftRef.current = next;
    setDraft(next);
    setIsNewDraft(true);
    setDraftRoleMap(undefined);
    setOpenedRoleMap(undefined);
    safety.clearNumberingDecision();
    draftEpoch.current++;
    setHeaderFooterLock(undefined);
    setDraftResetSeq((n) => n + 1);
  });

  const handleResetToTemplateDefault = () => {
    const { nextDraft } = resolveResetDraftPayload(baseTemplate, isNewDraft, draft);
    restoreStyleSnapshot({
      draft: nextDraft,
      draftSkeletonBlocks: selectedBaseSkeleton,
      draftSnippets: selectedBaseSnippets,
      draftRoleMap: openedRoleMap,
    });
    safety.clearNumberingDecision();
  };

  const handleSavedStudioTemplate = (res: StudioTemplateSaveResult) => {
    const sync = resolveSavedTemplateSyncState({
      res,
      activeSnapshotId: useAppStore.getState().templateSnapshot.id,
      studioMode,
      entryIntent,
    });
    setSaveDialog(undefined);
    setLeakAuditState(null);
    if (sync.stayInLibraryEdit) setStudioMode("edit_library");
    syncModalDraftSelection(sync.savedProfile, sync.savedProfile, {
      isNew: false,
      switchedId: sync.switchedId,
      skeletonBlocks: sync.savedSkeleton,
      snippets: sync.savedSnippets,
      roleMap: res.entry.roleMap,
      intent: sync.nextIntent,
      sourceDocxPath: "",
      afterSave: true,
    });
  };

  const handleRenamedActiveTemplate = (_name: string, entry: DotxTemplateEntry) => {
    if (entry.id !== draft.id || dirtyRef.current || externalDirtyRef.current) return;
    syncModalDraftSelection(entry.profile, entry.profile, {
      isNew: false,
      switchedId: switchedTemplateId,
      skeletonBlocks: entry.skeleton?.blocks ?? [],
      snippets: entry.snippets ?? [],
      roleMap: entry.roleMap,
    });
  };

  const requestReturnToWorkspace = () => {
    if (dirtyRef.current || externalDirtyRef.current) {
      setPendingSwitch(null);
      setUnsavedExitOpen(true);
      return;
    }
    closeTemplateStudio();
  };

  const cancelDiscard = () => {
    setUnsavedExitOpen(false);
    setPendingSwitch(null);
  };

  const handleDiscardAndExit = () => {
    cancelDiscard();
    if (pendingSwitch) pendingSwitch.action();
    else closeTemplateStudio();
  };

  const handleEditFixedZonesInWord = () => {
    if (!matchedDraftNativeTemplate) return;
    void startEditDotxInWord(matchedDraftNativeTemplate.id);
  };

  const actions = useStyleStudioActions({
    baseTemplate, draft, setDraft, setBaseTemplate,
    isNewDraft, setIsNewDraft, switchedTemplateId, setSwitchedTemplateId,
    isBuiltinDraft, overrideCount, validationError, hasMigrationWork,
    transitionDirection, solidifyPlan, stripPlan,
    headingMigrationChoice, setHeadingMigrationChoice,
    setConfirmModalOpen, pendingSubmitAction, setPendingSubmitAction,
    hasStructuralChanges, matchedDraftNativeTemplate,
    doubleNumberingState: safety.doubleNumberingState,
    resolvedDoubleNumberingKeys: safety.resolvedDoubleNumberingKeys,
    onStageNumberingChoice: safety.stageNumberingChoice,
    headingNumberingMode: safety.effectiveHeadingNumberingMode,
    draftEpoch,
    onOpenModeBConfirm: copy => setSaveDialog(copy ? "copy" : "save"),
    onOpenExportLeakAudit: (target, initialReport) =>
      setLeakAuditState({ intent: "export", target, initialReport }),
    onSavedStudioTemplate: handleSavedStudioTemplate,
    onRenamedActiveTemplate: handleRenamedActiveTemplate,
    onImport: (entry) => requestSwitch(() => {
      handleSelectProfile(entry.profile, {
        intent: "edit_saved_template", roleMap: entry.roleMap,
        skeletonBlocks: entry.skeleton?.blocks, snippets: entry.snippets,
      });
      setLibraryManagerOpen(false);
    }),
    closeStudio: closeTemplateStudio,
  });

  const handleReloadLibraryUpgradeDiff = async () => {
    const epoch = draftEpoch.current;
    const diff = await reloadDotxEditCopySession();
    if (diff && draftEpoch.current === epoch) {
      setLibraryManagerOpen(false);
    }
  };

  const handleConfirmStudioReloadDiff = async (
    resolutions: Record<string, "override" | "template">
  ) => {
    const epoch = draftEpoch.current;
    const updated = await confirmDotxUpgradeDiff(resolutions);
    if (updated && draftEpoch.current === epoch) {
      setLocatedReloadTarget(null);
      await handleRefreshLibraryEntry();
    }
  };

  const handleCancelStudioReloadDiff = async () => {
    setLocatedReloadTarget(null);
    await cancelPendingTemplateReload();
  };

  const handleCancelEditCopySession = async () => {
    setLocatedReloadTarget(null);
    await cancelActiveEditCopySession();
  };

  const handleRefreshLibraryEntry = async () => {
    const epoch = draftEpoch.current;
    await actions.refreshDotxLibrary();
    if (epoch !== draftEpoch.current) return;
    const s = useAppStore.getState();
    const latest = s.dotxTemplates.find((d) => d.id === draft.id);
    if (!latest) return;
    requestSwitch(() => {
      if (!isReviewedTemplate(useAppStore.getState().dotxTemplates, latest)) {
        showToast("error", "模板已更改或移除，请重新选择模板。");
        return;
      }
      syncModalDraftSelection(latest.profile, latest.profile, {
        isNew: false, switchedId: studioMode === "tune_active_doc" && latest.id === s.templateSnapshot.id
          ? null : latest.id,
        skeletonBlocks: latest.skeleton?.blocks, snippets: latest.snippets, roleMap: latest.roleMap,
        sourceDocxPath: "", intent: studioMode === "tune_active_doc" ? "tune_active_doc" : "edit_saved_template",
      });
    });
  };

  const handleLeakAuditProceed = async (opts?: { stripMetadata?: boolean }) => {
    const current = leakAuditState;
    setLeakAuditState(null);
    if (current?.intent === "export") {
      await actions.executeExportOdtpl(
        current.target,
        Boolean(opts?.stripMetadata)
      );
    }
  };

  const openLeakAuditInspect = () => setLeakAuditState({ intent: "inspect" });
  const closeLeakAudit = () => setLeakAuditState(null);

  const exportTargetNativeEntry =
    leakAuditState?.intent === "export"
      ? findTemplateEntryInLibrary(
          leakAuditState.target.templateId,
          dotxTemplates,
          activeNativeTemplate
        )
      : null;
  const leakAuditShouldSyncLock =
    leakAuditState?.intent === "inspect" ||
    (leakAuditState?.intent === "export" &&
      leakAuditState.target.templateId === draft.id && !tuning);
  const leakAuditNativeTemplate =
    leakAuditState?.intent === "export"
      ? exportTargetNativeEntry
      : matchedDraftNativeTemplate;

  const leakAuditTargetProps =
    leakAuditState?.intent === "export"
      ? {
          open: true,
          intent: "export" as const,
          initialReport: leakAuditState.initialReport,
          templateId: leakAuditState.target.templateId,
          expectedShellHash: leakAuditState.target.expectedShellHash,
          expectedRevision: leakAuditState.target.expectedRevision,
          profileOverride: leakAuditState.target.profileOverride,
          headingNumberingMode: leakAuditState.target.headingNumberingMode,
          hasNativeTemplate: Boolean(leakAuditNativeTemplate),
          onEditFixedZonesInWord: leakAuditNativeTemplate
            ? () => void startEditDotxInWord(leakAuditNativeTemplate.id)
            : undefined,
          onAuditReportLoaded: leakAuditShouldSyncLock
            ? (report: TemplateLeakAuditReport) =>
                setHeaderFooterLock(report.headerFooterLock)
            : undefined,
        }
      : {
          open: leakAuditState?.intent === "inspect",
          intent: "inspect" as const,
          templateId: !isNewDraft ? draft.id : undefined,
          expectedShellHash: previewTemplate?.shellHash,
          expectedRevision: previewOdPath ? undefined : previewTemplate?.templateRevision,
          hasNativeTemplate: Boolean(previewTemplate),
          onEditFixedZonesInWord: matchedDraftNativeTemplate
            ? () => void startEditDotxInWord(matchedDraftNativeTemplate.id)
            : undefined,
          onAuditReportLoaded: (report: TemplateLeakAuditReport) =>
            setHeaderFooterLock(report.headerFooterLock),
        };

  const initialAnchorBlockId =
    entryIntent === "tune_active_doc"
      ? (selectedBlockIds[0] ?? activeDoc.blocks[0]?.id ?? null)
      : null;

  return {
    ...derived,
    studioMode, entryIntent, setEntryIntent,
    compareBeforeActive, setCompareBeforeActive, libraryManagerOpen, setLibraryManagerOpen,
    initialActiveStyle, activeDoc, activeFileName, activeEditCopySession,
    initialAnchorBlockId, canSelectCurrentDoc: isTuningActiveDocTemplate,
    handleSelectCurrentDoc, switchToMasterTemplate, handleChooseBase, handleReloadLibraryUpgradeDiff,
    pendingTemplateReloadDiff, reloadDotxEditCopySession,
    handleConfirmStudioReloadDiff, handleCancelStudioReloadDiff,
    handleCancelEditCopySession, locatedReloadTarget, setLocatedReloadTarget,
    templateSnapshot, stylesLoaded, dotxTemplates, activeFileKind, activeFilePath,
    pendingDoubleNumbering, clearPendingDoubleNumbering,
    baseTemplate, draft, setDraft: setDraftFromUser, isNewDraft, switchedTemplateId, draftResetSeq,
    tab, setTab, role, setRole,
    draftSkeletonBlocks, setDraftSkeletonBlocks, draftSnippets, setDraftSnippets,
    sourceDocxPath, setSourceDocxPath, sourceFirst,
    draftRoleMap: entryIntent === "browse_builtin" && isBuiltinDraft && !sourceDocxPath
      ? BUILTIN_EXAMPLE_ROLE_MAP : draftRoleMap,
    ...safety, externalDirtyRef, styleSnapshot, restoreStyleSnapshot,
    headerFooterLock, setHeaderFooterLock, previewTemplate, previewOdPath,
    headingMigrationChoice, setHeadingMigrationChoice, confirmModalOpen,
    leakAuditState, leakAuditTargetProps, openLeakAuditInspect, closeLeakAudit,
    saveDialog, setSaveDialog,
    unsavedExitOpen, pendingSwitch, cancelDiscard, matchedDraftNativeTemplate,
    updateSpec, updateNumbering, handleToggleNumberingEnabled, handleSelectNumberingScheme,
    handleToggleLevelParticipate, handleAddUnnumberedTitles, handleRemoveUnnumberedTitle, handleResetUnnumberedTitles,
    handleSelectProfile, handleCreateBlankCustom, handleResetToTemplateDefault,
    startWordDraft: (path: string, sourceFirst = false) => {
      setStudioMode("create_from_word");
      const base = isNewDraft && entryIntent === "from_exemplar" ? baseTemplate : implicitWordBase(baseTemplate);
      syncModalDraftSelection(base, buildWordDraft(base, path), {
        isNew: true, switchedId: null, sourceDocxPath: path, sourceFirst, intent: "from_exemplar",
      });
    },
    handleLeakAuditProceed, requestSwitch, requestReturnToWorkspace, handleDiscardAndExit, handleEditFixedZonesInWord,
    ...actions,
    refreshDotxLibrary: handleRefreshLibraryEntry,
  };
}
