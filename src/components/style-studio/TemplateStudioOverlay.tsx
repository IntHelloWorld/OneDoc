import { isProjectionMaster, isWritingSnapshot } from "../../lib/writingPolicy";
import { StudioRangeConfirmation, useStudioRangeGuard } from "./StudioRangeConfirmation";
import { useStudioHistory, useStudioWindowClose } from "./useStudioHistory";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle } from "lucide-react";
import { isCompactDualViewport, type StudioActiveSegment } from "../../lib/pdf/dualCompareSync";
import { useAppStore } from "../../store/useAppStore";
import type { FixedZoneReloadFieldItem } from "../../types/style";
import { getModalStackDepth, ModalDialog } from "../common/ModalDialog";
import { StudioEditCopyBanner } from "./FixedZoneReloadDiffModal";
import { StudioAttachAlignmentBanner } from "./StudioAttachAlignmentBanner";
import { StudioBeforeAfterPane } from "./StudioBeforeAfterPane";
import { StudioDualComparePane } from "./StudioDualComparePane";
import { StudioEmptyExemplarPane } from "./StudioEmptyExemplarPane";
import { StudioInspectorPanel } from "./StudioInspectorPanel";
import { StudioNetBudgetBanner } from "./StudioNetBudgetBanner";
import { StudioOverlayModals } from "./StudioOverlayModals";
import { StudioVerticalTrackRail } from "./StudioVerticalTrackRail";
import { directDraftProfile, resolveAuthoringSave } from "./studioDraftDerived";
import type { StudioHeaderFooterSectionSummary } from "./studioTrackModel";
import { isNativeShellTemplateEntry } from "./styleStudioHelpers";
import {
  STUDIO_MICRO_SAMPLE_BADGE,
  type StudioPreviewVariant,
  buildStudioPreviewDocument,
  buildTuneActiveDocPreview,
  resolveSpecimenTargetBlockId,
} from "./studioPreviewDoc";
import { TemplateStudioPreviewPane } from "./TemplateStudioPreviewPane";
import { TemplateStudioTopBar } from "./TemplateStudioTopBar";
import { useBuiltinExemplarCompare } from "./useBuiltinExemplarCompare";
import { useStudioAttachExemplar } from "./useStudioAttachExemplar";
import { useStudioDualCompare, type StudioSourceSnapshot } from "./useStudioDualCompare";
import { useStudioFieldSessions } from "./useStudioFieldSessions";
import { useStudioFixedZoneFields } from "./useStudioFixedZoneFields";
import { useStudioNetBudget } from "./useStudioNetBudget";
import { useStudioTruthPreview } from "./useStudioTruthPreview";
import { useStudioZoning } from "./useStudioZoning";
import { useStyleStudioDraft } from "./useStyleStudioDraft";
import { DirectStudioWorkspace } from "./DirectStudioWorkspace";

/** Keep draft subscriptions and native sessions mounted only while Studio is open. */
export function TemplateStudioOverlay() {
  const open = useAppStore((s) => s.styleStudioOpen);
  return open ? <TemplateStudioOverlayBody /> : null;
}

function TemplateStudioOverlayBody() {
  const opener = useRef(document.activeElement);
  useEffect(() => () => {
    if (!useAppStore.getState().styleStudioOpen && opener.current instanceof HTMLElement) opener.current.focus();
  }, []);
  const studio = useStyleStudioDraft();
  const [legacy, setLegacy] = useState(false);
  const fresh = studio.entryIntent === "from_exemplar" && studio.isNewDraft;
  useEffect(() => { if (!fresh) setLegacy(false); }, [fresh]);
  // Pin the reviewed entry until an explicit switch, reload or successful save.
  const master = useMemo(() => studio.entryIntent === "edit_saved_template" &&
    isProjectionMaster(studio.matchedDraftNativeTemplate)
    ? studio.matchedDraftNativeTemplate : undefined, [studio.draftResetSeq]);
  if ((fresh && !legacy) || master) {
    return <DirectStudioWorkspace key={studio.draftResetSeq} studio={studio} master={master}
      onLegacy={() => setLegacy(true)} />;
  }
  return <LegacyStudioWorkspace studio={studio} />;
}

function LegacyStudioWorkspace({ studio }: { studio: ReturnType<typeof useStyleStudioDraft> }) {
  const workspacePath = useAppStore((s) => s.workspacePath);
  const [windowWidth, setWindowWidth] = useState(() => window.innerWidth);
  const [resetOpen, setResetOpen] = useState(false);
  const resetTrigger = useRef<HTMLElement | null>(null);
  const inspectorTrigger = useRef<HTMLButtonElement>(null);
  const [inspectorOpen, setInspectorOpen] = useState<boolean>(true);
  const [compareSourcePath, setCompareSourcePath] = useState<string | null>(studio.sourceDocxPath ?? null);
  const [emptyExemplarSide, setEmptyExemplarSide] = useState<"a" | "b">("a");
  const [pendingStyleOnlyImport, setPendingStyleOnlyImport] = useState(false);
  const [numberingGroupExpanded, setNumberingGroupExpanded] = useState(false);
  const [savedFocusedSegment, setSavedFocusedSegment] = useState<StudioActiveSegment | null>(null);
  const [focusedHeaderSection, setFocusedHeaderSection] = useState<StudioHeaderFooterSectionSummary | null>(null);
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
    if (!studio.sourceDocxPath?.trim()) setPendingStyleOnlyImport(false);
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
    if (studio.pendingTemplateReloadDiff) setReloadModalDismissed(false);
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
      if (e.defaultPrevented || e.key !== "Escape" || getModalStackDepth() > 0) return;
      e.preventDefault();
      setInspectorOpen(false);
      inspectorTrigger.current?.focus();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isNarrowDrawer, inspectorOpen]);

  const docIdentityKey = `${studio.draft.id}:${studio.entryIntent}:${studio.draftResetSeq}`;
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

  const extractionSourcePath = studio.sourceDocxPath?.trim()
    ? studio.sourceDocxPath.trim()
    : isBuiltinCompare
      ? builtinExemplar.builtinExemplarPath
      : null;

  const [rangeBusy, setRangeBusy] = useState(false);
  const identity = JSON.stringify([docIdentityKey, extractionSourcePath]);
  const [snapshot, setSnapshot] = useState<StudioSourceSnapshot | null>(null);
  const inspectionPath = snapshot && snapshot.identity === docIdentityKey &&
    snapshot.sourceFilePath === extractionSourcePath ? snapshot.sourceRenderPath : null;
  const zoning = useStudioZoning(inspectionPath, {
    beforeChange: change => !history.busy && !fixedZoneFields.applying && !studio.savingTemplate &&
      guard.beforeChange(change),
    identity: docIdentityKey,
    initialStyleOnly: isBuiltinCompare || pendingStyleOnlyImport,
  });

  // Generated examples have no authored fixed content. Their default is a style-only copy.
  const sourceZone = isBuiltinCompare && !zoning.report
    ? { mode: "styleOnly" as const }
    : extractionSourcePath ? zoning.zoneSelection : undefined;
  const saved = studio.entryIntent === "edit_saved_template" || studio.entryIntent === "attach_exemplar";
  const libraryEntry = saved && !studio.isBuiltinDraft && !studio.isNewDraft
    ? studio.matchedDraftNativeTemplate : undefined;
  const { directMaster, directAuthoring, issue } = resolveAuthoringSave(studio.entryIntent,
    studio.isNewDraft, libraryEntry ?? undefined, zoning, Boolean(studio.draftSkeletonBlocks.length || studio.draftSnippets.length));
  const profile = useMemo(() => directAuthoring && !directMaster
    ? directDraftProfile(studio.draft, studio.baseTemplate) : studio.draft,
    [directAuthoring, directMaster, studio.draft, studio.baseTemplate]);
  const sessionIdentity = libraryEntry ? JSON.stringify([studio.draft.id, studio.draftResetSeq]) : identity;
  const sessions = useStudioFieldSessions(sessionIdentity, libraryEntry ?? undefined);
  const library = sessions.library;
  const keepSavedShell = !studio.isNewDraft && Boolean(studio.matchedDraftNativeTemplate) && !sourceZone;
  const shellSource = keepSavedShell ? null : extractionSourcePath;
  const librarySession = keepSavedShell ? library.session : undefined;
  const libraryRevision = sessions.revision(librarySession?.sessionId);
  const storedSlot = studio.matchedDraftNativeTemplate?.slotMeta;
  const fullTemplate = sourceZone ? sourceZone.mode !== "styleOnly"
    : Boolean(storedSlot && storedSlot.kind !== "styleOnly");
  const renderBlocked = rangeBusy || studio.savingTemplate || studio.importingDotx;
  const [view, setView] = useState<{
    identity: string;
    variant: StudioPreviewVariant;
    sequence: number;
  }>({ identity, variant: "compact", sequence: 0 });
  const previewVariant = view.identity === identity ? view.variant : "compact";
  const refreshSequence = view.sequence;
  const useRealActiveDocument = studio.entryIntent === "tune_active_doc" && studio.activeFileKind === "od";
  const isGlobalTab = studio.tab === "global";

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
      ordinaryBlocks: librarySession?.ordinaryBlocks,
      profile: studio.draft,
      skeletonBlocks: studio.draftSkeletonBlocks,
      fullTemplate,
    });
  }, [tunePreview, studio.entryIntent, studio.activeDoc, previewVariant, studio.draft, studio.draftSkeletonBlocks, fullTemplate, librarySession]);

  const sampleBadge = tunePreview?.hasMicroSample ? STUDIO_MICRO_SAMPLE_BADGE : null;
  const highlightedBlockId = useMemo(() => {
    if (!isGlobalTab) return null;
    if (tunePreview) return tunePreview.targetBlockId;
    return resolveSpecimenTargetBlockId(previewDoc.blocks, studio.role, numberingGroupExpanded);
  }, [isGlobalTab, tunePreview, previewDoc.blocks, studio.role, numberingGroupExpanded]);

  const microSampleBlockIds = tunePreview?.microSampleBlockIds ?? [];
  const { previewOdPath, previewTemplate } = studio;
  const directWriting = isWritingSnapshot(previewTemplate);
  const nativeTemplateRevision = directWriting ? previewTemplate.templateRevision : undefined;
  const targetCacheKey = useMemo(
    () =>
      `${docIdentityKey}:${previewVariant}:${previewTemplate?.shellHash ?? "pure"}:${previewOdPath ?? "ephemeral"}:${JSON.stringify(studio.draft)}:${JSON.stringify(previewDoc.blocks)}`,
    [docIdentityKey, previewVariant, previewTemplate?.shellHash, previewOdPath, studio.draft, previewDoc.blocks]
  );

  const preview = useStudioTruthPreview({
    previewDoc, sampleBadge,
    effectiveDraft: studio.draft,
    nativeTemplateId: previewTemplate?.id,
    nativeShellHash: previewTemplate?.shellHash,
    nativeTemplateRevision,
    odPath: previewOdPath,
    workspacePath,
    headingNumberingMode: previewTemplate?.writingPolicy ? undefined : studio.effectiveHeadingNumberingMode,
    targetCacheKey,
    docIdentityKey,
    docKey: librarySession?.draftDocKey ?? "studio-preview",
    librarySession, fieldRevision: libraryRevision, roleMap: studio.draftRoleMap,
    initialAnchorBlockId:
      studio.entryIntent === "tune_active_doc"
        ? studio.initialAnchorBlockId
        : null,
    variant: previewVariant, refreshSequence, renderBlocked,
    suspended: dualCompareActive || beforeAfterActive || emptyExemplarActive || library.waiting,
  });

  const attachExemplar = useStudioAttachExemplar({
    zoneSelection: zoning.zoneSelection,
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
    extractionSourcePath: zoning.zoneSelection?.mode === "userTopLevelRange" ? inspectionPath : extractionSourcePath,
    onSetCompareSourcePath: setCompareSourcePath,
    onSetSourceDocxPath: path => {
      if (libraryEntry && path !== extractionSourcePath) {
        if (sourceZone) sessions.setMarks(sessions.marks?.library);
        else if (sessions.marks?.inactiveWord) {
          const { inactiveWord, ...savedMarks } = sessions.marks;
          sessions.setMarks(savedMarks.ops.length || savedMarks.labels.length ? savedMarks : undefined);
        }
      }
      studio.setSourceDocxPath(path);
    },
    onSetEntryIntent: studio.setEntryIntent,
    onSetCompareBeforeActive: studio.setCompareBeforeActive,
    onResetPendingStyleOnly: () => setPendingStyleOnlyImport(false),
    onResetBuiltinDismissed: builtinExemplar.resetBuiltinExemplarDismissed,
    onDismissBuiltinExemplar: builtinExemplar.dismissBuiltinExemplar,
  });

  const dualCompare = useStudioDualCompare({
    sourceFilePath: dualCompareActive ? effectiveComparePath : null,
    previewDoc, variant: previewVariant, refreshSequence, renderBlocked,
    onSourceSnapshot: setSnapshot,
    manual: isExemplarMode,
    baseProfile: studio.baseTemplate,
    identity: docIdentityKey,
    onChangeSourceFilePath: path => changeReference(() => attachExemplar.handleChangeCompareSource(path)),
    effectiveDraft: studio.draft,
    roleMap: studio.draftRoleMap,
    headingNumberingMode: studio.effectiveHeadingNumberingMode,
    renderEnginePreference: preview.renderEnginePreference,
    windowWidth,
    zoneSelection: sourceZone,
    structureReport: extractionSourcePath ? zoning.report : null,
    librarySession,
    fixedZoneRevision: librarySession ? libraryRevision : sessions.revision(sessions.marks?.sessionId ?? snapshot?.sessionId),
  });
  const wordId = dualCompare.session?.sessionId;
  const sessionId = shellSource ? wordId : librarySession?.sessionId;
  const fixedZoneRevision = sessions.revision(sessionId);
  const headerFooterLock = useMemo(() => {
    if (!shellSource) return studio.headerFooterLock;
    if (sourceZone?.mode === "styleOnly") return undefined;
    const locked = zoning.report?.headerFooterScopes?.filter(scope => scope.locked);
    if (!locked?.length) return undefined;
    return {
      locked: true,
      lockedParts: Array.from(new Set(locked.map(scope => scope.part))),
      reasons: Array.from(new Set(locked.flatMap(scope => scope.lockReasons ?? []))),
    };
  }, [shellSource, sourceZone?.mode, zoning.report, studio.headerFooterLock]);
  const fixedZoneFields = useStudioFixedZoneFields({
    // A saved shell has an inventory even before the fields tab is opened.
    active: !directAuthoring && !directWriting && (Boolean(librarySession) ||
      (studio.tab !== "global" &&
        (studio.entryIntent !== "browse_builtin" || isBuiltinCompare)) ||
      Boolean(studio.activeEditCopySession || studio.pendingTemplateReloadDiff)),
    sessions, sessionId, sourceFilePath: shellSource, zoneSelection: sourceZone,
    templateId: !studio.isNewDraft && !studio.isBuiltinDraft ? studio.matchedDraftNativeTemplate?.id : undefined,
    expectedRevision: studio.matchedDraftNativeTemplate?.templateRevision,
    sourceOdPath: previewOdPath,
  });
  const history = useStudioHistory(identity, studio, zoning, fixedZoneFields, wordId, sessions, rangeBusy);
  const guard = useStudioRangeGuard({
    identity, sessionId: wordId, sessions, report: zoning.report,
    savedFields: studio.matchedDraftNativeTemplate?.fields, setBusy: setRangeBusy,
  });
  const closeError = useStudioWindowClose(
    history.dirty, history.busy || fixedZoneFields.applying || studio.savingTemplate, studio.requestSwitch,
  );
  const unassigned = Boolean(shellSource) && !sourceZone;
  const previewBlocked = library.waiting || renderBlocked || history.busy || fixedZoneFields.applying ||
    emptyExemplarActive || (dualCompareActive && (!dualCompare.session || unassigned));
  const choose = (variant: StudioPreviewVariant) => {
    if (previewBlocked) return;
    setView(prev => ({ identity, variant, sequence: prev.sequence + 1 }));
    if (dualCompare.compactSingleMode) dualCompare.setActiveAbSide("draft");
  };
  const choice = studio.entryIntent === "tune_active_doc" ? undefined
    : { variant: previewVariant, refreshSequence, blocked: previewBlocked, choose };
  function changeReference(change: () => void) {
    if (libraryEntry && !sourceZone && !sessions.marks?.inactiveWord) return change();
    studio.requestSwitch(change, "reference");
  }
  const pickSource = () => changeReference(() => void attachExemplar.pickAndAttachExemplar());
  useEffect(() => {
    if (!resetOpen && !history.busy && resetTrigger.current) {
      resetTrigger.current.focus();
      resetTrigger.current = null;
    }
  }, [resetOpen, history.busy]);

  const confirmReset = () => {
    if (!history.dirty) return resetManual();
    resetTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setResetOpen(true);
  };
  const resetManual = () => {
    attachExemplar.cancelPending();
    setResetOpen(false);
    history.reset();
  };
  const pendingSource = isExemplarMode && shellSource && (
    dualCompare.openingSession || dualCompare.session?.sourceFilePath !== shellSource
  );
  const replacingShell = Boolean(libraryEntry && sourceZone);
  const alignmentError = replacingShell && sourceZone?.mode === "userTopLevelRange"
    ? attachExemplar.alignError ?? (attachExemplar.aligning || !attachExemplar.alignReport
      ? "请等待范文范围和填写项核对完成" : undefined)
    : undefined;
  const saveError = library.error ?? alignmentError ?? (library.waiting ? "请等待模板库草稿加载完成"
    : emptyExemplarActive ? "请先选择参考范文"
    : pendingSource ? dualCompare.openError ?? "请等待范文解析完成"
    : directAuthoring && fixedZoneRevision !== 0 ? "此草稿已编辑过填写项。要保留全文，请重新打开范文。"
    : issue ?? (unassigned && !directAuthoring ? "请先在文档结构中选择正文范围"
    : history.busy || fixedZoneFields.applying
      ? "请等待填写项更新完成"
      : studio.validationError));

  useEffect(() => {
    attachExemplar.syncKnownFieldKeys(fixedZoneFields.view?.fields);
  }, [fixedZoneFields.view, attachExemplar.syncKnownFieldKeys]);

  const handleLocateReloadItem = useCallback(
    (item: FixedZoneReloadFieldItem) => {
      setInspectorOpen(true);
      studio.setTab("fields");
      studio.setLocatedReloadTarget(item);
      setReloadModalDismissed(true);
    },
    [studio]
  );

  const netBudget = useStudioNetBudget({
    active: Boolean(
      !directAuthoring && !directWriting && !library.waiting && !unassigned && (shellSource?.trim() ||
        (!studio.isNewDraft &&
          !studio.isBuiltinDraft &&
          studio.matchedDraftNativeTemplate))
    ),
    sessionId,
    sourceFilePath: shellSource,
    templateId:
      !shellSource &&
      !studio.isNewDraft &&
      !studio.isBuiltinDraft
        ? studio.matchedDraftNativeTemplate?.id
        : undefined,
    zoneSelection: sourceZone,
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
  const showTrackRail = studio.entryIntent !== "tune_active_doc" && !directMaster;
  const currentActiveSegment = dualCompareActive ? dualCompare.activeSegment : savedFocusedSegment;

  useEffect(() => {
    studio.setExemplarSession(keepSavedShell ? null : dualCompare.session);
  }, [keepSavedShell, dualCompare.session, studio.setExemplarSession]);

  const sourceFileName = extractionSourcePath
    ? extractionSourcePath.split(/[\\/]/).pop() || extractionSourcePath
    : undefined;

  const renderMainCanvas = () => {
    if (dualCompareActive) {
      return (
        <StudioDualComparePane
          compare={dualCompare}
          zoning={extractionSourcePath ? zoning : undefined}
          choice={choice}
          highlightedBlockId={highlightedBlockId}
          onSelectTargetAnchor={(anchorId, meta) => fixedZoneFields.handlePaneATargetClick(
            anchorId, meta, zoning.report?.children ?? [], setFocusedHeaderSection,
            zoning.report?.headerFooterScopes,
          )}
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
          nativeTemplateId={previewTemplate?.id}
          nativeShellHash={previewTemplate?.shellHash}
          nativeTemplateRevision={nativeTemplateRevision}
          headingNumberingMode={previewTemplate?.writingPolicy ? undefined : studio.effectiveHeadingNumberingMode}
          docIdentityKey={docIdentityKey}
          initialAnchorBlockId={studio.initialAnchorBlockId}
          choice={choice}
          sampleBadge={sampleBadge}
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
          choice={choice}
          sampleBadge={sampleBadge}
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
        choice={choice}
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
        inert={history.busy || fixedZoneFields.applying}
        aria-busy={history.busy || fixedZoneFields.applying}
        role="region"
        aria-labelledby="template-studio-title"
        className="fixed inset-0 z-40 bg-[#F2F3F5] text-[#0F172A] flex flex-col overflow-hidden"
      >
        <TemplateStudioTopBar
          directWriting={directWriting}
          directMaster={directMaster}
          directAuthoring={directAuthoring}
          entryIntent={studio.entryIntent}
          draftName={studio.draft.name}
          isNewDraft={studio.isNewDraft}
          isDirtyDraft={history.dirty}
          history={history}
          baseId={studio.baseTemplate.id}
          onChooseBase={studio.handleChooseBase}
          hasStructuralChanges={studio.hasStructuralChanges}
          isBuiltinDraft={studio.isBuiltinDraft}
          isNativeMaster={Boolean(
            studio.matchedDraftNativeTemplate &&
              isNativeShellTemplateEntry(studio.matchedDraftNativeTemplate)
          )}
          hasFixedZoneLinkage={studio.hasFixedZoneStyleLinkage}
          hasZoningReport={Boolean(extractionSourcePath && zoning.report)}
          styleOnly={zoning.styleOnly}
          validationError={saveError}
          savingTemplate={studio.savingTemplate}
          importingDotx={studio.importingDotx}
          compareBeforeActive={studio.compareBeforeActive}
          inspectorOpen={inspectorOpen}
          inspectorTrigger={inspectorTrigger}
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
          onPickExemplar={pickSource}
          onToggleStyleOnly={() => zoning.toggleStyleOnly()}
          onToggleInspector={() => setInspectorOpen((v) => !v)}
          onImportDotx={() => void studio.handleImportDotx()}
          onDuplicateDraft={libraryEntry || (shellSource && !isBuiltinCompare)
            ? () => studio.requestSubmitAction("copy_template")
            : studio.handleCreateBlankCustom}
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

        {library.error || studio.validationError || history.error || closeError || guard.error ? (
          <div
            role="alert"
            className="px-4 py-1.5 bg-[#FDECEE] border-b border-[#F5C2C8] text-xs text-[#C2253A] flex items-center gap-2 shrink-0"
          >
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" strokeWidth={1.5} />
            <span>{library.error || guard.error || closeError || history.error || studio.validationError}</span>
          </div>
        ) : null}

        <StudioAttachAlignmentBanner
          visible={attachExemplar.showBanner}
          report={attachExemplar.alignReport}
          aligning={attachExemplar.aligning}
          error={attachExemplar.alignError}
          sourceFilePath={effectiveComparePath}
          onDetachExemplar={() => changeReference(attachExemplar.detachExemplar)}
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

        <div className="flex-1 min-h-0 flex relative overflow-clip">
          <StudioVerticalTrackRail
            onReset={isExemplarMode && studio.isNewDraft ? confirmReset : undefined}
            windowWidth={windowWidth}
            visible={showTrackRail}
            zoning={extractionSourcePath ? zoning : undefined}
            leftLayoutMap={dualCompare.leftLayoutMap}
            leftPages={dualCompare.leftPages}
            activeSegment={currentActiveSegment}
            focusedHeaderSection={focusedHeaderSection?.sectionIndex ?? null}
            fixedZoneView={fixedZoneFields.view}
            headerFooter={profile.headerFooter}
            headerFooterLock={headerFooterLock}
            matchedTemplate={studio.matchedDraftNativeTemplate}
            skeletonBlocks={studio.draftSkeletonBlocks}
            onSelectSegment={handleSelectRailSegment}
            onSelectHeaderSection={handleSelectHeaderSection}
            onJumpToAnchor={dualCompare.jumpToSourceAnchor}
          />

          {renderMainCanvas()}

          {inspectorOpen ? (
            <StudioInspectorPanel
              ordinaryBlocks={librarySession?.ordinaryBlocks}
              onRefreshPreview={choice ? () => choose("specimen") : undefined}
              previewBlocked={previewBlocked}
              draftRoleMap={useRealActiveDocument ? previewTemplate?.roleMap : studio.draftRoleMap}
              sourceSessionId={inspectionPath ? dualCompare.session?.sessionId : undefined}
              isNarrowDrawer={isNarrowDrawer}
              tab={studio.tab}
              onChangeTab={studio.setTab}
              entryIntent={studio.entryIntent}
              draft={profile}
              baseTemplate={studio.baseTemplate}
              onChangeDraft={next => studio.setDraft(profile === studio.draft ? next : {
                ...next,
                ...(profile.headerFooter === next.headerFooter ? { headerFooter: studio.draft.headerFooter } : {}),
                ...(profile.description === next.description ? { description: studio.draft.description } : {}),
              })}
              overrideCount={studio.overrideCount}
              overrideTooltip={studio.overrideTooltip}
              canResetToBase={studio.canResetToBase}
              onResetToTemplateDefault={studio.handleResetToTemplateDefault}
              role={studio.role}
              onRoleChange={studio.setRole}
              templateColors={studio.templateColors}
              onUpdateSpec={studio.updateSpec}
              onPickExemplar={pickSource}
              headerFooterLock={headerFooterLock}
              matchedNativeTemplate={directWriting ? previewTemplate : studio.matchedDraftNativeTemplate}
              onEditFixedZonesInWord={studio.handleEditFixedZonesInWord}
              draftSkeletonBlocks={studio.draftSkeletonBlocks}
              draftSnippets={studio.draftSnippets}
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
              onJumpToFieldOccurrence={(loc) => { studio.setTab("fields"); if (dualCompareActive && loc.anchorBlockId) dualCompare.jumpToSourceAnchor(loc.anchorBlockId); }}
            />
          ) : null}
        </div>
      </div>

      <StudioRangeConfirmation guard={guard} />
      <ModalDialog open={resetOpen} onClose={() => setResetOpen(false)} layer="confirm" size="md"
        ariaLabelledBy="studio-reset-title" panelClassName="w-full max-w-md p-6">
        <h2 id="studio-reset-title" className="font-semibold text-slate-900">从零配置模板？</h2>
        <p className="mt-3 text-sm text-slate-600">将清除草稿的正文范围、排除项、填写项和样式调整。保留参考范文和基础样式，可撤销本次操作。</p>
        <div className="mt-6 flex justify-end gap-3 text-sm">
          <button type="button" autoFocus onClick={() => setResetOpen(false)}>取消</button>
          <button type="button" className="px-4 py-2 bg-blue-600 text-white rounded-lg"
            onClick={resetManual}>确认清除</button>
        </div>
      </ModalDialog>
      <StudioOverlayModals
        profile={profile}
        directAuthoring={directAuthoring}
        studio={studio}
        studioSessionId={sessionId}
        fieldRevision={fixedZoneRevision}
        fieldEdits={Boolean(sessions.marks || (libraryEntry && sourceZone))}
        pendingDraft={history.dirty}
        previewStale={dualCompareActive ? dualCompare.stale : !beforeAfterActive && preview.stale}
        replacementReview={replacingShell && (sourceZone?.mode === "styleOnly" ||
          attachExemplar.alignReport?.status !== "aligned")
          ? sourceZone?.mode === "styleOnly" ? "仅保留样式，原固定版面和填写项将被移除。"
            : attachExemplar.alignReport?.summary
          : undefined}
        zoneSelection={sourceZone}
        extractionSourcePath={extractionSourcePath}
        previewOdPath={previewOdPath}
        sourceFileName={sourceFileName}
        pendingReloadDiff={studio.pendingTemplateReloadDiff}
        reloadModalOpen={
          Boolean(studio.pendingTemplateReloadDiff) && !reloadModalDismissed
        }
        locatedFieldKey={studio.locatedReloadTarget?.key ?? null}
        onLocateReloadItem={handleLocateReloadItem}
        onConfirmReload={studio.handleConfirmStudioReloadDiff}
        onCancelReload={studio.handleCancelStudioReloadDiff}
      />
    </>
  );
}
