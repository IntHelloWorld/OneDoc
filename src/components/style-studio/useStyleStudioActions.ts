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
import type { StyleProfile } from "../../types/style";
import { prepareProfileForSaveAsOds } from "./styleStudioHelpers";

export interface UseStyleStudioActionsParams {
  baseTemplate: StyleProfile;
  draft: StyleProfile;
  setDraft: Dispatch<SetStateAction<StyleProfile>>;
  setBaseTemplate: Dispatch<SetStateAction<StyleProfile>>;
  isNewDraft: boolean;
  setIsNewDraft: Dispatch<SetStateAction<boolean>>;
  switchedTemplateId: string | null;
  setSwitchedTemplateId: Dispatch<SetStateAction<string | null>>;
  isInstalledCustomDraft: boolean;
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
  pendingSubmitAction: "apply_doc" | "save_ods" | null;
  setPendingSubmitAction: Dispatch<
    SetStateAction<"apply_doc" | "save_ods" | null>
  >;
  syncModalDraftSelection: (
    nextBase: StyleProfile,
    nextDraft: StyleProfile,
    opts: { isNew: boolean; switchedId: string | null }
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
  isInstalledCustomDraft,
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
  syncModalDraftSelection,
  closeStudio,
}: UseStyleStudioActionsParams) {
  const switchDocumentTemplate = useAppStore((s) => s.switchDocumentTemplate);
  const applyStyleToCurrentDoc = useAppStore((s) => s.applyStyleToCurrentDoc);
  const saveStyleProfile = useAppStore((s) => s.saveStyleProfile);
  const deleteCustomStyle = useAppStore((s) => s.deleteCustomStyle);
  const importStyleOdsDialog = useAppStore((s) => s.importStyleOdsDialog);
  const importDotxTemplateDialog = useAppStore((s) => s.importDotxTemplateDialog);
  const deleteDotxTemplateItem = useAppStore((s) => s.deleteDotxTemplateItem);
  const exportStyleOdsDialog = useAppStore((s) => s.exportStyleOdsDialog);
  const startAnalyzeDocxForStyle = useAppStore(
    (s) => s.startAnalyzeDocxForStyle
  );
  const updateDocument = useAppStore((s) => s.updateDocument);
  const showToast = useAppStore((s) => s.showToast);

  const [analyzingDocx, setAnalyzingDocx] = useState(false);
  const [importingOds, setImportingOds] = useState(false);
  const [importingDotx, setImportingDotx] = useState(false);
  const [exportingOds, setExportingOds] = useState(false);
  const [savingTemplate, setSavingTemplate] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);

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

  const handleImportOds = async () => {
    setImportingOds(true);
    try {
      const imported = await importStyleOdsDialog();
      if (imported) {
        syncModalDraftSelection(imported, imported, {
          isNew: false,
          switchedId: imported.id,
        });
      }
    } finally {
      setImportingOds(false);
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
      if (switchedTemplateId === templateId) {
        setSwitchedTemplateId(null);
      }
    } finally {
      setDeletingId(null);
    }
  };

  const handleExportOds = async () => {
    if (validationError) {
      showToast("error", `无法导出非法样式：${validationError}`);
      return;
    }
    const effectiveDraft = getSanitizedDraft();
    setExportingOds(true);
    try {
      await exportStyleOdsDialog(effectiveDraft);
    } finally {
      setExportingOds(false);
    }
  };

  const handleAnalyzeDocxForStyle = async () => {
    setAnalyzingDocx(true);
    try {
      await startAnalyzeDocxForStyle();
    } finally {
      setAnalyzingDocx(false);
    }
  };

  const handleDeleteCustomStyle = async (styleId: string) => {
    setDeletingId(styleId);
    try {
      await deleteCustomStyle(styleId);
      const latestSnap = useAppStore.getState().templateSnapshot;
      if (switchedTemplateId === styleId) {
        setSwitchedTemplateId(null);
      }
      if (!isNewDraft && draft.id === styleId) {
        if (latestSnap.id === styleId) {
          setBaseTemplate(cloneStyleProfile(latestSnap));
        } else {
          setBaseTemplate(cloneStyleProfile(latestSnap));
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

  const executeSaveAsOdsTemplate = async (migrationMode: "apply" | "skip") => {
    if (validationError) {
      showToast("error", `模板样式校验失败：${validationError}`);
      return;
    }

    const effectiveDraft = getSanitizedDraft();

    setSavingTemplate(true);
    try {
      const { prepared, isUpdatingExisting } = prepareProfileForSaveAsOds(
        effectiveDraft,
        isInstalledCustomDraft
      );

      const saved = await saveStyleProfile(prepared);
      if (!saved) return;

      switchDocumentTemplate(saved.id, { keepOverrides: false });
      const mig = applyHeadingAstMigrationIfRequested(migrationMode);
      const baseMsg = isUpdatingExisting
        ? `已更新 .ods 模板「${saved.name}」并应用到当前文档`
        : `已保存为 .ods 模板「${saved.name}」并应用到当前文档`;

      showCommitSuccessToast(baseMsg, mig);
      setConfirmModalOpen(false);
      setPendingSubmitAction(null);
      closeStudio();
    } finally {
      setSavingTemplate(false);
    }
  };

  const requestSubmitAction = (action: "apply_doc" | "save_ods") => {
    if (validationError) {
      showToast(
        "error",
        action === "save_ods"
          ? `模板样式校验失败：${validationError}`
          : `文档样式校验失败：${validationError}`
      );
      return;
    }
    if (hasMigrationWork && headingMigrationChoice === null) {
      setPendingSubmitAction(action);
      setConfirmModalOpen(true);
      return;
    }
    const mode = headingMigrationChoice ?? "skip";
    if (action === "apply_doc") {
      executeApplyToCurrentDoc(mode);
    } else {
      void executeSaveAsOdsTemplate(mode);
    }
  };

  const handleConfirmDialogDecision = (mode: "apply" | "skip") => {
    const action = pendingSubmitAction ?? "apply_doc";
    setHeadingMigrationChoice(mode);
    if (action === "apply_doc") {
      executeApplyToCurrentDoc(mode);
    } else {
      void executeSaveAsOdsTemplate(mode);
    }
  };

  const closeConfirmModal = () => {
    setConfirmModalOpen(false);
    setPendingSubmitAction(null);
  };

  return {
    analyzingDocx,
    importingOds,
    importingDotx,
    exportingOds,
    savingTemplate,
    deletingId,
    handleImportOds,
    handleImportDotx,
    handleExportOds,
    handleAnalyzeDocxForStyle,
    handleDeleteCustomStyle,
    handleDeleteDotxTemplate,
    requestSubmitAction,
    handleConfirmDialogDecision,
    closeConfirmModal,
  };
}
