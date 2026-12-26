import { useState, type Dispatch, type SetStateAction, type RefObject } from "react";
import { cloneStyleProfile } from "../../presets/stylePresets";
import { isProjectionMaster } from "../../lib/writingPolicy";
import {
  applySolidifiedHeadingNumbers,
  applyStrippedHeadingPrefixes,
  sanitizeNumberingPatternsOnCommit,
  type ComputedHeadingDisplay,
  type ManualPrefixDetectionResult,
} from "../../lib/numbering";
import { useAppStore } from "../../store/useAppStore";
import { closeStudioDraftSession, isTauriRuntime, openStudioDraftSession } from "../../lib/tauri";
import type { StudioLibrarySessionInfo } from "../../types/studioCompare";
import type {
  DotxTemplateEntry,
  StudioTemplateSaveRequest,
  StudioTemplateSaveResult,
  StyleProfile,
  TemplateLeakAuditReport,
} from "../../types/style";
import {
  STRUCTURAL_LOCK_TOOLTIP,
  summarizeExportLeakRisks,
} from "./styleStudioHelpers";
import type { ResolvedDoubleNumberingState } from "./useStudioNumberingSafety";
import { buildDuplicatedDraftProfile } from "./studioDraftInit";

export type PendingDeliveryGateAction =
  | { kind: "apply_doc"; label: string }
  | {
      kind: "save_template" | "copy_template";
      postSaveAction: "save_only" | "save_and_create_od";
      label: string;
    }
  | {
      kind: "export_library_entry";
      entry: DotxTemplateEntry;
      stageForDraft: boolean;
      label: string;
    };

type NumberingMode = "native" | "suppress";

export interface ExportOdtplTarget {
  headingNumberingMode?: NumberingMode;
  templateId: string;
  defaultName: string;
  expectedRevision: string;
  expectedShellHash: string;
  profileOverride: StyleProfile;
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
  doubleNumberingState?: ResolvedDoubleNumberingState;
  resolvedDoubleNumberingKeys?: Record<string, "native" | "suppress">;
  onStageNumberingChoice: (mode: NumberingMode) => void;
  headingNumberingMode?: NumberingMode;
  draftEpoch: RefObject<number>;
  onOpenModeBConfirm: (forceCopy: boolean) => void;
  onOpenExportLeakAudit: (
    target: ExportOdtplTarget,
    initialReport: TemplateLeakAuditReport
  ) => void;
  onSavedStudioTemplate: (result: StudioTemplateSaveResult) => void;
  onRenamedActiveTemplate?: (nextName: string, savedEntry: DotxTemplateEntry) => void;
  onImport: (entry: DotxTemplateEntry) => void;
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
  doubleNumberingState,
  resolvedDoubleNumberingKeys,
  onStageNumberingChoice,
  headingNumberingMode,
  draftEpoch,
  onOpenModeBConfirm,
  onOpenExportLeakAudit,
  onSavedStudioTemplate,
  onRenamedActiveTemplate,
  onImport,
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
  const [pendingDirectExport, setPendingDirectExport] = useState<{
    templateId: string;
    expectedRevision: string;
    defaultName: string;
  }>();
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
      const epoch = draftEpoch.current;
      const imported = await importDotxTemplateDialog();
      if (epoch === draftEpoch.current && imported && imported.sourceKind !== "multibody_master") onImport(imported);
    } finally {
      setImportingDotx(false);
    }
  };

  const handleDeleteDotxTemplate = async (entry: DotxTemplateEntry) => {
    const { id: templateId, templateRevision: expectedRevision } = entry;
    if (!expectedRevision?.trim()) {
      showToast("error", "缺少模板版本，请重新加载模板库。");
      return;
    }
    const epoch = draftEpoch.current;
    setDeletingId(templateId);
    try {
      if (!await deleteDotxTemplateItem({ templateId, expectedRevision })) return;
      const latest = useAppStore.getState();
      if (draftEpoch.current !== epoch || latest.dotxTemplates.some(e => e.id === templateId)) return;
      const latestSnap = latest.templateSnapshot;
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

  const executeApplyToCurrentDoc = (migrationMode: "apply" | "skip", mode = headingNumberingMode) => {
    if (validationError) {
      showToast("error", `文档样式校验失败：${validationError}`);
      return;
    }
    if (hasStructuralChanges) {
      showToast("info", STRUCTURAL_LOCK_TOOLTIP);
      return;
    }

    const effectiveDraft = getSanitizedDraft();

    if (switchedTemplateId !== null &&
        !switchDocumentTemplate(switchedTemplateId, { keepOverrides: false })) return;

    const ok = applyStyleToCurrentDoc(effectiveDraft, mode);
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
    action: "apply_doc" | "save_template" | "copy_template",
    postSaveAction: "save_only" | "save_and_create_od" = "save_only",
    confirmedMode?: NumberingMode
  ) => {
    if (validationError) {
      showToast(
        "error",
        action !== "apply_doc"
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
      !confirmedMode &&
      doubleNumberingState?.status === "confirm_needed"
    ) {
      setPendingDeliveryGate(
        action === "apply_doc"
          ? { kind: "apply_doc", label: "应用到当前文档" }
          : {
              kind: action,
              postSaveAction,
              label: action === "copy_template" ? "另存为新模板" : "保存模板",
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
      executeApplyToCurrentDoc(headingMigrationChoice ?? "skip", confirmedMode);
      return;
    }

    // Local template saves execute silently without opening the export-only leak audit modal.
    setSavePostAction(postSaveAction);
    getSanitizedDraft();
    onOpenModeBConfirm(action === "copy_template");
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
      onOpenModeBConfirm(false);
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
      const epoch = draftEpoch.current;
      const outcome = await commitStudioTemplateSave(request);
      if (outcome.result && draftEpoch.current === epoch) {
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

  const executeExportOdtpl = (target: ExportOdtplTarget, stripMetadata = false) =>
    exportStudioOdtplTemplate({
      templateId: target.templateId,
      headingNumberingMode: target.headingNumberingMode,
      defaultName: target.defaultName,
      expectedRevision: target.expectedRevision,
      profileOverride: target.profileOverride,
      stripMetadata,
    });

  const auditAndExportOdtplTarget = async (
    target: ExportOdtplTarget
  ): Promise<string | null> => {
    if (exportingOdtpl) return null;
    setExportingOdtpl(true);
    try {
      const epoch = draftEpoch.current;
      const report = await auditStudioTemplateLeak({
        templateId: target.templateId,
        expectedShellHash: target.expectedShellHash,
        expectedRevision: target.expectedRevision,
        profileOverride: target.profileOverride,
        netPackage: true,
        headingNumberingMode: target.headingNumberingMode,
      });
      if (!report || draftEpoch.current !== epoch) return null;
      if (summarizeExportLeakRisks(report).totalRisks === 0) {
        return await executeExportOdtpl(target);
      }
      onOpenExportLeakAudit(target, report);
      return null;
    } finally {
      setExportingOdtpl(false);
    }
  };

  // A package is always exported from the installed revision, even when the
  // Studio has an unsaved range, a different profile or a document snapshot.
  const requestExportOdtpl = async () => {
    const entry = matchedDraftNativeTemplate;
    if (isNewDraft || isBuiltinDraft || !entry ||
        !useAppStore.getState().dotxTemplates.some(saved => saved.id === entry.id)) {
      showToast("info", "请先将模板保存至本机模板库后再导出 .odtpl 文件");
      return null;
    }
    const stageForDraft = doubleNumberingState?.report === entry.doubleNumbering;
    return handleExportLibraryEntryOdtpl(entry, undefined, stageForDraft);
  };

  const confirmDirectExport = async () => {
    if (!pendingDirectExport || exportingOdtpl) return;
    setPendingDirectExport(undefined);
    const current = useAppStore.getState().dotxTemplates.find(entry => entry.id === pendingDirectExport.templateId);
    if (!isProjectionMaster(current) || current.templateRevision !== pendingDirectExport.expectedRevision) {
      showToast("error", "模板版本已变更，请重新选择后导出。");
      return;
    }
    setExportingOdtpl(true);
    try {
      await exportStudioOdtplTemplate(pendingDirectExport);
    } finally {
      setExportingOdtpl(false);
    }
  };

  async function openVerifiedLibraryEntry(entry: DotxTemplateEntry) {
    const { id: templateId, templateRevision: expectedRevision, shellHash: expectedShellHash } = entry;
    if (!expectedRevision || !expectedShellHash) throw Error("缺少模板版本，请重新加载模板库。");
    const session = await openStudioDraftSession({ templateId, expectedRevision, expectedShellHash });
    if (session.templateId !== templateId || session.templateRevision !== expectedRevision ||
        session.shellHash !== expectedShellHash ||
        (entry.sourceKind === "direct_master") !== Array.isArray(session.ordinaryBlocks)) {
      await closeStudioDraftSession(session.sessionId);
      throw Error("模板版本已变化，请重新加载模板库。");
    }
    return session;
  }

  const handleRenameLibraryTemplate = async (
    entry: DotxTemplateEntry,
    nextName: string
  ) => {
    const epoch = draftEpoch.current;
    if (!entry.templateRevision) {
      showToast("error", "缺少模板版本，请重新加载模板库。");
      return null;
    }
    const trimmed = nextName.trim();
    if (!trimmed) return null;
    let session: StudioLibrarySessionInfo | undefined;
    setSavingTemplate(true);
    try {
      if (entry.sourceKind === "direct_master") session = await openVerifiedLibraryEntry(entry);
      const outcome = await commitStudioTemplateSave({
        templateId: entry.id,
        expectedRevision: entry.templateRevision,
        name: trimmed,
        ...(entry.description ? { description: entry.description } : {}),
        category: entry.category || "custom",
        effectiveProfile: { ...entry.profile, name: trimmed },
        applyToLibrary: true,
        upgradeCurrentDocument: false,
        ...(session ? {
          directAuthoring: true, sessionId: session.sessionId, expectedFieldRevision: session.fieldRevision,
        } : legacyLibraryOptions(entry)),
      });
      if (outcome.result) {
        showToast("success", `已重命名模板为「${trimmed}」`);
        if (entry.id === draft.id && draftEpoch.current === epoch) {
          onRenamedActiveTemplate?.(trimmed, outcome.result.entry);
        }
      } else {
        showToast("error", outcome.error || "重命名模板失败");
      }
      return outcome.result;
    } catch (error) {
      showToast("error", `重命名模板失败：${String(error)}`);
      return null;
    } finally {
      setSavingTemplate(false);
      if (session) await closeStudioDraftSession(session.sessionId).catch(console.error);
    }
  };

  const handleDuplicateLibraryTemplate = async (entry: DotxTemplateEntry) => {
    const { id: templateId, templateRevision: expectedRevision, shellHash: expectedShellHash } = entry;
    if (!expectedRevision || !expectedShellHash) {
      showToast("error", "缺少模板版本，请重新加载模板库。");
      return null;
    }
    const dupProfile = buildDuplicatedDraftProfile(entry.profile);
    dupProfile.name = `${(entry.name || entry.profile.name).trim()} 副本`;
    let session: StudioLibrarySessionInfo | undefined;
    setSavingTemplate(true);
    try {
      // A separate read of the installed package excludes any open field draft.
      // Save As checks its source revision again while holding the library lock.
      if (isTauriRuntime()) session = await openVerifiedLibraryEntry(entry);
      const outcome = await commitStudioTemplateSave({
        name: dupProfile.name,
        ...(entry.description ? { description: entry.description } : {}),
        category: entry.category || "custom",
        effectiveProfile: dupProfile,
        ...(session ? { sessionId: session.sessionId, expectedFieldRevision: session.fieldRevision } : {}),
        applyToLibrary: true,
        upgradeCurrentDocument: false,
        ...(entry.sourceKind === "direct_master" ? { directAuthoring: true } : {
          sourceNativeTemplateId: templateId,
          sourceNativeShellHash: expectedShellHash,
          ...legacyLibraryOptions(entry),
        }),
      });
      if (outcome.result) {
        showToast("success", `已复制模板「${outcome.result.entry.name}」`);
      } else {
        showToast("error", outcome.error);
      }
      return outcome.result;
    } catch (error) {
      showToast("error", `复制模板失败：${String(error)}`);
      return null;
    } finally {
      setSavingTemplate(false);
      if (session) await closeStudioDraftSession(session.sessionId).catch(console.error);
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
    confirmedMode?: NumberingMode,
    stageForDraft = false
  ) => {
    if (!entry.templateRevision || !entry.shellHash) {
      showToast("error", "缺少模板版本，请重新加载模板库。");
      return null;
    }
    if (isProjectionMaster(entry)) {
      setPendingDirectExport({
        templateId: entry.id, expectedRevision: entry.templateRevision, defaultName: entry.name,
      });
      return null;
    }
    const remembered = resolvedDoubleNumberingKeys?.[`${entry.id}:${entry.shellHash}`];
    const entryResolved = remembered && remembered === entry.doubleNumbering?.recommendedChoice;
    const entryConfirmNeeded =
      entry.doubleNumbering?.hasNativeHeadingNumbering &&
      entry.doubleNumbering?.severity === "confirmed" &&
      !entryResolved;
    if (!confirmedMode && entryConfirmNeeded) {
      setPendingDeliveryGate({
        kind: "export_library_entry",
        entry,
        stageForDraft,
        label: "导出 .odtpl 模板包",
      });
      return null;
    }
    return auditAndExportOdtplTarget({
      templateId: entry.id,
      headingNumberingMode: confirmedMode,
      defaultName: entry.name || entry.profile.name,
      expectedRevision: entry.templateRevision,
      expectedShellHash: entry.shellHash,
      profileOverride: entry.profile,
    });
  };

  const resolvePendingDeliveryGate = async (mode: "native" | "suppress") => {
    const pending = pendingDeliveryGate;
    setPendingDeliveryGate(null);
    if (!pending) return;
    if (pending.kind === "export_library_entry") {
      if (pending.stageForDraft && doubleNumberingState?.report === pending.entry.doubleNumbering) {
        onStageNumberingChoice(mode);
      }
      await handleExportLibraryEntryOdtpl(pending.entry, mode);
      return;
    }
    // Choosing the numbering strategy only stages it for this draft. A later
    // save confirmation, document migration or file picker can still cancel.
    onStageNumberingChoice(mode);
    if (pending.kind === "apply_doc") {
      requestSubmitAction("apply_doc", "save_only", mode);
    } else {
      requestSubmitAction(pending.kind, pending.postSaveAction, mode);
    }
  };

  const cancelPendingDeliveryGate = () => {
    setPendingDeliveryGate(null);
  };

  return {
    importingDotx,
    savingTemplate,
    deletingId,
    savePostAction,
    pendingDeliveryGate,
    resolvePendingDeliveryGate,
    cancelPendingDeliveryGate,
    getSanitizedDraft,
    handleImportDotx,
    handleDeleteDotxTemplate,
    requestSubmitAction,
    handleConfirmDialogDecision,
    closeConfirmModal,
    executeCommitStudioSave,
    requestExportOdtpl,
    pendingDirectExport,
    cancelDirectExport: () => setPendingDirectExport(undefined),
    confirmDirectExport,
    executeExportOdtpl,
    handleRenameLibraryTemplate,
    handleDuplicateLibraryTemplate,
    handleDuplicateBuiltinProfile,
    handleExportLibraryEntryOdtpl,
    refreshDotxLibrary: initInstalledStyles,
  };
}

function legacyLibraryOptions(entry: DotxTemplateEntry) {
  return {
    sharedStyleConflictStrategy: "split_derived" as const,
    ...(entry.skeleton ? { skeleton: entry.skeleton } : {}),
    ...(entry.snippets ? { snippets: entry.snippets } : {}),
    ...(entry.roleMap ? { roleMap: entry.roleMap } : {}),
  };
}
