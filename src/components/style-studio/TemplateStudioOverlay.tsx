import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle } from "lucide-react";
import {
  isCompactDualViewport,
  type StudioActiveSegment,
} from "../../lib/pdf/dualCompareSync";
import { useAppStore } from "../../store/useAppStore";
import type { FixedZoneReloadFieldItem } from "../../types/style";
import type { StudioZoneSelection } from "../../types/studioCompare";
import { getModalStackDepth } from "../common/ModalDialog";
import { StudioEditCopyBanner } from "./FixedZoneReloadDiffModal";
import { StudioAttachAlignmentBanner } from "./StudioAttachAlignmentBanner";
import { StudioBeforeAfterPane } from "./StudioBeforeAfterPane";
import { StudioDualComparePane } from "./StudioDualComparePane";
import { StudioEmptyExemplarPane } from "./StudioEmptyExemplarPane";
import { StudioInspectorPanel } from "./StudioInspectorPanel";
import { StudioNetBudgetBanner } from "./StudioNetBudgetBanner";
import { StudioOverlayModals } from "./StudioOverlayModals";
import { StudioStyleClaimBanner } from "./StudioStyleClaimBanner";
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
import { TemplateStudioPreviewPane } from "./TemplateStudioPreviewPane";
import { TemplateStudioTopBar } from "./TemplateStudioTopBar";
import { useBuiltinExemplarCompare } from "./useBuiltinExemplarCompare";
import { useStudioAttachExemplar } from "./useStudioAttachExemplar";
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
  const [reloadModalDismissed, setReloadModalDismissed] = useState(false);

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
  }, [
    studio.sourceDocxPath,
    studio.draft.id,
    builtinExemplar.resetBuiltinExemplarDismissed,
  ]);

  useEffect(() => {
    setPendingStyleOnlyImport(false);
    studio.setLocatedReloadTarget(null);
  }, [studio.draft.id, studio.setLocatedReloadTarget]);

  useEffect(() => {
    if (studio.pendingTemplateReloadDiff) {
      setReloadModalDismissed(false);
    }
  }, [studio.pendingTemplateReloadDiff]);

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

  const useRealActiveDocument = studio.entryIntent === "tune_active_doc" && studio.activeFileKind === "od";
  const isGlobalTab = studio.tab === "global";
  const previewVariant = isGlobalTab ? "specimen" : "compact";

  const tunePreview = useMemo(
    () =>
      useRealActiveDocument
        ? buildTuneActiveDocPreview(studio.activeDoc, {
            profile: studio.draft,
            activeRole: studio.role,
            isGlobalTab,
            numberingFocused: numberingGroupExpanded,
          })
        : null,
    [useRealActiveDocument, studio.activeDoc, studio.draft, studio.role, isGlobalTab, numberingGroupExpanded]
  );

  const previewDoc = useMemo(() => {
    if (tunePreview) return tunePreview.doc;
    if (studio.entryIntent === "tune_active_doc") return studio.activeDoc;
    return buildStudioPreviewDocument({
      variant: previewVariant,
      profile: studio.draft,
      skeletonBlocks: studio.draftSkeletonBlocks,
      hasFixedZones: hasNativeFixedZones,
    });
  }, [tunePreview, studio.entryIntent, studio.activeDoc, previewVariant, studio.draft, studio.draftSkeletonBlocks, hasNativeFixedZones]);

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
    return resolveSpecimenTargetBlockId(previewDoc.blocks, studio.role, numberingGroupExpanded);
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
    [docIdentityKey, previewVariant, studio.matchedDraftNativeTemplate?.shellHash, previewOdPath, studio.draft, previewDoc.blocks]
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

  const zoningBridgeRef = useRef<((z: StudioZoneSelection | null | undefined) => void) | null>(
    null
  );

  const attachExemplar = useStudioAttachExemplar({
    draftId: studio.draft.id,
    entryIntent: studio.entryIntent,
    isBuiltinDraft: studio.isBuiltinDraft,
    templateId:
      !studio.isNewDraft && !studio.isBuiltinDraft
        ? studio.matchedDraftNativeTemplate?.id ?? studio.draft.id
        : undefined,
    expectedShellHash: studio.matchedDraftNativeTemplate?.shellHash,
    matchedFields: studio.matchedDraftNativeTemplate?.fields,
    draft: studio.draft,
    manualOverridePointers: studio.manualOverridePointers,
    extractionSourcePath,
    onSetCompareSourcePath: setCompareSourcePath,
    onSetSourceDocxPath: studio.setSourceDocxPath,
    onSetEntryIntent: studio.setEntryIntent,
    onSetCompareBeforeActive: studio.setCompareBeforeActive,
    onSetAttachAlignStatus: studio.setAttachAlignStatus,
    onResetPendingStyleOnly: () => setPendingStyleOnlyImport(false),
    onResetBuiltinDismissed: builtinExemplar.resetBuiltinExemplarDismissed,
    onDismissBuiltinExemplar: builtinExemplar.dismissBuiltinExemplar,
    onApplySuggestedZoneNow: (z) => zoningBridgeRef.current?.(z),
  });

  const zoning = useStudioZoning(extractionSourcePath, {
    initialStyleOnly: pendingStyleOnlyImport,
    suggestedZoneSelection: attachExemplar.pendingSuggestedZone,
  });
  zoningBridgeRef.current = zoning.applySuggestedZone;

  const dualCompare = useStudioDualCompare({
    sourceFilePath: dualCompareActive ? effectiveComparePath : null,
    onChangeSourceFilePath: attachExemplar.handleChangeCompareSource,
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
      (studio.tab === "segment" &&
        (studio.entryIntent !== "browse_builtin" || isBuiltinCompare)) ||
      Boolean(studio.activeEditCopySession || studio.pendingTemplateReloadDiff),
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

  useEffect(() => {
    attachExemplar.syncKnownFieldKeys(fixedZoneFields.view?.fields);
  }, [fixedZoneFields.view, attachExemplar.syncKnownFieldKeys]);

  const handleLocateReloadItem = useCallback(
    (item: FixedZoneReloadFieldItem) => {
      setInspectorOpen(true);
      studio.setTab("segment");
      studio.setLocatedReloadTarget(item);
      setReloadModalDismissed(true);
    },
    [studio]
  );

  const handleConfirmStudioReload = useCallback(
    async (resolutions: Record<string, "override" | "template">) => {
      await studio.handleConfirmStudioReloadDiff(resolutions);
      setFixedZoneRevision((n) => n + 1);
      await fixedZoneFields.reloadView();
    },
    [studio, fixedZoneFields]
  );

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
    fixedZoneFields.focusHfScope(null);
    if (dualCompareActive) {
      dualCompare.selectSegment(segment);
      return;
    }
    setSavedFocusedSegment(segment);
    const anchorId = segment.sourceAnchorId ?? segment.draftBlockId;
    if (anchorId) preview.pdfSurfaceRef.current?.scrollToBlock(anchorId, { behavior: "smooth", align: "center" });
  };

  const handleSelectHeaderSection = (section: StudioHeaderFooterSectionSummary) => {
    setFocusedHeaderSection(section);
    if (fixedZoneFields.view?.hfScopes?.some((s) => s.sectionIndex === section.sectionIndex)) {
      fixedZoneFields.focusHfScope({ sectionIndex: section.sectionIndex });
    }
    if (dualCompareActive && section.anchorBlockId) dualCompare.jumpToSourceAnchor(section.anchorBlockId);
  };

  const compactViewport = isCompactDualViewport(windowWidth);
  const showTrackRail = studio.entryIntent !== "tune_active_doc";
  const currentActiveSegment = dualCompareActive ? dualCompare.activeSegment : savedFocusedSegment;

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
          onSelectTargetAnchor={(anchorId, meta) => fixedZoneFields.handlePaneATargetClick(anchorId, meta, { segments: zoning.segments, selectSegment: dualCompare.selectSegment, onFocusHeaderSection: setFocusedHeaderSection })}
        />
      );
    }

    if (emptyExemplarActive) {
      return (
        <StudioEmptyExemplarPane
          compactViewport={compactViewport}
          emptyExemplarSide={emptyExemplarSide}
          onChangeSide={setEmptyExemplarSide}
          onPickCompareSource={() => void attachExemplar.pickAndAttachExemplar()}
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
          onPickExemplar={() => void attachExemplar.pickAndAttachExemplar()}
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

        <StudioAttachAlignmentBanner
          visible={attachExemplar.showBanner}
          report={attachExemplar.alignReport}
          aligning={attachExemplar.aligning}
          error={attachExemplar.alignError}
          sourceFilePath={effectiveComparePath}
          hasPool={Boolean(studio.rawPool?.cards.length)}
          onOpenBatchClaim={() => studio.setBatchClaimModalOpen(true)}
          onDetachExemplar={attachExemplar.detachExemplar}
          onDismiss={attachExemplar.dismissBanner}
        />

        <StudioEditCopyBanner
          session={studio.activeEditCopySession}
          hasPendingDiff={Boolean(studio.pendingTemplateReloadDiff)}
          modalDismissed={reloadModalDismissed}
          onReloadDiff={() => {
            setReloadModalDismissed(false);
            void studio.reloadDotxEditCopySession();
          }}
          onReopenModal={() => setReloadModalDismissed(false)}
          onCancelSession={() => void studio.handleCancelEditCopySession()}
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
            dismissedCandidateIds={fixedZoneFields.dismissedCandidateIds}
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
              onPickExemplar={() => void attachExemplar.pickAndAttachExemplar()}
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
              locatedFieldTarget={studio.locatedReloadTarget}
              onClearLocatedFieldTarget={() => studio.setLocatedReloadTarget(null)}
              activeEditCopySession={studio.activeEditCopySession}
              onReloadEditCopy={() => {
                setReloadModalDismissed(false);
                void studio.reloadDotxEditCopySession();
              }}
              onCancelEditCopy={() => void studio.handleCancelEditCopySession()}
              hasSourceAttached={Boolean(extractionSourcePath)}
              onNumberingExpandedChange={setNumberingGroupExpanded}
              onJumpToFieldOccurrence={(loc) => { if (dualCompareActive && loc.anchorBlockId) dualCompare.jumpToSourceAnchor(loc.anchorBlockId); }}
            />
          ) : null}
        </div>
      </div>

      <StudioOverlayModals
        studio={studio}
        dualCompare={dualCompare}
        zoning={zoning}
        extractionSourcePath={extractionSourcePath}
        previewOdPath={previewOdPath}
        sourceFileName={sourceFileName}
        pendingReloadDiff={studio.pendingTemplateReloadDiff}
        reloadModalOpen={
          Boolean(studio.pendingTemplateReloadDiff) && !reloadModalDismissed
        }
        locatedFieldKey={studio.locatedReloadTarget?.key ?? null}
        onLocateReloadItem={handleLocateReloadItem}
        onConfirmReload={handleConfirmStudioReload}
        onCancelReload={studio.handleCancelStudioReloadDiff}
      />
    </>
  );
}
