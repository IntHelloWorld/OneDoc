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
  buildDuplicatedDraftProfile,
  buildInitialStudioSnapshot,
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
  type LevelPatternKey,
  type NumberingLevelMeta,
  type StudioTab,
  type TypographyRole,
} from "./styleStudioHelpers";
import { useStyleStudioActions, type ExportOdtplTarget } from "./useStyleStudioActions";
import { useStudioStyleClaim } from "./useStudioStyleClaim";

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
  const resolvedDoubleNumberingKeys = useAppStore(
    (s) => s.resolvedDoubleNumberingKeys
  );
  const resolveDoubleNumberingChoice = useAppStore(
    (s) => s.resolveDoubleNumberingChoice
  );
  const clearPendingDoubleNumbering = useAppStore(
    (s) => s.clearPendingDoubleNumbering
  );
  const showToast = useAppStore((s) => s.showToast);
  const pendingStyleAnalysis = useAppStore((s) => s.pendingStyleAnalysis);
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
  const [openedRoleMap, setOpenedRoleMap] = useState<DotxRoleMap | undefined>(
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

  const [leakAuditState, setLeakAuditState] =
    useState<LeakAuditModalState>(null);
  const [modeBModalOpen, setModeBModalOpen] = useState(false);
  const [unsavedExitOpen, setUnsavedExitOpen] = useState(false);
  const [attachAlignStatus, setAttachAlignStatus] = useState<
    "aligned" | "partial" | "divergent" | null
  >(null);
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

  const claim = useStudioStyleClaim({
    draft,
    draftRef,
    setDraft,
    baseTemplate,
    draftRoleMap,
    setDraftRoleMap,
    initialBase: initSnap.base,
    initialDraft: initSnap.draft,
    matchedDraftNativeTemplate,
    resolvedDoubleNumberingKeys,
    resolveDoubleNumberingChoice,
    entryIntent,
    attachAlignStatus,
    showToast,
  });

  const setDraftFromUser = useCallback(
    (updater: SetStateAction<StyleProfile>) => {
      const prev = draftRef.current;
      const next = typeof updater === "function" ? updater(prev) : updater;
      if (next === prev) return;
      draftRef.current = next;
      setDraft(next);
      claim.recordManualDraftDiff(prev, next);
    },
    [claim.recordManualDraftDiff]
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
      intent?: StudioEntryIntent;
      preserveClaimSession?: boolean;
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
    setBaseTemplate(sync.clonedBase);
    draftRef.current = sync.clonedDraft;
    setDraft(sync.clonedDraft);
    setIsNewDraft(opts.isNew);
    setSwitchedTemplateId(opts.switchedId);
    setSelectedBaseSkeleton(sync.nextSkeleton);
    setDraftSkeletonBlocks(sync.nextSkeleton);
    setSelectedBaseSnippets(sync.nextSnippets);
    setDraftSnippets(sync.nextSnippets);
    setDraftRoleMap(opts.roleMap ? structuredClone(opts.roleMap) : undefined);
    if (opts.preserveClaimSession) {
      claim.rebaseAfterTemplateSave(sync.clonedBase, sync.clonedDraft);
    } else {
      claim.resetClaimForSwitch(sync.clonedBase, sync.clonedDraft);
    }
    if (opts.sourceDocxPath !== undefined) setSourceDocxPath(opts.sourceDocxPath || undefined);
    if (opts.intent) setEntryIntent(opts.intent);
    setCompareBeforeActive(false);
    setHeaderFooterLock(undefined);
    setHeadingMigrationChoice(null);
    setDraftResetSeq((n) => n + 1);
    lastLevelPatternsRef.current = {};
    if (sync.resolvedScheme !== "none") lastActiveSchemeRef.current = sync.resolvedScheme;
  };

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
    setOpenedDraftSnapshot(cloneStyleProfile(p));
    setOpenedSkeleton(nextSkeleton);
    setOpenedSnippets(nextSnippets);
    setOpenedRoleMap(opts.roleMap ? structuredClone(opts.roleMap) : undefined);
    syncModalDraftSelection(p, p, {
      isNew: Boolean(opts.isNew),
      switchedId: nextIntent === "tune_active_doc" ? null : p.id,
      skeletonBlocks: nextSkeleton,
      snippets: nextSnippets,
      roleMap: opts.roleMap,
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
    setOpenedDraftSnapshot(cloneStyleProfile(snap.draft));
    setOpenedSkeleton(snap.skeletonBlocks);
    setOpenedSnippets(snap.snippets);
    setOpenedRoleMap(undefined);
    syncModalDraftSelection(snap.base, snap.draft, {
      isNew: snap.isNew,
      switchedId: snap.switchedId,
      skeletonBlocks: snap.skeletonBlocks,
      snippets: snap.snippets,
      sourceDocxPath: snap.sourceDocxPath ?? "",
      intent: "tune_active_doc",
    });
  };

  const switchToMasterTemplate = () => {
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
  };

  const attachExemplar = (docxPath: string) => {
    setSourceDocxPath(docxPath || undefined);
    if (docxPath) {
      setEntryIntent((prev) =>
        prev === "from_exemplar" ? "from_exemplar" : "attach_exemplar"
      );
      setCompareBeforeActive(false);
    }
  };

  const handleCreateBlankCustom = () => {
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
    claim.resetClaimForSwitch(baseTemplate, next);
    setHeaderFooterLock(undefined);
    setDraftResetSeq((n) => n + 1);
  };

  const handleResetToTemplateDefault = () => {
    const { nextDraft, resolvedScheme } = resolveResetDraftPayload(
      baseTemplate,
      isNewDraft,
      draft
    );
    lastLevelPatternsRef.current = {};
    setHeadingMigrationChoice(null);
    setDraftRoleMap(undefined);
    claim.resetClaimToDefault();
    setDraftResetSeq((n) => n + 1);
    if (resolvedScheme !== "none") {
      lastActiveSchemeRef.current = resolvedScheme;
    }
    draftRef.current = nextDraft;
    setDraft(nextDraft);
    setDraftSkeletonBlocks(selectedBaseSkeleton);
    setDraftSnippets(selectedBaseSnippets);
  };

  const handleSavedStudioTemplate = (res: StudioTemplateSaveResult) => {
    const sync = resolveSavedTemplateSyncState({
      res,
      activeSnapshotId: useAppStore.getState().templateSnapshot.id,
      studioMode,
      entryIntent,
      sourceDocxPath,
    });
    const savedRoleMap = claim.exemplarSession
      ? draftRoleMap ?? res.entry.roleMap
      : res.entry.roleMap ?? draftRoleMap;
    setOpenedDraftSnapshot(cloneStyleProfile(sync.savedProfile));
    setOpenedSkeleton(sync.savedSkeleton);
    setOpenedSnippets(sync.savedSnippets);
    setOpenedRoleMap(savedRoleMap ? structuredClone(savedRoleMap) : undefined);
    setModeBModalOpen(false);
    setLeakAuditState(null);
    if (sync.stayInLibraryEdit) setStudioMode("edit_library");
    syncModalDraftSelection(sync.savedProfile, sync.savedProfile, {
      isNew: false,
      switchedId: sync.switchedId,
      skeletonBlocks: sync.savedSkeleton,
      snippets: sync.savedSnippets,
      roleMap: savedRoleMap,
      intent: sync.nextIntent,
      preserveClaimSession: true,
    });
  };

  const handleRenamedActiveTemplate = (
    nextName: string,
    savedEntry: DotxTemplateEntry
  ) => {
    const nextRev = savedEntry.templateRevision;
    setBaseTemplate((prev) =>
      prev.id === savedEntry.id
        ? { ...prev, name: nextName, ...(nextRev ? { templateRevision: nextRev } : {}) }
        : prev
    );
    setDraft((prev) =>
      prev.id === savedEntry.id
        ? { ...prev, name: nextName, ...(nextRev ? { templateRevision: nextRev } : {}) }
        : prev
    );
    setOpenedDraftSnapshot((prev) =>
      prev.id === savedEntry.id
        ? { ...prev, name: nextName, ...(nextRev ? { templateRevision: nextRev } : {}) }
        : prev
    );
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
    baseTemplate, draft, setDraft, setBaseTemplate,
    isNewDraft, setIsNewDraft, switchedTemplateId, setSwitchedTemplateId,
    isBuiltinDraft, overrideCount, validationError, hasMigrationWork,
    transitionDirection, solidifyPlan, stripPlan,
    headingMigrationChoice, setHeadingMigrationChoice,
    setConfirmModalOpen, pendingSubmitAction, setPendingSubmitAction,
    hasStructuralChanges, matchedDraftNativeTemplate,
    draftSkeletonBlocks, draftSnippets, draftRoleMap,
    doubleNumberingState: claim.doubleNumberingState,
    resolvedDoubleNumberingKeys,
    onResolveDoubleNumbering: claim.markDoubleNumberingResolved,
    onOpenBatchClaim: () => claim.setBatchClaimModalOpen(true),
    onOpenModeBConfirm: () => setModeBModalOpen(true),
    onOpenExportLeakAudit: (target, initialReport) =>
      setLeakAuditState({ intent: "export", target, initialReport }),
    onSavedStudioTemplate: handleSavedStudioTemplate,
    onRenamedActiveTemplate: handleRenamedActiveTemplate,
    syncModalDraftSelection, closeStudio: closeTemplateStudio,
  });

  const handleReloadLibraryUpgradeDiff = async () => {
    const diff = await reloadDotxEditCopySession();
    if (diff) {
      setLibraryManagerOpen(false);
    }
  };

  const handleConfirmStudioReloadDiff = async (
    resolutions: Record<string, "override" | "template">
  ) => {
    const updated = await confirmDotxUpgradeDiff(resolutions);
    if (updated) {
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
    await actions.refreshDotxLibrary();
    const s = useAppStore.getState();
    const latest = s.dotxTemplates.find((d) => d.id === draft.id);
    if (!latest) return;
    const prof = cloneStyleProfile(latest.profile);
    const skel = latest.skeleton?.blocks ?? [];
    const snip = latest.snippets ?? [];
    setOpenedDraftSnapshot(cloneStyleProfile(prof));
    setOpenedSkeleton(skel);
    setOpenedSnippets(snip);
    setOpenedRoleMap(latest.roleMap ? structuredClone(latest.roleMap) : undefined);
    syncModalDraftSelection(prof, prof, {
      isNew: false,
      switchedId:
        studioMode === "tune_active_doc" && latest.id === s.templateSnapshot.id
          ? null
          : latest.id,
      skeletonBlocks: skel,
      snippets: snip,
      roleMap: latest.roleMap,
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
      leakAuditState.target.templateId === draft.id);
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
          expectedShellHash: matchedDraftNativeTemplate?.shellHash,
          expectedRevision: matchedDraftNativeTemplate?.templateRevision,
          hasNativeTemplate: Boolean(matchedDraftNativeTemplate),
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
    setOpen: setStyleStudioOpen, studioMode, entryIntent, setEntryIntent,
    compareBeforeActive, setCompareBeforeActive, libraryManagerOpen, setLibraryManagerOpen,
    initialActiveStyle, activeDoc, activeFileName, activeEditCopySession,
    initialAnchorBlockId, canSelectCurrentDoc: isTuningActiveDocTemplate,
    handleSelectCurrentDoc, switchToMasterTemplate, attachExemplar, handleReloadLibraryUpgradeDiff,
    pendingTemplateReloadDiff, reloadDotxEditCopySession,
    handleConfirmStudioReloadDiff, handleCancelStudioReloadDiff,
    handleCancelEditCopySession, locatedReloadTarget, setLocatedReloadTarget,
    attachAlignStatus, setAttachAlignStatus,
    templateSnapshot, dotxTemplates, activeFileKind, activeFilePath,
    pendingDoubleNumbering, resolveDoubleNumberingChoice, clearPendingDoubleNumbering, pendingStyleAnalysis,
    baseTemplate, draft, setDraft: setDraftFromUser, isNewDraft, switchedTemplateId, draftResetSeq,
    tab, setTab, role, setRole,
    draftSkeletonBlocks, setDraftSkeletonBlocks, draftSnippets, setDraftSnippets,
    sourceDocxPath, setSourceDocxPath, draftRoleMap, setDraftRoleMap,
    ...claim,
    headerFooterLock, setHeaderFooterLock,
    headingMigrationChoice, setHeadingMigrationChoice, confirmModalOpen,
    leakAuditState, leakAuditTargetProps, openLeakAuditInspect, closeLeakAudit,
    modeBModalOpen, setModeBModalOpen,
    unsavedExitOpen, setUnsavedExitOpen, matchedDraftNativeTemplate,
    updateSpec, updateNumbering, handleToggleNumberingEnabled, handleSelectNumberingScheme,
    handleToggleLevelParticipate, handleAddUnnumberedTitles, handleRemoveUnnumberedTitle, handleResetUnnumberedTitles,
    handleSelectProfile, handleCreateBlankCustom, handleResetToTemplateDefault,
    handleLeakAuditProceed, requestReturnToWorkspace, handleDiscardAndExit, handleEditFixedZonesInWord,
    ...actions,
    refreshDotxLibrary: handleRefreshLibraryEntry,
  };
}
