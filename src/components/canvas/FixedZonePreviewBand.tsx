import { useEffect, useState } from "react";
import { ExternalLink, Eye, FilePenLine, FileStack, Loader2, Lock, RefreshCw } from "lucide-react";
import * as pdfjsLib from "pdfjs-dist";
import { buildFixedZonePageCacheKey } from "../../lib/templateFields";
import type { DotxTemplateEntry } from "../../types/style";
import { UI_BTN_COBALT_CLS, UI_BTN_GHOST_CLS, UI_BTN_SECONDARY_CLS } from "../common/FormControls";
import { destroyPdfDocument, resolvePdfSourceUrl } from "../pdf/PdfJsSurface";
import type { LiveOdTruthStateSnapshot } from "./LiveOdDocxPreview";

const MAX_FIXED_ZONE_BITMAP_CACHE = 24;
const fixedZonePageBitmapCache = new Map<string, string>();

function getCachedFixedZoneBitmap(key: string): string | null {
  const hit = fixedZonePageBitmapCache.get(key);
  if (!hit) return null;
  fixedZonePageBitmapCache.delete(key);
  fixedZonePageBitmapCache.set(key, hit);
  return hit;
}

function setCachedFixedZoneBitmap(key: string, dataUrl: string): void {
  if (fixedZonePageBitmapCache.has(key)) {
    fixedZonePageBitmapCache.delete(key);
  } else if (fixedZonePageBitmapCache.size >= MAX_FIXED_ZONE_BITMAP_CACHE) {
    const oldest = fixedZonePageBitmapCache.keys().next().value;
    if (oldest !== undefined) {
      fixedZonePageBitmapCache.delete(oldest);
    }
  }
  fixedZonePageBitmapCache.set(key, dataUrl);
}

export interface FixedZonePreviewBandProps {
  position: "prefix" | "suffix";
  nativeTemplate: DotxTemplateEntry;
  compactFluid?: boolean;
  truthState: LiveOdTruthStateSnapshot | null;
  isDesktopRuntime: boolean;
  openingInWord?: boolean;
  hasActiveEditCopySession?: boolean;
  onOpenDocxPreview: () => void;
  onOpenInWord?: () => void;
  onEditFixedZones?: () => void;
  onReloadEditCopy?: () => void;
}

export function FixedZonePreviewBand({
  position,
  nativeTemplate,
  compactFluid = false,
  truthState,
  isDesktopRuntime,
  openingInWord = false,
  hasActiveEditCopySession = false,
  onOpenDocxPreview,
  onOpenInWord,
  onEditFixedZones,
  onReloadEditCopy,
}: FixedZonePreviewBandProps) {
  const isPrefix = position === "prefix";
  const slotMeta = nativeTemplate.slotMeta;
  const isIndependentPrefix =
    isPrefix && slotMeta?.prefixFlow === "independentPage";
  const isInlinePrefix = isPrefix && slotMeta?.prefixFlow !== "independentPage";
  const flowMode = isPrefix ? slotMeta?.prefixFlow : slotMeta?.suffixFlow;
  const flowBadge =
    flowMode === "independentPage"
      ? "独立分页节"
      : flowMode === "inlineFlow"
      ? "与正文同节混排"
      : "原生保护区";

  const truthPdf = truthState?.truthPdf ?? null;
  const canRenderTruthPrefix = Boolean(
    isIndependentPrefix &&
      isDesktopRuntime &&
      truthState?.effectiveMode === "truth" &&
      truthPdf?.pdfPath
  );

  const cacheKey =
    canRenderTruthPrefix && truthPdf
      ? buildFixedZonePageCacheKey({
          pdfPath: truthPdf.pdfPath,
          truthCacheKey: truthState?.truthCacheKey || truthPdf.cacheKey,
          templateId: nativeTemplate.id,
          templateUpdatedAt: nativeTemplate.shellHash,
        })
      : null;

  const [bitmapState, setBitmapState] = useState<{
    key: string | null;
    dataUrl: string | null;
    error: string | null;
    rendering: boolean;
  }>(() => {
    const cached = cacheKey ? getCachedFixedZoneBitmap(cacheKey) : null;
    return {
      key: cached ? cacheKey : null,
      dataUrl: cached,
      error: null,
      rendering: false,
    };
  });

  useEffect(() => {
    if (!canRenderTruthPrefix || !cacheKey || !truthPdf?.pdfPath) {
      setBitmapState((prev) =>
        prev.key === null &&
        prev.dataUrl === null &&
        prev.error === null &&
        !prev.rendering
          ? prev
          : { key: null, dataUrl: null, error: null, rendering: false }
      );
      return;
    }
    const cached = getCachedFixedZoneBitmap(cacheKey);
    if (cached) {
      setBitmapState((prev) =>
        prev.key === cacheKey &&
        prev.dataUrl === cached &&
        prev.error === null &&
        !prev.rendering
          ? prev
          : { key: cacheKey, dataUrl: cached, error: null, rendering: false }
      );
      return;
    }

    let cancelled = false;
    let loadingTask: pdfjsLib.PDFDocumentLoadingTask | null = null;
    let loadedDoc: pdfjsLib.PDFDocumentProxy | null = null;

    setBitmapState({
      key: cacheKey,
      dataUrl: null,
      error: null,
      rendering: true,
    });

    const renderPageOne = async () => {
      try {
        loadingTask = pdfjsLib.getDocument({
          url: resolvePdfSourceUrl(truthPdf.pdfPath),
        });
        const pdfDoc = await loadingTask.promise;
        loadedDoc = pdfDoc;
        if (cancelled) return;
        const page = await pdfDoc.getPage(1);
        if (cancelled) {
          page.cleanup();
          return;
        }
        const viewport = page.getViewport({ scale: 1.5 });
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.floor(viewport.width));
        canvas.height = Math.max(1, Math.floor(viewport.height));
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          page.cleanup();
          throw new Error("无法获取 Canvas 2D 上下文");
        }
        await page.render({ canvas, canvasContext: ctx, viewport }).promise;
        page.cleanup();
        if (cancelled) return;
        const dataUrl = canvas.toDataURL("image/png");
        setCachedFixedZoneBitmap(cacheKey, dataUrl);
        setBitmapState({
          key: cacheKey,
          dataUrl,
          error: null,
          rendering: false,
        });
      } catch (err) {
        if (cancelled) return;
        setBitmapState({
          key: cacheKey,
          dataUrl: null,
          error: String(err),
          rendering: false,
        });
      } finally {
        if (loadedDoc) {
          destroyPdfDocument(loadedDoc);
        }
        if (loadingTask && typeof (loadingTask as { destroy?: () => Promise<void> }).destroy === "function") {
          void (loadingTask as { destroy: () => Promise<void> }).destroy().catch(() => {});
        }
      }
    };

    void renderPageOne();

    return () => {
      cancelled = true;
      if (loadedDoc) {
        destroyPdfDocument(loadedDoc);
      }
      if (loadingTask && typeof (loadingTask as { destroy?: () => Promise<void> }).destroy === "function") {
        void (loadingTask as { destroy: () => Promise<void> }).destroy().catch(() => {});
      }
    };
  }, [canRenderTruthPrefix, cacheKey, truthPdf?.pdfPath]);

  const widthCls = compactFluid ? "w-full" : "w-full max-w-[794px]";
  const cachedBitmap =
    canRenderTruthPrefix && cacheKey ? getCachedFixedZoneBitmap(cacheKey) : null;
  const activeError =
    canRenderTruthPrefix && cacheKey && bitmapState.key === cacheKey
      ? bitmapState.error
      : null;
  const activeDataUrl =
    canRenderTruthPrefix && cacheKey && !activeError
      ? cachedBitmap ??
        (bitmapState.key === cacheKey ? bitmapState.dataUrl : null)
      : null;
  const hasBitmap = Boolean(activeDataUrl);
  const showApproxFallback =
    isIndependentPrefix &&
    (!isDesktopRuntime ||
      truthState?.effectiveMode === "approx" ||
      (!canRenderTruthPrefix && !truthState?.truthLoading) ||
      Boolean(activeError));

  return (
    <section
      aria-label={isPrefix ? "Word 原生固定区（前置固定区）" : "Word 原生固定区（后置固定区）"}
      data-testid={isPrefix ? "fixed-zone-prefix-band" : "fixed-zone-suffix-band"}
      className={`no-print ${widthCls} rounded-xl border border-[rgba(15,23,42,0.08)] bg-[#FAFBFC] onedoc-sheet-shadow overflow-hidden mb-2`}
    >
      <div className="px-4 py-2.5 flex items-center justify-between gap-2 flex-wrap border-b border-[rgba(15,23,42,0.06)] bg-white">
        <div className="flex items-center gap-2 min-w-0 flex-wrap">
          <Lock className="w-3.5 h-3.5 text-[#475569] shrink-0" strokeWidth={1.6} />
          <span className="text-xs font-semibold text-[#0F172A]">
            Word 原生固定区 · {isPrefix ? "前置固定区" : "后置固定区"}
          </span>
          <span className="px-1.5 py-0.5 rounded bg-[#F1F5F9] text-[#475569] text-[10.5px] font-medium">
            {flowBadge}
          </span>
          <span className="text-[11px] text-[#64748B] truncate">
            {nativeTemplate.name}
          </span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={onOpenDocxPreview}
            className={`${UI_BTN_GHOST_CLS} px-2 py-1 text-[11.5px]`}
          >
            <Eye className="w-3.5 h-3.5" strokeWidth={1.5} />
            <span>打开真实 DOCX 预览</span>
          </button>
          {onEditFixedZones && (
            <button
              type="button"
              onClick={onEditFixedZones}
              className={`${UI_BTN_SECONDARY_CLS} px-2.5 py-1 text-[11.5px]`}
            >
              <FilePenLine className="w-3.5 h-3.5 text-[#2563EB]" strokeWidth={1.5} />
              <span>在 Word 中编辑固定区</span>
            </button>
          )}
          {hasActiveEditCopySession && onReloadEditCopy && (
            <button
              type="button"
              onClick={onReloadEditCopy}
              className={`${UI_BTN_COBALT_CLS} px-2.5 py-1 text-[11.5px]`}
            >
              <RefreshCw className="w-3.5 h-3.5" strokeWidth={1.6} />
              <span>重新读取</span>
            </button>
          )}
          {onOpenInWord && (
            <button
              type="button"
              disabled={openingInWord}
              onClick={onOpenInWord}
              className={`${UI_BTN_SECONDARY_CLS} px-2.5 py-1 text-[11.5px]`}
            >
              <ExternalLink className="w-3.5 h-3.5 text-[#475569]" strokeWidth={1.5} />
              <span>{openingInWord ? "正在导出..." : "在 Word 中打开参考"}</span>
            </button>
          )}
        </div>
      </div>

      {isIndependentPrefix ? (
        <div className="p-3 space-y-2">
          {hasBitmap && activeDataUrl && (
            <div className="relative rounded-lg border border-[rgba(15,23,42,0.08)] bg-white overflow-hidden max-h-[360px]">
              <img
                src={activeDataUrl}
                alt="Word 原生固定区（前置固定区）第 1 页真值快照"
                className="w-full h-auto block select-none pointer-events-none"
                draggable={false}
              />
              {(truthState?.truthUpdating || bitmapState.rendering) && (
                <div className="absolute top-2 right-2 px-2 py-1 rounded-full bg-white/90 border border-[rgba(15,23,42,0.08)] text-[10.5px] text-[#475569] flex items-center gap-1 shadow-xs">
                  <Loader2 className="w-3 h-3 animate-spin text-[#2563EB]" />
                  <span>正在更新快照...</span>
                </div>
              )}
            </div>
          )}

          {!hasBitmap &&
            canRenderTruthPrefix &&
            !activeError &&
            (truthState?.truthLoading || bitmapState.rendering) && (
            <div className="py-5 px-4 rounded-lg bg-white border border-dashed border-[rgba(15,23,42,0.12)] flex items-center justify-center gap-2 text-xs text-[#64748B]">
              <Loader2 className="w-4 h-4 animate-spin text-[#2563EB]" />
              <span>正在读取 Word 原生固定区 第 1 页真值预览...</span>
            </div>
          )}

          {!hasBitmap && showApproxFallback && (
            <div
              data-testid="fixed-zone-approx-fallback"
              className="rounded-lg bg-white border border-[rgba(15,23,42,0.08)] px-3.5 py-2.5 text-xs text-[#475569] flex items-center justify-between gap-3 flex-wrap"
            >
              <div className="flex items-start gap-2 min-w-0">
                <FileStack className="w-4 h-4 text-[#64748B] shrink-0 mt-0.5" strokeWidth={1.5} />
                <div className="space-y-0.5">
                  <div className="flex items-center gap-1.5 font-medium text-[#0F172A]">
                    <span>Word 原生固定区</span>
                    <span className="px-1.5 py-0.2 rounded bg-[#FEF3C7] text-[#B45309] text-[10px] font-medium">
                      近似预览
                    </span>
                  </div>
                  <p className="text-[11px] text-[#64748B] leading-relaxed">
                    {truthState?.degradedReason ||
                      activeError ||
                      "当前未连接本机 Word/LibreOffice 真值渲染引擎；编辑时仅展示 OneDoc 可编辑正文，导出或进入「真实 DOCX」视图可查看完整前置固定区与文档字段排版。"}
                  </p>
                </div>
              </div>
            </div>
          )}
        </div>
      ) : (
        <div
          data-testid={isInlinePrefix ? "fixed-zone-inline-prefix-summary" : undefined}
          className="px-4 py-2.5 text-xs text-[#475569] flex items-center gap-2"
        >
          <FileStack className="w-4 h-4 text-[#64748B] shrink-0" strokeWidth={1.5} />
          <span>
            {isInlinePrefix
              ? "当前前置固定区与 OneDoc 可编辑正文 处于同一节连续混排（不裁剪正文首屏），请在右上「真实 DOCX」视图或「在 Word 中打开参考」中查看完整合并版式。"
              : "后置固定区（末页 / 落款盖章区）受母版结构只读保护，可在右上角「真实 DOCX」视图或「在 Word 中打开参考」中查看完整排版效果。"}
          </span>
        </div>
      )}
    </section>
  );
}
