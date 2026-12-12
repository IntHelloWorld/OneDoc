import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  Columns2,
  Eye,
  Loader2,
  RefreshCw,
} from "lucide-react";
import { computeHeadingNumbers } from "../../lib/numbering";
import {
  RENDER_ENGINE_KINDS,
  formatEngineDisplayName,
  formatEngineFullName,
  formatEngineModeHint,
} from "../../lib/renderDisplay";
import { isTauriRuntime } from "../../lib/tauri";
import type {
  DocDocument,
  RenderEngineKind,
  RenderEnginePreference,
} from "../../types/document";
import type { StyleProfile } from "../../types/style";
import { PreviewZoomControl } from "../common/PreviewZoomControl";
import { useAnchoredPopover } from "../common/useAnchoredPopover";
import { PdfJsSurface } from "../pdf/PdfJsSurface";
import { STUDIO_MICRO_SAMPLE_BADGE } from "./studioPreviewDoc";
import { StudioDualComparePane } from "./StudioDualComparePane";
import type { useStudioDualCompare } from "./useStudioDualCompare";
import type { useStudioTruthPreview } from "./useStudioTruthPreview";
import "../docx-preview.css";

export interface TemplateStudioPreviewPaneProps {
  previewDoc: DocDocument;
  draft: StyleProfile;
  docIdentityKey: string;
  preview: ReturnType<typeof useStudioTruthPreview>;
  dualCompare?: ReturnType<typeof useStudioDualCompare>;
  specimenWatermark?: string | null;
  highlightedBlockId?: string | null;
  microSampleBlockIds?: readonly string[];
  hideDualCompareButton?: boolean;
}

/**
 * Format Studio preview engine status pill without middle-dot separators (`·`)
 * per E10-T01 zero-middle-dot Studio copy contract.
 */
export function formatStudioEngineBadge(params: {
  engineTier: "word_truth" | "libreoffice_approx" | "html_approx";
  engine?: RenderEngineKind;
  engineVersion?: string;
  cached?: boolean;
  durationMs?: number;
}): string {
  if (params.engineTier === "html_approx") {
    return "HTML 近似预览";
  }
  const name = formatEngineDisplayName(params.engine, params.engineVersion);
  if (params.cached) {
    return `${name}（缓存命中）`;
  }
  if (typeof params.durationMs === "number" && params.durationMs >= 0) {
    const sec = (params.durationMs / 1000).toFixed(1);
    return `${name}（${sec}s）`;
  }
  return name;
}

export function TemplateStudioPreviewPane({
  previewDoc,
  draft,
  docIdentityKey,
  preview,
  dualCompare,
  specimenWatermark = null,
  highlightedBlockId = null,
  microSampleBlockIds = [],
  hideDualCompareButton = false,
}: TemplateStudioPreviewPaneProps) {
  const [engineMenuOpen, setEngineMenuOpen] = useState(false);
  const { triggerRef, popoverRef, position } =
    useAnchoredPopover<HTMLButtonElement>({
      open: isTauriRuntime() && engineMenuOpen,
      onOpenChange: setEngineMenuOpen,
      estimatedWidth: 272,
      estimatedHeight: 264,
      align: "start",
      repositionDeps: [
        preview.enginesStatus?.engines.length ?? 0,
        preview.renderEnginePreference,
      ],
    });

  const isTruth = preview.effectiveMode === "truth";
  const microSampleSet = useMemo(
    () => new Set(microSampleBlockIds),
    [microSampleBlockIds]
  );
  const headingNumberMap = useMemo(
    () => computeHeadingNumbers(previewDoc.blocks, draft.numbering),
    [previewDoc.blocks, draft.numbering]
  );

  useEffect(() => {
    if (!highlightedBlockId) return;
    if (isTruth) {
      preview.pdfSurfaceRef.current?.scrollToBlock(highlightedBlockId, {
        behavior: "smooth",
        align: "center",
      });
      return;
    }
    const host = preview.approxHostRef.current;
    if (!host) return;
    const nodes = host.querySelectorAll<HTMLElement>("[data-block-id]");
    for (const node of nodes) {
      if (node.getAttribute("data-block-id") === highlightedBlockId) {
        node.scrollIntoView?.({ behavior: "smooth", block: "center" });
        break;
      }
    }
  }, [highlightedBlockId, isTruth, preview.approxHostRef, preview.pdfSurfaceRef]);

  const expectedEngine =
    preview.renderEnginePreference !== "auto"
      ? preview.renderEnginePreference
      : preview.enginesStatus?.activeEngine?.kind;
  const expectedVer =
    expectedEngine === preview.enginesStatus?.activeEngine?.kind
      ? preview.enginesStatus?.activeEngine?.version
      : preview.enginesStatus?.engines.find((e) => e.kind === expectedEngine)
          ?.version;

  const badgeLabel = formatStudioEngineBadge({
    engineTier: preview.engineTier,
    engine: preview.truthPdf?.engine ?? expectedEngine,
    engineVersion: preview.truthPdf?.engineVersion ?? expectedVer,
    cached: preview.truthPdf?.cached,
    durationMs: preview.truthPdf?.durationMs,
  });

  const tierTone =
    preview.engineTier === "word_truth"
      ? "bg-[#E3F6EF] text-[#0E7A5F] border-[#A7F3D0]"
      : "bg-[#FEF3C7]/85 text-[#B45309] border-[#FDE68A]";

  const installedEngines = preview.enginesStatus?.engines ?? [];
  const defaultHost =
    installedEngines.find((e) => e.isDefaultDocxHost) ??
    preview.enginesStatus?.activeEngine ??
    installedEngines[0];

  const approxScaledWidth =
    preview.approxNaturalSize.width > 0
      ? Math.ceil(preview.approxNaturalSize.width * preview.zoom)
      : undefined;

  if (dualCompare?.active) {
    return (
      <StudioDualComparePane
        compare={dualCompare}
        specimenWatermark={specimenWatermark}
      />
    );
  }
  const approxScaledHeight =
    preview.approxNaturalSize.height > 0
      ? Math.ceil(preview.approxNaturalSize.height * preview.zoom)
      : undefined;

  return (
    <section
      aria-label="模板真值预览"
      className="@container flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden bg-[#F2F3F5]"
    >
      {/* Top Preview Bar */}
      <div className="h-11 shrink-0 bg-[#FAFBFC] border-b border-[rgba(15,23,42,0.06)] px-3 flex items-center justify-between gap-2 overflow-hidden">
        <div className="flex items-center gap-2 min-w-0 overflow-hidden">
          {specimenWatermark ? (
            <span
              data-testid="studio-preview-specimen-badge"
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-medium bg-[#EFF6FF] text-[#1D4ED8] border border-[#BFDBFE] whitespace-nowrap shrink-0"
            >
              <Eye className="w-3 h-3 shrink-0" strokeWidth={1.5} />
              <span>{specimenWatermark}</span>
            </span>
          ) : null}

          {isTauriRuntime() ? (
            <button
              ref={triggerRef}
              type="button"
              onClick={() => setEngineMenuOpen((prev) => !prev)}
              aria-haspopup="menu"
              aria-expanded={engineMenuOpen}
              className={`inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded-md border min-w-0 shrink whitespace-nowrap cursor-pointer ${tierTone}`}
            >
              {preview.engineTier === "word_truth" ? (
                <CheckCircle2 className="w-3 h-3 shrink-0" strokeWidth={1.5} />
              ) : (
                <AlertTriangle className="w-3 h-3 shrink-0" strokeWidth={1.5} />
              )}
              <span className="tabular-nums truncate">{badgeLabel}</span>
              <ChevronDown className="w-3 h-3 opacity-75 shrink-0" strokeWidth={1.5} />
            </button>
          ) : (
            <span
              className={`inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded-md border min-w-0 shrink whitespace-nowrap ${tierTone}`}
            >
              <AlertTriangle className="w-3 h-3 shrink-0" strokeWidth={1.5} />
              <span className="tabular-nums truncate">{badgeLabel}</span>
            </span>
          )}

          {preview.pagesCount > 0 && (
            <span className="text-[11px] font-medium text-[#475569] tabular-nums bg-[#EEF1F5] border border-[rgba(15,23,42,0.06)] rounded-md px-2 py-0.5 shrink-0 whitespace-nowrap">
              {preview.currentPage > 0
                ? `${preview.currentPage} / ${preview.pagesCount}`
                : `共 ${preview.pagesCount} 页`}
            </span>
          )}

          {preview.loading && preview.stageLabel && (
            <span className="hidden @min-[820px]:inline-flex items-center gap-1 text-[11px] text-[#2563EB] shrink-0 whitespace-nowrap">
              <Loader2 className="w-3 h-3 animate-spin" strokeWidth={1.5} />
              <span>{preview.stageLabel}</span>
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {!hideDualCompareButton && dualCompare && isTauriRuntime() && (
            <button
              type="button"
              data-testid="studio-enter-dual-compare-btn"
              onClick={() => void dualCompare.handlePickCompareSource()}
              title="导入 Word 原稿进入 1:1 双真值对照"
              className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium bg-[#EFF6FF] hover:bg-[#DBEAFE] text-[#1D4ED8] border border-[#BFDBFE] cursor-pointer whitespace-nowrap"
            >
              <Columns2 className="w-3.5 h-3.5 shrink-0" strokeWidth={1.5} />
              <span>1:1 原稿对比</span>
            </button>
          )}
          <button
            type="button"
            onClick={preview.reload}
            disabled={preview.loading}
            title="刷新预览"
            aria-label="刷新预览"
            className="p-1.5 rounded-lg text-[#64748B] hover:text-[#0F172A] hover:bg-[#EEF1F5] disabled:opacity-35 transition-colors cursor-pointer"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${preview.loading ? "animate-spin" : ""}`}
              strokeWidth={1.5}
            />
          </button>
          <PreviewZoomControl
            zoom={preview.zoom}
            minZoom={preview.minZoom}
            maxZoom={preview.maxZoom}
            canFitWidth={preview.canFitWidth}
            inlineBreakpoint="760"
            onZoomOut={preview.zoomOut}
            onZoomReset={preview.zoomReset}
            onZoomIn={preview.zoomIn}
            onFitWidth={preview.fitWidth}
          />
        </div>
      </div>

      {/* Explicit Degradation Banners */}
      {preview.degradationMessage && (
        <div
          role="status"
          data-testid={`studio-preview-banner-${preview.engineTier}`}
          className="px-4 py-1.5 bg-[#FEF3C7]/85 border-b border-[#FDE68A] text-[11px] text-[#92400E] flex items-center gap-2 shrink-0"
        >
          <AlertTriangle className="w-3.5 h-3.5 text-[#B45309] shrink-0" strokeWidth={1.5} />
          <span className="truncate">{preview.degradationMessage}</span>
        </div>
      )}

      {/* Main Single-Column Canvas */}
      <div className="flex-1 min-h-0 relative overflow-hidden">
        {preview.loading && preview.pagesCount === 0 && (
          <div className="absolute inset-0 z-10 flex items-center justify-center gap-2 bg-[#F2F3F5]/85 text-xs font-medium text-[#475569]">
            <Loader2 className="w-4 h-4 animate-spin text-[#2563EB]" strokeWidth={1.5} />
            <span>
              {preview.stageLabel ?? "正在生成单栏模板版式真值预览..."}
            </span>
          </div>
        )}

        {isTruth ? (
          <PdfJsSurface
            ref={preview.pdfSurfaceRef}
            pdfPath={preview.pdfPath}
            resetKey={docIdentityKey}
            reloadNonce={preview.pdfVisualNonce}
            visible={true}
            scaleMode={preview.truthScaleMode}
            fitWidthNonce={preview.fitWidthNonce}
            layoutMapBlockIds={preview.layoutMapBlockIds}
            externalLayoutMap={false}
            disableTextSelection={true}
            onFirstVisualReady={preview.handleFirstVisualReady}
            onScaleChange={preview.setMeasuredPdfScale}
            onPagesCountChange={preview.setPagesCount}
            onCurrentPageChange={preview.setCurrentPage}
            onLoadStateChange={preview.handlePdfLoadStateChange}
          />
        ) : (
          <div
            ref={preview.approxScrollRef}
            className="h-full w-full overflow-auto py-8 px-6"
          >
            {preview.approxError && (
              <div className="max-w-lg mx-auto mb-6 p-4 rounded-xl bg-[#FDECEE] border border-[#F5C2C8] text-xs text-[#C2253A] leading-relaxed">
                {preview.approxError}
              </div>
            )}

            {!isTauriRuntime() ? (
              <div
                ref={preview.approxHostRef}
                className="max-w-[680px] mx-auto bg-white rounded-sm p-10 border border-[rgba(15,23,42,0.06)] shadow-[0_8px_24px_-8px_rgba(15,23,42,0.10)] space-y-3 relative"
              >
                {specimenWatermark ? (
                  <div
                    data-testid="studio-preview-specimen-watermark"
                    className="absolute top-3 right-4 text-[10.5px] font-medium text-[#64748B] select-none pointer-events-none"
                  >
                    {specimenWatermark}
                  </div>
                ) : null}

                <div className="text-[11px] font-mono text-[#64748B] flex items-center justify-between border-b border-[rgba(15,23,42,0.06)] pb-2 pr-24">
                  <span>
                    {draft.name} ({draft.page.size} {draft.page.widthMm}×{draft.page.heightMm} mm)
                  </span>
                  <span>
                    边距 {draft.page.marginTopMm}/{draft.page.marginBottomMm}/{draft.page.marginLeftMm}/{draft.page.marginRightMm} mm
                  </span>
                </div>
                {previewDoc.blocks.map((block) => {
                  const isHighlighted = highlightedBlockId === block.id;
                  const isMicroSample = microSampleSet.has(block.id);
                  const numPrefix =
                    block.type === "heading"
                      ? headingNumberMap.get(block.id) ?? block.numPrefix ?? ""
                      : "";
                  return (
                    <div
                      key={block.id}
                      data-block-id={block.id}
                      data-studio-role-highlighted={isHighlighted ? "true" : "false"}
                      className={`text-xs text-[#0F172A] leading-relaxed transition-colors ${
                        isHighlighted
                          ? "bg-[#EFF6FF]/70 ring-1 ring-[#93C5FD] rounded px-2 py-1 -mx-2"
                          : ""
                      }`}
                    >
                      {isMicroSample ? (
                        <div className="mb-1">
                          <span
                            data-testid="studio-micro-sample-badge"
                            className="inline-block px-1.5 py-0.5 rounded bg-[#F1F5F9] border border-[#CBD5E1] text-[10px] text-[#475569]"
                          >
                            {STUDIO_MICRO_SAMPLE_BADGE}
                          </span>
                        </div>
                      ) : null}
                      {block.type === "title" && (
                        <div className="text-lg font-bold text-center py-1">{block.text}</div>
                      )}
                      {block.type === "subtitle" && (
                        <div className="text-xs text-[#475569] text-center">{block.text}</div>
                      )}
                      {block.type === "heading" && (
                        <div className="font-semibold pt-2">
                          {numPrefix ? `${numPrefix}` : `H${block.level} `}{block.text}
                        </div>
                      )}
                      {block.type === "paragraph" && (
                        <p>{block.runs.map((r) => r.text).join("")}</p>
                      )}
                      {block.type === "quote" && (
                        <blockquote className="pl-3 border-l-2 border-[#BFDBFE] text-[#475569]">
                          {block.text}
                        </blockquote>
                      )}
                      {block.type === "table" && (
                        <div className="text-[11px] text-[#475569] border border-[rgba(15,23,42,0.08)] rounded p-2">
                          表格示例：{block.headers.join(" / ")}（{block.rows.length} 行）
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            ) : (
              <div
                style={{
                  width: approxScaledWidth ? `${approxScaledWidth}px` : undefined,
                  height: approxScaledHeight ? `${approxScaledHeight}px` : undefined,
                  margin: "0 auto",
                  position: "relative",
                  display: preview.approxError ? "none" : undefined,
                }}
              >
                <div
                  style={{
                    width:
                      preview.approxNaturalSize.width > 0
                        ? `${preview.approxNaturalSize.width}px`
                        : undefined,
                    transform: `scale(${preview.zoom})`,
                    transformOrigin: "top left",
                    opacity: preview.loading && preview.pagesCount === 0 ? 0 : 1,
                    position: "relative",
                  }}
                  className="transition-opacity duration-150"
                >
                  <div
                    ref={preview.approxHostRef}
                    className="onedoc-docx-host select-text"
                  />
                  <div
                    ref={preview.approxStagingRef}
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
            )}
          </div>
        )}
      </div>

      {engineMenuOpen &&
        position &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            ref={popoverRef}
            role="menu"
            aria-label="选择真值渲染引擎"
            style={{
              position: "fixed",
              top: position.top,
              left: position.left,
              maxHeight: position.maxHeight,
            }}
            className="animate-float-in z-[45] w-[272px] rounded-xl bg-white border border-[rgba(15,23,42,0.08)] onedoc-lens-elevation overflow-y-auto text-left p-1.5 space-y-0.5"
          >
            <button
              type="button"
              role="menuitemradio"
              aria-checked={preview.renderEnginePreference === "auto"}
              onClick={() => {
                setEngineMenuOpen(false);
                preview.selectRenderEngine("auto");
              }}
              className={`w-full flex items-start justify-between gap-2 px-2.5 py-2 rounded-lg text-left cursor-pointer ${
                preview.renderEnginePreference === "auto"
                  ? "bg-[#EFF6FF] text-[#1D4ED8]"
                  : "hover:bg-[#EEF1F5] text-[#0F172A]"
              }`}
            >
              <div className="min-w-0">
                <div className="text-xs font-medium">跟随系统默认</div>
                <div className="text-[10.5px] text-[#64748B] truncate">
                  {defaultHost
                    ? `当前默认：${formatEngineFullName(defaultHost.kind)}`
                    : "自动选择可用引擎"}
                </div>
              </div>
              {preview.renderEnginePreference === "auto" && (
                <Check className="w-3.5 h-3.5 text-[#2563EB] shrink-0 mt-0.5" strokeWidth={1.75} />
              )}
            </button>
            <div className="my-1 h-px bg-[rgba(15,23,42,0.06)]" />
            {RENDER_ENGINE_KINDS.map((kind) => {
              const detected = installedEngines.find((e) => e.kind === kind);
              const installed = Boolean(detected);
              const selected = preview.renderEnginePreference === kind;
              const ver = detected?.version
                ? formatEngineDisplayName(kind, detected.version)
                : null;
              return (
                <button
                  key={kind}
                  type="button"
                  role="menuitemradio"
                  aria-checked={selected}
                  disabled={!installed}
                  onClick={() => {
                    setEngineMenuOpen(false);
                    preview.selectRenderEngine(kind as RenderEnginePreference);
                  }}
                  className={`w-full flex items-start justify-between gap-2 px-2.5 py-2 rounded-lg text-left ${
                    !installed
                      ? "opacity-45 cursor-not-allowed text-[#94A3B8]"
                      : selected
                      ? "bg-[#EFF6FF] text-[#1D4ED8] cursor-pointer"
                      : "hover:bg-[#EEF1F5] text-[#0F172A] cursor-pointer"
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-medium">
                      {formatEngineFullName(kind)}
                    </div>
                    <div className="text-[10.5px] text-[#64748B] truncate">
                      {formatEngineModeHint(kind)}
                      {ver ? ` (${ver})` : ""}
                    </div>
                  </div>
                  {selected && (
                    <Check className="w-3.5 h-3.5 text-[#2563EB] shrink-0 mt-0.5" strokeWidth={1.75} />
                  )}
                </button>
              );
            })}
          </div>,
          document.body
        )}
    </section>
  );
}
