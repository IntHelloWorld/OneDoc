import { useEffect, useMemo, useState } from "react";
import { AlertTriangle, FileUp } from "lucide-react";
import {
  isCompactDualViewport,
  type StudioActiveSegment,
} from "../../lib/pdf/dualCompareSync";
import { useAppStore } from "../../store/useAppStore";
import { getModalStackDepth } from "../common/ModalDialog";
import { DotxDoubleNumberingDialog } from "./DotxDoubleNumberingDialog";
import { HeadingMigrationDialog } from "./HeadingMigrationDialog";
import { StudioBeforeAfterPane } from "./StudioBeforeAfterPane";
import { StudioDualComparePane } from "./StudioDualComparePane";
import { StudioInspectorPanel } from "./StudioInspectorPanel";
import { StudioModeBConfirmModal } from "./StudioModeBConfirmModal";
import { StudioUnsavedExitDialog } from "./StudioUnsavedExitDialog";
import { StudioVerticalTrackRail } from "./StudioVerticalTrackRail";
import type { StudioHeaderFooterSectionSummary } from "./studioTrackModel";
import { mergeExemplarPoolQuickClaims } from "./studioDraftDerived";
import { isNativeShellTemplateEntry } from "./styleStudioHelpers";
import {
  STUDIO_MICRO_SAMPLE_BADGE,
  STUDIO_PREVIEW_SPECIMEN_WATERMARK,
  buildStudioPreviewDocument,
  buildTuneActiveDocPreview,
  resolveSpecimenTargetBlockId,
} from "./studioPreviewDoc";
import { TemplateLeakAuditModal } from "./TemplateLeakAuditModal";
import { TemplateLibraryManagerModal } from "./TemplateLibraryManagerModal";
import { TemplateStudioPreviewPane } from "./TemplateStudioPreviewPane";
import { TemplateStudioTopBar } from "./TemplateStudioTopBar";
import { useStudioDualCompare } from "./useStudioDualCompare";
import { useStudioFixedZoneFields } from "./useStudioFixedZoneFields";
import { useStudioTruthPreview } from "./useStudioTruthPreview";
import { useStudioZoning } from "./useStudioZoning";
import { useStyleStudioDraft } from "./useStyleStudioDraft";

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
  const [numberingGroupExpanded, setNumberingGroupExpanded] = useState(false);
  const [savedFocusedSegment, setSavedFocusedSegment] =
    useState<StudioActiveSegment | null>(null);
  const [focusedHeaderSection, setFocusedHeaderSection] = useState<
    StudioHeaderFooterSectionSummary | null
  >(null);

  useEffect(() => {
    setCompareSourcePath(studio.sourceDocxPath || null);
    setSavedFocusedSegment(null);
    setFocusedHeaderSection(null);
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
  const isGlobalTab = studio.tab === "global";
  const previewVariant = isGlobalTab ? "specimen" : "compact";

  const tunePreview = useMemo(() => {
    if (!useRealActiveDocument) return null;
    return buildTuneActiveDocPreview(studio.activeDoc, {
      profile: studio.draft,
      activeRole: studio.role,
      isGlobalTab,
      numberingFocused: numberingGroupExpanded,
    });
  }, [
    useRealActiveDocument,
    studio.activeDoc,
    studio.draft,
    studio.role,
    isGlobalTab,
    numberingGroupExpanded,
  ]);

  const previewDoc = useMemo(() => {
    if (tunePreview) return tunePreview.doc;
    if (studio.entryIntent === "tune_active_doc") {
      return studio.activeDoc;
    }
    return buildStudioPreviewDocument({
      variant: previewVariant,
      profile: studio.draft,
      skeletonBlocks: studio.draftSkeletonBlocks,
      hasFixedZones: hasNativeFixedZones,
    });
  }, [
    tunePreview,
    studio.entryIntent,
    studio.activeDoc,
    previewVariant,
    studio.draft,
    studio.draftSkeletonBlocks,
    hasNativeFixedZones,
  ]);

  const specimenWatermark = useMemo(() => {
    if (!isGlobalTab) return null;
    if (studio.entryIntent === "tune_active_doc") {
      return tunePreview?.hasMicroSample ? STUDIO_MICRO_SAMPLE_BADGE : null;
    }
    return STUDIO_PREVIEW_SPECIMEN_WATERMARK;
  }, [isGlobalTab, studio.entryIntent, tunePreview?.hasMicroSample]);

  const highlightedBlockId = useMemo(() => {
    if (!isGlobalTab) return null;
    if (tunePreview) return tunePreview.targetBlockId;
    return resolveSpecimenTargetBlockId(
      previewDoc.blocks,
      studio.role,
      numberingGroupExpanded
    );
  }, [isGlobalTab, tunePreview, previewDoc.blocks, studio.role, numberingGroupExpanded]);

  const microSampleBlockIds = tunePreview?.microSampleBlockIds ?? [];

  const previewOdPath =
    studio.activeFileKind === "od" &&
    studio.entryIntent === "tune_active_doc" &&
    studio.switchedTemplateId === null &&
    !studio.isNewDraft
      ? studio.activeFilePath
      : null;

  const docIdentityKey = `${studio.draft.id}:${studio.entryIntent}:${studio.draftResetSeq}`;
  const targetCacheKey = useMemo(
    () =>
      `${docIdentityKey}:${previewVariant}:${studio.matchedDraftNativeTemplate?.shellHash ?? "pure"}:${previewOdPath ?? "ephemeral"}:${JSON.stringify(studio.draft)}:${JSON.stringify(previewDoc.blocks)}`,
    [
      docIdentityKey,
      previewVariant,
      studio.matchedDraftNativeTemplate?.shellHash,
      previewOdPath,
      studio.draft,
      previewDoc.blocks,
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
    active: studio.tab === "segment" && studio.entryIntent !== "browse_builtin",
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

  // Context Guard: clicking any segment/header in rail or preview NEVER switches away from 全局样式.
  const handleSelectRailSegment = (segment: StudioActiveSegment) => {
    setFocusedHeaderSection(null);
    if (dualCompareActive) {
      dualCompare.selectSegment(segment);
    } else {
      setSavedFocusedSegment(segment);
      const anchorId = segment.sourceAnchorId ?? segment.draftBlockId;
      if (anchorId) {
        preview.pdfSurfaceRef.current?.scrollToBlock(anchorId, {
          behavior: "smooth",
          align: "center",
        });
      }
    }
  };

  const handleSelectHeaderSection = (
    section: StudioHeaderFooterSectionSummary
  ) => {
    setFocusedHeaderSection(section);
    if (dualCompareActive && section.anchorBlockId) {
      dualCompare.jumpToSourceAnchor(section.anchorBlockId);
    }
  };

  const compactViewport = isCompactDualViewport(windowWidth);
  const showTrackRail = studio.entryIntent !== "tune_active_doc";
  const currentActiveSegment = dualCompareActive
    ? dualCompare.activeSegment
    : savedFocusedSegment;
  const effectiveExemplarPool = useMemo(
    () =>
      mergeExemplarPoolQuickClaims(
        dualCompare.session?.exemplarStylePool,
        studio.quickClaimOverrides
      ),
    [dualCompare.session?.exemplarStylePool, studio.quickClaimOverrides]
  );

  const renderMainCanvas = () => {
    if (dualCompareActive) {
      return (
        <StudioDualComparePane
          compare={dualCompare}
          specimenWatermark={specimenWatermark}
          activeRole={studio.role}
          numberingFocused={numberingGroupExpanded}
          isGlobalTab={isGlobalTab}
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
                  previewDoc={previewDoc}
                  draft={studio.draft}
                  docIdentityKey={docIdentityKey}
                  preview={preview}
                  specimenWatermark={specimenWatermark}
                  highlightedBlockId={highlightedBlockId}
                  microSampleBlockIds={microSampleBlockIds}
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
          specimenWatermark={specimenWatermark}
          highlightedBlockId={highlightedBlockId}
          microSampleBlockIds={microSampleBlockIds}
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
          specimenWatermark={specimenWatermark}
          highlightedBlockId={highlightedBlockId}
          microSampleBlockIds={microSampleBlockIds}
        />
      );
    }

    return (
      <TemplateStudioPreviewPane
        previewDoc={previewDoc}
        draft={studio.draft}
        docIdentityKey={docIdentityKey}
        preview={preview}
        specimenWatermark={specimenWatermark}
        highlightedBlockId={highlightedBlockId}
        microSampleBlockIds={microSampleBlockIds}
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
          onOpenLeakAuditInspect={studio.openLeakAuditInspect}
          onExportOdtpl={() => void studio.requestExportOdtpl()}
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
          <StudioVerticalTrackRail
            windowWidth={windowWidth}
            visible={showTrackRail}
            zoning={extractionSourcePath ? zoning : undefined}
            leftLayoutMap={dualCompare.leftLayoutMap}
            leftPages={dualCompare.leftPages}
            activeSegment={currentActiveSegment}
            focusedHeaderSection={focusedHeaderSection?.sectionIndex ?? null}
            fixedZoneView={fixedZoneFields.view}
            headerFooter={studio.draft.headerFooter}
            headerFooterLock={studio.headerFooterLock}
            matchedTemplate={studio.matchedDraftNativeTemplate}
            skeletonBlocks={studio.draftSkeletonBlocks}
            onSelectSegment={handleSelectRailSegment}
            onSelectHeaderSection={handleSelectHeaderSection}
            onJumpToAnchor={dualCompare.jumpToSourceAnchor}
          />

          {renderMainCanvas()}

          {inspectorOpen ? (
            <StudioInspectorPanel
              isNarrowDrawer={isNarrowDrawer}
              tab={studio.tab}
              onChangeTab={studio.setTab}
              entryIntent={studio.entryIntent}
              draft={studio.draft}
              baseTemplate={studio.baseTemplate}
              onChangeDraft={studio.setDraft}
              overrideCount={studio.overrideCount}
              overrideTooltip={studio.overrideTooltip}
              canResetToBase={studio.canResetToBase}
              onResetToTemplateDefault={studio.handleResetToTemplateDefault}
              role={studio.role}
              onRoleChange={studio.setRole}
              templateColors={studio.templateColors}
              onUpdateSpec={studio.updateSpec}
              exemplarStylePool={effectiveExemplarPool}
              draftRoleMap={studio.draftRoleMap}
              onQuickClaimRoleSource={(claimRole, sourceId) =>
                studio.handleQuickClaimRoleSource(
                  claimRole,
                  sourceId,
                  effectiveExemplarPool
                )
              }
              onPickExemplar={() => void dualCompare.handlePickCompareSource()}
              headerFooterLock={studio.headerFooterLock}
              matchedNativeTemplate={studio.matchedDraftNativeTemplate}
              onEditFixedZonesInWord={studio.handleEditFixedZonesInWord}
              draftSkeletonBlocks={studio.draftSkeletonBlocks}
              onChangeSkeletonBlocks={studio.setDraftSkeletonBlocks}
              activeDoc={studio.activeDoc}
              activeFileName={studio.activeFileName}
              draftResetSeq={studio.draftResetSeq}
              sampleOutlineNumbers={studio.sampleOutlineNumbers}
              migrationPromptMeta={studio.migrationPromptMeta}
              headingMigrationChoice={studio.headingMigrationChoice}
              onHeadingMigrationChoiceChange={studio.setHeadingMigrationChoice}
              onUpdateNumbering={studio.updateNumbering}
              onToggleNumberingEnabled={studio.handleToggleNumberingEnabled}
              onSelectNumberingScheme={studio.handleSelectNumberingScheme}
              onToggleLevelParticipate={studio.handleToggleLevelParticipate}
              onAddUnnumberedTitles={studio.handleAddUnnumberedTitles}
              onRemoveUnnumberedTitle={studio.handleRemoveUnnumberedTitle}
              onResetUnnumberedTitles={studio.handleResetUnnumberedTitles}
              zoning={extractionSourcePath ? zoning : undefined}
              activeSegment={currentActiveSegment}
              focusedHeaderSection={focusedHeaderSection}
              fixedZoneFields={fixedZoneFields}
              onNumberingExpandedChange={setNumberingGroupExpanded}
            />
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
        busyAction={studio.savingTemplate || studio.importingDotx || Boolean(studio.deletingId)}
        onEditCustomTemplate={(entry) =>
          studio.handleSelectProfile(entry.profile, { intent: "edit_saved_template", skeletonBlocks: entry.skeleton?.blocks, snippets: entry.snippets })
        }
        onEditBuiltinProfile={(profile) =>
          studio.handleSelectProfile(profile, { intent: "browse_builtin" })
        }
        onDuplicateCustomTemplate={(entry) => studio.handleDuplicateLibraryTemplate(entry).then(() => undefined)}
        onDuplicateBuiltinProfile={(profile) => studio.handleDuplicateBuiltinProfile(profile).then(() => undefined)}
        onRenameCustomTemplate={(entry, nextName) => studio.handleRenameLibraryTemplate(entry, nextName).then(() => undefined)}
        onDeleteCustomTemplate={(entry) => studio.handleDeleteDotxTemplate(entry.id)}
        onImportTemplate={() => studio.handleImportDotx().then(() => undefined)}
        onExportOdtpl={(entry) => studio.handleExportLibraryEntryOdtpl(entry).then(() => undefined)}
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
        skeletonBlocks={studio.draftSkeletonBlocks}
        snippets={studio.draftSnippets}
        hasStructuralChanges={studio.hasStructuralChanges}
        isBuiltinSource={studio.isBuiltinDraft}
        isNewDraft={studio.isNewDraft}
        canUpgradeCurrentDoc={studio.canUpgradeCurrentDoc}
        activeOdPath={studio.activeFileKind === "od" && studio.activeFilePath ? studio.activeFilePath : undefined}
        sourceNativeTemplateId={studio.matchedDraftNativeTemplate?.id}
        sourceNativeShellHash={studio.matchedDraftNativeTemplate?.shellHash}
        sourceFilePath={extractionSourcePath ?? undefined}
        studioSessionId={extractionSourcePath ? dualCompare.session?.sessionId : undefined}
        zoneSelection={extractionSourcePath ? zoning.zoneSelection : undefined}
        savePostAction={studio.savePostAction}
        nextDocOverrides={studio.nextDocOverrides}
        defaultApplyToLibrary={true}
        defaultUpgradeCurrentDoc={studio.canUpgradeCurrentDoc && studio.entryIntent === "tune_active_doc" && !studio.hasStructuralChanges}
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
        onChoose={(id, mode) => void studio.resolveDoubleNumberingChoice(id, mode)}
      />
    </>
  );
}
