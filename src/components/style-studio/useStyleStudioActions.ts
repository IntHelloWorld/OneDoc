import { useState, type Dispatch, type SetStateAction } from "react";
import { cloneStyleProfile } from "../../presets/stylePresets";
import {
  applySolidifiedHeadingNumbers,
  applyStrippedHeadingPrefixes,
  sanitizeNumberingPatternsOnCommit,
  type ComputedHeadingDisplay,
  type ManualPrefixDetectionResult,
} from "../../lib/numbering";
import { useAppStore } from "../../store/useAppStore";
import type { DocBlock } from "../../types/document";
import type {
  DotxRoleMap,
  DotxTemplateEntry,
  StudioTemplateSaveRequest,
  StudioTemplateSaveResult,
  StyleProfile,
  TemplateLeakAuditReport,
  TemplateSkeleton,
  TemplateSnippet,
} from "../../types/style";
import {
  STRUCTURAL_LOCK_TOOLTIP,
  summarizeExportLeakRisks,
} from "./styleStudioHelpers";
import type { ResolvedDoubleNumberingState } from "./studioClaimModel";
import { buildDuplicatedDraftProfile } from "./studioDraftInit";

export type PendingDeliveryGateAction =
  | { kind: "apply_doc"; label: string }
  | {
      kind: "save_template";
      postSaveAction: "save_only" | "save_and_create_od";
      label: string;
    }
  | { kind: "export_odtpl"; label: string }
  | {
      kind: "export_library_entry";
      entry: DotxTemplateEntry;
      label: string;
    };

export interface ExportOdtplTarget {
  templateId: string;
  defaultName: string;
  expectedRevision?: string;
  expectedShellHash?: string;
  profileOverride?: StyleProfile;
  draftSkeleton?: TemplateSkeleton;
}

export interface UseStyleStudioActionsParams {
  baseTemplate: StyleProfile;
  draft: StyleProfile;
  setDraft: Dispatch<SetStateAction<StyleProfile>>;
  setBaseTemplate: Dispatch<SetStateAction<StyleProfile>>;
  isNewDraft: boolean;
  setIsNewDraft: Dispatch<SetStateAction<boolean>>;
  switchedTemplateId: string | null;
  setSwitchedTemplateId: Dispatch<SetStateAction<string | null>>;
  isBuiltinDraft: boolean;
  overrideCount: number;
  validationError: string | null;
  hasMigrationWork: boolean;
  transitionDirection: "disable" | "enable" | null;
  solidifyPlan: {
    count: number;
    samples: { id: string; before: string; after: string }[];
    displayMap: Map<string, ComputedHeadingDisplay>;
  };
  stripPlan: ManualPrefixDetectionResult;
  headingMigrationChoice: "apply" | "skip" | null;
  setHeadingMigrationChoice: Dispatch<SetStateAction<"apply" | "skip" | null>>;
  setConfirmModalOpen: Dispatch<SetStateAction<boolean>>;
  pendingSubmitAction: "apply_doc" | "save_template" | null;
  setPendingSubmitAction: Dispatch<
    SetStateAction<"apply_doc" | "save_template" | null>
  >;
  hasStructuralChanges: boolean;
  matchedDraftNativeTemplate: DotxTemplateEntry | null;
  draftSkeletonBlocks: DocBlock[];
  draftSnippets: TemplateSnippet[];
  draftRoleMap?: DotxRoleMap;
  doubleNumberingState?: ResolvedDoubleNumberingState;
  resolvedDoubleNumberingKeys?: Record<string, "native" | "suppress">;
  onResolveDoubleNumbering?: (
    mode: "native" | "suppress",
    explicitTemplateId?: string
  ) => Promise<void>;
  onOpenBatchClaim?: () => void;
  onOpenModeBConfirm: () => void;
  onOpenExportLeakAudit: (
    target: ExportOdtplTarget,
    initialReport: TemplateLeakAuditReport
  ) => void;
  onSavedStudioTemplate: (result: StudioTemplateSaveResult) => void;
  onRenamedActiveTemplate?: (nextName: string, savedEntry: DotxTemplateEntry) => void;
  syncModalDraftSelection: (
    nextBase: StyleProfile,
    nextDraft: StyleProfile,
    opts: {
      isNew: boolean;
      switchedId: string | null;
      skeletonBlocks?: DocBlock[];
      snippets?: TemplateSnippet[];
      roleMap?: DotxRoleMap;
      sourceDocxPath?: string;
      preserveClaimSession?: boolean;
    }
  ) => void;
  closeStudio: () => void;
}

export function useStyleStudioActions({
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
  doubleNumberingState,
  resolvedDoubleNumberingKeys,
  onResolveDoubleNumbering,
  onOpenBatchClaim,
  onOpenModeBConfirm,
  onOpenExportLeakAudit,
  onSavedStudioTemplate,
  onRenamedActiveTemplate,
  syncModalDraftSelection,
  closeStudio,
}: UseStyleStudioActionsParams) {
  const switchDocumentTemplate = useAppStore((s) => s.switchDocumentTemplate);
  const applyStyleToCurrentDoc = useAppStore((s) => s.applyStyleToCurrentDoc);
  const importDotxTemplateDialog = useAppStore((s) => s.importDotxTemplateDialog);
  const deleteDotxTemplateItem = useAppStore((s) => s.deleteDotxTemplateItem);
  const commitStudioTemplateSave = useAppStore(
    (s) => s.commitStudioTemplateSave
  );
  const createOdFromSavedTemplate = useAppStore(
    (s) => s.createOdFromSavedTemplate
  );
  const exportStudioOdtplTemplate = useAppStore(
    (s) => s.exportStudioOdtplTemplate
  );
  const auditStudioTemplateLeak = useAppStore(
    (s) => s.auditStudioTemplateLeak
  );
  const initInstalledStyles = useAppStore((s) => s.initInstalledStyles);
  const updateDocument = useAppStore((s) => s.updateDocument);
  const showToast = useAppStore((s) => s.showToast);

  const [importingDotx, setImportingDotx] = useState(false);
  const [savingTemplate, setSavingTemplate] = useState(false);
  const [exportingOdtpl, setExportingOdtpl] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [savePostAction, setSavePostAction] = useState<
    "save_only" | "save_and_create_od"
  >("save_only");
  const [pendingDeliveryGate, setPendingDeliveryGate] =
    useState<PendingDeliveryGateAction | null>(null);

  const getSanitizedDraft = (): StyleProfile => {
    const sanitizedNumbering = sanitizeNumberingPatternsOnCommit(
      draft.numbering
    );
    if (sanitizedNumbering === draft.numbering) return draft;
    const nextDraft = { ...draft, numbering: sanitizedNumbering };
    setDraft(nextDraft);
    return nextDraft;
  };

  const showCommitSuccessToast = (
    baseMsg: string,
    mig: {
      migratedCount: number;
      blockedByCorruptXml: boolean;
      actionLabel: string;
    }
  ) => {
    if (mig.blockedByCorruptXml) {
      showToast(
        "info",
        `${baseMsg}（当前 doc.xml 有语法错误，暂未自动改写标题文本）`
      );
    } else if (mig.migratedCount > 0) {
      showToast(
        "success",
        `${baseMsg}，并已${mig.actionLabel}（${mig.migratedCount} 处）`
      );
    } else {
      showToast("success", baseMsg);
    }
  };

  const handleImportDotx = async () => {
    setImportingDotx(true);
    try {
      const imported = await importDotxTemplateDialog();
      if (imported) {
        syncModalDraftSelection(imported.profile, imported.profile, {
          isNew: false,
          switchedId: imported.id,
          skeletonBlocks: imported.skeleton?.blocks ?? [],
          snippets: imported.snippets ?? [],
        });
      }
    } finally {
      setImportingDotx(false);
    }
  };

  const handleDeleteDotxTemplate = async (templateId: string) => {
    setDeletingId(templateId);
    try {
      await deleteDotxTemplateItem(templateId);
      const latestSnap = useAppStore.getState().templateSnapshot;
      if (switchedTemplateId === templateId) {
        setSwitchedTemplateId(null);
      }
      if (!isNewDraft && draft.id === templateId) {
        setBaseTemplate(cloneStyleProfile(latestSnap));
        if (latestSnap.id !== templateId) {
          setIsNewDraft(true);
        }
      }
    } finally {
      setDeletingId(null);
    }
  };

  const applyHeadingAstMigrationIfRequested = (
    migrationMode: "apply" | "skip"
  ): {
    migratedCount: number;
    blockedByCorruptXml: boolean;
    actionLabel: string;
  } => {
    if (migrationMode !== "apply" || !hasMigrationWork) {
      return { migratedCount: 0, blockedByCorruptXml: false, actionLabel: "" };
    }
    const latestState = useAppStore.getState();
    if (latestState.odCorruptError) {
      return { migratedCount: 0, blockedByCorruptXml: true, actionLabel: "" };
    }
    if (transitionDirection === "disable" && solidifyPlan.count > 0) {
      const { blocks: nextBlocks, changedCount } =
        applySolidifiedHeadingNumbers(
          latestState.document.blocks,
          solidifyPlan.displayMap
        );
      if (changedCount > 0) {
        updateDocument({ ...latestState.document, blocks: nextBlocks }, true);
      }
      return {
        migratedCount: changedCount,
        blockedByCorruptXml: false,
        actionLabel: "固化标题编号",
      };
    }
    if (transitionDirection === "enable" && stripPlan.count > 0) {
      const { blocks: nextBlocks, changedCount } = applyStrippedHeadingPrefixes(
        latestState.document.blocks,
        stripPlan.hitsById
      );
      if (changedCount > 0) {
        updateDocument({ ...latestState.document, blocks: nextBlocks }, true);
      }
      return {
        migratedCount: changedCount,
        blockedByCorruptXml: false,
        actionLabel: "剥离手写编号前缀",
      };
    }
    return { migratedCount: 0, blockedByCorruptXml: false, actionLabel: "" };
  };

  const executeApplyToCurrentDoc = (migrationMode: "apply" | "skip") => {
    if (validationError) {
      showToast("error", `文档样式校验失败：${validationError}`);
      return;
    }
    if (hasStructuralChanges) {
      showToast("info", STRUCTURAL_LOCK_TOOLTIP);
      return;
    }

    const effectiveDraft = getSanitizedDraft();

    if (switchedTemplateId !== null) {
      switchDocumentTemplate(switchedTemplateId, { keepOverrides: false });
    }

    const ok = applyStyleToCurrentDoc(effectiveDraft);
    if (ok) {
      const mig = applyHeadingAstMigrationIfRequested(migrationMode);
      const baseMsg =
        switchedTemplateId !== null && overrideCount > 0
          ? `已切换至「${baseTemplate.name}」并应用 ${overrideCount} 项文档微调`
          : switchedTemplateId !== null
          ? `已将模板「${baseTemplate.name}」应用到当前文档`
          : overrideCount > 0
          ? `已将 ${overrideCount} 项样式微调应用到当前文档（不影响全局模板库）`
          : "当前文档样式已恢复为模板默认";

      showCommitSuccessToast(baseMsg, mig);
      setConfirmModalOpen(false);
      setPendingSubmitAction(null);
      closeStudio();
    }
  };

  const requestSubmitAction = (
    action: "apply_doc" | "save_template",
    postSaveAction: "save_only" | "save_and_create_od" = "save_only",
    skipDoubleNumberingGate = false
  ) => {
    if (validationError) {
      showToast(
        "error",
        action === "save_template"
          ? `模板样式校验失败：${validationError}`
          : `文档样式校验失败：${validationError}`
      );
      return;
    }
    if (action === "apply_doc" && hasStructuralChanges) {
      showToast("info", STRUCTURAL_LOCK_TOOLTIP);
      return;
    }
    if (
      !skipDoubleNumberingGate &&
      doubleNumberingState?.status === "confirm_needed"
    ) {
      setPendingDeliveryGate(
        action === "apply_doc"
          ? { kind: "apply_doc", label: "应用到当前文档" }
          : {
              kind: "save_template",
              postSaveAction,
              label: "保存模板",
            }
      );
      return;
    }
    if (action === "apply_doc") {
      if (hasMigrationWork && headingMigrationChoice === null) {
        setPendingSubmitAction("apply_doc");
        setConfirmModalOpen(true);
        return;
      }
      executeApplyToCurrentDoc(headingMigrationChoice ?? "skip");
      return;
    }

    // Local template saves execute silently without opening the export-only leak audit modal.
    setSavePostAction(postSaveAction);
    getSanitizedDraft();
    onOpenModeBConfirm();
  };

  const handleConfirmDialogDecision = (mode: "apply" | "skip") => {
    const action = pendingSubmitAction ?? "apply_doc";
    setHeadingMigrationChoice(mode);
    if (action === "apply_doc") {
      executeApplyToCurrentDoc(mode);
    } else {
      setConfirmModalOpen(false);
      setPendingSubmitAction(null);
      getSanitizedDraft();
      onOpenModeBConfirm();
    }
  };

  const closeConfirmModal = () => {
    setConfirmModalOpen(false);
    setPendingSubmitAction(null);
  };

  const executeCommitStudioSave = async (
    request: StudioTemplateSaveRequest,
    explicitPostAction?: "save_only" | "save_and_create_od"
  ): Promise<
    | { result: StudioTemplateSaveResult; error?: undefined }
    | { result: null; error: string }
  > => {
    setSavingTemplate(true);
    try {
      const outcome = await commitStudioTemplateSave(request);
      if (outcome.result) {
        const res = outcome.result;
        const mig = res.upgradedCurrentDocument
          ? applyHeadingAstMigrationIfRequested(headingMigrationChoice ?? "skip")
          : { migratedCount: 0, blockedByCorruptXml: false, actionLabel: "" };
        const baseMsg =
          res.appliedToLibrary && res.upgradedCurrentDocument
            ? `已保存模板「${res.entry.name}」并同步升级当前文档`
            : res.appliedToLibrary
            ? `已保存模板「${res.entry.name}」至本机模板库`
            : `已将调整应用到当前文档`;
        showCommitSuccessToast(baseMsg, mig);
        onSavedStudioTemplate(res);
        if (
          res.appliedToLibrary &&
          (explicitPostAction ?? savePostAction) === "save_and_create_od"
        ) {
          await createOdFromSavedTemplate(res.entry, { openAgentPanel: true });
        }
      }
      return outcome;
    } finally {
      setSavingTemplate(false);
    }
  };

  const executeExportOdtpl = async (
    target?: ExportOdtplTarget,
    stripMetadata = false
  ) => {
    const resolved = target ?? {
      templateId: draft.id,
      defaultName: draft.name,
      ...(matchedDraftNativeTemplate?.templateRevision
        ? { expectedRevision: matchedDraftNativeTemplate.templateRevision }
        : {}),
      profileOverride: getSanitizedDraft(),
    };
    return exportStudioOdtplTemplate({
      templateId: resolved.templateId,
      defaultName: resolved.defaultName,
      ...(resolved.expectedRevision
        ? { expectedRevision: resolved.expectedRevision }
        : {}),
      ...(resolved.profileOverride
        ? { profileOverride: resolved.profileOverride }
        : {}),
      stripMetadata,
    });
  };

  const auditAndExportOdtplTarget = async (
    target: ExportOdtplTarget
  ): Promise<string | null> => {
    if (exportingOdtpl) return null;
    setExportingOdtpl(true);
    try {
      const report = await auditStudioTemplateLeak({
        templateId: target.templateId,
        ...(target.expectedShellHash
          ? { expectedShellHash: target.expectedShellHash }
          : {}),
        ...(target.expectedRevision
          ? { expectedRevision: target.expectedRevision }
          : {}),
        ...(target.draftSkeleton
          ? { draftSkeleton: target.draftSkeleton }
          : {}),
        ...(target.profileOverride
          ? { profileOverride: target.profileOverride }
          : {}),
        netPackage: true,
      });
      if (!report) return null;
      if (summarizeExportLeakRisks(report).totalRisks === 0) {
        return executeExportOdtpl(target, false);
      }
      onOpenExportLeakAudit(target, report);
      return null;
    } finally {
      setExportingOdtpl(false);
    }
  };

  const requestExportOdtpl = async (skipDoubleNumberingGate = false) => {
    if (isNewDraft || isBuiltinDraft || !draft.id) {
      showToast("info", "请先将模板保存至本机模板库后再导出 .odtpl 文件");
      return null;
    }
    if (validationError) {
      showToast("error", `模板样式校验失败：${validationError}`);
      return null;
    }
    if (
      !skipDoubleNumberingGate &&
      doubleNumberingState?.status === "confirm_needed"
    ) {
      setPendingDeliveryGate({
        kind: "export_odtpl",
        label: "导出 .odtpl 模板包",
      });
      return null;
    }
    const effectiveDraft = getSanitizedDraft();
    const headingBlocks = draftSkeletonBlocks.filter(
      (b) => b.type === "heading"
    );
    return auditAndExportOdtplTarget({
      templateId: effectiveDraft.id,
      defaultName: effectiveDraft.name,
      ...(matchedDraftNativeTemplate?.templateRevision
        ? { expectedRevision: matchedDraftNativeTemplate.templateRevision }
        : {}),
      ...(matchedDraftNativeTemplate?.shellHash
        ? { expectedShellHash: matchedDraftNativeTemplate.shellHash }
        : {}),
      ...(headingBlocks.length > 0
        ? { draftSkeleton: { version: 1, blocks: headingBlocks } }
        : {}),
      profileOverride: effectiveDraft,
    });
  };

  const handleRenameLibraryTemplate = async (
    entry: DotxTemplateEntry,
    nextName: string
  ) => {
    const trimmed = nextName.trim();
    if (!trimmed) return null;
    setSavingTemplate(true);
    try {
      const outcome = await commitStudioTemplateSave({
        templateId: entry.id,
        expectedRevision: entry.templateRevision,
        name: trimmed,
        category: entry.category || "custom",
        effectiveProfile: { ...entry.profile, name: trimmed },
        applyToLibrary: true,
        upgradeCurrentDocument: false,
        sharedStyleConflictStrategy: "split_derived",
        ...(entry.skeleton ? { skeleton: entry.skeleton } : {}),
        ...(entry.snippets ? { snippets: entry.snippets } : {}),
        ...(entry.roleMap ? { roleMap: entry.roleMap } : {}),
      });
      if (outcome.result) {
        showToast("success", `已重命名模板为「${trimmed}」`);
        if (entry.id === draft.id) {
          onRenamedActiveTemplate?.(trimmed, outcome.result.entry);
        }
      } else {
        showToast("error", outcome.error || "重命名模板失败");
      }
      return outcome.result;
    } finally {
      setSavingTemplate(false);
    }
  };

  const handleDuplicateLibraryTemplate = async (entry: DotxTemplateEntry) => {
    const dupProfile = buildDuplicatedDraftProfile(entry.profile);
    dupProfile.name = `${(entry.name || entry.profile.name).trim()} 副本`;
    setSavingTemplate(true);
    try {
      const outcome = await commitStudioTemplateSave({
        name: dupProfile.name,
        category: entry.category || "custom",
        effectiveProfile: dupProfile,
        applyToLibrary: true,
        upgradeCurrentDocument: false,
        sharedStyleConflictStrategy: "split_derived",
        ...(entry.skeleton ? { skeleton: entry.skeleton } : {}),
        ...(entry.snippets ? { snippets: entry.snippets } : {}),
        ...(entry.roleMap ? { roleMap: entry.roleMap } : {}),
      });
      if (outcome.result) {
        showToast("success", `已复制模板「${outcome.result.entry.name}」`);
      } else {
        showToast("error", outcome.error || "复制模板失败");
      }
      return outcome.result;
    } finally {
      setSavingTemplate(false);
    }
  };

  const handleDuplicateBuiltinProfile = async (profile: StyleProfile) => {
    const dupProfile = buildDuplicatedDraftProfile(profile);
    dupProfile.name = `${profile.name.trim()} 副本`;
    setSavingTemplate(true);
    try {
      const outcome = await commitStudioTemplateSave({
        name: dupProfile.name,
        category: "custom",
        effectiveProfile: dupProfile,
        applyToLibrary: true,
        upgradeCurrentDocument: false,
        sharedStyleConflictStrategy: "split_derived",
      });
      if (outcome.result) {
        showToast("success", `已从内置预设复制生成「${outcome.result.entry.name}」`);
      } else {
        showToast("error", outcome.error || "复制内置模板失败");
      }
      return outcome.result;
    } finally {
      setSavingTemplate(false);
    }
  };

  const handleExportLibraryEntryOdtpl = async (
    entry: DotxTemplateEntry,
    skipDoubleNumberingGate = false
  ) => {
    const entryResolved = Boolean(
      resolvedDoubleNumberingKeys?.[`${entry.id}:${entry.shellHash}`]
    );
    const entryConfirmNeeded =
      entry.doubleNumbering?.hasNativeHeadingNumbering &&
      entry.doubleNumbering?.severity === "confirmed" &&
      !entryResolved &&
      !(entry.id === draft.id && doubleNumberingState?.status === "resolved");
    if (!skipDoubleNumberingGate && entryConfirmNeeded) {
      setPendingDeliveryGate({
        kind: "export_library_entry",
        entry,
        label: "导出 .odtpl 模板包",
      });
      return null;
    }
    return auditAndExportOdtplTarget({
      templateId: entry.id,
      defaultName: entry.name || entry.profile.name,
      ...(entry.templateRevision
        ? { expectedRevision: entry.templateRevision }
        : {}),
      ...(entry.shellHash ? { expectedShellHash: entry.shellHash } : {}),
      ...(entry.skeleton ? { draftSkeleton: entry.skeleton } : {}),
      profileOverride: entry.profile,
    });
  };

  const resolvePendingDeliveryGate = async (mode: "native" | "suppress") => {
    const pending = pendingDeliveryGate;
    setPendingDeliveryGate(null);
    if (!pending) return;
    const explicitTplId =
      pending.kind === "export_library_entry" ? pending.entry.id : undefined;
    await onResolveDoubleNumbering?.(mode, explicitTplId);

    if (pending.kind === "apply_doc") {
      requestSubmitAction("apply_doc", "save_only", true);
    } else if (pending.kind === "save_template") {
      requestSubmitAction("save_template", pending.postSaveAction, true);
    } else if (pending.kind === "export_odtpl") {
      await requestExportOdtpl(true);
    } else if (pending.kind === "export_library_entry") {
      await handleExportLibraryEntryOdtpl(pending.entry, true);
    }
  };

  const cancelPendingDeliveryGate = () => {
    setPendingDeliveryGate(null);
  };

  const inspectBatchClaimFromDeliveryGate = () => {
    setPendingDeliveryGate(null);
    onOpenBatchClaim?.();
  };

  return {
    importingDotx,
    savingTemplate,
    deletingId,
    savePostAction,
    pendingDeliveryGate,
    resolvePendingDeliveryGate,
    cancelPendingDeliveryGate,
    inspectBatchClaimFromDeliveryGate,
    getSanitizedDraft,
    handleImportDotx,
    handleDeleteDotxTemplate,
    requestSubmitAction,
    handleConfirmDialogDecision,
    closeConfirmModal,
    executeCommitStudioSave,
    requestExportOdtpl,
    executeExportOdtpl,
    handleRenameLibraryTemplate,
    handleDuplicateLibraryTemplate,
    handleDuplicateBuiltinProfile,
    handleExportLibraryEntryOdtpl,
    refreshDotxLibrary: initInstalledStyles,
  };
}
