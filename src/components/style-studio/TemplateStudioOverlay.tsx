import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  FileText,
  FileUp,
  Hash,
  Layers,
  RotateCcw,
  Tag,
  Type,
} from "lucide-react";
import { useAppStore } from "../../store/useAppStore";
import { UI_BTN_GHOST_CLS, UI_INPUT_CLS } from "../common/FormControls";
import { getModalStackDepth } from "../common/ModalDialog";
import { DotxDoubleNumberingDialog } from "./DotxDoubleNumberingDialog";
import { HeadingMigrationDialog } from "./HeadingMigrationDialog";
import { NumberingAndTableTab } from "./NumberingAndTableTab";
import { PageAndHeaderTab } from "./PageAndHeaderTab";
import { StyleTemplateSidebar } from "./StyleTemplateSidebar";
import { StudioFixedZoneFieldsPanel } from "./StudioFixedZoneFieldsPanel";
import { StudioModeBConfirmModal } from "./StudioModeBConfirmModal";
import { StudioUnsavedExitDialog } from "./StudioUnsavedExitDialog";
import { StudioWordExtractPanel } from "./StudioWordExtractPanel";
import type { StudioTab } from "./styleStudioHelpers";
import { buildStudioPreviewDocument } from "./studioPreviewDoc";
import { TemplateContentTab } from "./TemplateContentTab";
import { TemplateLeakAuditModal } from "./TemplateLeakAuditModal";
import { TemplateStudioPreviewPane } from "./TemplateStudioPreviewPane";
import { TemplateStudioTopBar } from "./TemplateStudioTopBar";
import { TypographyTab } from "./TypographyTab";
import { useStudioDualCompare } from "./useStudioDualCompare";
import { useStudioFixedZoneFields } from "./useStudioFixedZoneFields";
import { useStudioTruthPreview } from "./useStudioTruthPreview";
import { useStudioZoning } from "./useStudioZoning";
import { useStyleStudioDraft } from "./useStyleStudioDraft";

const INSPECTOR_TABS: {
  id: StudioTab;
  label: string;
  icon: typeof Type;
}[] = [
  { id: "typography", label: "字体与段落", icon: Type },
  { id: "page", label: "页面与页眉页脚", icon: FileText },
  { id: "numbering", label: "多级编号与表格", icon: Hash },
  { id: "content", label: "初始与常用内容", icon: Layers },
  { id: "mapping", label: "Word 范文提取", icon: FileUp },
  { id: "fields", label: "固定区字段", icon: Tag },
];

/**
 * Full-screen mount-gated Template Studio workspace (`z-40`, outside `ModalDialog` stack).
 * Keeps zero store subscriptions when closed so background workspace performance is unaffected.
 */
export function TemplateStudioOverlay() {
  const open = useAppStore((s) => s.styleStudioOpen);
  if (!open) return null;
  return <TemplateStudioOverlayBody />;
}

function TemplateStudioOverlayBody() {
  const workspacePath = useAppStore((s) => s.workspacePath);
  const studio = useStyleStudioDraft();

  const [windowWidth, setWindowWidth] = useState<number>(() =>
    typeof window !== "undefined" ? window.innerWidth : 1440
  );
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(() =>
    typeof window !== "undefined" ? window.innerWidth >= 1360 : true
  );
  const [inspectorOpen, setInspectorOpen] = useState<boolean>(true);
  const [compareSourcePath, setCompareSourcePath] = useState<string | null>(
    () => studio.sourceDocxPath ?? null
  );
  const [fixedZoneRevision, setFixedZoneRevision] = useState(0);

  useEffect(() => {
    setCompareSourcePath(studio.sourceDocxPath || null);
  }, [studio.sourceDocxPath]);

  useEffect(() => {
    const onResize = () => {
      const w = window.innerWidth;
      setWindowWidth(w);
      if (w < 1360) {
        setSidebarOpen(false);
      }
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const isNarrowDrawer = windowWidth < 1120;

  useEffect(() => {
    if (!isNarrowDrawer || !inspectorOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (getModalStackDepth() > 0) return;
      e.preventDefault();
      e.stopPropagation();
      setInspectorOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isNarrowDrawer, inspectorOpen]);

  const hasNativeFixedZones = Boolean(
    studio.matchedDraftNativeTemplate?.sourceKind === "external_dotx" ||
      studio.matchedDraftNativeTemplate?.slotMeta?.hasPrefix ||
      studio.matchedDraftNativeTemplate?.slotMeta?.hasSuffix
  );

  const previewDoc = useMemo(
    () =>
      buildStudioPreviewDocument({
        mode: studio.contentMode,
        profile: studio.draft,
        skeletonBlocks: studio.draftSkeletonBlocks,
        hasFixedZones: hasNativeFixedZones,
      }),
    [
      studio.contentMode,
      studio.draft,
      studio.draftSkeletonBlocks,
      hasNativeFixedZones,
    ]
  );

  const previewOdPath =
    studio.activeFileKind === "od" &&
    studio.studioMode === "tune_active_doc" &&
    studio.switchedTemplateId === null &&
    !studio.isNewDraft
      ? studio.activeFilePath
      : null;

  const docIdentityKey = `${studio.draft.id}:${studio.contentMode}:${studio.draftResetSeq}`;
  const targetCacheKey = useMemo(
    () =>
      `${docIdentityKey}:${studio.matchedDraftNativeTemplate?.shellHash ?? "pure"}:${previewOdPath ?? "ephemeral"}:${JSON.stringify(studio.draft)}:${JSON.stringify(studio.draftSkeletonBlocks)}`,
    [
      docIdentityKey,
      studio.matchedDraftNativeTemplate?.shellHash,
      previewOdPath,
      studio.draft,
      studio.draftSkeletonBlocks,
    ]
  );

  const dualCompareActive = Boolean(compareSourcePath?.trim());

  const preview = useStudioTruthPreview({
    previewDoc,
    effectiveDraft: studio.draft,
    nativeTemplateId: studio.matchedDraftNativeTemplate?.id,
    nativeShellHash: studio.matchedDraftNativeTemplate?.shellHash,
    odPath: previewOdPath,
    workspacePath,
    headingNumberingMode:
      studio.matchedDraftNativeTemplate?.doubleNumbering?.recommendedChoice,
    targetCacheKey,
    docIdentityKey,
    suspended: dualCompareActive,
  });

  const extractionSourcePath = studio.sourceDocxPath?.trim()
    ? studio.sourceDocxPath.trim()
    : null;
  const isExtractionCompare =
    Boolean(extractionSourcePath) || studio.studioMode === "create_from_word";

  const handleChangeCompareSource = (nextPath: string | null) => {
    setCompareSourcePath(nextPath);
    // Sync换稿 path back into extraction source ONLY in Word-extraction workflows;
    // visual 1:1 compare in edit_library / tune_active_doc must never hijack saving or audit.
    if (nextPath && isExtractionCompare) {
      studio.setSourceDocxPath(nextPath);
    }
  };

  const zoning = useStudioZoning(extractionSourcePath);

  const dualCompare = useStudioDualCompare({
    sourceFilePath: compareSourcePath,
    onChangeSourceFilePath: handleChangeCompareSource,
    effectiveDraft: studio.draft,
    roleMap: studio.draftRoleMap,
    headingNumberingMode:
      studio.matchedDraftNativeTemplate?.doubleNumbering?.recommendedChoice,
    renderEnginePreference: preview.renderEnginePreference,
    windowWidth,
    zoneSelection: extractionSourcePath ? zoning.zoneSelection : undefined,
    structureReport: extractionSourcePath ? zoning.report : null,
    fixedZoneRevision,
  });

  const fixedZoneFields = useStudioFixedZoneFields({
    active: studio.tab === "fields",
    studioMode: studio.studioMode,
    sessionId: extractionSourcePath ? dualCompare.session?.sessionId : undefined,
    sourceFilePath: extractionSourcePath,
    zoneSelection: extractionSourcePath ? zoning.zoneSelection : undefined,
    templateId: !studio.isNewDraft
      ? studio.matchedDraftNativeTemplate?.id ?? studio.draft.id
      : undefined,
    templateName:
      studio.matchedDraftNativeTemplate?.name ?? studio.draft.name,
    expectedRevision: studio.matchedDraftNativeTemplate?.templateRevision,
    sourceOdPath: previewOdPath,
    hasLibraryOwnership:
      studio.isInstalledCustomDraft && !studio.hasEmbeddedSnapshotOnly,
    isBuiltin: studio.isBuiltinDraft,
    onSessionShellRewritten: () => setFixedZoneRevision((n) => n + 1),
    onLibraryEntryUpdated: studio.refreshDotxLibrary,
  });

  const handleOpenWordExtractTab = () => {
    studio.setTab("mapping");
    setInspectorOpen(true);
  };

  return (
    <>
      <div
        data-testid="template-studio-overlay"
        role="region"
        aria-labelledby="template-studio-title"
        className="fixed inset-0 z-40 bg-[#F2F3F5] text-[#0F172A] flex flex-col overflow-hidden"
      >
        <TemplateStudioTopBar
          studioMode={studio.studioMode}
          statusBadge={studio.statusBadge}
          isDirtyDraft={studio.isDirtyDraft}
          isTuningActiveDocTemplate={studio.isTuningActiveDocTemplate}
          hasStructuralChanges={studio.hasStructuralChanges}
          isBuiltinDraft={studio.isBuiltinDraft}
          hasFixedZoneLinkage={studio.hasFixedZoneStyleLinkage}
          validationError={studio.validationError}
          savingTemplate={studio.savingTemplate}
          importingDotx={studio.importingDotx}
          sidebarOpen={sidebarOpen}
          inspectorOpen={inspectorOpen}
          onReturnToWorkspace={studio.requestReturnToWorkspace}
          onToggleSidebar={() => setSidebarOpen((v) => !v)}
          onToggleInspector={() => setInspectorOpen((v) => !v)}
          onImportDotx={() => void studio.handleImportDotx()}
          onOpenWordExtractTab={handleOpenWordExtractTab}
          onDuplicateDraft={studio.handleCreateBlankCustom}
          onOpenLeakAuditInspect={() => studio.setLeakAuditIntent("inspect")}
          onExportOdtpl={studio.requestExportOdtpl}
          onApplyToCurrentDoc={() => studio.requestSubmitAction("apply_doc")}
          onOpenSaveWorkflow={(postAction) =>
            studio.requestSubmitAction("save_template", postAction)
          }
        />

        {/* Validation Warning Banner */}
        {studio.validationError && (
          <div
            role="alert"
            className="px-4 py-1.5 bg-[#FDECEE] border-b border-[#F5C2C8] text-xs text-[#C2253A] flex items-center gap-2 shrink-0"
          >
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" strokeWidth={1.5} />
            <span>{studio.validationError}</span>
          </div>
        )}

        {/* 3-Pane Studio Workspace */}
        <div className="flex-1 min-h-0 flex relative overflow-hidden">
          {sidebarOpen && (
            <StyleTemplateSidebar
              hasEmbeddedSnapshotOnly={studio.hasEmbeddedSnapshotOnly}
              templateSnapshot={studio.templateSnapshot}
              dotxTemplates={studio.dotxTemplates}
              baseTemplate={studio.baseTemplate}
              isNewDraft={studio.isNewDraft}
              switchedTemplateId={studio.switchedTemplateId}
              deletingId={studio.deletingId}
              onSelectProfile={studio.handleSelectProfile}
              onDeleteDotxTemplate={(id) =>
                void studio.handleDeleteDotxTemplate(id)
              }
            />
          )}

          {/* Center Single-Column Truth Preview or Dual-Truth Compare Canvas */}
          <TemplateStudioPreviewPane
            contentMode={studio.contentMode}
            onChangeContentMode={studio.setContentMode}
            previewDoc={previewDoc}
            draft={studio.draft}
            docIdentityKey={docIdentityKey}
            preview={preview}
            dualCompare={dualCompare}
            zoning={extractionSourcePath ? zoning : undefined}
          />

          {/* Right Single-Column Property Inspector (drawer below 1120px) */}
          {inspectorOpen && (
            <aside
              data-testid="template-studio-inspector"
              className={
                isNarrowDrawer
                  ? "fixed top-12 right-0 bottom-0 z-10 w-[396px] max-w-[92vw] bg-white border-l border-[rgba(15,23,42,0.08)] shadow-[-8px_0_24px_-8px_rgba(15,23,42,0.16)] flex flex-col overflow-hidden"
                  : "w-[396px] shrink-0 bg-white border-l border-[rgba(15,23,42,0.08)] flex flex-col overflow-hidden"
              }
            >
              {/* Single Canonical 5-Tab Bar */}
              <div
                role="tablist"
                aria-label="模板配置分类"
                className="px-3 py-2.5 border-b border-[rgba(15,23,42,0.06)] bg-[#FAFBFC] flex flex-wrap gap-1 shrink-0"
              >
                {INSPECTOR_TABS.map((item) => {
                  const Icon = item.icon;
                  const active = studio.tab === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => studio.setTab(item.id)}
                      className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[11.5px] transition-colors cursor-pointer ${
                        active
                          ? "bg-[#EFF6FF] text-[#1D4ED8] font-semibold border border-[#BFDBFE]"
                          : "text-[#475569] hover:text-[#0F172A] hover:bg-[#EEF1F5] font-medium border border-transparent"
                      }`}
                    >
                      <Icon className="w-3.5 h-3.5 shrink-0" strokeWidth={1.5} />
                      <span>{item.label}</span>
                    </button>
                  );
                })}
              </div>

              {/* Template Identity & Draft Reset Strip */}
              <div className="px-4 py-3 border-b border-[rgba(15,23,42,0.06)] bg-white space-y-2.5 shrink-0">
                <div className="grid grid-cols-1 gap-2">
                  <div>
                    <label className="block text-[11px] font-medium text-[#475569] mb-1">
                      模板名称
                    </label>
                    <input
                      type="text"
                      value={studio.draft.name}
                      onChange={(e) =>
                        studio.setDraft({
                          ...studio.draft,
                          name: e.target.value,
                        })
                      }
                      className={UI_INPUT_CLS}
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-[#475569] mb-1">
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
                      className={`${UI_INPUT_CLS} text-[#475569]`}
                    />
                  </div>
                </div>

                <div className="flex items-center justify-between gap-2 pt-0.5">
                  <div className="flex items-center gap-1.5 min-w-0">
                    {studio.overrideCount > 0 ? (
                      <span
                        title={studio.overrideTooltip}
                        className="px-2 py-0.5 rounded-full text-[10.5px] font-medium bg-[#EFF6FF] text-[#1D4ED8] border border-[#BFDBFE] tabular-nums"
                      >
                        +{studio.overrideCount} 项微调
                      </span>
                    ) : (
                      <span className="text-[11px] text-[#64748B] truncate">
                        基准：{studio.baseTemplate.name}
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    disabled={!studio.canResetToBase}
                    onClick={studio.handleResetToTemplateDefault}
                    title="将当前草稿重置回基准模板的默认参数"
                    className={`${UI_BTN_GHOST_CLS} px-2 py-1 text-[11px] shrink-0`}
                  >
                    <RotateCcw className="w-3 h-3" strokeWidth={1.5} />
                    <span>恢复模板默认</span>
                  </button>
                </div>
              </div>

              {/* Inspector Scrollable Body */}
              <div className="flex-1 overflow-y-auto px-4 py-4 space-y-4">
                {studio.hasFixedZoneStyleLinkage && (
                  <div
                    role="note"
                    data-testid="style-studio-fixed-zone-linkage-notice"
                    className="rounded-lg border border-[#BFDBFE] bg-[#EFF6FF] px-3 py-2.5 text-xs text-[#1E40AF] flex items-start gap-2"
                  >
                    <AlertTriangle
                      className="w-4 h-4 text-[#2563EB] shrink-0 mt-0.5"
                      strokeWidth={1.5}
                    />
                    <div className="space-y-0.5 leading-relaxed">
                      <div className="font-semibold">
                        已联动 Word 原生固定区 共享样式（
                        {studio.matchedDraftNativeTemplate?.name}）
                      </div>
                      <p className="text-[11px] text-[#1D4ED8]/90">
                        调整正文共享角色或页边距时，将同时作用于 Word 原生固定区与可编辑正文
                        {studio.overrideCount > 0
                          ? `（当前已覆写 ${studio.overrideCount} 项共享样式参数）。`
                          : "。"}
                      </p>
                    </div>
                  </div>
                )}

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
                    headerFooterLock={studio.headerFooterLock}
                    onEditFixedZonesInWord={
                      studio.matchedDraftNativeTemplate
                        ? studio.handleEditFixedZonesInWord
                        : undefined
                    }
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
                    onToggleNumberingEnabled={
                      studio.handleToggleNumberingEnabled
                    }
                    onSelectNumberingScheme={studio.handleSelectNumberingScheme}
                    onToggleLevelParticipate={
                      studio.handleToggleLevelParticipate
                    }
                    onAddUnnumberedTitles={studio.handleAddUnnumberedTitles}
                    onRemoveUnnumberedTitle={
                      studio.handleRemoveUnnumberedTitle
                    }
                    onResetUnnumberedTitles={studio.handleResetUnnumberedTitles}
                  />
                )}

                {studio.tab === "content" && (
                  <TemplateContentTab
                    matchedNativeTemplate={studio.matchedDraftNativeTemplate}
                    onCloseStudio={studio.requestReturnToWorkspace}
                    skeletonBlocks={studio.draftSkeletonBlocks}
                    onChangeSkeletonBlocks={studio.setDraftSkeletonBlocks}
                    snippets={studio.draftSnippets}
                    onChangeSnippets={studio.setDraftSnippets}
                    onRequestSaveAsTemplate={() =>
                      studio.requestSubmitAction("save_template")
                    }
                  />
                )}

                {studio.tab === "mapping" && (
                  <StudioWordExtractPanel
                    baseProfile={studio.baseTemplate}
                    initialSourceDocxPath={studio.sourceDocxPath}
                    onApplyExtractedDraft={studio.handleApplyExtractedDraft}
                  />
                )}

                {studio.tab === "fields" && (
                  <StudioFixedZoneFieldsPanel
                    fieldsState={fixedZoneFields}
                    onEditFixedZonesInWord={
                      studio.matchedDraftNativeTemplate
                        ? studio.handleEditFixedZonesInWord
                        : undefined
                    }
                  />
                )}
              </div>
            </aside>
          )}
        </div>
      </div>

      <TemplateLeakAuditModal
        open={studio.leakAuditIntent !== null}
        intent={studio.leakAuditIntent ?? "inspect"}
        templateId={!studio.isNewDraft ? studio.draft.id : undefined}
        sourceOdPath={previewOdPath ?? undefined}
        sourceFilePath={extractionSourcePath ?? undefined}
        studioSessionId={
          extractionSourcePath ? dualCompare.session?.sessionId : undefined
        }
        zoneSelection={extractionSourcePath ? zoning.zoneSelection : undefined}
        expectedShellHash={studio.matchedDraftNativeTemplate?.shellHash}
        expectedRevision={studio.matchedDraftNativeTemplate?.templateRevision}
        draftSkeletonBlocks={studio.draftSkeletonBlocks}
        hasNativeTemplate={Boolean(studio.matchedDraftNativeTemplate)}
        onUpdateSkeletonBlocks={studio.setDraftSkeletonBlocks}
        onEditFixedZonesInWord={
          studio.matchedDraftNativeTemplate
            ? studio.handleEditFixedZonesInWord
            : undefined
        }
        onAuditReportLoaded={(report) =>
          studio.setHeaderFooterLock(report.headerFooterLock)
        }
        onClose={() => studio.setLeakAuditIntent(null)}
        onProceed={studio.handleLeakAuditProceed}
      />

      <StudioModeBConfirmModal
        open={studio.modeBModalOpen}
        templateId={
          !studio.isNewDraft && !studio.isBuiltinDraft
            ? studio.draft.id
            : undefined
        }
        expectedRevision={studio.matchedDraftNativeTemplate?.templateRevision}
        initialName={studio.draft.name}
        description={studio.draft.description}
        category={studio.draft.category}
        effectiveProfile={studio.draft}
        roleMap={studio.draftRoleMap}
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
        studioSessionId={
          extractionSourcePath ? dualCompare.session?.sessionId : undefined
        }
        zoneSelection={extractionSourcePath ? zoning.zoneSelection : undefined}
        savePostAction={studio.savePostAction}
        nextDocOverrides={studio.nextDocOverrides}
        defaultApplyToLibrary={true}
        defaultUpgradeCurrentDoc={
          studio.canUpgradeCurrentDoc &&
          studio.studioMode === "tune_active_doc" &&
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
        entry={studio.pendingDoubleNumbering}
        onCancel={studio.clearPendingDoubleNumbering}
        onChoose={(id, mode) =>
          void studio.resolveDoubleNumberingChoice(id, mode)
        }
      />
    </>
  );
}
