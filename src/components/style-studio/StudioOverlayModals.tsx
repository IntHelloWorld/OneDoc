import type { StudioDirectChanges } from "../../types/studioPageMap";
import { isWritingSnapshot } from "../../lib/writingPolicy";
import type { FixedZoneReloadFieldItem, StudioZoneSelection, StyleProfile, TemplateReloadDiff } from "../../types/style";
import { ModalDialog } from "../common/ModalDialog";
import { DotxDoubleNumberingDialog } from "./DotxDoubleNumberingDialog";
import { FixedZoneReloadDiffModal } from "./FixedZoneReloadDiffModal";
import { HeadingMigrationDialog } from "./HeadingMigrationDialog";
import { StudioModeBConfirmModal } from "./StudioModeBConfirmModal";
import { StudioUnsavedExitDialog } from "./StudioUnsavedExitDialog";
import { TemplateLeakAuditModal } from "./TemplateLeakAuditModal";
import { TemplateLibraryManagerModal } from "./TemplateLibraryManagerModal";
import type { useStyleStudioDraft } from "./useStyleStudioDraft";

export interface StudioOverlayModalsProps {
  profile: StyleProfile;
  directChanges?: StudioDirectChanges;
  nativeFixed?: boolean;
  exampleCount?: number;
  directAuthoring: boolean;
  studio: ReturnType<typeof useStyleStudioDraft>;
  studioSessionId?: string;
  reviewedRevision?: string;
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
  studio, profile, directAuthoring, directChanges, nativeFixed, exampleCount,
  studioSessionId, reviewedRevision, fieldRevision, fieldEdits, pendingDraft, previewStale, replacementReview,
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
  const exporting = studio.pendingDirectExport
    ? studio.dotxTemplates.find(e => e.id === studio.pendingDirectExport?.templateId)
    : undefined;
  const sourceFilePath = zoneSelection ? extractionSourcePath ?? undefined : undefined;
  return (
    <>
      <TemplateLibraryManagerModal
        open={studio.libraryManagerOpen}
        onClose={() => studio.setLibraryManagerOpen(false)}
        stylesLoaded={studio.stylesLoaded}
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

      <ModalDialog open={Boolean(studio.pendingDirectExport)} onClose={studio.cancelDirectExport}
        layer="confirm" size="md" ariaLabelledBy="studio-export-direct" panelClassName="p-6 max-w-md">
        <h2 id="studio-export-direct" className="font-semibold text-slate-900">导出完整模板</h2>
        <p className="my-4 text-sm text-slate-700 leading-6">
          「{studio.pendingDirectExport?.defaultName}」已保存的全部文字、表格和图片都会随模板导出。
          填写项的示例原文和初始值也会导出，请确认适合分享。未保存的修改不会导出。
          {!!exporting?.exampleCount &&
            <strong className="mt-2 block text-amber-900" data-testid="studio-export-examples">
              此模板还包含 {exporting.exampleCount} 项仅作示例的内容。
              {exporting.slotMeta?.kind === "bodyTag" ? "这些示例会随模板导出。如不适合分享，请取消导出。"
                : "如需隐去示例，请先取消导出，在模板中删除或替换示例并保存。"}
            </strong>}
        </p>
        <div className="flex justify-end gap-4 text-sm">
          <button type="button" autoFocus onClick={studio.cancelDirectExport}>取消</button>
          <button type="button" className="bg-blue-600 text-white rounded-lg px-4 py-2"
            onClick={() => void studio.confirmDirectExport()}>确认导出</button>
        </div>
      </ModalDialog>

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
        directAuthoring={directAuthoring}
        directChanges={directChanges}
        nativeFixed={nativeFixed}
        exampleCount={exampleCount}
        forceCopy={studio.saveDialog === "copy"}
        interiorSave={studio.matchedDraftNativeTemplate?.sourceKind === "multibody_master" ||
          directChanges?.sourceRegionCount !== undefined || !!directChanges?.operations.some(o => o.type === "applyRange")}
        previewStale={previewStale}
        replacementReview={replacementReview}
        templateId={!studio.isNewDraft && !studio.isBuiltinDraft ? studio.draft.id : undefined}
        expectedRevision={reviewedRevision ?? studio.matchedDraftNativeTemplate?.templateRevision}
        initialName={studio.draft.name}
        description={profile.description}
        category={studio.draft.category}
        baseProfile={sourceFilePath ? studio.baseTemplate : undefined}
        effectiveProfile={profile}
        roleMap={studio.draftRoleMap}
        headingNumberingMode={studio.effectiveHeadingNumberingMode}
        skeletonBlocks={studio.draftSkeletonBlocks}
        snippets={studio.draftSnippets}
        hasStructuralChanges={fieldEdits || studio.hasStructuralChanges}
        isBuiltinSource={studio.isBuiltinDraft}
        isNewDraft={studio.isNewDraft}
        canUpgradeCurrentDoc={!directAuthoring && studio.canUpgradeCurrentDoc &&
          !isWritingSnapshot(studio.previewTemplate)}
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
