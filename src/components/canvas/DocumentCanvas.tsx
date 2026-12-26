import { isMultiBodyWriting, isWritingSnapshot, STALE_WRITING_ERROR } from "../../lib/writingPolicy";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FileText, Minus, Plus } from "lucide-react";
import { computePageBreakBoundaries } from "../../lib/pdf/layoutMap";
import { computeStaleTruthBlockIds } from "../../lib/pdf/scrollSync";
import { mergeLibraryStyles } from "../../lib/style";
import { isTauriRuntime, openLocalFile } from "../../lib/tauri";
import { useActiveStyle, useAppStore } from "../../store/useAppStore";
import type { ViewMode } from "../../types/workspace";
import { CodeEditor } from "../CodeEditor";
import { UI_BTN_SOFT_COBALT_CLS } from "../common/FormControls";
import { DocxPreviewPane } from "../docx/DocxPreviewPane";
import { PdfPreviewPane } from "../docx/PdfPreviewPane";
import { FindReplaceBar } from "../FindReplaceBar";
import type { PdfJsSurfaceHandle } from "../pdf/PdfJsSurface";
import { PagedPreview } from "../preview/PagedPreview";
import { CanvasBanners } from "./CanvasBanners";
import { DocumentFieldsForm, MultiBodyFieldsForm } from "./DocumentFieldsForm";
import { FixedZonePreviewBand } from "./FixedZonePreviewBand";
import { SplitRightTabSwitch } from "./LiveOdDocxChrome";
import {
  LiveOdDocxPreview,
  type LiveOdPreviewLayoutMode,
  type LiveOdTruthStateSnapshot,
} from "./LiveOdDocxPreview";
import { useSplitSync } from "./useSplitSync";

interface DocumentCanvasProps {
  onFocusPromptForBlock?: (blockId: string) => void;
}

function DesktopTruthFallbackCard({
  onBackToPreview,
}: {
  onBackToPreview: () => void;
}) {
  return (
    <div className="flex-1 min-h-0 flex items-center justify-center p-6 bg-[var(--surface-canvas)]">
      <div className="max-w-md w-full p-5 rounded-xl bg-white border border-[rgba(15,23,42,0.06)] onedoc-sheet-shadow text-center space-y-3">
        <div className="w-10 h-10 rounded-xl bg-[#EFF6FF] flex items-center justify-center mx-auto text-[#2563EB]">
          <FileText className="w-5 h-5" strokeWidth={1.5} />
        </div>
        <div className="space-y-1">
          <h3 className="text-sm font-semibold text-[#0F172A]">
            实时真 DOCX 预览需要桌面端引擎
          </h3>
          <p className="text-xs text-[#475569] leading-relaxed">
            当前处于浏览器预览环境，无法调用本地排版引擎渲染真实页面预览。请在
            Tauri 桌面端中使用此视图，或切回「编辑」。
          </p>
        </div>
        <button
          type="button"
          onClick={onBackToPreview}
          className={UI_BTN_SOFT_COBALT_CLS}
        >
          <span>返回编辑</span>
        </button>
      </div>
    </div>
  );
}

export function DocumentCanvas(props: DocumentCanvasProps) {
  const checked = useAppStore(isMultiBodyWriting);
  if (checked) return <PagedPreview renderFields={(form, fields, edit) =>
    <MultiBodyFieldsForm form={form} fields={fields} onEdit={edit} />} />;
  return <OrdinaryDocumentCanvas {...props} />;
}

function OrdinaryDocumentCanvas({ onFocusPromptForBlock }: DocumentCanvasProps) {
  const workspacePath = useAppStore((s) => s.workspacePath);
  const activeFilePath = useAppStore((s) => s.activeFilePath);
  const activeFileName = useAppStore((s) => s.activeFileName);
  const activeFileKind = useAppStore((s) => s.activeFileKind);
  const viewMode = useAppStore((s) => s.viewMode);
  const setViewMode = useAppStore((s) => s.setViewMode);
  const zoom = useAppStore((s) => s.zoom);
  const setZoom = useAppStore((s) => s.setZoom);
  const rawText = useAppStore((s) => s.rawText);
  const odDocXml = useAppStore((s) => s.odDocXml);
  const odAssets = useAppStore((s) => s.odAssets);
  const odCorruptError = useAppStore((s) => s.odCorruptError);
  const docContentVersion = useAppStore((s) => s.docContentVersion);
  const styleVersion = useAppStore((s) => s.styleVersion);
  const isAgentRunning = useAppStore((s) => s.isAgentRunning);
  const pendingDiff = useAppStore((s) => s.pendingDiff);
  const pendingOdRecoveryDraft = useAppStore((s) => s.pendingOdRecoveryDraft);
  const odDiskRevision = useAppStore((s) => s.odDiskRevision);
  const templateUpgradeBanner = useAppStore((s) => s.templateUpgradeBanner);
  const templateSnapshot = useAppStore((s) => s.templateSnapshot);
  const stylesLoaded = useAppStore((s) => s.stylesLoaded);
  const doc = useAppStore((s) => s.document);
  const isDirty = useAppStore((s) => s.isDirty);
  const lastSavedAt = useAppStore((s) => s.lastSavedAt);
  const selectedBlockIds = useAppStore((s) => s.selectedBlockIds);
  const scrollToBlockId = useAppStore((s) => s.scrollToBlockId);

  const updateRawText = useAppStore((s) => s.updateRawText);
  const updateOdDocXml = useAppStore((s) => s.updateOdDocXml);
  const updateDocumentField = useAppStore((s) => s.updateDocumentField);
  const toggleBlockSelection = useAppStore((s) => s.toggleBlockSelection);
  const requestScrollToBlock = useAppStore((s) => s.requestScrollToBlock);
  const exportActiveDocx = useAppStore((s) => s.exportActiveDocx);
  const showToast = useAppStore((s) => s.showToast);
  const restoreOdRecoveryDraft = useAppStore((s) => s.restoreOdRecoveryDraft);
  const discardOdRecoveryDraft = useAppStore((s) => s.discardOdRecoveryDraft);
  const syncUpgradedTemplate = useAppStore((s) => s.syncUpgradedTemplate);
  const dismissTemplateUpgradeBanner = useAppStore(
    (s) => s.dismissTemplateUpgradeBanner
  );
  const installEmbeddedTemplate = useAppStore((s) => s.installEmbeddedTemplate);
  const saveActiveFile = useAppStore((s) => s.saveActiveFile);
  const activeStyle = useActiveStyle();
  const dotxTemplates = useAppStore((s) => s.dotxTemplates);
  const activeNativeTemplate = useAppStore((s) => s.activeNativeTemplate);
  const activeEditCopySession = useAppStore((s) => s.activeEditCopySession);
  const startEditDotxInWord = useAppStore((s) => s.startEditDotxInWord);
  const reloadDotxEditCopySession = useAppStore(
    (s) => s.reloadDotxEditCopySession
  );
  const cancelActiveEditCopySession = useAppStore(
    (s) => s.cancelActiveEditCopySession
  );

  const [findCaseSensitive, setFindCaseSensitive] = useState(false);
  const [activeFindBlockId, setActiveFindBlockId] = useState<string | null>(
    null
  );
  const [installingEmbedded, setInstallingEmbedded] = useState(false);
  const [dismissedEmbeddedKey, setDismissedEmbeddedKey] = useState<
    string | null
  >(null);
  const [truthState, setTruthState] = useState<LiveOdTruthStateSnapshot | null>(
    null
  );
  const [openingWordRef, setOpeningWordRef] = useState(false);
  const [splitRightTab, setSplitRightTab] = useState<"truth" | "source">(
    "truth"
  );
  const [syncScrollEnabled, setSyncScrollEnabled] = useState(true);
  const [editorScrollEl, setEditorScrollEl] = useState<HTMLDivElement | null>(
    null
  );
  const [pdfScrollEl, setPdfScrollEl] = useState<HTMLDivElement | null>(null);
  const pdfSurfaceRef = useRef<PdfJsSurfaceHandle | null>(null);
  const pendingPdfPageJumpRef = useRef<number | null>(null);

  const allStyles = useMemo(
    () => mergeLibraryStyles(dotxTemplates),
    [dotxTemplates]
  );
  const matchedNativeTemplate =
    activeNativeTemplate && activeNativeTemplate.id === activeStyle.id
      ? activeNativeTemplate
      : null;
  const writingPolicy = activeFileKind === "od" ? matchedNativeTemplate?.writingPolicy : undefined;

  const desktopRuntime = isTauriRuntime();
  const isRichSemanticDoc =
    activeFileKind === "od" || activeFileKind === "welcome";
  const isPlainTextJson =
    activeFileKind === "txt" &&
    activeFileName.trim().toLowerCase().endsWith(".json");
  const effectiveViewMode: ViewMode = isPlainTextJson
    ? "source"
    : !isRichSemanticDoc && viewMode === "docx_preview"
    ? "preview"
    : viewMode;

  const liveLayoutMode: LiveOdPreviewLayoutMode = !isRichSemanticDoc
    ? "background"
    : effectiveViewMode === "docx_preview"
    ? "full"
    : effectiveViewMode === "split" && splitRightTab === "truth"
    ? "split-right"
    : "background";

  const keepBackgroundDocxPreviewMounted =
    activeFileKind === "od" && desktopRuntime;
  const shouldMountLiveOdPreview =
    keepBackgroundDocxPreviewMounted ||
    (desktopRuntime &&
      isRichSemanticDoc &&
      (effectiveViewMode === "split" || effectiveViewMode === "docx_preview"));

  useEffect(() => {
    setSplitRightTab("truth");
  }, [activeFilePath, activeFileKind]);

  useEffect(() => {
    if (!shouldMountLiveOdPreview) {
      setTruthState(null);
    }
  }, [shouldMountLiveOdPreview]);

  const splitSync = useSplitSync({
    viewMode: effectiveViewMode,
    splitRightTab,
    isTruthMode: truthState?.effectiveMode === "truth",
    syncScrollEnabled,
    editorScrollEl,
    pdfScrollEl,
    pdfSurfaceRef,
    selectedBlockIds,
    scrollToBlockId,
    toggleBlockSelection,
    requestScrollToBlock,
  });

  useEffect(() => {
    if (
      pendingPdfPageJumpRef.current !== null &&
      liveLayoutMode !== "background" &&
      truthState?.effectiveMode === "truth" &&
      pdfScrollEl
    ) {
      const targetPage = pendingPdfPageJumpRef.current;
      pendingPdfPageJumpRef.current = null;
      splitSync.scrollPdfToPage(targetPage);
    }
  }, [liveLayoutMode, truthState?.effectiveMode, pdfScrollEl, splitSync]);

  const handleWordPageBreakClick = useCallback(
    (page: number) => {
      if (
        liveLayoutMode !== "background" &&
        truthState?.effectiveMode === "truth"
      ) {
        splitSync.scrollPdfToPage(page);
        return;
      }
      if (isRichSemanticDoc && desktopRuntime) {
        pendingPdfPageJumpRef.current = page;
        if (effectiveViewMode !== "split") {
          setViewMode("split");
        }
        setSplitRightTab("truth");
      }
    },
    [
      liveLayoutMode,
      truthState?.effectiveMode,
      splitSync,
      isRichSemanticDoc,
      desktopRuntime,
      effectiveViewMode,
      setViewMode,
    ]
  );

  const pageBreakBeforeBlock = useMemo<
    ReadonlyMap<string, number> | undefined
  >(() => {
    if (
      !isRichSemanticDoc ||
      truthState?.effectiveMode !== "truth" ||
      !truthState.layoutMap
    ) {
      return undefined;
    }
    const boundaries = computePageBreakBoundaries(
      truthState.layoutMap,
      doc.blocks.map((b) => b.id)
    );
    if (boundaries.length === 0) return undefined;
    const map = new Map<string, number>();
    for (const boundary of boundaries) {
      if (boundary.page >= 2 && !map.has(boundary.blockId)) {
        map.set(boundary.blockId, boundary.page);
      }
    }
    return map.size > 0 ? map : undefined;
  }, [
    isRichSemanticDoc,
    truthState?.effectiveMode,
    truthState?.layoutMap,
    doc.blocks,
  ]);

  const staleTruthBlockIds = useMemo<ReadonlySet<string> | undefined>(() => {
    if (
      !isRichSemanticDoc ||
      truthState?.effectiveMode !== "truth" ||
      !truthState.lastRenderedBlocks
    ) {
      return undefined;
    }
    const stale = computeStaleTruthBlockIds(
      truthState.lastRenderedBlocks,
      doc.blocks
    );
    return stale.size > 0 ? stale : undefined;
  }, [
    isRichSemanticDoc,
    truthState?.effectiveMode,
    truthState?.lastRenderedBlocks,
    doc.blocks,
  ]);

  if (activeFileKind === "docx" && activeFilePath) {
    return (
      <DocxPreviewPane filePath={activeFilePath} fileName={activeFileName} />
    );
  }

  if (activeFileKind === "pdf" && activeFilePath) {
    return (
      <PdfPreviewPane filePath={activeFilePath} fileName={activeFileName} />
    );
  }

  const embeddedBannerKey = `${activeFilePath ?? doc.id}::${templateSnapshot.id}`;
  const showUninstalledTemplateBanner =
    activeFileKind === "od" &&
    !isWritingSnapshot(activeNativeTemplate) &&
    (stylesLoaded || !desktopRuntime) &&
    !allStyles.some((s) => s.id === templateSnapshot.id) &&
    dismissedEmbeddedKey !== embeddedBannerKey;

  const sectionBreakCount = doc.blocks.filter(
    (b) => b.type === "section_break"
  ).length;
  const pageBreakCount = doc.blocks.filter(
    (b) => b.type === "page_break"
  ).length;
  const estimatedPages = Math.max(1, pageBreakCount + 1);
  const charCount = isPlainTextJson
    ? rawText.length
    : doc.blocks.reduce((acc, b) => {
        if ("text" in b && typeof b.text === "string") return acc + b.text.length;
        if (b.type === "paragraph")
          return acc + b.runs.reduce((s, r) => s + r.text.length, 0);
        return acc;
      }, 0);

  const saveLabel = isDirty ? "未保存" : "已保存";
  const telemetrySummary = [
    `版式 ${activeStyle.page.size} (${activeStyle.page.widthMm}×${activeStyle.page.heightMm}mm)`,
    `正文 ${activeStyle.typography.body.fontZh} ${activeStyle.typography.body.sizePt}pt`,
    `${doc.blocks.length} 区块`,
    sectionBreakCount > 0 ? `${sectionBreakCount} 分节符` : null,
    `${charCount} 字`,
    lastSavedAt
      ? `最近保存 ${new Date(lastSavedAt).toLocaleTimeString("zh-CN", {
          hour12: false,
        })}`
      : null,
  ]
    .filter(Boolean)
    .join(" · ");

  const handleInstallEmbeddedTemplate = async () => {
    if (installingEmbedded) return;
    setInstallingEmbedded(true);
    try {
      const installed = await installEmbeddedTemplate();
      if (installed) {
        setDismissedEmbeddedKey(embeddedBannerKey);
      }
    } finally {
      setInstallingEmbedded(false);
    }
  };

  const hasNativePrefix = Boolean(matchedNativeTemplate?.slotMeta?.hasPrefix);
  const hasNativeSuffix = Boolean(matchedNativeTemplate?.slotMeta?.hasSuffix);
  const showFieldsForm =
    isRichSemanticDoc &&
    Boolean(
      (matchedNativeTemplate?.fields?.length ?? 0) > 0 ||
        (writingPolicy?.editableFieldKeys.length ?? 0) > 0 ||
        Object.keys(doc.fields ?? {}).length > 0
    );
  const hasFixedBlocks = Boolean(writingPolicy?.prefixIds.length || writingPolicy?.suffixIds.length);
  const showEditableBodyBoundary =
    isRichSemanticDoc &&
    (showFieldsForm ||
      Boolean(matchedNativeTemplate && (hasNativePrefix || hasNativeSuffix)));

  const handleOpenInWordReference = async () => {
    if (!desktopRuntime) {
      showToast("info", "请在 Tauri 桌面端中导出并在 Word 中打开参考文档");
      return;
    }
    if (openingWordRef) return;
    setOpeningWordRef(true);
    try {
      const written = await exportActiveDocx();
      if (written) {
        await openLocalFile(written);
      }
    } catch (err) {
      showToast("error", `在 Word 中打开参考失败: ${String(err)}`);
    } finally {
      setOpeningWordRef(false);
    }
  };

  const previewTopSlot = showEditableBodyBoundary ? (
    <div className="w-full flex flex-col items-center">
      {showFieldsForm && (
        <DocumentFieldsForm
          key={doc.id}
          doc={doc}
          nativeTemplate={matchedNativeTemplate}
          readOnly={Boolean(writingPolicy && pendingDiff)}
          proposedFields={writingPolicy ? pendingDiff?.proposedFields : undefined}
          compactFluid={effectiveViewMode === "split"}
          onChangeField={(key, value) => {
            if (writingPolicy) {
              const current = useAppStore.getState();
              if (current.document.id !== doc.id || current.activeFilePath !== activeFilePath ||
                  current.activeNativeTemplate?.writingPolicy !== writingPolicy || current.pendingDiff) {
                showToast("error", STALE_WRITING_ERROR);
                return;
              }
            }
            updateDocumentField(key, value);
          }}
        />
      )}
      {matchedNativeTemplate && hasNativePrefix && (
        <FixedZonePreviewBand
          position="prefix"
          nativeTemplate={matchedNativeTemplate}
          compactFluid={effectiveViewMode === "split"}
          truthState={truthState}
          isDesktopRuntime={desktopRuntime}
          openingInWord={openingWordRef}
          hasActiveEditCopySession={Boolean(
            activeEditCopySession &&
              activeEditCopySession.templateId === matchedNativeTemplate.id
          )}
          onOpenDocxPreview={() => setViewMode("docx_preview")}
          onOpenInWord={() => void handleOpenInWordReference()}
          onEditFixedZones={
            desktopRuntime
              ? () => void startEditDotxInWord(matchedNativeTemplate.id)
              : undefined
          }
          onReloadEditCopy={() => void reloadDotxEditCopySession()}
        />
      )}
      <div
        data-testid="onedoc-editable-body-divider"
        className={`no-print w-full ${
          effectiveViewMode === "split" ? "" : "max-w-[794px]"
        } flex items-center gap-2.5 my-2 text-[11px] font-medium text-[#64748B] select-none`}
      >
        <div className="h-px flex-1 bg-[rgba(15,23,42,0.08)]" />
        <span className="px-2 py-0.5 rounded-full bg-[#F1F5F9] text-[#475569] border border-[rgba(15,23,42,0.06)]">
          {hasFixedBlocks ? "正文 · 锁定标记处仅供查看" : "OneDoc 可编辑正文"}
        </span>
        <div className="h-px flex-1 bg-[rgba(15,23,42,0.08)]" />
      </div>
    </div>
  ) : undefined;

  const previewBottomSlot =
    isRichSemanticDoc && matchedNativeTemplate && hasNativeSuffix ? (
      <div className="w-full flex flex-col items-center mt-2">
        <FixedZonePreviewBand
          position="suffix"
          nativeTemplate={matchedNativeTemplate}
          compactFluid={effectiveViewMode === "split"}
          truthState={truthState}
          isDesktopRuntime={desktopRuntime}
          openingInWord={openingWordRef}
          hasActiveEditCopySession={Boolean(
            activeEditCopySession &&
              activeEditCopySession.templateId === matchedNativeTemplate.id
          )}
          onOpenDocxPreview={() => setViewMode("docx_preview")}
          onOpenInWord={() => void handleOpenInWordReference()}
          onEditFixedZones={
            desktopRuntime
              ? () => void startEditDotxInWord(matchedNativeTemplate.id)
              : undefined
          }
          onReloadEditCopy={() => void reloadDotxEditCopySession()}
        />
      </div>
    ) : undefined;

  const renderCodeEditor = () =>
    activeFileKind === "od" ? (
      <CodeEditor
        key={writingPolicy ? `protected-${doc.id}-${activeFilePath}` : "od"}
        value={odDocXml}
        commitChange={writingPolicy ? (next, previous) => {
          const current = useAppStore.getState();
          if (current.document.id !== doc.id || current.activeFilePath !== activeFilePath ||
              previous !== current.odDocXml || current.activeNativeTemplate?.writingPolicy !== writingPolicy) {
            showToast("error", STALE_WRITING_ERROR);
            return false;
          }
          return updateOdDocXml(next);
        } : undefined}
        onChange={(next) => {
          updateOdDocXml(next);
        }}
        onSave={() => void saveActiveFile()}
        language="xml"
      />
    ) : (
      <CodeEditor
        value={rawText}
        onChange={updateRawText}
        onSave={() => void saveActiveFile()}
        language={
          isPlainTextJson || activeFileKind === "txt" ? "text" : "markdown"
        }
      />
    );

  const showLegacySplitSource =
    !isRichSemanticDoc &&
    (effectiveViewMode === "source" || effectiveViewMode === "split");
  const showRichFullSource =
    isRichSemanticDoc && effectiveViewMode === "source";
  const showPagedPreview =
    (effectiveViewMode === "preview" || effectiveViewMode === "split") &&
    !isPlainTextJson;
  const showRichSplitSource =
    isRichSemanticDoc &&
    effectiveViewMode === "split" &&
    splitRightTab === "source";
  const showNonDesktopTruthFallback =
    isRichSemanticDoc && !desktopRuntime && liveLayoutMode !== "background";

  return (
    <main className="flex-1 min-w-0 flex flex-col h-full overflow-hidden bg-[var(--surface-canvas)]">
      {writingPolicy && !hasFixedBlocks && (
        <div className="no-print shrink-0 border-b border-[var(--border-hairline)] bg-white px-4 py-2 text-xs text-slate-600">
          <strong className="mr-2 text-slate-800">填写项受保护</strong>
          正文可以编辑，请在文档字段表单中填写对应内容。
        </div>
      )}
      {writingPolicy && hasFixedBlocks && (
        <div className="no-print shrink-0 border-b border-[var(--border-hairline)] bg-white px-4 py-2 text-xs text-slate-600">
          <strong className="mr-2 text-slate-800">固定内容受保护</strong>
          {[writingPolicy.prefixIds.length ? `开头 ${writingPolicy.prefixIds.length} 块` : "",
            writingPolicy.suffixIds.length ? `末尾 ${writingPolicy.suffixIds.length} 块` : ""].filter(Boolean).join("和")}
          仅供查看，可编辑正文{writingPolicy.editableFieldKeys.length ? "和指定填写项" : ""}。
        </div>
      )}
      <CanvasBanners
        odCorruptError={odCorruptError}
        viewMode={viewMode}
        onSwitchToSource={() => setViewMode("source")}
        pendingOdRecoveryDraft={pendingOdRecoveryDraft}
        odDiskRevision={odDiskRevision}
        onDiscardRecoveryDraft={discardOdRecoveryDraft}
        onRestoreRecoveryDraft={restoreOdRecoveryDraft}
        templateUpgradeBanner={templateUpgradeBanner}
        onDismissTemplateUpgrade={dismissTemplateUpgradeBanner}
        onSyncUpgradedTemplate={syncUpgradedTemplate}
        showUninstalledTemplateBanner={showUninstalledTemplateBanner}
        templateSnapshot={templateSnapshot}
        installingEmbedded={installingEmbedded}
        onInstallEmbeddedTemplate={() => void handleInstallEmbeddedTemplate()}
        onDismissEmbeddedBanner={() => setDismissedEmbeddedKey(embeddedBannerKey)}
        activeEditCopySession={activeEditCopySession}
        onReloadEditCopy={() => void reloadDotxEditCopySession()}
        onCancelEditCopy={() => void cancelActiveEditCopySession()}
      />

      <FindReplaceBar
        caseSensitive={findCaseSensitive}
        onCaseSensitiveChange={setFindCaseSensitive}
        onActiveBlockChange={setActiveFindBlockId}
      />

      <div className="flex-1 min-h-0 relative isolate flex overflow-hidden">
        {(showLegacySplitSource || showRichFullSource) && (
          <div
            className={`no-print ${
              effectiveViewMode === "split"
                ? "w-1/2 border-r border-[var(--border-hairline)]"
                : "w-full"
            } h-full min-w-0`}
          >
            {renderCodeEditor()}
          </div>
        )}

        {showPagedPreview && (
          <div
            className={
              effectiveViewMode === "split"
                ? `w-1/2 h-full min-w-0 ${
                    isRichSemanticDoc
                      ? "border-r border-[var(--border-hairline)]"
                      : ""
                  }`
                : "w-full h-full min-w-0"
            }
          >
            <PagedPreview
              compactFluid={effectiveViewMode === "split"}
              onFocusPromptForBlock={onFocusPromptForBlock}
              findCaseSensitive={findCaseSensitive}
              activeFindBlockId={activeFindBlockId}
              topSlot={previewTopSlot}
              bottomSlot={previewBottomSlot}
              scrollContainerRef={setEditorScrollEl}
              pageBreakBeforeBlock={pageBreakBeforeBlock}
              staleTruthBlockIds={staleTruthBlockIds}
              onWordPageBreakClick={handleWordPageBreakClick}
            />
          </div>
        )}

        {showRichSplitSource && (
          <div className="no-print w-1/2 h-full min-w-0 flex flex-col overflow-hidden bg-white">
            <div className="h-10 px-3 shrink-0 bg-[#FAFBFC] border-b border-[rgba(15,23,42,0.06)] flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <SplitRightTabSwitch
                  activeTab="source"
                  onChange={setSplitRightTab}
                />
                <span className="text-xs font-medium text-[#64748B] truncate">
                  {activeFileKind === "od" ? "doc.xml 源码" : "文档源码"}
                </span>
              </div>
            </div>
            <div className="flex-1 min-h-0 overflow-hidden">
              {renderCodeEditor()}
            </div>
          </div>
        )}

        {showNonDesktopTruthFallback && (
          <div
            className={
              liveLayoutMode === "split-right"
                ? "w-1/2 h-full min-w-0 flex flex-col overflow-hidden"
                : "flex-1 min-h-0 flex flex-col overflow-hidden"
            }
          >
            {liveLayoutMode === "split-right" && (
              <div className="h-10 px-3 shrink-0 bg-[#FAFBFC] border-b border-[rgba(15,23,42,0.06)] flex items-center gap-2">
                <SplitRightTabSwitch
                  activeTab="truth"
                  onChange={setSplitRightTab}
                />
              </div>
            )}
            <DesktopTruthFallbackCard
              onBackToPreview={() => setViewMode("preview")}
            />
          </div>
        )}

        {shouldMountLiveOdPreview && (
          <LiveOdDocxPreview
            ref={pdfSurfaceRef}
            visible={liveLayoutMode !== "background"}
            layoutMode={liveLayoutMode}
            doc={doc}
            odDocXml={odDocXml}
            activeStyle={activeStyle}
            activeNativeTemplate={matchedNativeTemplate}
            odPath={activeFileKind === "od" ? activeFilePath : null}
            workspacePath={workspacePath}
            fileName={activeFileName}
            docContentVersion={docContentVersion}
            styleVersion={styleVersion}
            odAssets={odAssets}
            isAgentRunning={isAgentRunning}
            corruptError={odCorruptError}
            splitRightTab={splitRightTab}
            onSplitRightTabChange={setSplitRightTab}
            syncScrollEnabled={syncScrollEnabled}
            onToggleSyncScroll={() => setSyncScrollEnabled((v) => !v)}
            onSwitchToSource={() => setViewMode("source")}
            onTruthStateChange={setTruthState}
            onPdfBlockClick={splitSync.handlePdfBlockClick}
            onActiveScrollContainerChange={setPdfScrollEl}
          />
        )}

        {/* Quiet 28px Floating Bottom-Right Corner Status Pill */}
        {effectiveViewMode !== "docx_preview" && (
          <div
            role="status"
            aria-label="文档状态栏"
            title={telemetrySummary}
            className="no-print absolute bottom-4 right-4 z-20 h-7 px-3 rounded-full bg-white/95 onedoc-lens-elevation flex items-center gap-1.5 text-[11.5px] font-mono text-[#475569] tabular-nums select-none"
          >
            <span
              className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                isDirty
                  ? "bg-[#D97706]"
                  : lastSavedAt
                  ? "bg-[#0E7A5F]"
                  : "bg-[#2563EB]"
              }`}
              aria-hidden="true"
            />

            {effectiveViewMode === "split" ? (
              <span>分屏</span>
            ) : effectiveViewMode === "source" ? (
              <span>源码</span>
            ) : (
              <span className="text-[#0F172A] font-medium">
                {activeStyle.page.size}
              </span>
            )}

            {effectiveViewMode === "preview" && (
              <>
                <span className="text-[#94A3B8]" aria-hidden="true">
                  ·
                </span>
                <div className="inline-flex items-center gap-0.5">
                  <button
                    type="button"
                    onClick={() => setZoom(zoom - 0.1)}
                    aria-label="缩小预览"
                    title="缩小预览"
                    className="p-0.5 rounded-full text-[#64748B] hover:text-[#0F172A] hover:bg-[#EEF1F5] transition-colors duration-150 cursor-pointer"
                  >
                    <Minus className="w-3 h-3" strokeWidth={1.5} />
                  </button>
                  <button
                    type="button"
                    onClick={() => setZoom(1)}
                    aria-label="重置缩放"
                    title="点击重置缩放为 100%"
                    className="px-1 rounded text-[#0F172A] hover:bg-[#EEF1F5] transition-colors duration-150 cursor-pointer"
                  >
                    {Math.round(zoom * 100)}%
                  </button>
                  <button
                    type="button"
                    onClick={() => setZoom(zoom + 0.1)}
                    aria-label="放大预览"
                    title="放大预览"
                    className="p-0.5 rounded-full text-[#64748B] hover:text-[#0F172A] hover:bg-[#EEF1F5] transition-colors duration-150 cursor-pointer"
                  >
                    <Plus className="w-3 h-3" strokeWidth={1.5} />
                  </button>
                </div>
              </>
            )}

            {effectiveViewMode === "split" && (
              <>
                <span className="text-[#94A3B8]" aria-hidden="true">
                  ·
                </span>
                <span>{activeStyle.page.size}</span>
              </>
            )}

            <span className="text-[#94A3B8]" aria-hidden="true">
              ·
            </span>
            <span>
              {effectiveViewMode === "source"
                ? `${charCount}字`
                : `${estimatedPages}页 · ${charCount}字`}
            </span>

            <span className="text-[#94A3B8]" aria-hidden="true">
              ·
            </span>
            <span
              className={`font-medium ${
                isDirty ? "text-[#B45309]" : "text-[#0F172A]"
              }`}
            >
              {saveLabel}
            </span>
          </div>
        )}
      </div>
    </main>
  );
}
