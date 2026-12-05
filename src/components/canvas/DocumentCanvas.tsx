import { useMemo, useState } from "react";
import { FileText, ZoomIn, ZoomOut } from "lucide-react";
import { BUILTIN_STYLE_PRESETS } from "../../presets/stylePresets";
import { isTauriRuntime } from "../../lib/tauri";
import { useActiveStyle, useAppStore } from "../../store/useAppStore";
import type { ViewMode } from "../../types/workspace";
import { CodeEditor } from "../CodeEditor";
import { DocxPreviewPane } from "../docx/DocxPreviewPane";
import { FindReplaceBar } from "../FindReplaceBar";
import { PagedPreview } from "../preview/PagedPreview";
import { PdfPreviewPane } from "../docx/PdfPreviewPane";
import { CanvasBanners } from "./CanvasBanners";
import { LiveOdDocxPreview } from "./LiveOdDocxPreview";

interface DocumentCanvasProps {
  onFocusPromptForBlock?: (blockId: string) => void;
}

export function DocumentCanvas({ onFocusPromptForBlock }: DocumentCanvasProps) {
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
  const pendingOdRecoveryDraft = useAppStore((s) => s.pendingOdRecoveryDraft);
  const templateUpgradeBanner = useAppStore((s) => s.templateUpgradeBanner);
  const templateSnapshot = useAppStore((s) => s.templateSnapshot);
  const stylesLoaded = useAppStore((s) => s.stylesLoaded);
  const doc = useAppStore((s) => s.document);
  const isDirty = useAppStore((s) => s.isDirty);
  const lastSavedAt = useAppStore((s) => s.lastSavedAt);

  const updateRawText = useAppStore((s) => s.updateRawText);
  const updateOdDocXml = useAppStore((s) => s.updateOdDocXml);
  const restoreOdRecoveryDraft = useAppStore((s) => s.restoreOdRecoveryDraft);
  const discardOdRecoveryDraft = useAppStore((s) => s.discardOdRecoveryDraft);
  const syncUpgradedTemplate = useAppStore((s) => s.syncUpgradedTemplate);
  const dismissTemplateUpgradeBanner = useAppStore(
    (s) => s.dismissTemplateUpgradeBanner
  );
  const installEmbeddedTemplate = useAppStore((s) => s.installEmbeddedTemplate);
  const saveActiveFile = useAppStore((s) => s.saveActiveFile);
  const activeStyle = useActiveStyle();
  const customStyles = useAppStore((s) => s.customStyles);
  const dotxTemplates = useAppStore((s) => s.dotxTemplates);
  const activeNativeTemplate = useAppStore((s) => s.activeNativeTemplate);

  const [findCaseSensitive, setFindCaseSensitive] = useState(false);
  const [activeFindBlockId, setActiveFindBlockId] = useState<string | null>(
    null
  );
  const [installingEmbedded, setInstallingEmbedded] = useState(false);
  const [dismissedEmbeddedKey, setDismissedEmbeddedKey] = useState<
    string | null
  >(null);

  const allStyles = useMemo(() => {
    const base = [...BUILTIN_STYLE_PRESETS, ...customStyles];
    const seen = new Set(base.map((s) => s.id));
    for (const d of dotxTemplates) {
      if (!seen.has(d.id)) {
        seen.add(d.id);
        base.push(d.profile);
      }
    }
    return base;
  }, [customStyles, dotxTemplates]);
  const matchedNativeTemplate =
    activeNativeTemplate && activeNativeTemplate.id === activeStyle.id
      ? activeNativeTemplate
      : null;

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

  const embeddedBannerKey = `${activeFilePath ?? doc.id}::${templateSnapshot.id}`;
  const showUninstalledTemplateBanner =
    activeFileKind === "od" &&
    (stylesLoaded || !desktopRuntime) &&
    !allStyles.some((s) => s.id === templateSnapshot.id) &&
    dismissedEmbeddedKey !== embeddedBannerKey;

  const sectionBreakCount = doc.blocks.filter(
    (b) => b.type === "section_break"
  ).length;
  const charCount = isPlainTextJson
    ? rawText.length
    : doc.blocks.reduce((acc, b) => {
        if ("text" in b && typeof b.text === "string") return acc + b.text.length;
        if (b.type === "paragraph")
          return acc + b.runs.reduce((s, r) => s + r.text.length, 0);
        return acc;
      }, 0);

  const saveIndicator = isDirty
    ? "未保存更改"
    : lastSavedAt
    ? "已自动保存"
    : "";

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

  const keepBackgroundDocxPreviewMounted =
    activeFileKind === "od" && desktopRuntime;

  return (
    <main className="flex-1 min-w-0 flex flex-col h-full overflow-hidden bg-[#F2F3F5]">
      <CanvasBanners
        odCorruptError={odCorruptError}
        viewMode={viewMode}
        onSwitchToSource={() => setViewMode("source")}
        pendingOdRecoveryDraft={pendingOdRecoveryDraft}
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
      />

      <FindReplaceBar
        caseSensitive={findCaseSensitive}
        onCaseSensitiveChange={setFindCaseSensitive}
        onActiveBlockChange={setActiveFindBlockId}
      />

      <div className="flex-1 min-h-0 relative isolate flex overflow-hidden">
        {keepBackgroundDocxPreviewMounted && (
          <LiveOdDocxPreview
            visible={effectiveViewMode === "docx_preview"}
            doc={doc}
            odDocXml={odDocXml}
            activeStyle={activeStyle}
            activeNativeTemplate={matchedNativeTemplate}
            odPath={activeFilePath}
            workspacePath={workspacePath}
            fileName={activeFileName}
            docContentVersion={docContentVersion}
            styleVersion={styleVersion}
            odAssets={odAssets}
            isAgentRunning={isAgentRunning}
            corruptError={odCorruptError}
            onSwitchToSource={() => setViewMode("source")}
          />
        )}

        {effectiveViewMode === "docx_preview" ? (
          !keepBackgroundDocxPreviewMounted &&
          (!desktopRuntime ? (
            <div className="flex-1 min-h-0 flex items-center justify-center p-6 bg-[#F2F3F5]">
              <div className="max-w-md w-full p-5 rounded-xl bg-white border border-zinc-200/85 shadow-xs text-center space-y-3">
                <div className="w-10 h-10 rounded-xl bg-indigo-50 border border-indigo-200/70 flex items-center justify-center mx-auto text-indigo-600">
                  <FileText className="w-5 h-5" />
                </div>
                <div className="space-y-1">
                  <h3 className="text-sm font-semibold text-zinc-900">
                    实时真 DOCX 预览需要桌面端引擎
                  </h3>
                  <p className="text-xs text-zinc-500 leading-relaxed">
                    当前处于浏览器预览环境，无法调用本地排版引擎渲染真实
                    页面预览。请在 Tauri 桌面端中使用此视图，或切回「编辑」。
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setViewMode("preview")}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-zinc-900 hover:bg-zinc-800 text-white transition-colors cursor-pointer"
                >
                  <span>返回编辑</span>
                </button>
              </div>
            </div>
          ) : (
            <LiveOdDocxPreview
              visible={true}
              doc={doc}
              odDocXml={odDocXml}
              activeStyle={activeStyle}
              activeNativeTemplate={matchedNativeTemplate}
              odPath={null}
              workspacePath={workspacePath}
              fileName={activeFileName}
              docContentVersion={docContentVersion}
              styleVersion={styleVersion}
              odAssets={odAssets}
              isAgentRunning={isAgentRunning}
              corruptError={odCorruptError}
              onSwitchToSource={() => setViewMode("source")}
            />
          ))
        ) : (
          <>
            {(effectiveViewMode === "source" ||
              effectiveViewMode === "split") && (
              <div
                className={`no-print ${
                  effectiveViewMode === "split"
                    ? "w-1/2 border-r border-zinc-200/75"
                    : "w-full"
                } h-full min-w-0`}
              >
                {activeFileKind === "od" ? (
                  <CodeEditor
                    value={odDocXml}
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
                      isPlainTextJson || activeFileKind === "txt"
                        ? "text"
                        : "markdown"
                    }
                  />
                )}
              </div>
            )}

            {(effectiveViewMode === "preview" ||
              effectiveViewMode === "split") &&
              !isPlainTextJson && (
                <div
                  className={
                    effectiveViewMode === "split"
                      ? "w-1/2 h-full min-w-0"
                      : "w-full h-full min-w-0"
                  }
                >
                  <PagedPreview
                    compactFluid={effectiveViewMode === "split"}
                    onFocusPromptForBlock={onFocusPromptForBlock}
                    findCaseSensitive={findCaseSensitive}
                    activeFindBlockId={activeFindBlockId}
                  />
                </div>
              )}
          </>
        )}
      </div>

      <footer className="no-print h-8 shrink-0 bg-white/95 backdrop-blur-xs border-t border-zinc-200/75 px-3.5 flex items-center justify-between gap-3 text-[11px] text-zinc-500">
        <div className="flex items-center gap-3 min-w-0 overflow-hidden tabular-nums">
          <span className="truncate">
            版式{" "}
            <strong className="font-medium text-zinc-800">
              {activeStyle.page.size}
            </strong>{" "}
            <span className="text-zinc-400">
              ({activeStyle.page.widthMm}×{activeStyle.page.heightMm}mm)
            </span>
          </span>
          <span className="w-px h-3 bg-zinc-200/80 shrink-0" />
          <span className="truncate">
            正文{" "}
            <strong className="font-medium text-zinc-800">
              {activeStyle.typography.body.fontZh}
            </strong>{" "}
            <span className="text-zinc-600">
              {activeStyle.typography.body.sizePt}pt
            </span>
          </span>
          <span className="w-px h-3 bg-zinc-200/80 shrink-0 hidden sm:inline-block" />
          <span className="shrink-0 hidden sm:inline">
            区块{" "}
            <strong className="font-medium text-zinc-800">
              {doc.blocks.length}
            </strong>
          </span>
          {sectionBreakCount > 0 && (
            <span className="shrink-0 hidden md:inline">
              分节符{" "}
              <strong className="font-medium text-indigo-700">
                {sectionBreakCount}
              </strong>
            </span>
          )}
          <span className="shrink-0">
            字数 <strong className="font-medium text-zinc-800">{charCount}</strong>
          </span>
          {saveIndicator && (
            <>
              <span className="w-px h-3 bg-zinc-200/80 shrink-0 hidden md:inline-block" />
              <span
                className={`shrink-0 hidden md:inline-flex items-center gap-1.5 ${
                  isDirty ? "text-amber-600" : "text-emerald-600"
                }`}
                title={
                  lastSavedAt
                    ? `最近保存: ${new Date(lastSavedAt).toLocaleTimeString()}`
                    : undefined
                }
              >
                <span
                  className={`w-1.5 h-1.5 rounded-full ${
                    isDirty ? "bg-amber-500" : "bg-emerald-500"
                  }`}
                />
                <span>{saveIndicator}</span>
              </span>
            </>
          )}
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          {effectiveViewMode === "docx_preview" ? (
            <span className="hidden lg:inline text-zinc-400">
              真值页面预览 · 与系统 Word / WPS 导出一致
            </span>
          ) : effectiveViewMode === "split" ? (
            <span className="hidden lg:inline text-zinc-400">
              分屏自适应排版 · 单击选中 / 双击微调文字
            </span>
          ) : effectiveViewMode === "source" ? (
            <span className="hidden lg:inline text-zinc-400">
              源码编辑 · Ctrl+S 保存
            </span>
          ) : (
            <>
              <span className="hidden lg:inline text-zinc-400">
                单击区块选中 · 双击直接微调文字
              </span>
              <div className="flex items-center gap-0.5 bg-zinc-100/80 border border-zinc-200/60 rounded-lg p-0.5">
                <button
                  type="button"
                  onClick={() => setZoom(zoom - 0.1)}
                  className="p-0.5 rounded-md text-zinc-600 hover:text-zinc-900 hover:bg-white/80 transition-colors cursor-pointer"
                  title="缩小预览"
                >
                  <ZoomOut className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setZoom(1)}
                  className="min-w-[40px] px-1 text-center font-medium text-zinc-700 hover:text-zinc-900 hover:bg-white/80 rounded-md tabular-nums transition-colors cursor-pointer"
                  title="重置缩放为 100%"
                >
                  {Math.round(zoom * 100)}%
                </button>
                <button
                  type="button"
                  onClick={() => setZoom(zoom + 0.1)}
                  className="p-0.5 rounded-md text-zinc-600 hover:text-zinc-900 hover:bg-white/80 transition-colors cursor-pointer"
                  title="放大预览"
                >
                  <ZoomIn className="w-3.5 h-3.5" />
                </button>
              </div>
            </>
          )}
        </div>
      </footer>
    </main>
  );
}
