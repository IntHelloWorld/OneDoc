import { useEffect } from "react";
import {
  AlertTriangle,
  ArrowLeftRight,
  CheckCircle2,
  Crosshair,
  Loader2,
  RotateCcw,
  X,
} from "lucide-react";
import { PdfJsSurface, type PdfTargetAnchorMeta } from "../pdf/PdfJsSurface";
import { StudioConversionDiagBar } from "./StudioConversionDiagBar";
import { StudioSourceZoningOverlay } from "./StudioSourceZoningOverlay";
import { resolveSpecimenTargetBlockId } from "./studioPreviewDoc";
import type { TypographyRole } from "./styleStudioHelpers";
import type { useStudioDualCompare } from "./useStudioDualCompare";
import type { StudioZoningController } from "./useStudioZoning";

export interface StudioDualComparePaneProps {
  compare: ReturnType<typeof useStudioDualCompare>;
  zoning?: StudioZoningController;
  specimenWatermark?: string | null;
  activeRole?: TypographyRole;
  numberingFocused?: boolean;
  isGlobalTab?: boolean;
  onSelectTargetAnchor?: (anchorId: string, meta: PdfTargetAnchorMeta) => void;
}

function getBaseFileName(filePath?: string | null): string {
  if (!filePath) return "";
  const trimmed = filePath.trim();
  const idx = Math.max(trimmed.lastIndexOf("\\"), trimmed.lastIndexOf("/"));
  return idx >= 0 ? trimmed.slice(idx + 1) : trimmed;
}

export function StudioDualComparePane({
  compare,
  zoning,
  specimenWatermark = null,
  activeRole = "body",
  numberingFocused = false,
  isGlobalTab = false,
  onSelectTargetAnchor,
}: StudioDualComparePaneProps) {
  const { session, engineTierStatus } = compare;
  const canRenderSourceZoningOverlay = Boolean(
    zoning?.report &&
      engineTierStatus.isTruthGrade &&
      compare.leftPdfPath &&
      compare.leftLayoutMap &&
      compare.leftLayoutMap.anchors.length > 0
  );

  useEffect(() => {
    if (!isGlobalTab || !session?.importedDoc.blocks.length) return;
    const targetId = resolveSpecimenTargetBlockId(
      session.importedDoc.blocks,
      activeRole,
      numberingFocused
    );
    if (targetId) {
      compare.rightSurfaceRef.current?.scrollToBlock(targetId, {
        behavior: "smooth",
        align: "center",
      });
    }
  }, [
    isGlobalTab,
    activeRole,
    numberingFocused,
    session?.importedDoc.blocks,
    compare.rightSurfaceRef,
  ]);

  const tierTone =
    engineTierStatus.tier === "word_truth"
      ? "bg-[#E3F6EF] text-[#0E7A5F] border-[#A7F3D0]"
      : engineTierStatus.tier === "ole2_needs_docx"
        ? "bg-[#FDECEE] text-[#C2253A] border-[#F5C2C8]"
        : "bg-[#FEF3C7]/90 text-[#B45309] border-[#FDE68A]";

  const showSplit = !compare.compactSingleMode;
  const showLeftPane = showSplit || compare.activeAbSide === "source";
  const showRightPane = showSplit || compare.activeAbSide === "draft";
  const sourceFilename = getBaseFileName(
    session?.sourceFilePath ?? compare.sourceFilePath
  );

  return (
    <div
      data-testid="studio-dual-compare-pane"
      className="flex-1 min-w-0 min-h-0 flex flex-col bg-[#E8EAEE] overflow-hidden"
    >
      {/* Minimal Status & Compact A/B Strip */}
      <div className="px-3 py-1.5 border-b border-[rgba(15,23,42,0.08)] bg-white flex items-center justify-between gap-2 flex-wrap shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <span
            data-testid={`studio-dual-engine-${engineTierStatus.tier}`}
            className={`inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded-md border whitespace-nowrap ${tierTone}`}
          >
            {engineTierStatus.isTruthGrade ? (
              <CheckCircle2 className="w-3 h-3 shrink-0" strokeWidth={1.5} />
            ) : (
              <AlertTriangle className="w-3 h-3 shrink-0" strokeWidth={1.5} />
            )}
            <span>{engineTierStatus.badgeLabel}</span>
          </span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {compare.compactSingleMode && (
            <button
              type="button"
              data-testid="studio-ab-side-toggle-btn"
              onClick={() =>
                compare.setActiveAbSide(
                  compare.activeAbSide === "source" ? "draft" : "source"
                )
              }
              className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-md text-[11px] font-semibold bg-[#0F172A] text-white cursor-pointer whitespace-nowrap"
            >
              <ArrowLeftRight className="w-3 h-3" strokeWidth={1.5} />
              <span>
                {compare.activeAbSide === "source"
                  ? "A 参考范文（点击切到 B 模板预览）"
                  : "B 模板预览（点击切到 A 参考范文）"}
              </span>
            </button>
          )}

          <button
            type="button"
            aria-label="退出参考范文对照"
            onClick={compare.handleCloseCompare}
            title="退出双栏对照"
            className="p-1 rounded-md text-[#64748B] hover:text-[#0F172A] hover:bg-[#F1F5F9] cursor-pointer"
          >
            <X className="w-3.5 h-3.5" strokeWidth={1.5} />
          </button>
        </div>
      </div>

      {/* Non-OLE2 Source Intake / Macro / File Access Error Banner */}
      {compare.openError && engineTierStatus.tier !== "ole2_needs_docx" && (
        <div
          role="alert"
          data-testid="studio-dual-open-error-banner"
          className="px-3 py-1.5 bg-[#FDECEE] border-b border-[#F5C2C8] text-[11px] text-[#C2253A] flex items-center gap-2 shrink-0"
        >
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" strokeWidth={1.5} />
          <span>{compare.openError}</span>
        </div>
      )}

      {/* Explicit Engine Degradation or OLE2 .doc/.dot Missing-Engine Banner */}
      {engineTierStatus.notice && (
        <div
          role="status"
          data-testid={`studio-dual-tier-banner-${engineTierStatus.tier}`}
          className={`px-3 py-1.5 border-b text-[11px] flex items-center gap-2 shrink-0 ${
            engineTierStatus.tier === "ole2_needs_docx"
              ? "bg-[#FDECEE] border-[#F5C2C8] text-[#C2253A]"
              : "bg-[#FEF3C7]/90 border-[#FDE68A] text-[#92400E]"
          }`}
        >
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" strokeWidth={1.5} />
          <span>{engineTierStatus.notice}</span>
        </div>
      )}

      {/* Honest Contract + Body Conversion-Loss Diagnostics */}
      {session && (
        <StudioConversionDiagBar
          diagnostics={session.conversionDiagnostics}
          sourceKind={session.sourceKind}
          dotxNormalizedInMemory={session.dotxNormalizedInMemory}
          convertedFromLegacy={session.convertedFromLegacy}
          onJumpToAnchor={compare.handleJumpToDiagnosticAnchor}
        />
      )}

      {/* Independent Free-Scrolling Side-by-Side or Compact A/B Viewports */}
      <div className="flex-1 min-h-0 flex gap-2 p-2 overflow-hidden relative">
        {compare.openingSession && (
          <div className="absolute inset-0 z-10 flex items-center justify-center gap-2 bg-[#F2F3F5]/85 text-xs font-medium text-[#334155]">
            <Loader2
              className="w-4 h-4 animate-spin text-[#2563EB]"
              strokeWidth={1.5}
            />
            <span>正在解析参考范文并初始化对照预览...</span>
          </div>
        )}

        {showLeftPane && (
          <section
            data-testid="studio-compare-left-source"
            className="flex-1 min-w-0 min-h-0 flex flex-col rounded-lg bg-white border border-[rgba(15,23,42,0.08)] overflow-hidden"
          >
            <div className="px-3 py-1.5 border-b border-[rgba(15,23,42,0.06)] bg-[#F8FAFC] flex items-center justify-between gap-2 text-[11px] shrink-0">
              <div className="flex items-center gap-1.5 min-w-0">
                <span className="w-4 h-4 rounded bg-[#E2E8F0] text-[#0F172A] font-mono text-[10.5px] font-semibold flex items-center justify-center shrink-0">
                  A
                </span>
                <span className="font-semibold text-[#0F172A] shrink-0">
                  参考范文
                </span>
                {sourceFilename && (
                  <span
                    title={sourceFilename}
                    className="text-[#64748B] truncate"
                  >
                    {sourceFilename}
                  </span>
                )}
              </div>
              <span className="text-[#64748B] tabular-nums shrink-0">
                {compare.leftPages > 0
                  ? `${compare.leftCurrentPage} / ${compare.leftPages} 页`
                  : compare.leftLoading
                    ? "渲染中..."
                    : "近似"}
              </span>
            </div>
            {zoning?.report && !canRenderSourceZoningOverlay ? (
              <div
                data-testid="studio-a-zoning-fallback-hint"
                className="px-3 py-1 bg-[#FFFBEB] border-b border-[#FDE68A] text-[10.5px] text-[#92400E] shrink-0 truncate"
              >
                当前缺少文档坐标或引擎未达真渲染级，已隐藏文档画布切割线，请在左侧结构轨使用列表拆分与合并
              </div>
            ) : null}
            <div className="flex-1 min-h-0 relative">
              {compare.leftPdfPath ? (
                <PdfJsSurface
                  ref={compare.leftSurfaceRef}
                  pdfPath={compare.leftPdfPath}
                  resetKey={session?.sourceDocKey ?? "studio-src"}
                  visible={true}
                  scaleMode={compare.scaleMode}
                  fitWidthNonce={compare.fitWidthNonce}
                  externalLayoutMap={true}
                  disableTextSelection={true}
                  layoutMapBlockIds={compare.leftBookmarkIds}
                  onSelectTargetAnchor={onSelectTargetAnchor}
                  onLayoutMapChange={compare.setLeftLayoutMap}
                  onPagesCountChange={compare.setLeftPages}
                  onCurrentPageChange={compare.setLeftCurrentPage}
                />
              ) : (
                <div className="h-full flex items-center justify-center text-xs text-[#64748B] px-4 text-center">
                  {compare.openError
                    ? "范文无法在此环境转换为 PDF，请参考上方提示"
                    : compare.leftLoading
                      ? "正在生成参考范文 PDF..."
                      : "未生成范文 PDF，当前环境使用近似文本预览"}
                </div>
              )}
              {canRenderSourceZoningOverlay && zoning && compare.leftLayoutMap ? (
                <StudioSourceZoningOverlay
                  zoning={zoning}
                  leftLayoutMap={compare.leftLayoutMap}
                  getScrollContainer={() =>
                    compare.leftSurfaceRef.current?.getScrollContainer() ?? null
                  }
                  onSelectSegment={compare.selectSegment}
                  onPassThroughClick={(clientX, clientY) =>
                    compare.leftSurfaceRef.current?.selectTargetAtClientPoint?.(
                      clientX,
                      clientY
                    )
                  }
                />
              ) : null}
            </div>
          </section>
        )}

        {showRightPane && (
          <section
            data-testid="studio-compare-right-draft"
            className="flex-1 min-w-0 min-h-0 flex flex-col rounded-lg bg-white border border-[rgba(15,23,42,0.08)] overflow-hidden"
          >
            {/* Pane B Header */}
            <div className="px-3 py-1.5 border-b border-[rgba(15,23,42,0.06)] bg-[#F8FAFC] flex items-center justify-between gap-2 text-[11px] shrink-0">
              <div className="flex items-center gap-1.5 min-w-0">
                <span className="w-4 h-4 rounded bg-[#2563EB] text-white font-mono text-[10.5px] font-semibold flex items-center justify-center shrink-0">
                  B
                </span>
                <span className="font-semibold text-[#0F172A] truncate">
                  模板预览
                </span>
                {compare.rightUpdating && (
                  <span
                    data-testid="studio-b-updating-indicator"
                    className="inline-flex items-center gap-1 text-[10.5px] text-[#2563EB] shrink-0"
                  >
                    <Loader2 className="w-3 h-3 animate-spin" strokeWidth={1.5} />
                    <span>正在更新</span>
                  </span>
                )}
              </div>
              {specimenWatermark ? (
                <span
                  data-testid="studio-b-specimen-watermark"
                  className="text-[10.5px] text-[#64748B] shrink-0 whitespace-nowrap"
                >
                  {specimenWatermark}
                </span>
              ) : null}
            </div>

            {/* Option 1: Static On-Demand Excluded Segment Notice OUTSIDE & ABOVE PDF container */}
            {compare.excludedSegmentNotice && (
              <div className="px-3 py-1 bg-[#F8FAFC] border-b border-[rgba(15,23,42,0.08)] flex items-center justify-between gap-2 shrink-0">
                <div
                  role="status"
                  data-testid="studio-b-excluded-segment-notice"
                  className="text-[11px] text-[#475569] truncate"
                >
                  {compare.excludedSegmentNotice}
                </div>
                {zoning ? (
                  <button
                    type="button"
                    data-testid="studio-b-restore-segment-btn"
                    onClick={() => {
                      const activeId = compare.activeSegment?.id;
                      if (
                        activeId &&
                        zoning.segments.some((s) => s.id === activeId)
                      ) {
                        zoning.restoreClip([activeId]);
                      } else {
                        const firstExcluded = zoning.segments.find(
                          (s) => s.zoneState === "excluded"
                        );
                        zoning.restoreClip(firstExcluded ? [firstExcluded.id] : []);
                      }
                    }}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-white border border-[#93C5FD] text-[10.5px] font-medium text-[#1D4ED8] hover:bg-[#EFF6FF] shrink-0 cursor-pointer"
                  >
                    <RotateCcw className="w-3 h-3" strokeWidth={1.5} />
                    <span>恢复片段</span>
                  </button>
                ) : null}
              </div>
            )}

            {/* Option 1: Clean B PDF Container — ONLY <PdfJsSurface /> */}
            <div
              data-testid="studio-b-pdf-container"
              className="flex-1 min-h-0 relative"
            >
              {compare.rightPdfPath ? (
                <PdfJsSurface
                  ref={compare.rightSurfaceRef}
                  pdfPath={compare.rightPdfPath}
                  resetKey={session?.draftDocKey ?? "studio-draft"}
                  reloadNonce={compare.rightRenderNonce}
                  visible={true}
                  scaleMode={compare.scaleMode}
                  fitWidthNonce={compare.fitWidthNonce}
                  externalLayoutMap={false}
                  layoutMapBlockIds={compare.rightBookmarkIds}
                  onLayoutMapChange={compare.setRightLayoutMap}
                  onPagesCountChange={compare.setRightPages}
                  onCurrentPageChange={compare.setRightCurrentPage}
                />
              ) : (
                <div className="h-full flex items-center justify-center text-xs text-[#64748B] px-4 text-center">
                  {compare.rightResult?.error
                    ? `模板预览已降级：${compare.rightResult.error}`
                    : compare.rightRendering
                      ? "正在编译模板排版..."
                      : "暂无模板预览 PDF"}
                </div>
              )}
            </div>

            {/* Bottom-right control strip OUTSIDE PDF container */}
            <div className="px-3 py-1.5 border-t border-[rgba(15,23,42,0.06)] bg-[#FAFBFC] flex items-center justify-end gap-2 shrink-0">
              <button
                type="button"
                data-testid="studio-align-current-segment-btn"
                onClick={compare.alignToCurrentSegment}
                disabled={!session}
                className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-white hover:bg-[#EFF6FF] border border-[rgba(15,23,42,0.10)] text-[11px] font-medium text-[#334155] hover:text-[#1D4ED8] disabled:opacity-45 cursor-pointer transition-colors"
              >
                <Crosshair className="w-3 h-3" strokeWidth={1.5} />
                <span>对齐到当前片段</span>
              </button>
              <span
                data-testid="studio-b-page-counter"
                className="text-[11px] text-[#64748B] tabular-nums"
              >
                {compare.rightPages > 0
                  ? `${compare.rightCurrentPage} / ${compare.rightPages} 页`
                  : compare.rightRendering
                    ? "渲染中..."
                    : "近似"}
              </span>
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
