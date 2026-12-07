import {
  AlertTriangle,
  ArrowLeftRight,
  CheckCircle2,
  Columns2,
  FileUp,
  Gauge,
  Link2,
  Link2Off,
  Loader2,
  Lock,
  RefreshCw,
  Square,
  X,
} from "lucide-react";
import type { DualBodySyncMode } from "../../lib/pdf/dualCompareSync";
import { PdfJsSurface } from "../pdf/PdfJsSurface";
import { StudioConversionDiagBar } from "./StudioConversionDiagBar";
import { StudioZonePickerPanel } from "./StudioZonePickerPanel";
import type { useStudioDualCompare } from "./useStudioDualCompare";
import type { useStudioZoning } from "./useStudioZoning";

export interface StudioDualComparePaneProps {
  compare: ReturnType<typeof useStudioDualCompare>;
  zoning?: ReturnType<typeof useStudioZoning>;
}

const SYNC_MODE_LABELS: { id: DualBodySyncMode; label: string }[] = [
  { id: "unbound", label: "正文解绑" },
  { id: "manual_pair", label: "手动配页" },
  { id: "anchor_sync", label: "锚点联动" },
];

export function StudioDualComparePane({
  compare,
  zoning,
}: StudioDualComparePaneProps) {
  const { session, syncDescriptor, engineTierStatus, lastSyncTarget } = compare;

  const tierTone =
    engineTierStatus.tier === "word_truth"
      ? "bg-[#E3F6EF] text-[#0E7A5F] border-[#A7F3D0]"
      : engineTierStatus.tier === "ole2_needs_docx"
        ? "bg-[#FDECEE] text-[#C2253A] border-[#F5C2C8]"
        : "bg-[#FEF3C7]/90 text-[#B45309] border-[#FDE68A]";

  const syncSummaryBadge = (() => {
    if (syncDescriptor.kind === "scoped_preview") {
      return compare.activeScope?.label ?? "局部快速预览中";
    }
    if (syncDescriptor.kind === "equal_lock") {
      return "1:1 同页锁定";
    }
    if (syncDescriptor.kind === "unequal_delta") {
      const prefixPart =
        syncDescriptor.prefixLockedPages > 0
          ? `前缀 ${syncDescriptor.prefixLockedPages} 页 1:1 锁定 · `
          : "";
      if (compare.bodySyncMode === "unbound") {
        return `${prefixPart}正文未锁定`;
      }
      if (compare.bodySyncMode === "manual_pair") {
        return `${prefixPart}手动配页 (近似)`;
      }
      return `${prefixPart}锚点联动 (近似)`;
    }
    return "等待渲染页数";
  })();

  const showSplit = !compare.compactSingleMode;
  const showLeftPane = showSplit || compare.activeAbSide === "source";
  const showRightPane = showSplit || compare.activeAbSide === "draft";

  return (
    <div
      data-testid="studio-dual-compare-pane"
      className="flex-1 min-w-0 min-h-0 flex flex-col bg-[#E8EAEE] overflow-hidden"
    >
      {/* Dual-Truth Top Control Strip */}
      <div className="px-3 py-2 border-b border-[rgba(15,23,42,0.08)] bg-white flex items-center justify-between gap-2 flex-wrap shrink-0">
        <div className="flex items-center gap-2 flex-wrap min-w-0">
          {/* 3-Tier Engine Status Pill */}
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

          {/* Page Count Delta Badge — STRICTLY HIDDEN in Scoped Quick Preview */}
          {syncDescriptor.showPageDeltaBadge &&
            syncDescriptor.pageDelta !== null && (
              <span
                data-testid="studio-page-delta-badge"
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-semibold bg-[#FFFBEB] text-[#B45309] border border-[#FDE68A] tabular-nums whitespace-nowrap"
              >
                页数差：
                {syncDescriptor.pageDelta > 0
                  ? `草稿 +${syncDescriptor.pageDelta} 页`
                  : `草稿 ${syncDescriptor.pageDelta} 页`}
                （原 {syncDescriptor.leftPages} / 稿 {syncDescriptor.rightPages}）
              </span>
            )}

          {/* Scoped Quick Preview Indicator */}
          {compare.isScopedPreview && compare.activeScope && (
            <span
              data-testid="studio-scoped-preview-badge"
              className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md text-[11px] font-medium bg-[#EFF6FF] text-[#1D4ED8] border border-[#BFDBFE] whitespace-nowrap"
            >
              <Gauge className="w-3 h-3 shrink-0" strokeWidth={1.5} />
              <span>{compare.activeScope.label}（已隐去全篇页差）</span>
              <button
                type="button"
                onClick={() => compare.selectScopedPreview(null)}
                className="underline hover:text-[#1E3A8A] cursor-pointer ml-1"
              >
                恢复全篇
              </button>
            </span>
          )}

          {/* Sync Status Badge */}
          <span
            data-testid="studio-sync-status-badge"
            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium border whitespace-nowrap ${
              syncDescriptor.kind === "equal_lock"
                ? "bg-[#ECFDF5] text-[#047857] border-[#A7F3D0]"
                : "bg-[#F8FAFC] text-[#475569] border-[rgba(15,23,42,0.10)]"
            }`}
          >
            {syncDescriptor.kind === "equal_lock" ? (
              <Lock className="w-3 h-3 shrink-0" strokeWidth={1.5} />
            ) : compare.bodySyncMode === "unbound" ? (
              <Link2Off className="w-3 h-3 shrink-0" strokeWidth={1.5} />
            ) : (
              <Link2 className="w-3 h-3 shrink-0" strokeWidth={1.5} />
            )}
            <span>{syncSummaryBadge}</span>
          </span>

          {syncDescriptor.kind === "unequal_delta" &&
            compare.bodySyncMode !== "unbound" &&
            lastSyncTarget?.isApproximate && (
              <span
                data-testid="studio-sync-approximate-badge"
                className="px-1.5 py-0.5 rounded bg-[#FEF3C7] border border-[#FDE68A] text-[10px] font-semibold text-[#92400E] whitespace-nowrap"
              >
                近似联动
                {lastSyncTarget.matchedAnchorId
                  ? ` (${lastSyncTarget.matchedAnchorId})`
                  : ""}
              </span>
            )}
        </div>

        {/* Right Controls: Unequal Body Sync Selector, Slow-Doc Refresh, Scope Picker, A/B Toggle */}
        <div className="flex items-center gap-1.5 flex-wrap shrink-0">
          {syncDescriptor.kind === "unequal_delta" && (
            <div
              role="group"
              aria-label="不等页正文联动模式"
              className="flex items-center rounded-md bg-[#F1F5F9] p-0.5 border border-[rgba(15,23,42,0.06)]"
            >
              {SYNC_MODE_LABELS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  data-testid={`studio-sync-mode-${item.id}`}
                  onClick={() => compare.setBodySyncMode(item.id)}
                  className={`px-2 py-0.5 rounded text-[11px] cursor-pointer whitespace-nowrap ${
                    compare.bodySyncMode === item.id
                      ? "bg-white text-[#0F172A] font-semibold shadow-xs"
                      : "text-[#475569] hover:text-[#0F172A]"
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>
          )}

          {syncDescriptor.kind === "unequal_delta" &&
            compare.bodySyncMode === "manual_pair" && (
              <div
                data-testid="studio-manual-pair-controls"
                className="flex items-center gap-1 text-[11px] bg-[#F8FAFC] border border-[rgba(15,23,42,0.10)] rounded-md px-1.5 py-0.5"
              >
                <span className="text-[#64748B]">配页 原</span>
                <input
                  type="number"
                  min={1}
                  max={Math.max(1, compare.leftPages)}
                  aria-label="原稿配页页码"
                  value={compare.manualPair.leftPage}
                  onChange={(e) =>
                    compare.setManualPair({
                      ...compare.manualPair,
                      leftPage: Math.max(1, Number(e.target.value) || 1),
                    })
                  }
                  className="w-10 px-1 py-0.5 text-center border border-[rgba(15,23,42,0.15)] rounded bg-white tabular-nums"
                />
                <span className="text-[#64748B]">↔ 稿</span>
                <input
                  type="number"
                  min={1}
                  max={Math.max(1, compare.rightPages)}
                  aria-label="草稿配页页码"
                  value={compare.manualPair.rightPage}
                  onChange={(e) =>
                    compare.setManualPair({
                      ...compare.manualPair,
                      rightPage: Math.max(1, Number(e.target.value) || 1),
                    })
                  }
                  className="w-10 px-1 py-0.5 text-center border border-[rgba(15,23,42,0.15)] rounded bg-white tabular-nums"
                />
              </div>
            )}

          {compare.scopedCandidates.length > 0 && (
            <select
              aria-label="局部快速预览范围"
              data-testid="studio-scoped-preview-select"
              value={
                compare.activeScope
                  ? String(compare.activeScope.startBlockIndex)
                  : ""
              }
              onChange={(e) => {
                const raw = e.target.value;
                if (!raw) {
                  compare.selectScopedPreview(null);
                  return;
                }
                const found =
                  compare.scopedCandidates.find(
                    (c) => String(c.startBlockIndex) === raw
                  ) ?? null;
                compare.selectScopedPreview(found);
              }}
              className="px-2 py-1 rounded-md text-[11px] border border-[rgba(15,23,42,0.12)] bg-white text-[#334155]"
            >
              <option value="">全篇真值对比</option>
              {compare.scopedCandidates.map((cand) => (
                <option
                  key={cand.startBlockIndex}
                  value={String(cand.startBlockIndex)}
                >
                  {cand.label}
                </option>
              ))}
            </select>
          )}

          <button
            type="button"
            data-testid="studio-refresh-full-truth-btn"
            onClick={compare.refreshFullTruth}
            disabled={!session || compare.rightRendering}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium bg-[#EFF6FF] hover:bg-[#DBEAFE] text-[#1D4ED8] border border-[#BFDBFE] disabled:opacity-45 cursor-pointer whitespace-nowrap"
          >
            <RefreshCw
              className={`w-3 h-3 ${compare.rightUpdating || compare.rightRendering ? "animate-spin" : ""}`}
              strokeWidth={1.5}
            />
            <span>刷新全篇真值</span>
          </button>

          {/* 1280px Responsive Split <-> Single-Canvas A/B Switch */}
          <div className="flex items-center rounded-md bg-[#F1F5F9] p-0.5 border border-[rgba(15,23,42,0.06)]">
            <button
              type="button"
              data-testid="studio-layout-split-btn"
              onClick={() => compare.setCompactSingleMode(false)}
              title="双栏并排对比"
              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] cursor-pointer whitespace-nowrap ${
                !compare.compactSingleMode
                  ? "bg-white text-[#0F172A] font-semibold shadow-xs"
                  : "text-[#475569]"
              }`}
            >
              <Columns2 className="w-3 h-3" strokeWidth={1.5} />
              <span>双栏</span>
            </button>
            <button
              type="button"
              data-testid="studio-layout-ab-btn"
              onClick={() => compare.setCompactSingleMode(true)}
              title="单画布 A/B 切换 (适合 1280px 窄屏)"
              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] cursor-pointer whitespace-nowrap ${
                compare.compactSingleMode
                  ? "bg-white text-[#0F172A] font-semibold shadow-xs"
                  : "text-[#475569]"
              }`}
            >
              <Square className="w-3 h-3" strokeWidth={1.5} />
              <span>A/B 单画布</span>
            </button>
          </div>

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
                  ? "A 原稿真值（点击切到 B 草稿）"
                  : "B 草稿真值（点击切到 A 原稿）"}
              </span>
            </button>
          )}

          <button
            type="button"
            onClick={() => void compare.handlePickCompareSource()}
            title="切换对比 Word 原稿"
            className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] text-[#475569] hover:text-[#0F172A] hover:bg-[#F1F5F9] cursor-pointer"
          >
            <FileUp className="w-3 h-3" strokeWidth={1.5} />
            <span>换稿</span>
          </button>

          <button
            type="button"
            onClick={compare.handleCloseCompare}
            title="退出双栏对比，返回单栏样张预览"
            className="p-1 rounded-md text-[#64748B] hover:text-[#0F172A] hover:bg-[#F1F5F9] cursor-pointer"
          >
            <X className="w-3.5 h-3.5" strokeWidth={1.5} />
          </button>
        </div>
      </div>

      {/* Non-OLE2 Source Intake / Macro / File Access Error Banner */}
      {compare.openError &&
        engineTierStatus.tier !== "ole2_needs_docx" && (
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

      {/* Slow-Document Auto-Downgrade Banner */}
      {compare.manualOnlyMode && (
        <div
          role="status"
          data-testid="studio-slow-doc-banner"
          className="px-3 py-1.5 bg-[#EFF6FF] border-b border-[#BFDBFE] text-[11px] text-[#1E40AF] flex items-center justify-between gap-2 shrink-0"
        >
          <span>
            检测到复杂或长篇文档（
            {compare.slowDocDecision?.reason === "pages"
              ? `共 ${compare.slowDocDecision.pages} 页`
              : `首次渲染耗时 ${compare.slowDocDecision?.durationMs ?? 0}ms`}
            ），已自动降档为手动「刷新全篇真值」，您也可开启「局部快速预览」。
          </span>
          <button
            type="button"
            onClick={() => compare.setManualOnlyMode(false)}
            className="px-2 py-0.5 rounded bg-white border border-[#BFDBFE] text-[10.5px] font-medium hover:bg-[#DBEAFE] cursor-pointer whitespace-nowrap"
          >
            恢复自动实时刷新
          </button>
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

      {/* Smart Zoning Structure Picker & StaleToc Recommender */}
      {zoning && (
        <StudioZonePickerPanel
          report={zoning.report}
          loading={zoning.loading}
          error={zoning.error}
          styleOnly={zoning.styleOnly}
          selectedRange={zoning.selectedRange}
          boundaryNotice={zoning.boundaryNotice}
          onDismissBoundaryNotice={zoning.clearBoundaryNotice}
          onToggleStyleOnly={() => zoning.toggleStyleOnly()}
          onSetStartCut={(cut) => {
            zoning.setStartCut(cut);
          }}
          onSetEndCut={(cut) => {
            zoning.setEndCut(cut);
          }}
          onApplyGroupRange={(range) => {
            zoning.applyRange(range);
          }}
          onIncludeToc={(range) => {
            zoning.includeTocRange(range);
          }}
          isTocIncluded={zoning.isTocIncluded}
          onJumpToAnchor={compare.jumpToSourceAnchor}
        />
      )}

      {/* Side-by-Side or Compact A/B PDF Truth Viewports */}
      <div className="flex-1 min-h-0 flex gap-2 p-2 overflow-hidden relative">
        {compare.openingSession && (
          <div className="absolute inset-0 z-10 flex items-center justify-center gap-2 bg-[#F2F3F5]/85 text-xs font-medium text-[#334155]">
            <Loader2
              className="w-4 h-4 animate-spin text-[#2563EB]"
              strokeWidth={1.5}
            />
            <span>正在解析原文档并初始化 1:1 双真值对照会话...</span>
          </div>
        )}

        {showLeftPane && (
          <section
            data-testid="studio-compare-left-source"
            className="flex-1 min-w-0 min-h-0 flex flex-col rounded-lg bg-white border border-[rgba(15,23,42,0.08)] overflow-hidden"
          >
            <div className="px-3 py-1.5 border-b border-[rgba(15,23,42,0.06)] bg-[#F8FAFC] flex items-center justify-between text-[11px] shrink-0">
              <span className="font-semibold text-[#0F172A] truncate">
                A 原稿真值（只读原貌）
              </span>
              <span className="text-[#64748B] tabular-nums">
                {compare.leftPages > 0
                  ? `${compare.leftCurrentPage} / ${compare.leftPages} 页`
                  : compare.leftLoading
                    ? "渲染中..."
                    : "近似"}
              </span>
            </div>
            <div
              className="flex-1 min-h-0 relative"
              onScrollCapture={() => compare.handlePaneScroll("left")}
            >
              {compare.leftPdfPath ? (
                <PdfJsSurface
                  ref={compare.leftSurfaceRef}
                  pdfPath={compare.leftPdfPath}
                  resetKey={session?.sourceDocKey ?? "studio-src"}
                  visible={true}
                  scaleMode={compare.scaleMode}
                  fitWidthNonce={compare.fitWidthNonce}
                  externalLayoutMap={true}
                  layoutMapBlockIds={compare.leftBookmarkIds}
                  onLayoutMapChange={compare.setLeftLayoutMap}
                  onPagesCountChange={compare.setLeftPages}
                  onCurrentPageChange={compare.setLeftCurrentPage}
                />
              ) : (
                <div className="h-full flex items-center justify-center text-xs text-[#64748B] px-4 text-center">
                  {compare.openError
                    ? "原稿无法在此环境转换为 PDF，请参考上方提示"
                    : compare.leftLoading
                      ? "正在调用真值引擎生成原稿 PDF..."
                      : "未生成原稿 PDF，当前环境使用近似文本预览"}
                </div>
              )}
            </div>
          </section>
        )}

        {showRightPane && (
          <section
            data-testid="studio-compare-right-draft"
            className="flex-1 min-w-0 min-h-0 flex flex-col rounded-lg bg-white border border-[rgba(15,23,42,0.08)] overflow-hidden"
          >
            <div className="px-3 py-1.5 border-b border-[rgba(15,23,42,0.06)] bg-[#F8FAFC] flex items-center justify-between text-[11px] shrink-0">
              <div className="flex items-center gap-1.5 min-w-0">
                <span className="font-semibold text-[#0F172A] truncate">
                  B OneDoc 草稿真值
                </span>
                {compare.rightUpdating && (
                  <span className="inline-flex items-center gap-1 text-[10.5px] text-[#2563EB]">
                    <Loader2 className="w-3 h-3 animate-spin" strokeWidth={1.5} />
                    <span>后台更新中...</span>
                  </span>
                )}
              </div>
              <span className="text-[#64748B] tabular-nums">
                {compare.rightPages > 0
                  ? `${compare.rightCurrentPage} / ${compare.rightPages} 页`
                  : compare.rightRendering
                    ? "编译渲染中..."
                    : "近似"}
              </span>
            </div>
            <div
              className="flex-1 min-h-0 relative"
              onScrollCapture={() => compare.handlePaneScroll("right")}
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
                    ? `草稿渲染已降级：${compare.rightResult.error}`
                    : compare.rightRendering
                      ? "正在编译样式外壳与正文 AST..."
                      : "暂无草稿真值 PDF"}
                </div>
              )}
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
