import { useEffect, useMemo, useState } from "react";
import { AlertTriangle } from "lucide-react";
import {
  isCompactDualViewport,
  type StudioActiveSegment,
} from "../../lib/pdf/dualCompareSync";
import { useAppStore } from "../../store/useAppStore";
import { getModalStackDepth } from "../common/ModalDialog";
import { BatchStyleClaimModal } from "./BatchStyleClaimModal";
import { DotxDoubleNumberingDialog } from "./DotxDoubleNumberingDialog";
import { HeadingMigrationDialog } from "./HeadingMigrationDialog";
import { StudioBeforeAfterPane } from "./StudioBeforeAfterPane";
import { StudioDualComparePane } from "./StudioDualComparePane";
import { StudioEmptyExemplarPane } from "./StudioEmptyExemplarPane";
import { StudioInspectorPanel } from "./StudioInspectorPanel";
import { StudioModeBConfirmModal } from "./StudioModeBConfirmModal";
import { StudioNetBudgetBanner } from "./StudioNetBudgetBanner";
import { StudioStyleClaimBanner } from "./StudioStyleClaimBanner";
import { StudioUnsavedExitDialog } from "./StudioUnsavedExitDialog";
import { StudioVerticalTrackRail } from "./StudioVerticalTrackRail";
import type { StudioHeaderFooterSectionSummary } from "./studioTrackModel";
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
import { useBuiltinExemplarCompare } from "./useBuiltinExemplarCompare";
import { useStudioDualCompare } from "./useStudioDualCompare";
import { useStudioFixedZoneFields } from "./useStudioFixedZoneFields";
import { useStudioNetBudget } from "./useStudioNetBudget";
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
  const [pendingStyleOnlyImport, setPendingStyleOnlyImport] = useState(false);
  const [fixedZoneRevision, setFixedZoneRevision] = useState(0);
  const [numberingGroupExpanded, setNumberingGroupExpanded] = useState(false);
  const [savedFocusedSegment, setSavedFocusedSegment] =
    useState<StudioActiveSegment | null>(null);
  const [focusedHeaderSection, setFocusedHeaderSection] = useState<
    StudioHeaderFooterSectionSummary | null
  >(null);

  const builtinExemplar = useBuiltinExemplarCompare({
    entryIntent: studio.entryIntent,
    draftId: studio.draft.id,
    isBuiltinDraft: studio.isBuiltinDraft,
  });

  useEffect(() => {
    setCompareSourcePath(studio.sourceDocxPath || null);
    setSavedFocusedSegment(null);
    setFocusedHeaderSection(null);
    builtinExemplar.resetBuiltinExemplarDismissed();
    if (!studio.sourceDocxPath?.trim()) {
      setPendingStyleOnlyImport(false);
    }
  }, [studio.sourceDocxPath, studio.draft.id, builtinExemplar.resetBuiltinExemplarDismissed]);

  useEffect(() => {
    setPendingStyleOnlyImport(false);
  }, [studio.draft.id]);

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

  useEffect(() => {
    if (!studio.canUndoBatchClaim) return;
    const onUndoKeyDown = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.key.toLowerCase() !== "z") return;
      if (getModalStackDepth() > 0) return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      if (tag === "input" || tag === "textarea" || tag === "select" || target?.isContentEditable) return;
      e.preventDefault();
      studio.undoBatchClaim();
    };
    window.addEventListener("keydown", onUndoKeyDown);
    return () => window.removeEventListener("keydown", onUndoKeyDown);
  }, [studio.canUndoBatchClaim, studio.undoBatchClaim]);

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
  const isBuiltinCompare =
    studio.entryIntent === "browse_builtin" &&
    Boolean(builtinExemplar.builtinExemplarPath?.trim());
  const effectiveComparePath = isExemplarMode
    ? compareSourcePath?.trim() || null
    : isBuiltinCompare
      ? builtinExemplar.builtinExemplarPath
      : null;
  const dualCompareActive = Boolean(effectiveComparePath);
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
    headingNumberingMode: studio.effectiveHeadingNumberingMode,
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
    : isBuiltinCompare
      ? builtinExemplar.builtinExemplarPath
      : null;
  const isExtractionCompare =
    Boolean(extractionSourcePath) || studio.entryIntent === "from_exemplar";

  const handleChangeCompareSource = (nextPath: string | null) => {
    setCompareSourcePath(nextPath);
    if (nextPath) {
      builtinExemplar.resetBuiltinExemplarDismissed();
      if (isExtractionCompare) {
        studio.setSourceDocxPath(nextPath);
      }
      if (studio.entryIntent !== "from_exemplar") {
        studio.setEntryIntent("attach_exemplar");
      }
      studio.setCompareBeforeActive(false);
    } else {
      setPendingStyleOnlyImport(false);
      if (studio.entryIntent === "browse_builtin") {
        builtinExemplar.dismissBuiltinExemplar();
      }
      if (isExtractionCompare && studio.entryIntent !== "browse_builtin") {
        studio.setSourceDocxPath(undefined);
      }
      if (studio.entryIntent === "attach_exemplar") {
        studio.setEntryIntent(
          studio.isBuiltinDraft ? "browse_builtin" : "edit_saved_template"
        );
      }
    }
  };

  const zoning = useStudioZoning(extractionSourcePath, {
    initialStyleOnly: pendingStyleOnlyImport,
  });

  const dualCompare = useStudioDualCompare({
    sourceFilePath: dualCompareActive ? effectiveComparePath : null,
    onChangeSourceFilePath: handleChangeCompareSource,
    effectiveDraft: studio.draft,
    roleMap: studio.draftRoleMap,
    headingNumberingMode: studio.effectiveHeadingNumberingMode,
    renderEnginePreference: preview.renderEnginePreference,
    windowWidth,
    zoneSelection: extractionSourcePath ? zoning.zoneSelection : undefined,
    structureReport: extractionSourcePath ? zoning.report : null,
    fixedZoneRevision,
  });

  const fixedZoneFields = useStudioFixedZoneFields({
    active:
      studio.tab === "segment" &&
      (studio.entryIntent !== "browse_builtin" || isBuiltinCompare),
    studioMode: studio.studioMode,
    sessionId: extractionSourcePath ? dualCompare.session?.sessionId : undefined,
    sourceFilePath: extractionSourcePath,
    zoneSelection: extractionSourcePath ? zoning.zoneSelection : undefined,
    templateId:
      !studio.isNewDraft && !studio.isBuiltinDraft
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

  const netBudget = useStudioNetBudget({
    active: Boolean(
      extractionSourcePath?.trim() ||
        (!studio.isNewDraft &&
          !studio.isBuiltinDraft &&
          studio.matchedDraftNativeTemplate)
    ),
    sessionId: extractionSourcePath ? dualCompare.session?.sessionId : undefined,
    sourceFilePath: extractionSourcePath,
    templateId:
      !extractionSourcePath &&
      !studio.isNewDraft &&
      !studio.isBuiltinDraft
        ? studio.matchedDraftNativeTemplate?.id
        : undefined,
    zoneSelection: extractionSourcePath ? zoning.zoneSelection : undefined,
    skeletonBlocks: studio.draftSkeletonBlocks,
    fixedZoneRevision,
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

  useEffect(() => {
    studio.setExemplarSession(dualCompare.session);
  }, [dualCompare.session, studio.setExemplarSession]);

  const sourceFileName = extractionSourcePath
    ? extractionSourcePath.split(/[\\/]/).pop() || extractionSourcePath
    : undefined;

  const renderMainCanvas = () => {
    if (dualCompareActive) {
      return (
        <StudioDualComparePane
          compare={dualCompare}
          zoning={extractionSourcePath ? zoning : undefined}
          specimenWatermark={specimenWatermark}
          activeRole={studio.role}
          numberingFocused={numberingGroupExpanded}
          isGlobalTab={isGlobalTab}
        />
      );
    }

    if (emptyExemplarActive) {
      return (
        <StudioEmptyExemplarPane
          compactViewport={compactViewport}
          emptyExemplarSide={emptyExemplarSide}
          onChangeSide={setEmptyExemplarSide}
          onPickCompareSource={() => void dualCompare.handlePickCompareSource()}
          styleOnlyOnImport={pendingStyleOnlyImport}
          onChangeStyleOnlyOnImport={setPendingStyleOnlyImport}
          previewDoc={previewDoc}
          draft={studio.draft}
          docIdentityKey={docIdentityKey}
          preview={preview}
          specimenWatermark={specimenWatermark}
          highlightedBlockId={highlightedBlockId}
          microSampleBlockIds={microSampleBlockIds}
        />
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
          headingNumberingMode={studio.effectiveHeadingNumberingMode}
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
          hasZoningReport={Boolean(extractionSourcePath && zoning.report)}
          styleOnly={zoning.styleOnly}
          validationError={studio.validationError}
          savingTemplate={studio.savingTemplate}
          importingDotx={studio.importingDotx}
          compareBeforeActive={studio.compareBeforeActive}
          inspectorOpen={inspectorOpen}
          sourceDocxPath={effectiveComparePath ?? undefined}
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
          onToggleStyleOnly={() => zoning.toggleStyleOnly()}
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

        <StudioStyleClaimBanner
          visible={studio.showClaimBanner}
          stats={studio.summaryStats}
          doubleNumberingStatus={studio.doubleNumberingState.status}
          canUndo={studio.canUndoBatchClaim}
          onOpenBatchClaim={() => studio.setBatchClaimModalOpen(true)}
          onUndoBatchClaim={() => {
            studio.undoBatchClaim();
          }}
          onDismiss={studio.dismissClaimBanner}
        />

        <StudioNetBudgetBanner report={netBudget.report} />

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
              exemplarStylePool={studio.effectiveExemplarPool}
              draftRoleMap={studio.draftRoleMap}
              onQuickClaimRoleSource={(claimRole, sourceId) =>
                studio.quickClaimRoleSource(
                  claimRole,
                  sourceId,
                  studio.effectiveExemplarPool
                )
              }
              onOpenBatchClaim={
                studio.effectiveExemplarPool || studio.doubleNumberingState.report
                  ? () => studio.setBatchClaimModalOpen(true)
                  : undefined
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
        headingNumberingMode={studio.effectiveHeadingNumberingMode}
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
            : studio.effectiveExemplarPool ||
                studio.pendingDoubleNumbering?.doubleNumbering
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
    </>
  );
}
