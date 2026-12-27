import { StudioPreviewControls, type StudioPreviewChoice } from "./StudioPreviewControls";
import { formatEngineDisplayName } from "../../lib/renderDisplay";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { DocBlock, DocDocument, TextRun } from "../../types/document";
import type { StyleProfile } from "../../types/style";
import { resolveParagraphLayout } from "../../lib/style/paragraphLayouts";
import { headingLayoutCss, paragraphLayoutCss, runPreviewSegments } from "../../lib/style/cssMapper";
import { resolveHeadingLayout } from "../../lib/style/headingLayouts";
import { assertNever } from "../../lib/assertNever";
import { computeHeadingDisplay, type ComputedHeadingDisplay } from "../../lib/numbering";
import { headingRunsForDisplay } from "../../lib/headingRuns";
import { isCompactDualViewport } from "../../lib/pdf/dualCompareSync";
import { isTauriRuntime } from "../../lib/tauri/runtime";
import { PdfJsSurface } from "../pdf/PdfJsSurface";
import { STUDIO_MICRO_SAMPLE_BADGE } from "./studioPreviewDoc";
import { useStudioTruthPreview } from "./useStudioTruthPreview";

export interface StudioBeforeAfterPaneProps {
  choice?: StudioPreviewChoice;
  sampleBadge?: string | null;
  leftLabel: string;
  rightLabel: string;
  previewDoc: DocDocument;
  beforeStyle: StyleProfile;
  afterStyle: StyleProfile;
  odPath?: string | null;
  workspacePath?: string | null;
  nativeTemplateId?: string;
  nativeShellHash?: string;
  nativeTemplateRevision?: string;
  headingNumberingMode?: string;
  docIdentityKey: string;
  initialAnchorBlockId?: string | null;
  highlightedBlockId?: string | null;
  microSampleBlockIds?: readonly string[];
}

export function renderHtmlRuns(runs: TextRun[]) {
  return runs.flatMap((run, index) => runPreviewSegments(run).map(({ text, style }, part) => (
    <span key={index + "-" + part} style={{
      fontWeight: run.bold === undefined ? undefined : run.bold ? 700 : 400,
      fontStyle: run.italic === undefined ? undefined : run.italic ? "italic" : "normal",
      textDecoration: run.underline ? "underline" : undefined,
      fontFamily: run.code ? "monospace" : undefined,
      color: run.color,
      ...style,
    }}>{run.superscript ? <sup>{text}</sup> : text}</span>
  )));
}

function renderHtmlBlockPreview(
  block: DocBlock,
  style: StyleProfile,
  opts?: {
    highlighted?: boolean;
    microSample?: boolean;
    heading?: ComputedHeadingDisplay;
  }
): ReactNode {
  const { body, h1, h2, h3, h4 } = style.typography;
  const wrapBlock = (node: ReactNode) => (
    <div
      key={block.id}
      data-block-id={block.id}
      data-studio-role-highlighted={opts?.highlighted ? "true" : "false"}
      className={
        opts?.highlighted
          ? "bg-[#EFF6FF]/65 ring-1 ring-[#93C5FD] rounded px-2 py-1 -mx-2"
          : undefined
      }
    >
      {opts?.microSample ? (
        <div className="mb-1">
          <span
            data-testid="studio-micro-sample-badge"
            className="inline-block px-1.5 py-0.5 rounded bg-[#F1F5F9] border border-[#CBD5E1] text-[10px] text-[#475569]"
          >
            {STUDIO_MICRO_SAMPLE_BADGE}
          </span>
        </div>
      ) : null}
      {node}
    </div>
  );

  switch (block.type) {
    case "title":
      return wrapBlock(
        <div
          className="font-bold text-slate-900 mb-2"
          style={{
            fontFamily: `${style.typography.title.fontZh}, ${style.typography.title.fontEn}, sans-serif`,
            fontSize: `${style.typography.title.sizePt}pt`,
            color: style.typography.title.color,
          }}
        >
          {block.text}
        </div>
      );
    case "subtitle":
      return wrapBlock(
        <div
          className="text-slate-600 mb-2"
          style={{
            fontFamily: `${style.typography.subtitle.fontZh}, ${style.typography.subtitle.fontEn}, sans-serif`,
            fontSize: `${style.typography.subtitle.sizePt}pt`,
            color: style.typography.subtitle.color,
          }}
        >
          {block.text}
        </div>
      );
    case "heading": {
      const spec =
        block.level === 1
          ? h1
          : block.level === 2
            ? h2
            : block.level === 3
              ? h3
              : h4;
      const prefix = opts?.heading?.prefix ?? block.numPrefix ?? "";
      const bodyText = opts?.heading?.text ?? block.text;
      return wrapBlock(
        <div
          className="font-semibold mt-3 mb-1.5"
          style={{
            fontFamily: `${spec.fontZh}, ${spec.fontEn}, sans-serif`,
            fontSize: `${Math.min(20, spec.sizePt)}pt`,
            color: spec.color,
            ...headingLayoutCss(resolveHeadingLayout(block, style.headingLayouts), style.paragraphLayouts),
          }}
        >
          {prefix}
          {block.runs ? renderHtmlRuns(headingRunsForDisplay(block, bodyText)) : bodyText}
        </div>
      );
    }
    case "paragraph":
      return wrapBlock(
        <p
          className="mb-2 leading-relaxed"
          style={{
            fontFamily: `${body.fontZh}, ${body.fontEn}, serif`,
            fontSize: `${body.sizePt}pt`,
            color: body.color,
            ...paragraphLayoutCss(resolveParagraphLayout(block.layoutRef, style.paragraphLayouts), block.runs.every(run => !run.text)),
          }}
        >
          {renderHtmlRuns(block.runs)}
        </p>
      );
    case "list":
      return wrapBlock(
        <ul
          className="mb-2 pl-5 list-disc space-y-1"
          style={{
            fontFamily: `${body.fontZh}, ${body.fontEn}, serif`,
            fontSize: `${body.sizePt}pt`,
            color: body.color,
          }}
        >
          {block.items.map((item, idx) => (
            <li key={`${block.id}_${idx}`}>
              {renderHtmlRuns(item)}
            </li>
          ))}
        </ul>
      );
    case "quote":
      return wrapBlock(
        <blockquote
          className="mb-2 pl-3 border-l-2 border-slate-300 text-slate-600 text-[12px]"
        >
          {block.text}
        </blockquote>
      );
    case "code_block":
      return wrapBlock(
        <pre
          className="mb-2 p-2.5 rounded bg-slate-100 text-[11px] font-mono text-slate-800 overflow-x-auto"
        >
          {block.code}
        </pre>
      );
    case "table":
      return wrapBlock(
        <div className="mb-2 overflow-x-auto">
          <table className="w-full border-collapse text-[11px]">
            <thead>
              <tr>
                {block.headers.map((header, idx) => (
                  <th
                    key={`${block.id}_h_${idx}`}
                    className="border border-slate-300 px-2 py-1 text-left font-semibold"
                    style={{
                      backgroundColor: style.table.headerBg,
                      color: style.table.headerTextColor,
                    }}
                  >
                    {block.headerRuns?.[idx]?.length ? renderHtmlRuns(block.headerRuns[idx]) : header}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.slice(0, 4).map((row, rIdx) => (
                <tr key={`${block.id}_r_${rIdx}`}>
                  {row.map((cell, cIdx) => (
                    <td
                      key={`${block.id}_c_${rIdx}_${cIdx}`}
                      className="border border-slate-200 px-2 py-1 text-slate-700"
                    >
                      {block.rowRuns?.[rIdx]?.[cIdx]?.length ? renderHtmlRuns(block.rowRuns[rIdx][cIdx]) : cell}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    case "image":
      return wrapBlock(
        <div
          className="mb-2 rounded border border-dashed border-slate-300 px-3 py-2 text-[11px] text-slate-500"
        >
          {block.caption || block.alt || "图片区块"}
        </div>
      );
    case "toc":
      return wrapBlock(
        <div
          className="mb-2 rounded bg-slate-50 px-3 py-2 text-[11px] text-slate-600"
        >
          {block.title || "目录"}
        </div>
      );
    case "page_break": {
      const layout = resolveParagraphLayout(block.layoutRef, style.paragraphLayouts);
      return wrapBlock(<hr className="my-2 border-slate-200" style={layout && paragraphLayoutCss(layout, true)} />);
    }
    case "section_break":
    case "divider":
      return wrapBlock(
        <hr className="my-2 border-slate-200" />
      );
    default:
      return assertNever(block, "renderHtmlBlockPreview");
  }
}

interface CompareColumnProps {
  label: string;
  resetKey: string;
  testId: string;
  previewDoc: DocDocument;
  style: StyleProfile;
  preview: ReturnType<typeof useStudioTruthPreview>;
  highlightedBlockId?: string | null;
  microSampleBlockIds?: readonly string[];
}

function CompareColumn({
  label,
  resetKey,
  testId,
  previewDoc,
  style,
  preview,
  highlightedBlockId = null,
  microSampleBlockIds = [],
}: CompareColumnProps) {
  const { sampleBadge } = preview;
  const showPdf = isTauriRuntime() && preview.effectiveMode === "truth" && Boolean(preview.pdfPath);
  const microSet = useMemo(() => new Set(microSampleBlockIds), [microSampleBlockIds]);
  const numMap = useMemo(
    () => computeHeadingDisplay(previewDoc.blocks, style.numbering),
    [previewDoc.blocks, style.numbering]
  );

  useEffect(() => {
    if (!highlightedBlockId) return;
    if (showPdf) {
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
  }, [highlightedBlockId, showPdf, preview.approxHostRef, preview.pdfSurfaceRef]);

  return (
    <div
      data-testid={testId}
      className="flex-1 min-w-0 flex flex-col border border-slate-200/90 rounded-xl bg-white overflow-hidden"
    >
      <div className="h-9 px-3 border-b border-slate-100 bg-slate-50/70 flex items-center justify-between gap-2 shrink-0">
        <span className="text-[12px] font-medium text-slate-800 truncate">{label}</span>
        <div className="flex items-center gap-2 shrink-0">
          <span className="text-[11px] text-slate-500">
            {showPdf && preview.renderer ? formatEngineDisplayName(preview.renderer)
              : preview.effectiveMode === "approx" ? "HTML 近似预览" : "暂无 PDF"}
          </span>
          {sampleBadge ? (
            <span
              data-testid="studio-preview-specimen-badge"
              className="text-[10.5px] text-slate-500 whitespace-nowrap"
            >
              {sampleBadge}
            </span>
          ) : null}
          <span className="text-[11px] text-slate-500 tabular-nums shrink-0">
            {preview.updating
              ? "正在更新"
              : preview.pagesCount > 0
                ? `${preview.currentPage} / ${preview.pagesCount} 页`
                : style.name}
          </span>
        </div>
      </div>

      <div className="flex-1 min-h-0 overflow-auto bg-[#F1F5F9]/70 p-4">
        {showPdf ? (
          <PdfJsSurface
            ref={preview.pdfSurfaceRef}
            pdfPath={preview.pdfPath}
            resetKey={resetKey}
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
        ) : isTauriRuntime() ? (
          <div ref={preview.approxScrollRef} className="relative h-full overflow-auto">
            {preview.loading && <span role="status" className="text-xs text-slate-500">正在生成预览</span>}
            {preview.approxError && <span role="alert">{preview.approxError}</span>}
            <div ref={preview.approxHostRef} className="onedoc-docx-host select-text" />
            <div ref={preview.approxStagingRef} aria-hidden="true" className="onedoc-docx-host invisible absolute inset-0 pointer-events-none" />
          </div>
        ) : (
          <div
            ref={preview.approxHostRef}
            className="mx-auto max-w-[680px] rounded-lg border border-slate-200 bg-white shadow-sm px-8 py-7"
          >
            {previewDoc.blocks.map((block) =>
              renderHtmlBlockPreview(block, style, {
                highlighted: highlightedBlockId === block.id,
                microSample: microSet.has(block.id),
                heading: numMap.get(block.id),
              })
            )}
          </div>
        )}
      </div>
    </div>
  );
}

export function StudioBeforeAfterPane({
  choice,
  leftLabel,
  rightLabel,
  previewDoc,
  beforeStyle,
  afterStyle,
  odPath,
  workspacePath,
  nativeTemplateId,
  nativeShellHash,
  nativeTemplateRevision,
  headingNumberingMode,
  docIdentityKey,
  initialAnchorBlockId,
  sampleBadge = null,
  highlightedBlockId = null,
  microSampleBlockIds = [],
}: StudioBeforeAfterPaneProps) {
  const [viewportWidth, setViewportWidth] = useState<number>(() =>
    typeof window !== "undefined" ? window.innerWidth : 1440
  );
  const [activeSide, setActiveSide] = useState<"a" | "b">("b");

  useEffect(() => {
    if (typeof window === "undefined") return;
    const handleResize = () => setViewportWidth(window.innerWidth);
    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, []);

  const compactSingleMode = isCompactDualViewport(viewportWidth);

  const docBlocksKey = useMemo(
    () => JSON.stringify(previewDoc.blocks),
    [previewDoc.blocks]
  );
  const beforeTargetCacheKey = useMemo(
    () =>
      `studio-before:${docIdentityKey}:${nativeShellHash ?? "pure"}:${nativeTemplateRevision ?? ""}:${odPath ?? "ephemeral"}:${headingNumberingMode ?? "none"}:${JSON.stringify(beforeStyle)}:${docBlocksKey}`,
    [
      docIdentityKey,
      nativeShellHash,
      nativeTemplateRevision,
      odPath,
      headingNumberingMode,
      beforeStyle,
      docBlocksKey,
    ]
  );
  const afterTargetCacheKey = useMemo(
    () =>
      `studio-after:${docIdentityKey}:${nativeShellHash ?? "pure"}:${nativeTemplateRevision ?? ""}:${odPath ?? "ephemeral"}:${headingNumberingMode ?? "none"}:${JSON.stringify(afterStyle)}:${docBlocksKey}`,
    [
      docIdentityKey,
      nativeShellHash,
      nativeTemplateRevision,
      odPath,
      headingNumberingMode,
      afterStyle,
      docBlocksKey,
    ]
  );

  const beforePreview = useStudioTruthPreview({
    previewDoc,
    effectiveDraft: beforeStyle,
    nativeTemplateId,
    nativeShellHash,
    nativeTemplateRevision,
    odPath,
    workspacePath,
    headingNumberingMode,
    sampleBadge,
    variant: choice?.variant,
    targetCacheKey: beforeTargetCacheKey,
    docIdentityKey,
    docKey: "studio-preview-before",
    refreshSequence: choice?.refreshSequence,
  });

  const afterPreview = useStudioTruthPreview({
    previewDoc,
    effectiveDraft: afterStyle,
    nativeTemplateId,
    nativeShellHash,
    nativeTemplateRevision,
    odPath,
    workspacePath,
    headingNumberingMode,
    sampleBadge,
    variant: choice?.variant,
    refreshSequence: choice?.refreshSequence,
    targetCacheKey: afterTargetCacheKey,
    docIdentityKey,
    docKey: "studio-preview",
    initialAnchorBlockId,
  });

  return (
    <div
      data-testid="studio-before-after-pane"
      className="flex-1 min-h-0 flex flex-col gap-2.5 p-3 bg-[#F4F6F9]"
    >
      <StudioPreviewControls choice={choice} result={{
        ...afterPreview,
        error: beforePreview.error ?? afterPreview.error,
        refreshing: beforePreview.refreshing || afterPreview.refreshing,
        stale: beforePreview.stale || afterPreview.stale,
        refresh: () => {
          if (beforePreview.stale || beforePreview.error) beforePreview.refresh();
          afterPreview.refresh();
        },
      }} />
      {compactSingleMode ? (
        <div
          data-testid="studio-before-after-toggle-bar"
          className="flex items-center justify-between gap-2 px-1 shrink-0"
        >
          <span className="text-[11px] text-slate-500">
            窄屏切换对照 (视口小于 1280px)
          </span>
          <div
            data-testid="studio-before-after-toggle-btn"
            className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5"
          >
            <button
              type="button"
              onClick={() => setActiveSide("a")}
              aria-pressed={activeSide === "a"}
              data-testid="studio-before-after-tab-a"
              className={`h-7 px-2.5 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${
                activeSide === "a"
                  ? "bg-blue-600 text-white"
                  : "text-slate-600 hover:bg-slate-50"
              }`}
            >
              {leftLabel}
            </button>
            <button
              type="button"
              onClick={() => setActiveSide("b")}
              aria-pressed={activeSide === "b"}
              data-testid="studio-before-after-tab-b"
              className={`h-7 px-2.5 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${
                activeSide === "b"
                  ? "bg-blue-600 text-white"
                  : "text-slate-600 hover:bg-slate-50"
              }`}
            >
              {rightLabel}
            </button>
          </div>
        </div>
      ) : null}

      <div className="flex-1 min-h-0 flex gap-3">
        {!compactSingleMode || activeSide === "a" ? (
          <CompareColumn
            label={leftLabel}
            resetKey={`${docIdentityKey}::before`}
            testId="studio-before-after-col-a"
            previewDoc={previewDoc}
            style={beforeStyle}
            preview={beforePreview}
          />
        ) : null}
        {!compactSingleMode || activeSide === "b" ? (
          <CompareColumn
            label={rightLabel}
            resetKey={`${docIdentityKey}::after`}
            testId="studio-before-after-col-b"
            previewDoc={previewDoc}
            style={afterStyle}
            preview={afterPreview}
            highlightedBlockId={highlightedBlockId}
            microSampleBlockIds={microSampleBlockIds}
          />
        ) : null}
      </div>
    </div>
  );
}
