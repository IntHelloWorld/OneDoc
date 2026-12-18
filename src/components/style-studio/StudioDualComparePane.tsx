import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowLeftRight,
  RefreshCw,
  Crosshair,
  Loader2,
  RotateCcw,
  X,
} from "lucide-react";
import { PdfJsSurface, type PdfZoomMode, type PdfTargetAnchorMeta } from "../pdf/PdfJsSurface";
import { StudioConversionDiagBar } from "./StudioConversionDiagBar";
import { buildSourceTargets, resolveSourceHit } from "./studioSourceGeometry";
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

function ViewerFooter({ side, compare, zoom, setZoom }: {
  side: "A" | "B";
  compare: StudioDualComparePaneProps["compare"];
  zoom: PdfZoomMode;
  setZoom: (value: PdfZoomMode) => void;
}) {
  const source = side === "A";
  const pages = source ? compare.leftPages : compare.unassigned || compare.rightPdfPath ? compare.rightPages : 0;
  const page = source ? compare.leftCurrentPage : compare.rightCurrentPage;
  const engine = source ? compare.sourceTierStatus : compare.engineTierStatus;
  return (
    <footer className="flex h-10 shrink-0 items-center justify-between gap-2 border-t border-slate-200 bg-white px-3 text-[11px] text-slate-600">
      <span data-testid={source ? "studio-a-page-counter" : "studio-b-page-counter"} className="whitespace-nowrap tabular-nums">
        {pages > 0 ? page + " / " + pages + " 页" : "—"}
      </span>
      <span data-testid={source ? "studio-dual-engine-" + engine.tier : undefined}
        title={engine.badgeLabel} className="truncate">
        {engine.badgeLabel}
      </span>
      {!source && !compare.unassigned && (
        <button type="button" aria-label="对齐到当前片段" title="对齐到当前片段"
          data-testid="studio-align-current-segment-btn" onClick={compare.alignToCurrentSegment}
          disabled={!compare.session} className="rounded p-1.5 hover:bg-slate-100 disabled:opacity-40">
          <Crosshair className="h-3.5 w-3.5" />
        </button>
      )}
      <select aria-label={source ? "参考范文缩放" : "模板预览缩放"} value={zoom}
        className="cursor-pointer rounded border border-slate-200 bg-white px-1 py-1 text-xs"
        onChange={event => setZoom(event.target.value === "page-width" ? "page-width" : Number(event.target.value))}>
        <option value="page-width">适合宽度</option>
        {[60, 80, 100, 125, 150, 200].map(percent =>
          <option key={percent} value={percent / 100}>{percent}%</option>
        )}
      </select>
    </footer>
  );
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
  const [container, setContainer] = useState<HTMLDivElement | null>(null);
  const getContainer = useCallback(
    () => container ?? compare.leftSurfaceRef.current?.getScrollContainer() ?? null,
    [container, compare.leftSurfaceRef]
  );
  const [missingTarget, setMissingTarget] = useState(false);
  const report = zoning?.report;
  const targets = useMemo(() =>
    report && compare.leftLayoutMap && compare.sourceTierStatus.isTruthGrade && compare.leftPdfPath
      ? buildSourceTargets(report, compare.leftLayoutMap)
      : null,
    [report, compare.leftLayoutMap, compare.sourceTierStatus.isTruthGrade, compare.leftPdfPath]
  );
  const canRenderSourceZoningOverlay = Boolean(targets?.children.size);
  const selected = zoning?.selectedChildIdx;
  useEffect(() => setMissingTarget(false), [selected, targets]);

  const handleSourceClick = (id: string, meta: PdfTargetAnchorMeta) => {
    if (!zoning) {
      onSelectTargetAnchor?.(id, meta);
      return;
    }
    if (!targets) return;
    const child = resolveSourceHit(targets, id, meta.page, meta.yRatio);
    // A short top or bottom margin can place a real paragraph inside the
    // viewer's generic header/footer hint. Prefer its measured start there.
    const point = child && targets.cuts.get(child.childIdx);
    const marginBody = point && (meta.zoneHint === "header" || point.yRatio >= 0.89);
    if (meta.zoneHint && !marginBody) {
      const nearest = meta.zoneHint === "header" ? meta.nearestBlockId : id;
      const owner = nearest && targets.children.get(nearest);
      if (!owner || targets.cuts.get(owner.childIdx)?.page !== meta.page) {
        setMissingTarget(true);
        return;
      }
      setMissingTarget(false);
      onSelectTargetAnchor?.(nearest, { ...meta, nearestBlockId: nearest });
      return;
    }
    const segment = child && zoning.segments.find(({ range }) =>
      range.startChildIdx <= child.childIdx && range.endChildIdxExclusive > child.childIdx
    );
    if (!child || !segment) {
      setMissingTarget(true);
      return;
    }
    setMissingTarget(false);
    zoning.selectChild(child.childIdx);
    compare.selectSegment({
      id: segment.id,
      label: child.previewText,
      sourceAnchorId: id,
      excluded: segment.zoneState === "excluded",
    }, { scroll: false });
    onSelectTargetAnchor?.(id, marginBody ? { ...meta, zoneHint: undefined } : meta);
  };

  useEffect(() => {
    if (compare.manual || !isGlobalTab || !session?.importedDoc.blocks.length) return;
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
    compare.manual,
    activeRole,
    numberingFocused,
    session?.importedDoc.blocks,
    compare.rightSurfaceRef,
  ]);

  const [leftZoom, setLeftZoom] = useState<PdfZoomMode>("page-width");
  const [rightZoom, setRightZoom] = useState<PdfZoomMode>("page-width");
  const [showZones, setShowZones] = useState(true);
  const activeExcluded = zoning?.segments.find(seg =>
    seg.id === compare.activeSegment?.id && seg.zoneState === "excluded"
  );
  const context = compare.unassigned;
  const rightPath = context ? compare.leftPdfPath : compare.rightPdfPath;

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
      {(!compare.manual || compare.compactSingleMode) && (
      <div className="flex shrink-0 items-center justify-end gap-2 border-b border-slate-200 bg-white px-3 py-1 max-[1279px]:justify-start">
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

          {!compare.manual && <button
            type="button"
            aria-label="退出参考范文对照"
            onClick={compare.handleCloseCompare}
            title="退出双栏对照"
            className="p-1 rounded-md text-[#64748B] hover:text-[#0F172A] hover:bg-[#F1F5F9] cursor-pointer"
          >
            <X className="w-3.5 h-3.5" strokeWidth={1.5} />
          </button>}
        </div>
      </div>)}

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
      {session && (!compare.manual || session.conversionDiagnostics.length > 0 || session.dotxNormalizedInMemory || session.convertedFromLegacy) && (
        <StudioConversionDiagBar
          diagnostics={session.conversionDiagnostics}
          sourceKind={session.sourceKind}
          dotxNormalizedInMemory={session.dotxNormalizedInMemory}
          convertedFromLegacy={session.convertedFromLegacy}
          onJumpToAnchor={compare.handleJumpToDiagnosticAnchor}
        />
      )}

      {/* Independent Free-Scrolling Side-by-Side or Compact A/B Viewports */}
      <div className="flex-1 min-h-0 flex gap-px overflow-hidden relative">
        {compare.openingSession && (
          <div className="absolute inset-0 z-10 flex items-center justify-center gap-2 bg-[#F2F3F5]/85 text-xs font-medium text-[#334155]">
            <Loader2
              className="w-4 h-4 animate-spin text-[#2563EB]"
              strokeWidth={1.5}
            />
            <span>正在解析参考范文并初始化对照预览...</span>
          </div>
        )}

        {(showLeftPane || compare.manual) && (
          <section
            data-testid="studio-compare-left-source"
            style={showLeftPane ? undefined : { display: "none" }}
            className="flex-1 min-w-0 min-h-0 flex flex-col bg-white overflow-hidden"
          >
            <div className="px-4 h-12 border-b border-slate-200 bg-white flex items-center justify-between gap-2 text-[13px] shrink-0">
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
              {compare.manual && (
                <button type="button" aria-label="退出参考范文对照" title="移除参考范文"
                  className="ml-auto rounded p-1 text-slate-500 hover:bg-slate-100"
                  onClick={compare.handleCloseCompare}>
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
              {zoning?.report && (
                <label className="flex shrink-0 items-center gap-1.5 text-xs text-slate-600">
                  <input type="checkbox" checked={showZones} disabled={!canRenderSourceZoningOverlay}
                    onChange={event => setShowZones(event.target.checked)} className="accent-blue-600" />
                  区域标记
                </label>
              )}
            </div>
            {report && (!canRenderSourceZoningOverlay || missingTarget ||
              (selected != null && !targets?.cuts.has(selected))) ? (
              <div
                data-testid="studio-a-zoning-fallback-hint"
                className="px-3 py-1 bg-[#FFFBEB] border-b border-[#FDE68A] text-[10.5px] text-[#92400E] shrink-0 truncate"
              >
                此处没有唯一可靠的定位，请打开文档结构选择原文块或表格单元格
              </div>
            ) : null}
            <div className="flex-1 min-h-0 relative">
              {compare.leftPdfPath ? (
                <PdfJsSurface
                  ref={compare.leftSurfaceRef}
                  pdfPath={compare.leftPdfPath}
                  resetKey={session?.sourceDocKey ?? "studio-src"}
                  visible={showLeftPane}
                  scaleMode={leftZoom}
                  externalLayoutMap={true}
                  disableTextSelection={true}
                  layoutMapBlockIds={compare.leftBookmarkIds}
                  onActiveScrollContainerChange={setContainer}
                  onSelectTargetAnchor={zoning || onSelectTargetAnchor ? handleSourceClick : undefined}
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
              {showZones && showLeftPane && targets && canRenderSourceZoningOverlay && zoning ? (
                <StudioSourceZoningOverlay
                  zoning={zoning}
                  targets={targets}
                  getScrollContainer={getContainer}
                />
              ) : null}
            </div>
            <ViewerFooter side="A" compare={compare} zoom={leftZoom} setZoom={setLeftZoom} />
          </section>
        )}

        {(showRightPane || compare.manual) && (
          <section
            data-testid="studio-compare-right-draft"
            style={showRightPane ? undefined : { display: "none" }}
            className="flex-1 min-w-0 min-h-0 flex flex-col bg-white overflow-hidden"
          >
            {/* Pane B Header */}
            <div className="px-4 h-12 border-b border-slate-200 bg-white flex items-center justify-between gap-2 text-[13px] shrink-0">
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
              {compare.manual || context ? (
                <div className="flex min-w-0 items-center gap-2 text-xs">
                  <span role="status" className="truncate text-slate-500">
                    {context ? "范文对照，请先选择正文" : compare.stale ? "待更新" : ""}
                  </span>
                  <button type="button" data-testid="studio-refresh-preview"
                    disabled={context || !session || compare.rightRendering || compare.rightUpdating}
                    onClick={compare.refresh}
                    className="flex shrink-0 items-center gap-1 rounded-md border border-slate-200 px-2.5 py-1.5 text-blue-700 hover:bg-blue-50 disabled:text-slate-400">
                    <RefreshCw className="h-3.5 w-3.5" />更新预览
                  </button>
                </div>
              ) : specimenWatermark ? (
                <span
                  data-testid="studio-b-specimen-watermark"
                  className="text-[10.5px] text-[#64748B] shrink-0 whitespace-nowrap"
                >
                  {specimenWatermark}
                </span>
              ) : null}
            </div>

            {/* Option 1: Static On-Demand Excluded Segment Notice OUTSIDE & ABOVE PDF container */}
            {compare.excludedSegmentNotice && (!zoning || activeExcluded) && (
              <div className="px-3 py-1 bg-[#F8FAFC] border-b border-[rgba(15,23,42,0.08)] flex items-center justify-between gap-2 shrink-0">
                <div
                  role="status"
                  data-testid="studio-b-excluded-segment-notice"
                  className="text-[11px] text-[#475569] truncate"
                >
                  {compare.excludedSegmentNotice}
                </div>
                {zoning && activeExcluded ? (
                  <button
                    type="button"
                    data-testid="studio-b-restore-segment-btn"
                    onClick={() => zoning.restoreClip([activeExcluded.id])}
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
              {rightPath ? (
                <PdfJsSurface
                  ref={compare.rightSurfaceRef}
                  pdfPath={rightPath}
                  resetKey={context ? session?.sourceDocKey ?? "source" : session?.draftDocKey ?? "draft"}
                  reloadNonce={compare.rightRenderNonce}
                  visible={showRightPane}
                  scaleMode={rightZoom}
                  externalLayoutMap={false}
                  layoutMapBlockIds={context ? undefined : compare.rightBookmarkIds}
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
                      : context ? "等待参考范文" : compare.manual ? "点击「更新预览」查看模板效果" : "暂无模板预览 PDF"}
                </div>
              )}
            </div>

            <ViewerFooter side="B" compare={compare} zoom={rightZoom} setZoom={setRightZoom} />
          </section>
        )}
      </div>
    </div>
  );
}
