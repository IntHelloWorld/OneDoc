import type { FixedZoneReloadFieldItem, TemplateReloadDiff } from "../../types/style";
import { BatchStyleClaimModal } from "./BatchStyleClaimModal";
import { DotxDoubleNumberingDialog } from "./DotxDoubleNumberingDialog";
import { FixedZoneReloadDiffModal } from "./FixedZoneReloadDiffModal";
import { HeadingMigrationDialog } from "./HeadingMigrationDialog";
import { StudioModeBConfirmModal } from "./StudioModeBConfirmModal";
import { StudioUnsavedExitDialog } from "./StudioUnsavedExitDialog";
import { TemplateLeakAuditModal } from "./TemplateLeakAuditModal";
import { TemplateLibraryManagerModal } from "./TemplateLibraryManagerModal";
import type { useStudioDualCompare } from "./useStudioDualCompare";
import type { StudioZoningController } from "./useStudioZoning";
import type { useStyleStudioDraft } from "./useStyleStudioDraft";

export interface StudioOverlayModalsProps {
  studio: ReturnType<typeof useStyleStudioDraft>;
  dualCompare: ReturnType<typeof useStudioDualCompare>;
  zoning: StudioZoningController;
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
  dualCompare,
  zoning,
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
  return (
    <>
      <TemplateLibraryManagerModal
        open={studio.libraryManagerOpen}
        onClose={() => studio.setLibraryManagerOpen(false)}
        customTemplates={studio.dotxTemplates}
        activeTemplateId={studio.draft.id}
        entryIntent={studio.entryIntent}
        isDirtyDraft={studio.isDirtyDraft}
        activeEditCopySession={studio.activeEditCopySession}
        busyAction={
          studio.savingTemplate || studio.importingDotx || Boolean(studio.deletingId)
        }
        onEditCustomTemplate={(entry) =>
          studio.handleSelectProfile(entry.profile, {
            intent: "edit_saved_template",
            skeletonBlocks: entry.skeleton?.blocks,
            snippets: entry.snippets,
          })
        }
        onEditBuiltinProfile={(profile) =>
          studio.handleSelectProfile(profile, { intent: "browse_builtin" })
        }
        onDuplicateCustomTemplate={(entry) =>
          studio.handleDuplicateLibraryTemplate(entry).then(() => undefined)
        }
        onDuplicateBuiltinProfile={(profile) =>
          studio.handleDuplicateBuiltinProfile(profile).then(() => undefined)
        }
        onRenameCustomTemplate={(entry, nextName) =>
          studio.handleRenameLibraryTemplate(entry, nextName).then(() => undefined)
        }
        onDeleteCustomTemplate={(entry) => studio.handleDeleteDotxTemplate(entry.id)}
        onImportTemplate={() => studio.handleImportDotx().then(() => undefined)}
        onExportOdtpl={(entry) =>
          studio.handleExportLibraryEntryOdtpl(entry).then(() => undefined)
        }
        onReloadUpgradeDiff={() => studio.handleReloadLibraryUpgradeDiff()}
      />

      <TemplateLeakAuditModal
        {...studio.leakAuditTargetProps}
        sourceOdPath={previewOdPath ?? undefined}
        sourceFilePath={extractionSourcePath ?? undefined}
        studioSessionId={extractionSourcePath ? dualCompare.session?.sessionId : undefined}
        zoneSelection={extractionSourcePath ? zoning.zoneSelection : undefined}
        draftSkeletonBlocks={studio.draftSkeletonBlocks}
        onUpdateSkeletonBlocks={studio.setDraftSkeletonBlocks}
        onClose={studio.closeLeakAudit}
        onProceed={(opts) => void studio.handleLeakAuditProceed(opts)}
      />

      <StudioModeBConfirmModal
        open={studio.modeBModalOpen}
        templateId={!studio.isNewDraft && !studio.isBuiltinDraft ? studio.draft.id : undefined}
        expectedRevision={studio.matchedDraftNativeTemplate?.templateRevision}
        initialName={studio.draft.name}
        description={studio.draft.description}
        category={studio.draft.category}
        effectiveProfile={studio.draft}
        roleMap={studio.draftRoleMap}
        headingNumberingMode={studio.effectiveHeadingNumberingMode}
        skeletonBlocks={studio.draftSkeletonBlocks}
        snippets={studio.draftSnippets}
        hasStructuralChanges={studio.hasStructuralChanges}
        isBuiltinSource={studio.isBuiltinDraft}
        isNewDraft={studio.isNewDraft}
        canUpgradeCurrentDoc={studio.canUpgradeCurrentDoc}
        activeOdPath={
          studio.activeFileKind === "od" && studio.activeFilePath
            ? studio.activeFilePath
            : undefined
        }
        sourceNativeTemplateId={studio.matchedDraftNativeTemplate?.id}
        sourceNativeShellHash={studio.matchedDraftNativeTemplate?.shellHash}
        sourceFilePath={extractionSourcePath ?? undefined}
        studioSessionId={extractionSourcePath ? dualCompare.session?.sessionId : undefined}
        zoneSelection={extractionSourcePath ? zoning.zoneSelection : undefined}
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
        onClose={() => studio.setModeBModalOpen(false)}
      />

      <StudioUnsavedExitDialog
        open={studio.unsavedExitOpen}
        onContinueEditing={() => studio.setUnsavedExitOpen(false)}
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
                  name: sourceFileName || studio.draft.name,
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
            void studio.markDoubleNumberingResolved(mode, id);
          }
        }}
        onInspectBatchClaim={
          studio.pendingDeliveryGate
            ? studio.inspectBatchClaimFromDeliveryGate
            : studio.effectiveExemplarPool || studio.pendingDoubleNumbering?.doubleNumbering
              ? () => {
                  studio.clearPendingDoubleNumbering();
                  studio.setBatchClaimModalOpen(true);
                }
              : undefined
        }
      />

      <BatchStyleClaimModal
        open={studio.batchClaimModalOpen}
        sourceFileName={sourceFileName}
        rawPool={studio.rawPool}
        currentDraft={studio.draft}
        initialSubmission={studio.appliedSubmission}
        manualOverridePointers={studio.manualOverridePointers}
        doubleNumberingState={studio.doubleNumberingState}
        onApply={studio.applyBatchSubmission}
        onConfirmDoubleNumberingOnly={(mode) => {
          void studio.markDoubleNumberingResolved(mode);
        }}
        onClose={() => studio.setBatchClaimModalOpen(false)}
      />

      <FixedZoneReloadDiffModal
        open={reloadModalOpen && Boolean(pendingReloadDiff)}
        diff={pendingReloadDiff}
        locatedKey={locatedFieldKey}
        onLocateItem={onLocateReloadItem}
        onConfirmReload={onConfirmReload}
        onCancelReload={onCancelReload}
      />
    </>
  );
}
