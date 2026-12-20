import { isWritingSnapshot } from "../../lib/writingPolicy";
import { forwardRef, useCallback, useEffect, useMemo } from "react";
import { Loader2 } from "lucide-react";
import {
  buildAssetsCacheKey,
  buildOdPreviewCacheKey,
} from "../../lib/odPreviewController";
import { computeOdXmlRevision } from "../../lib/odxml";
import type { LayoutMap } from "../../lib/pdf/layoutMap";
import {
  clampPdfZoom,
  formatTruthRenderBadge,
  PDF_ZOOM_STEP,
} from "../../lib/renderDisplay";
import { computeStyleFingerprint } from "../../lib/style";
import { isTauriRuntime } from "../../lib/tauri";
import { useAppStore } from "../../store/useAppStore";
import type {
  DocBlock,
  DocDocument,
  RenderEnginePreference,
} from "../../types/document";
import type { DotxTemplateEntry, StyleProfile } from "../../types/style";
import {
  PdfJsSurface,
  type PdfJsSurfaceHandle,
} from "../pdf/PdfJsSurface";
import {
  LiveOdDocxCorruptFallback,
  LiveOdDocxToolbar,
} from "./LiveOdDocxChrome";
import { useApproxDocxFallback } from "./useApproxDocxFallback";
import {
  useLiveOdTruthRender,
  type TruthPdfState,
} from "./useLiveOdTruthRender";
import "../docx-preview.css";

export type LiveOdPreviewLayoutMode = "full" | "split-right" | "background";

export interface LiveOdTruthStateSnapshot {
  effectiveMode: "truth" | "approx";
  truthPdf: TruthPdfState | null;
  truthLoading: boolean;
  truthUpdating: boolean;
  truthError: string | null;
  truthCacheKey: string;
  degradedReason: string | null;
  layoutMap?: LayoutMap | null;
  lastRenderedBlocks?: DocBlock[] | null;
}

export interface LiveOdDocxPreviewProps {
  visible: boolean;
  layoutMode?: LiveOdPreviewLayoutMode;
  doc: DocDocument;
  odDocXml: string;
  activeStyle: StyleProfile;
  activeNativeTemplate?: DotxTemplateEntry | null;
  odPath: string | null;
  workspacePath: string | null;
  fileName: string;
  docContentVersion: number;
  styleVersion: number;
  odAssets: Record<string, string>;
  isAgentRunning: boolean;
  corruptError: string | null;
  splitRightTab?: "truth" | "source";
  onSplitRightTabChange?: (tab: "truth" | "source") => void;
  syncScrollEnabled?: boolean;
  onToggleSyncScroll?: () => void;
  onSwitchToSource: () => void;
  onTruthStateChange?: (state: LiveOdTruthStateSnapshot) => void;
  onPdfBlockClick?: (blockId: string, page: number) => void;
  onLayoutMapChange?: (layoutMap: LayoutMap | null) => void;
  onActiveScrollContainerChange?: (container: HTMLDivElement | null) => void;
}

export const LiveOdDocxPreview = forwardRef<
  PdfJsSurfaceHandle,
  LiveOdDocxPreviewProps
>(function LiveOdDocxPreview(
  {
    visible,
    layoutMode,
    doc,
    odDocXml,
    activeStyle,
    activeNativeTemplate,
    odPath,
    workspacePath,
    fileName,
    docContentVersion,
    styleVersion,
    odAssets,
    isAgentRunning,
    corruptError,
    splitRightTab = "truth",
    onSplitRightTabChange,
    syncScrollEnabled = true,
    onToggleSyncScroll,
    onSwitchToSource,
    onTruthStateChange,
    onPdfBlockClick,
    onLayoutMapChange,
    onActiveScrollContainerChange,
  },
  ref
) {
  const resolvedLayoutMode: LiveOdPreviewLayoutMode =
    layoutMode ?? (visible ? "full" : "background");
  const isVisible = visible && resolvedLayoutMode !== "background";

  const assetsKey = useMemo(() => buildAssetsCacheKey(odAssets), [odAssets]);
  const contentFingerprint = useMemo(
    () => `${docContentVersion}:${computeOdXmlRevision(odDocXml)}`,
    [docContentVersion, odDocXml]
  );
  const matchingNative =
    activeNativeTemplate && activeNativeTemplate.id === activeStyle.id
      ? activeNativeTemplate
      : null;
  const nativeTemplateId = matchingNative?.id;
  const nativeShellHash = matchingNative?.shellHash;
  const nativeTemplateRevision = isWritingSnapshot(matchingNative) ? matchingNative.templateRevision : undefined;
  const hnChoice = matchingNative?.writingPolicy ? undefined : matchingNative?.doubleNumbering?.recommendedChoice;
  const headingNumberingMode =
    hnChoice === "native" || hnChoice === "suppress" ? hnChoice : undefined;
  const styleFingerprint = useMemo(() => {
    const baseFp = computeStyleFingerprint(activeStyle).slice(0, 16);
    if (!nativeTemplateId) return baseFp;
    return `${baseFp}:${nativeTemplateId}:${nativeShellHash ?? ""}:${nativeTemplateRevision ?? ""}:${headingNumberingMode ?? ""}`;
  }, [
    styleVersion,
    activeStyle,
    nativeTemplateId,
    nativeShellHash,
    nativeTemplateRevision,
    headingNumberingMode,
  ]);
  const targetCacheKey = buildOdPreviewCacheKey({
    odPath,
    docContentVersion: contentFingerprint,
    styleVersion: styleFingerprint,
    assetsKey,
    nativeTemplateId,
    nativeShellHash,
    nativeTemplateRevision,
    headingNumberingMode,
  });
  const docIdentityKey = `${odPath ?? "__unsaved__"}::${doc.id}`;
  const docKey = `od:${odPath ?? doc.id}`;
  const styleStudioOpen = useAppStore((s) => s.styleStudioOpen);
  const renderEnginePreference = useAppStore((s) => s.renderEnginePreference);
  const setRenderEnginePreference = useAppStore(
    (s) => s.setRenderEnginePreference
  );

  const truth = useLiveOdTruthRender({
    visible: isVisible,
    suspended: styleStudioOpen,
    doc,
    activeStyle,
    odPath,
    workspacePath,
    nativeTemplateId,
    nativeShellHash,
    nativeTemplateRevision,
    headingNumberingMode,
    targetCacheKey,
    docIdentityKey,
    docKey,
    renderEnginePreference,
    isAgentRunning,
    corruptError,
  });

  const approx = useApproxDocxFallback({
    active: !styleStudioOpen && truth.effectiveMode === "approx",
    visible: isVisible,
    doc,
    activeStyle,
    odPath,
    workspacePath,
    nativeTemplateId,
    nativeShellHash,
    nativeTemplateRevision,
    headingNumberingMode,
    contentFingerprint,
    styleFingerprint,
    assetsKey,
    targetCacheKey,
    docIdentityKey,
    isAgentRunning,
    corruptError,
    reloadNonce: truth.reloadNonce,
  });

  const { handleLayoutMapChange } = truth;
  const handleSurfaceLayoutMapChange = useCallback(
    (nextMap: LayoutMap | null) => {
      handleLayoutMapChange(nextMap);
      onLayoutMapChange?.(nextMap);
    },
    [handleLayoutMapChange, onLayoutMapChange]
  );

  const hiddenContainerProps = !isVisible
    ? ({
        "aria-hidden": true,
        inert: true,
        style: {
          position: "absolute",
          inset: 0,
          visibility: "hidden",
          pointerEvents: "none",
          zIndex: -10,
          contain: "layout paint style",
        },
      } as const)
    : {};

  const isTruth = truth.effectiveMode === "truth";

  useEffect(() => {
    onTruthStateChange?.({
      effectiveMode: truth.effectiveMode,
      truthPdf: truth.truthPdf,
      truthLoading: truth.truthLoading,
      truthUpdating: truth.truthUpdating,
      truthError: truth.truthError,
      truthCacheKey: truth.truthCacheKey,
      degradedReason: truth.degradedReason,
      layoutMap: truth.layoutMap,
      lastRenderedBlocks: truth.lastRenderedBlocks,
    });
  }, [
    onTruthStateChange,
    truth.effectiveMode,
    truth.truthPdf,
    truth.truthLoading,
    truth.truthUpdating,
    truth.truthError,
    truth.degradedReason,
    truth.truthCacheKey,
    truth.layoutMap,
    truth.lastRenderedBlocks,
  ]);

  const expectedEngine =
    renderEnginePreference !== "auto"
      ? renderEnginePreference
      : truth.enginesStatus?.activeEngine?.kind;
  const expectedEngineVersion =
    expectedEngine === truth.enginesStatus?.activeEngine?.kind
      ? truth.enginesStatus?.activeEngine?.version
      : truth.enginesStatus?.engines.find((e) => e.kind === expectedEngine)
          ?.version;
  const engineBadgeLabel = isTruth
    ? formatTruthRenderBadge({
        engine: truth.truthPdf?.engine ?? expectedEngine,
        engineVersion: truth.truthPdf?.engineVersion ?? expectedEngineVersion,
        cached: truth.truthPdf?.cached,
        durationMs: truth.truthPdf?.durationMs,
      })
    : "近似预览";

  const handleSelectRenderEngine = (pref: RenderEnginePreference) => {
    if (pref === renderEnginePreference) {
      truth.triggerReload();
    } else {
      truth.prepareEngineSwitch();
      setRenderEnginePreference(pref);
    }
  };

  const canSwitchToTruth = Boolean(
    isTauriRuntime() &&
      (truth.enginesStatus?.available ||
        (renderEnginePreference !== "auto" &&
          truth.enginesStatus?.engines.some(
            (e) => e.kind === renderEnginePreference
          )))
  );

  const activeLoading = isTruth
    ? truth.truthLoading || truth.surfaceLoading
    : approx.loading;
  const activeUpdating = isTruth
    ? truth.truthUpdating || truth.surfaceUpdating
    : approx.updating;
  const activePagesCount = isTruth ? truth.truthPagesCount : approx.pageCount;
  const activeCurrentPage = isTruth
    ? truth.truthCurrentPage
    : approx.viewport.currentPage;
  const activeZoom = isTruth ? truth.truthMeasuredScale : approx.viewport.zoom;
  const activeError = isTruth ? truth.truthError : approx.error;

  const approxScaledWidth =
    approx.viewport.naturalSize.width > 0
      ? Math.ceil(approx.viewport.naturalSize.width * approx.viewport.zoom)
      : undefined;
  const approxScaledHeight =
    approx.viewport.naturalSize.height > 0
      ? Math.ceil(approx.viewport.naturalSize.height * approx.viewport.zoom)
      : undefined;

  const containerCls = !isVisible
    ? "no-print flex flex-col overflow-hidden bg-[#F2F3F5]"
    : resolvedLayoutMode === "split-right"
    ? "w-1/2 h-full min-w-0 flex flex-col overflow-hidden bg-[#F2F3F5]"
    : "flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden bg-[#F2F3F5]";

  return (
    <div
      data-testid="live-od-docx-preview"
      data-layout-mode={resolvedLayoutMode}
      {...hiddenContainerProps}
      className={containerCls}
    >
      {isVisible && corruptError ? (
        <LiveOdDocxCorruptFallback
          corruptError={corruptError}
          onSwitchToSource={onSwitchToSource}
        />
      ) : (
        <>
          <LiveOdDocxToolbar
            fileName={fileName}
            activeStyleName={activeStyle.name}
            mode={truth.effectiveMode}
            layoutMode={resolvedLayoutMode}
            markupMode={truth.markupMode}
            splitRightTab={splitRightTab}
            syncScrollEnabled={syncScrollEnabled}
            engineBadgeLabel={engineBadgeLabel}
            degradedReason={truth.degradedReason}
            error={activeError}
            pageCount={activePagesCount}
            currentPage={activeCurrentPage}
            loading={activeLoading}
            updating={activeUpdating}
            statusLabel={isTruth ? truth.stageLabel : null}
            zoom={activeZoom}
            canFitWidth={
              isTruth
                ? activePagesCount > 0
                : approx.viewport.naturalSize.width > 0
            }
            canSwitchToTruth={canSwitchToTruth}
            enginesStatus={truth.enginesStatus}
            renderEnginePreference={renderEnginePreference}
            onSelectRenderEngine={handleSelectRenderEngine}
            onToggleMode={truth.toggleMode}
            onToggleMarkupMode={truth.toggleMarkupMode}
            onSplitRightTabChange={onSplitRightTabChange}
            onToggleSyncScroll={onToggleSyncScroll}
            onZoomOut={() => {
              if (isTruth) {
                truth.setTruthScaleMode(
                  clampPdfZoom(truth.truthMeasuredScale - PDF_ZOOM_STEP)
                );
              } else {
                approx.viewport.zoomOut();
              }
            }}
            onZoomReset={() => {
              if (isTruth) {
                truth.setTruthScaleMode(1);
              } else {
                approx.viewport.zoomReset();
              }
            }}
            onZoomIn={() => {
              if (isTruth) {
                truth.setTruthScaleMode(
                  clampPdfZoom(truth.truthMeasuredScale + PDF_ZOOM_STEP)
                );
              } else {
                approx.viewport.zoomIn();
              }
            }}
            onFitWidth={() => {
              if (isTruth) {
                truth.setTruthScaleMode("page-width");
                truth.setFitWidthNonce((n) => n + 1);
              } else {
                approx.viewport.fitWidthAction();
              }
            }}
            onReload={truth.triggerReload}
          />

          <div className="flex-1 min-h-0 relative overflow-hidden">
            {isVisible && activeLoading && activePagesCount === 0 && (
              <div className="absolute inset-0 z-10 flex items-center justify-center gap-2 bg-[#F2F3F5]/85 backdrop-blur-[1px] text-xs font-medium text-zinc-500">
                <Loader2 className="w-4 h-4 animate-spin text-indigo-600" />
                <span>
                  {isTruth
                    ? truth.stageLabel ?? "正在调用本机引擎生成真值页面预览..."
                    : "正在渲染近似 DOCX 预览..."}
                </span>
              </div>
            )}

            {isTruth ? (
              <PdfJsSurface
                ref={ref}
                pdfPath={truth.truthPdf?.pdfPath ?? null}
                resetKey={docIdentityKey}
                reloadNonce={truth.pdfVisualNonce}
                loadPagesOnDemand={!!activeNativeTemplate?.writingPolicy?.form}
                visible={isVisible}
                scaleMode={truth.truthScaleMode}
                fitWidthNonce={truth.fitWidthNonce}
                layoutMapBlockIds={truth.truthPdfBlockIds ?? undefined}
                onLayoutMapChange={handleSurfaceLayoutMapChange}
                onPdfBlockClick={onPdfBlockClick}
                onActiveScrollContainerChange={onActiveScrollContainerChange}
                onScaleChange={truth.setTruthMeasuredScale}
                onPagesCountChange={truth.setTruthPagesCount}
                onCurrentPageChange={truth.setTruthCurrentPage}
                onLoadStateChange={truth.handleLoadStateChange}
                onFirstVisualReady={truth.handleSurfaceFirstVisualReady}
              />
            ) : (
              <div
                ref={approx.viewport.scrollRef}
                className="h-full w-full overflow-auto py-8 px-6"
              >
                {approx.error && (
                  <div className="max-w-lg mx-auto mt-10 p-4 rounded-xl bg-rose-50/90 border border-rose-200/80 text-xs text-rose-700 leading-relaxed">
                    {approx.error}
                  </div>
                )}
                <div
                  style={{
                    width: approxScaledWidth
                      ? `${approxScaledWidth}px`
                      : undefined,
                    height: approxScaledHeight
                      ? `${approxScaledHeight}px`
                      : undefined,
                    margin: "0 auto",
                    position: "relative",
                    display: approx.error ? "none" : undefined,
                  }}
                >
                  <div
                    style={{
                      width:
                        approx.viewport.naturalSize.width > 0
                          ? `${approx.viewport.naturalSize.width}px`
                          : undefined,
                      transform: `scale(${approx.viewport.zoom})`,
                      transformOrigin: "top left",
                      opacity: approx.loading && approx.pageCount === 0 ? 0 : 1,
                      position: "relative",
                    }}
                    className="transition-opacity duration-150"
                  >
                    <div
                      ref={approx.viewport.hostRef}
                      className="onedoc-docx-host select-text"
                    />
                    <div
                      ref={approx.stagingRef}
                      aria-hidden="true"
                      className="onedoc-docx-host"
                      style={{
                        position: "absolute",
                        top: 0,
                        left: 0,
                        visibility: "hidden",
                        pointerEvents: "none",
                        zIndex: -1,
                      }}
                    />
                  </div>
                </div>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
});
