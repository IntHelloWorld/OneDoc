import type { FixedZoneReloadFieldItem, StudioZoneSelection, TemplateReloadDiff } from "../../types/style";
import { DotxDoubleNumberingDialog } from "./DotxDoubleNumberingDialog";
import { FixedZoneReloadDiffModal } from "./FixedZoneReloadDiffModal";
import { HeadingMigrationDialog } from "./HeadingMigrationDialog";
import { StudioModeBConfirmModal } from "./StudioModeBConfirmModal";
import { StudioUnsavedExitDialog } from "./StudioUnsavedExitDialog";
import { TemplateLeakAuditModal } from "./TemplateLeakAuditModal";
import { TemplateLibraryManagerModal } from "./TemplateLibraryManagerModal";
import type { useStyleStudioDraft } from "./useStyleStudioDraft";

export interface StudioOverlayModalsProps {
  studio: ReturnType<typeof useStyleStudioDraft>;
  studioSessionId?: string;
  fieldRevision: number;
  fieldEdits: boolean;
  pendingDraft: boolean;
  previewStale: boolean;
  replacementReview?: string;
  zoneSelection?: StudioZoneSelection;
  extractionSourcePath: string | null;
  previewOdPath: string | null;
  sourceFileName?: string;
  pendingReloadDiff: TemplateReloadDiff | null;
  reloadModalOpen: boolean;
  locatedFieldKey: string | null;
  onLocateReloadItem: (item: FixedZoneReloadFieldItem) => void;
  onConfirmReload: (resolutions: Record<string, "override" | "template">) => Promise<void>;
  onCancelReload: () => Promise<void>;
}

export function StudioOverlayModals({
  studio,
  studioSessionId, fieldRevision, fieldEdits, pendingDraft, previewStale, replacementReview,
  zoneSelection,
  extractionSourcePath,
  previewOdPath,
  sourceFileName,
  pendingReloadDiff,
  reloadModalOpen,
  locatedFieldKey,
  onLocateReloadItem,
  onConfirmReload,
  onCancelReload,
}: StudioOverlayModalsProps) {
  // An unassigned attachment is a reference. Only explicit zoning can replace
  // an existing shell, including its saved field tokens and locked parts.
  const sourceFilePath = zoneSelection ? extractionSourcePath ?? undefined : undefined;
  return (
    <>
      <TemplateLibraryManagerModal
        open={studio.libraryManagerOpen}
        onClose={() => studio.setLibraryManagerOpen(false)}
        customTemplates={studio.dotxTemplates}
        activeTemplateId={studio.draft.id}
        entryIntent={studio.entryIntent}
        isDirtyDraft={studio.isDirtyDraft || studio.externalDirtyRef.current}
        activeEditCopySession={studio.activeEditCopySession}
        busyAction={
          studio.savingTemplate || studio.importingDotx || Boolean(studio.deletingId)
        }
        onEditCustomTemplate={(entry) => {
          if (entry.id === studio.draft.id && studio.entryIntent !== "tune_active_doc") return;
          studio.handleSelectProfile(entry.profile, {
            intent: "edit_saved_template",
            skeletonBlocks: entry.skeleton?.blocks,
            snippets: entry.snippets,
            roleMap: entry.roleMap,
          });
        }}
        onEditBuiltinProfile={(profile) => {
          if (profile.id === studio.draft.id && studio.entryIntent !== "tune_active_doc") return;
          studio.handleSelectProfile(profile, { intent: "browse_builtin" });
        }}
        onDuplicateCustomTemplate={(entry) =>
          studio.handleDuplicateLibraryTemplate(entry).then(() => undefined)
        }
        onDuplicateBuiltinProfile={(profile) =>
          studio.handleDuplicateBuiltinProfile(profile).then(() => undefined)
        }
        onRenameCustomTemplate={(entry, nextName) =>
          studio.handleRenameLibraryTemplate(entry, nextName).then(() => undefined)
        }
        onDeleteCustomTemplate={studio.handleDeleteDotxTemplate}
        onImportTemplate={() => studio.handleImportDotx().then(() => undefined)}
        onExportOdtpl={(entry) =>
          studio.handleExportLibraryEntryOdtpl(entry).then(() => undefined)
        }
        onReloadUpgradeDiff={() => studio.handleReloadLibraryUpgradeDiff()}
      />

      <TemplateLeakAuditModal
        {...studio.leakAuditTargetProps}
        sourceOdPath={previewOdPath ?? undefined}
        sourceFilePath={sourceFilePath}
        studioSessionId={studioSessionId}
        fieldRevision={fieldRevision}
        zoneSelection={zoneSelection}
        draftSkeletonBlocks={studio.draftSkeletonBlocks}
        onUpdateSkeletonBlocks={studio.setDraftSkeletonBlocks}
        onClose={studio.closeLeakAudit}
        onProceed={(opts) => void studio.handleLeakAuditProceed(opts)}
      />

      <StudioModeBConfirmModal
        open={Boolean(studio.saveDialog)}
        forceCopy={studio.saveDialog === "copy"}
        previewStale={previewStale}
        replacementReview={replacementReview}
        templateId={!studio.isNewDraft && !studio.isBuiltinDraft ? studio.draft.id : undefined}
        expectedRevision={studio.matchedDraftNativeTemplate?.templateRevision}
        initialName={studio.draft.name}
        description={studio.draft.description}
        category={studio.draft.category}
        baseProfile={sourceFilePath ? studio.baseTemplate : undefined}
        effectiveProfile={studio.draft}
        roleMap={studio.draftRoleMap}
        headingNumberingMode={studio.effectiveHeadingNumberingMode}
        skeletonBlocks={studio.draftSkeletonBlocks}
        snippets={studio.draftSnippets}
        hasStructuralChanges={fieldEdits || studio.hasStructuralChanges}
        isBuiltinSource={studio.isBuiltinDraft}
        isNewDraft={studio.isNewDraft}
        canUpgradeCurrentDoc={studio.canUpgradeCurrentDoc}
        useActiveDocumentSource={studio.entryIntent === "tune_active_doc"}
        documentSource={studio.entryIntent === "tune_active_doc" ? studio.previewTemplate ?? undefined : undefined}
        activeOdPath={
          studio.activeFileKind === "od" && studio.activeFilePath
            ? studio.activeFilePath
            : undefined
        }
        sourceNativeTemplateId={sourceFilePath ? undefined : studio.matchedDraftNativeTemplate?.id}
        sourceNativeShellHash={sourceFilePath ? undefined : studio.matchedDraftNativeTemplate?.shellHash}
        sourceFilePath={sourceFilePath}
        studioSessionId={studioSessionId}
        fieldRevision={fieldRevision}
        zoneSelection={zoneSelection}
        savePostAction={studio.savePostAction}
        nextDocOverrides={studio.nextDocOverrides}
        defaultApplyToLibrary={true}
        defaultUpgradeCurrentDoc={
          studio.canUpgradeCurrentDoc &&
          studio.entryIntent === "tune_active_doc" &&
          !studio.hasStructuralChanges
        }
        onCommitSave={studio.executeCommitStudioSave}
        onRefreshLibrary={studio.refreshDotxLibrary}
        onSaveSuccess={() => {}}
        onClose={() => studio.setSaveDialog(undefined)}
      />

      <StudioUnsavedExitDialog
        open={studio.unsavedExitOpen}
        switching={studio.pendingSwitch?.copy}
        onContinueEditing={studio.cancelDiscard}
        onDiscardAndExit={studio.handleDiscardAndExit}
      />

      <HeadingMigrationDialog
        open={studio.confirmModalOpen}
        meta={studio.migrationPromptMeta}
        onCancel={studio.closeConfirmModal}
        onDecide={studio.handleConfirmDialogDecision}
      />

      <DotxDoubleNumberingDialog
        entry={
          studio.pendingDeliveryGate
            ? studio.pendingDeliveryGate.kind === "export_library_entry"
              ? studio.pendingDeliveryGate.entry
              : {
                  id: studio.matchedDraftNativeTemplate?.id ?? studio.draft.id,
                  name: sourceFilePath && sourceFileName ? sourceFileName : studio.draft.name,
                  doubleNumbering: studio.doubleNumberingState.report ?? undefined,
                }
            : studio.pendingDoubleNumbering
        }
        pendingActionLabel={studio.pendingDeliveryGate?.label}
        onCancel={
          studio.pendingDeliveryGate
            ? studio.cancelPendingDeliveryGate
            : studio.clearPendingDoubleNumbering
        }
        onChoose={(id, mode) => {
          if (studio.pendingDeliveryGate) {
            void studio.resolvePendingDeliveryGate(mode);
          } else {
            void studio.resolveImportedNumbering(id, mode);
          }
        }}
      />

      <FixedZoneReloadDiffModal
        open={reloadModalOpen && Boolean(pendingReloadDiff)}
        diff={pendingReloadDiff}
        pendingDraft={pendingDraft}
        locatedKey={locatedFieldKey}
        onLocateItem={onLocateReloadItem}
        onConfirmReload={onConfirmReload}
        onCancelReload={onCancelReload}
      />
    </>
  );
}
