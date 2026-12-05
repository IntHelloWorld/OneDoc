import { AlertTriangle, Check, Loader2, RotateCcw, Save } from "lucide-react";
import { UI_INPUT_CLS } from "../common/FormControls";
import { ModalDialog } from "../common/ModalDialog";
import { useAppStore } from "../../store/useAppStore";
import { DotxDoubleNumberingDialog } from "./DotxDoubleNumberingDialog";
import { HeadingMigrationDialog } from "./HeadingMigrationDialog";
import { NumberingAndTableTab } from "./NumberingAndTableTab";
import { PageAndHeaderTab } from "./PageAndHeaderTab";
import { StyleSpecimenPreview } from "./StyleSpecimenPreview";
import { StyleStudioHeader } from "./StyleStudioHeader";
import { StyleTemplateSidebar } from "./StyleTemplateSidebar";
import { TypographyTab } from "./TypographyTab";
import { useStyleStudioDraft } from "./useStyleStudioDraft";

/**
 * Mount-Gated outer shell: closed state keeps 0 subscriptions, 0 effects, and 0 derivations.
 */
export function StyleStudioModal() {
  const open = useAppStore((s) => s.styleStudioOpen);
  if (!open) return null;
  return <StyleStudioModalBody />;
}

function StyleStudioModalBody() {
  const studio = useStyleStudioDraft();

  return (
    <>
      <ModalDialog
        open
        onClose={() => studio.setOpen(false)}
        layer="base"
        size="full"
        closeDisabled={Boolean(studio.pendingStyleAnalysis)}
        ariaLabelledBy="style-studio-modal-title"
        panelClassName="max-w-6xl! h-[88vh] max-h-[850px] flex flex-col border-zinc-200/80 shadow-[0_24px_64px_-16px_rgba(15,23,42,0.18)]"
      >
        <StyleStudioHeader
          statusBadge={studio.statusBadge}
          overrideCount={studio.overrideCount}
          overrideTooltip={studio.overrideTooltip}
          isPreviewingDifferentTemplate={studio.isPreviewingDifferentTemplate}
          importingOds={studio.importingOds}
          importingDotx={studio.importingDotx}
          exportingOds={studio.exportingOds}
          analyzingDocx={studio.analyzingDocx}
          onImportOds={() => void studio.handleImportOds()}
          onImportDotx={() => void studio.handleImportDotx()}
          onExportOds={() => void studio.handleExportOds()}
          onAnalyzeDocx={() => void studio.handleAnalyzeDocxForStyle()}
          onCreateBlankCustom={studio.handleCreateBlankCustom}
          onClose={() => studio.setOpen(false)}
        />

        {/* Main Body */}
        <div className="flex-1 min-h-0 flex">
          <StyleTemplateSidebar
            tab={studio.tab}
            onTabChange={studio.setTab}
            overrideCount={studio.overrideCount}
            hasEmbeddedSnapshotOnly={studio.hasEmbeddedSnapshotOnly}
            templateSnapshot={studio.templateSnapshot}
            customStyles={studio.customStyles}
            dotxTemplates={studio.dotxTemplates}
            baseTemplate={studio.baseTemplate}
            isNewDraft={studio.isNewDraft}
            switchedTemplateId={studio.switchedTemplateId}
            deletingId={studio.deletingId}
            onSelectProfile={studio.handleSelectProfile}
            onDeleteCustomStyle={(id) => void studio.handleDeleteCustomStyle(id)}
            onDeleteDotxTemplate={(id) => void studio.handleDeleteDotxTemplate(id)}
          />

          {/* Right Property Inspector */}
          <div className="flex-1 min-w-0 flex flex-col overflow-hidden bg-white">
            {/* Compact Profile Metadata Strip */}
            <div className="px-6 py-3.5 border-b border-zinc-200/75 bg-white shrink-0">
              <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end">
                <div className="sm:col-span-5">
                  <label className="block text-[11px] font-medium text-zinc-500 mb-1">
                    样式模板名称
                  </label>
                  <input
                    type="text"
                    value={studio.draft.name}
                    onChange={(e) =>
                      studio.setDraft({ ...studio.draft, name: e.target.value })
                    }
                    className={`${UI_INPUT_CLS} font-medium`}
                  />
                </div>
                <div className="sm:col-span-7">
                  <label className="block text-[11px] font-medium text-zinc-500 mb-1">
                    模板用途说明
                  </label>
                  <input
                    type="text"
                    value={studio.draft.description}
                    onChange={(e) =>
                      studio.setDraft({
                        ...studio.draft,
                        description: e.target.value,
                      })
                    }
                    className={UI_INPUT_CLS}
                  />
                </div>
              </div>
            </div>

            {/* Inspector Scrollable Content */}
            <div className="flex-1 overflow-y-auto px-6 py-5 space-y-5">
              {studio.tab === "typography" && (
                <TypographyTab
                  draft={studio.draft}
                  role={studio.role}
                  templateColors={studio.templateColors}
                  onRoleChange={studio.setRole}
                  onUpdateSpec={studio.updateSpec}
                />
              )}

              {studio.tab === "page" && (
                <PageAndHeaderTab
                  draft={studio.draft}
                  onChangeDraft={studio.setDraft}
                />
              )}

              {studio.tab === "numbering" && (
                <NumberingAndTableTab
                  draft={studio.draft}
                  draftResetSeq={studio.draftResetSeq}
                  templateColors={studio.templateColors}
                  sampleOutlineNumbers={studio.sampleOutlineNumbers}
                  migrationPromptMeta={studio.migrationPromptMeta}
                  headingMigrationChoice={studio.headingMigrationChoice}
                  onHeadingMigrationChoiceChange={
                    studio.setHeadingMigrationChoice
                  }
                  onChangeDraft={studio.setDraft}
                  onUpdateNumbering={studio.updateNumbering}
                  onToggleNumberingEnabled={studio.handleToggleNumberingEnabled}
                  onSelectNumberingScheme={studio.handleSelectNumberingScheme}
                  onToggleLevelParticipate={studio.handleToggleLevelParticipate}
                  onAddUnnumberedTitles={studio.handleAddUnnumberedTitles}
                  onRemoveUnnumberedTitle={studio.handleRemoveUnnumberedTitle}
                  onResetUnnumberedTitles={studio.handleResetUnnumberedTitles}
                />
              )}

              <StyleSpecimenPreview
                draft={studio.draft}
                specimenHeadingNumbers={studio.specimenHeadingNumbers}
              />
            </div>
          </div>
        </div>

        {/* Validation Warning Strip (when invalid) */}
        {studio.validationError && (
          <div className="px-5 py-2 bg-rose-50 border-t border-rose-200/80 text-xs text-rose-700 flex items-center gap-2 shrink-0">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
            <span>{studio.validationError}</span>
          </div>
        )}

        {/* Clean Bottom Action Bar */}
        <div className="px-5 py-3.5 bg-[#FAFAFB]/85 border-t border-zinc-200/75 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              disabled={!studio.canResetToBase}
              onClick={studio.handleResetToTemplateDefault}
              title="将当前草稿重置回基准模板的默认参数"
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium text-zinc-600 hover:text-zinc-900 hover:bg-zinc-200/60 disabled:opacity-40 disabled:pointer-events-none transition-colors cursor-pointer shrink-0"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>恢复模板默认</span>
            </button>
            <span className="text-[11.5px] text-zinc-500 truncate hidden md:inline">
              {studio.overrideCount > 0
                ? `相对「${studio.baseTemplate.name}」已微调 ${studio.overrideCount} 项 · 「应用到当前文档」仅写入本文档覆写`
                : studio.isInstalledCustomBase && !studio.isNewDraft
                ? `基准：已安装模板「${studio.baseTemplate.name}」(.ods)`
                : studio.isBuiltinBase && !studio.isNewDraft
                ? `基准：内置预置「${studio.baseTemplate.name}」（保存模板将另存为 .ods 副本）`
                : `基准：「${studio.baseTemplate.name}」`}
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => studio.setOpen(false)}
              className="px-3 py-1.5 rounded-lg text-xs font-medium text-zinc-600 hover:text-zinc-900 hover:bg-zinc-100 transition-colors cursor-pointer"
            >
              取消
            </button>
            <button
              type="button"
              disabled={
                studio.savingTemplate || studio.validationError !== null
              }
              onClick={() => studio.requestSubmitAction("save_ods")}
              title={
                studio.isInstalledCustomDraft
                  ? "更新本机应用数据目录中的 .ods 模板文件并应用到当前文档"
                  : "另存为全新的本机 .ods 样式模板并应用到当前文档"
              }
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-medium bg-white hover:bg-zinc-100/90 text-zinc-800 border border-zinc-300/90 disabled:opacity-45 disabled:pointer-events-none transition-colors cursor-pointer"
            >
              {studio.savingTemplate ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin text-zinc-500" />
              ) : (
                <Save className="w-3.5 h-3.5 text-zinc-600" />
              )}
              <span>
                {studio.isInstalledCustomDraft
                  ? "更新 .ods 模板"
                  : "保存为 .ods 模板"}
              </span>
            </button>
            <button
              type="button"
              disabled={
                studio.savingTemplate || studio.validationError !== null
              }
              onClick={() => studio.requestSubmitAction("apply_doc")}
              title="将当前排版参数仅应用到当前文档（不修改本机全局模板库）"
              className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg text-xs font-medium bg-zinc-900 hover:bg-zinc-800 disabled:opacity-45 disabled:pointer-events-none text-white shadow-xs transition-colors cursor-pointer"
            >
              <Check className="w-3.5 h-3.5" />
              <span>应用到当前文档</span>
            </button>
          </div>
        </div>
      </ModalDialog>

      <HeadingMigrationDialog
        open={studio.confirmModalOpen}
        meta={studio.migrationPromptMeta}
        onCancel={studio.closeConfirmModal}
        onDecide={studio.handleConfirmDialogDecision}
      />

      <DotxDoubleNumberingDialog
        entry={studio.pendingDoubleNumbering}
        onCancel={studio.clearPendingDoubleNumbering}
        onChoose={(id, mode) => void studio.resolveDoubleNumberingChoice(id, mode)}
      />
    </>
  );
}
