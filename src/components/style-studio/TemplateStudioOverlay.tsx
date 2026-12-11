import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  FileText,
  FileUp,
  Hash,
  RotateCcw,
  Tag,
  Type,
} from "lucide-react";
import { isCompactDualViewport } from "../../lib/pdf/dualCompareSync";
import { useAppStore } from "../../store/useAppStore";
import { UI_BTN_GHOST_CLS, UI_INPUT_CLS } from "../common/FormControls";
import { getModalStackDepth } from "../common/ModalDialog";
import { DotxDoubleNumberingDialog } from "./DotxDoubleNumberingDialog";
import { HeadingMigrationDialog } from "./HeadingMigrationDialog";
import { NumberingAndTableTab } from "./NumberingAndTableTab";
import { PageAndHeaderTab } from "./PageAndHeaderTab";
import { StudioBeforeAfterPane } from "./StudioBeforeAfterPane";
import { StudioDualComparePane } from "./StudioDualComparePane";
import { StudioFixedZoneFieldsPanel } from "./StudioFixedZoneFieldsPanel";
import { StudioModeBConfirmModal } from "./StudioModeBConfirmModal";
import { StudioUnsavedExitDialog } from "./StudioUnsavedExitDialog";
import { StudioWordExtractPanel } from "./StudioWordExtractPanel";
import {
  isNativeShellTemplateEntry,
  type StudioTab,
} from "./styleStudioHelpers";
import { buildStudioPreviewDocument } from "./studioPreviewDoc";
import { TemplateLeakAuditModal } from "./TemplateLeakAuditModal";
import { TemplateLibraryManagerModal } from "./TemplateLibraryManagerModal";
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
  const [inspectorOpen, setInspectorOpen] = useState<boolean>(true);
  const [compareSourcePath, setCompareSourcePath] = useState<string | null>(
    () => studio.sourceDocxPath ?? null
  );
  const [emptyExemplarSide, setEmptyExemplarSide] = useState<"a" | "b">("a");
  const [fixedZoneRevision, setFixedZoneRevision] = useState(0);

  useEffect(() => {
    setCompareSourcePath(studio.sourceDocxPath || null);
  }, [studio.sourceDocxPath, studio.draft.id]);

  useEffect(() => {
    if (
      studio.entryIntent !== "from_exemplar" &&
      studio.entryIntent !== "attach_exemplar"
    ) {
      setCompareSourcePath(null);
    }
  }, [studio.entryIntent]);

  useEffect(() => {
    const onResize = () => setWindowWidth(window.innerWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const isNarrowDrawer = windowWidth < 1120;

  useEffect(() => {
    if (!isNarrowDrawer || !inspectorOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || getModalStackDepth() > 0) return;
      e.preventDefault();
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

  const useRealActiveDocument =
    studio.entryIntent === "tune_active_doc" && studio.activeFileKind === "od";

  const previewDoc = useMemo(() => {
    if (useRealActiveDocument) {
      return studio.activeDoc;
    }
    return buildStudioPreviewDocument({
      mode: studio.contentMode,
      profile: studio.draft,
      skeletonBlocks: studio.draftSkeletonBlocks,
      hasFixedZones: hasNativeFixedZones,
    });
  }, [
    useRealActiveDocument,
    studio.activeDoc,
    studio.contentMode,
    studio.draft,
    studio.draftSkeletonBlocks,
    hasNativeFixedZones,
  ]);

  const previewOdPath =
    studio.activeFileKind === "od" &&
    studio.entryIntent === "tune_active_doc" &&
    studio.switchedTemplateId === null &&
    !studio.isNewDraft
      ? studio.activeFilePath
      : null;

  const docIdentityKey = `${studio.draft.id}:${studio.entryIntent}:${studio.contentMode}:${studio.draftResetSeq}`;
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

  const isExemplarMode =
    studio.entryIntent === "from_exemplar" ||
    studio.entryIntent === "attach_exemplar";
  const dualCompareActive =
    isExemplarMode && Boolean(compareSourcePath?.trim());
  const emptyExemplarActive =
    studio.entryIntent === "from_exemplar" && !compareSourcePath?.trim();
  const beforeAfterTuneActive =
    studio.entryIntent === "tune_active_doc" && studio.compareBeforeActive;
  const beforeAfterBuiltinActive =
    studio.entryIntent === "browse_builtin" && !dualCompareActive;
  const beforeAfterActive = beforeAfterTuneActive || beforeAfterBuiltinActive;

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
    docKey: "studio-preview",
    initialAnchorBlockId:
      studio.entryIntent === "tune_active_doc"
        ? studio.initialAnchorBlockId
        : null,
    suspended: dualCompareActive || beforeAfterActive,
  });

  const extractionSourcePath = studio.sourceDocxPath?.trim()
    ? studio.sourceDocxPath.trim()
    : null;
  const isExtractionCompare =
    Boolean(extractionSourcePath) || studio.entryIntent === "from_exemplar";

  const handleChangeCompareSource = (nextPath: string | null) => {
    setCompareSourcePath(nextPath);
    if (nextPath) {
      if (isExtractionCompare) {
        studio.setSourceDocxPath(nextPath);
      }
      if (studio.entryIntent !== "from_exemplar") {
        studio.setEntryIntent("attach_exemplar");
      }
      studio.setCompareBeforeActive(false);
    } else {
      if (isExtractionCompare) {
        studio.setSourceDocxPath(undefined);
      }
      if (studio.entryIntent === "attach_exemplar") {
        studio.setEntryIntent(
          studio.isBuiltinDraft ? "browse_builtin" : "edit_saved_template"
        );
      }
    }
  };

  const zoning = useStudioZoning(extractionSourcePath);

  const dualCompare = useStudioDualCompare({
    sourceFilePath: dualCompareActive ? compareSourcePath : null,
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

  const compactViewport = isCompactDualViewport(windowWidth);

  const renderMainCanvas = () => {
    if (dualCompareActive) {
      return (
        <StudioDualComparePane
          compare={dualCompare}
          zoning={extractionSourcePath ? zoning : undefined}
        />
      );
    }

    if (emptyExemplarActive) {
      return (
        <div
          data-testid="studio-empty-exemplar-pane"
          className="flex-1 min-w-0 min-h-0 flex flex-col bg-[#F4F6F9]"
        >
          {compactViewport ? (
            <div className="px-3 pt-2.5 flex items-center justify-between gap-2 shrink-0">
              <span className="text-[11px] text-slate-500">
                窄屏切换视图 (视口小于 1280px)
              </span>
              <div
                data-testid="studio-empty-exemplar-toggle-btn"
                className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5"
              >
                <button
                  type="button"
                  onClick={() => setEmptyExemplarSide("a")}
                  aria-pressed={emptyExemplarSide === "a"}
                  className={`h-7 px-2.5 rounded-md text-[11px] font-medium cursor-pointer ${
                    emptyExemplarSide === "a"
                      ? "bg-blue-600 text-white"
                      : "text-slate-600"
                  }`}
                >
                  A 参考范文
                </button>
                <button
                  type="button"
                  onClick={() => setEmptyExemplarSide("b")}
                  aria-pressed={emptyExemplarSide === "b"}
                  className={`h-7 px-2.5 rounded-md text-[11px] font-medium cursor-pointer ${
                    emptyExemplarSide === "b"
                      ? "bg-blue-600 text-white"
                      : "text-slate-600"
                  }`}
                >
                  B 模板预览
                </button>
              </div>
            </div>
          ) : null}

          <div className="flex-1 min-h-0 flex gap-3 p-3">
            {!compactViewport || emptyExemplarSide === "a" ? (
              <div
                data-testid="studio-exemplar-empty-a"
                className="flex-1 min-w-0 rounded-xl border border-slate-200/90 bg-white flex flex-col items-center justify-center p-6 text-center"
              >
                <div className="w-11 h-11 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center mb-3">
                  <FileUp className="w-5 h-5" strokeWidth={1.5} />
                </div>
                <h3 className="text-[14px] font-semibold text-slate-900">
                  导入参考 Word 范文 (.docx)
                </h3>
                <p className="text-[12px] text-slate-500 max-w-xs mt-1.5 leading-relaxed">
                  选择一份参考 Word 范文作为对照基准，自动识别标题、正文与版式结构
                </p>
                <button
                  type="button"
                  onClick={() => void dualCompare.handlePickCompareSource()}
                  data-testid="studio-empty-exemplar-pick-btn"
                  className="mt-4 inline-flex items-center gap-1.5 h-9 px-4 rounded-lg bg-[#2563EB] text-white text-[12.5px] font-medium hover:bg-[#1D4ED8] transition-colors cursor-pointer"
                >
                  <FileUp className="w-4 h-4" strokeWidth={1.5} />
                  <span>选择参考 Word 范文</span>
                </button>
              </div>
            ) : null}

            {!compactViewport || emptyExemplarSide === "b" ? (
              <div className="flex-1 min-w-0 flex flex-col rounded-xl border border-slate-200/90 overflow-hidden bg-white">
                <TemplateStudioPreviewPane
                  contentMode={studio.contentMode}
                  onChangeContentMode={studio.setContentMode}
                  previewDoc={previewDoc}
                  draft={studio.draft}
                  docIdentityKey={docIdentityKey}
                  preview={preview}
                  hideDualCompareButton={true}
                />
              </div>
            ) : null}
          </div>
        </div>
      );
    }

    if (beforeAfterTuneActive) {
      return (
        <StudioBeforeAfterPane
          leftLabel="A 修改前"
          rightLabel="B 修改后"
          previewDoc={previewDoc}
          beforeStyle={studio.initialActiveStyle}
          afterStyle={studio.draft}
          odPath={previewOdPath}
          workspacePath={workspacePath}
          nativeTemplateId={studio.matchedDraftNativeTemplate?.id}
          nativeShellHash={studio.matchedDraftNativeTemplate?.shellHash}
          headingNumberingMode={
            studio.matchedDraftNativeTemplate?.doubleNumbering?.recommendedChoice
          }
          docIdentityKey={docIdentityKey}
          initialAnchorBlockId={studio.initialAnchorBlockId}
        />
      );
    }

    if (beforeAfterBuiltinActive) {
      return (
        <StudioBeforeAfterPane
          leftLabel="A 预设基准"
          rightLabel="B 模板预览"
          previewDoc={previewDoc}
          beforeStyle={studio.baseTemplate}
          afterStyle={studio.draft}
          workspacePath={workspacePath}
          docIdentityKey={docIdentityKey}
        />
      );
    }

    return (
      <TemplateStudioPreviewPane
        contentMode={studio.contentMode}
        onChangeContentMode={studio.setContentMode}
        previewDoc={previewDoc}
        draft={studio.draft}
        docIdentityKey={docIdentityKey}
        preview={preview}
        hideContentModeSwitch={studio.entryIntent === "tune_active_doc"}
        hideDualCompareButton={true}
      />
    );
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
          entryIntent={studio.entryIntent}
          draftName={studio.draft.name}
          isNewDraft={studio.isNewDraft}
          isDirtyDraft={studio.isDirtyDraft}
          hasStructuralChanges={studio.hasStructuralChanges}
          isBuiltinDraft={studio.isBuiltinDraft}
          isNativeMaster={Boolean(
            studio.matchedDraftNativeTemplate &&
              isNativeShellTemplateEntry(studio.matchedDraftNativeTemplate)
          )}
          hasFixedZoneLinkage={studio.hasFixedZoneStyleLinkage}
          validationError={studio.validationError}
          savingTemplate={studio.savingTemplate}
          importingDotx={studio.importingDotx}
          compareBeforeActive={studio.compareBeforeActive}
          inspectorOpen={inspectorOpen}
          sourceDocxPath={compareSourcePath ?? undefined}
          customTemplates={studio.dotxTemplates}
          activeTemplateId={studio.draft.id}
          canSelectCurrentDoc={studio.canSelectCurrentDoc}
          currentDocTitle={studio.activeFileName || studio.activeDoc.title}
          hasEmbeddedSnapshotOnly={studio.hasEmbeddedSnapshotOnly}
          embeddedSnapshotProfile={studio.templateSnapshot}
          onReturnToWorkspace={studio.requestReturnToWorkspace}
          onSelectCurrentDoc={studio.handleSelectCurrentDoc}
          onSelectProfile={studio.handleSelectProfile}
          onOpenLibraryManager={() => studio.setLibraryManagerOpen(true)}
          onToggleCompareBefore={() =>
            studio.setCompareBeforeActive((prev) => !prev)
          }
          onSwitchToMaster={studio.switchToMasterTemplate}
          onPickExemplar={() => void dualCompare.handlePickCompareSource()}
          onToggleInspector={() => setInspectorOpen((v) => !v)}
          onImportDotx={() => void studio.handleImportDotx()}
          onDuplicateDraft={studio.handleCreateBlankCustom}
          onOpenLeakAuditInspect={() => studio.setLeakAuditIntent("inspect")}
          onExportOdtpl={studio.requestExportOdtpl}
          onEditFixedZonesInWord={
            studio.matchedDraftNativeTemplate
              ? studio.handleEditFixedZonesInWord
              : undefined
          }
          onApplyToCurrentDoc={() => studio.requestSubmitAction("apply_doc")}
          onOpenSaveWorkflow={(postAction) =>
            studio.requestSubmitAction("save_template", postAction)
          }
          onPrimarySaveTemplate={() =>
            studio.requestSubmitAction(
              "save_template",
              studio.entryIntent !== "tune_active_doc"
                ? "save_and_create_od"
                : "save_only"
            )
          }
        />

        {studio.validationError ? (
          <div
            role="alert"
            className="px-4 py-1.5 bg-[#FDECEE] border-b border-[#F5C2C8] text-xs text-[#C2253A] flex items-center gap-2 shrink-0"
          >
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" strokeWidth={1.5} />
            <span>{studio.validationError}</span>
          </div>
        ) : null}

        <div className="flex-1 min-h-0 flex relative overflow-hidden">
          {renderMainCanvas()}

          {inspectorOpen ? (
            <aside
              data-testid="template-studio-inspector"
              className={
                isNarrowDrawer
                  ? "fixed top-12 right-0 bottom-0 z-10 w-[396px] max-w-[92vw] bg-white border-l border-[rgba(15,23,42,0.08)] shadow-[-8px_0_24px_-8px_rgba(15,23,42,0.16)] flex flex-col overflow-hidden"
                  : "w-[396px] shrink-0 bg-white border-l border-[rgba(15,23,42,0.08)] flex flex-col overflow-hidden"
              }
            >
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

              <div className="flex-1 overflow-y-auto px-4 py-4">
                {studio.tab === "typography" ? (
                  <TypographyTab
                    draft={studio.draft}
                    role={studio.role}
                    templateColors={studio.templateColors}
                    onRoleChange={studio.setRole}
                    onUpdateSpec={studio.updateSpec}
                  />
                ) : null}

                {studio.tab === "page" ? (
                  <PageAndHeaderTab
                    draft={studio.draft}
                    onChangeDraft={studio.setDraft}
                    headerFooterLock={studio.headerFooterLock}
                    onEditFixedZonesInWord={
                      studio.matchedDraftNativeTemplate
                        ? studio.handleEditFixedZonesInWord
                        : undefined
                    }
                    showOutlineSkeleton={studio.entryIntent !== "tune_active_doc"}
                    skeletonBlocks={studio.draftSkeletonBlocks}
                    onChangeSkeletonBlocks={studio.setDraftSkeletonBlocks}
                    activeDocumentBlocks={studio.activeDoc.blocks}
                  />
                ) : null}

                {studio.tab === "numbering" ? (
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
                ) : null}

                {studio.tab === "mapping" ? (
                  <StudioWordExtractPanel
                    baseProfile={studio.baseTemplate}
                    initialSourceDocxPath={studio.sourceDocxPath}
                    onApplyExtractedDraft={studio.handleApplyExtractedDraft}
                  />
                ) : null}

                {studio.tab === "fields" ? (
                  <StudioFixedZoneFieldsPanel
                    fieldsState={fixedZoneFields}
                    onEditFixedZonesInWord={
                      studio.matchedDraftNativeTemplate
                        ? studio.handleEditFixedZonesInWord
                        : undefined
                    }
                  />
                ) : null}
              </div>
            </aside>
          ) : null}
        </div>
      </div>

      <TemplateLibraryManagerModal
        open={studio.libraryManagerOpen}
        onClose={() => studio.setLibraryManagerOpen(false)}
        customTemplates={studio.dotxTemplates}
        activeTemplateId={studio.draft.id}
        entryIntent={studio.entryIntent}
        isDirtyDraft={studio.isDirtyDraft}
        activeEditCopySession={studio.activeEditCopySession}
        busyAction={
          studio.savingTemplate ||
          studio.importingDotx ||
          Boolean(studio.deletingId)
        }
        onEditCustomTemplate={(entry) =>
          studio.handleSelectProfile(entry.profile, {
            intent: "edit_saved_template",
            skeletonBlocks: entry.skeleton?.blocks,
            snippets: entry.snippets,
          })
        }
        onEditBuiltinProfile={(profile) =>
          studio.handleSelectProfile(profile, {
            intent: "browse_builtin",
          })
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
        onDeleteCustomTemplate={(entry) =>
          studio.handleDeleteDotxTemplate(entry.id)
        }
        onImportTemplate={() => studio.handleImportDotx().then(() => undefined)}
        onExportOdtpl={(entry) =>
          studio.handleExportLibraryEntryOdtpl(entry).then(() => undefined)
        }
        onReloadUpgradeDiff={() => studio.handleReloadLibraryUpgradeDiff()}
      />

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
        entry={studio.pendingDoubleNumbering}
        onCancel={studio.clearPendingDoubleNumbering}
        onChoose={(id, mode) =>
          void studio.resolveDoubleNumberingChoice(id, mode)
        }
      />
    </>
  );
}
