import {
  Fragment,
  type MutableRefObject,
  type ReactNode,
  type Ref,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { computeHeadingDisplay } from "../../lib/numbering";
import { useActiveStyle, useAppStore } from "../../store/useAppStore";
import type { BlockDiffEntry, DocBlock } from "../../types/document";
import { getModalStackDepth } from "../common/ModalDialog";
import { WritingValues } from "./WritingFields";
import { BlockCard } from "./BlockCard";
import { DiffReviewBlock, PendingDiffBanner } from "./DiffReviewBlock";
import {
  isHeadingExcludedFromNumbering,
  splitIntoSections,
  type HeadingBlock,
  type HighlightConfig,
} from "./previewHelpers";
import {
  HeadingContextMenu,
  InsertToolbar,
  SectionDividerPill,
} from "./SectionChrome";
import { SectionSheetChrome } from "./SectionSheetChrome";
import { usePreviewBlockActions } from "./usePreviewBlockActions";
import { MultiBodyReader, type RenderMultiBodyFields } from "./MultiBodyReader";

export interface PagedPreviewProps {
  compactFluid?: boolean;
  onFocusPromptForBlock?: (blockId: string) => void;
  findCaseSensitive?: boolean;
  activeFindBlockId?: string | null;
  topSlot?: ReactNode;
  bottomSlot?: ReactNode;
  pageBreakBeforeBlock?: ReadonlyMap<string, number>;
  staleTruthBlockIds?: ReadonlySet<string>;
  onWordPageBreakClick?: (page: number) => void;
  scrollContainerRef?: Ref<HTMLDivElement>;
}

function WordPageBreakLine({
  page,
  onClick,
}: {
  page: number;
  onClick?: (page: number) => void;
}) {
  return (
    <button
      type="button"
      data-testid="word-page-break-line"
      data-page={page}
      onClick={(e) => {
        e.stopPropagation();
        onClick?.(page);
      }}
      title={`Word 真值分页：第 ${page} 页起始位置（点击定位至真值页）`}
      className="no-print print:hidden w-full my-2.5 flex items-center gap-2 select-none group cursor-pointer bg-transparent border-0 p-0 text-left"
    >
      <span className="flex-1 border-t border-dashed border-[#CBD5E1] group-hover:border-[#93C5FD] transition-colors" />
      <span className="px-2 py-0.5 rounded-full text-[10.5px] font-medium text-[#64748B] bg-[#F8FAFC] group-hover:bg-[#EFF6FF] group-hover:text-[#2563EB] border border-dashed border-[#CBD5E1] group-hover:border-[#93C5FD] transition-colors whitespace-nowrap">
        Word 第 {page} 页
      </span>
      <span className="flex-1 border-t border-dashed border-[#CBD5E1] group-hover:border-[#93C5FD] transition-colors" />
    </button>
  );
}

export function PagedPreview(props: PagedPreviewProps | { renderFields: RenderMultiBodyFields }) {
  if ("renderFields" in props) return <MultiBodyReader renderFields={props.renderFields} />;
  return <OrdinaryPagedPreview {...props} />;
}

function OrdinaryPagedPreview({
  compactFluid = false,
  onFocusPromptForBlock,
  findCaseSensitive = false,
  activeFindBlockId = null,
  topSlot,
  bottomSlot,
  pageBreakBeforeBlock,
  staleTruthBlockIds,
  onWordPageBreakClick,
  scrollContainerRef: externalScrollContainerRef,
}: PagedPreviewProps) {
  const doc = useAppStore((s) => s.document);
  const fileKind = useAppStore((s) => s.activeFileKind);
  const style = useActiveStyle();
  const odAssets = useAppStore((s) => s.odAssets);
  const zoom = useAppStore((s) => s.zoom);
  const selectedBlockIds = useAppStore((s) => s.selectedBlockIds);
  const pendingDiff = useAppStore((s) => s.pendingDiff);
  const scrollToBlockId = useAppStore((s) => s.scrollToBlockId);
  const findReplaceOpen = useAppStore((s) => s.findReplaceOpen);
  const findQuery = useAppStore((s) => s.findQuery);

  const toggleBlockSelection = useAppStore((s) => s.toggleBlockSelection);
  const requestScrollToBlock = useAppStore((s) => s.requestScrollToBlock);
  const activeNativeTemplate = useAppStore((s) => s.activeNativeTemplate);
  const policy = fileKind === "od" ? activeNativeTemplate?.writingPolicy : undefined;
  const fixedIds = useMemo(() =>
    policy ? new Set([...policy.prefixIds, ...policy.suffixIds]) : undefined, [policy]);
  const insertTemplateSnippet = useAppStore((s) => s.insertTemplateSnippet);
  const acceptDiffEntry = useAppStore((s) => s.acceptDiffEntry);
  const rejectDiffEntry = useAppStore((s) => s.rejectDiffEntry);
  const acceptAllDiffs = useAppStore((s) => s.acceptAllDiffs);
  const rejectAllDiffs = useAppStore((s) => s.rejectAllDiffs);

  const actions = usePreviewBlockActions();

  const [blockDiffModeIds, setBlockDiffModeIds] = useState<
    Record<string, boolean>
  >({});
  const [expandedNumberingBatches, setExpandedNumberingBatches] = useState<
    Record<string, boolean>
  >({});
  const [pulsedBlockId, setPulsedBlockId] = useState<string | null>(null);
  const [activeDiffKey, setActiveDiffKey] = useState<string | null>(null);

  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const externalScrollRefProp = useRef(externalScrollContainerRef);
  externalScrollRefProp.current = externalScrollContainerRef;
  const assignScrollContainerRef = useCallback(
    (node: HTMLDivElement | null) => {
      scrollContainerRef.current = node;
      const ext = externalScrollRefProp.current;
      if (typeof ext === "function") {
        ext(node);
      } else if (ext && "current" in ext) {
        (ext as MutableRefObject<HTMLDivElement | null>).current = node;
      }
    },
    []
  );
  useEffect(() => {
    const ext = externalScrollContainerRef;
    const node = scrollContainerRef.current;
    if (!node || !ext) return;
    if (typeof ext === "function") {
      ext(node);
    } else if ("current" in ext) {
      (ext as MutableRefObject<HTMLDivElement | null>).current = node;
    }
  }, [externalScrollContainerRef]);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const [naturalSize, setNaturalSize] = useState<{
    width: number;
    height: number;
  }>({ width: 0, height: 0 });

  const measureNaturalSize = useCallback(() => {
    const el = contentRef.current;
    if (!el) return;
    const width = el.offsetWidth;
    const height = el.offsetHeight;
    if (width > 0 && height > 0) {
      setNaturalSize((prev) =>
        Math.abs(prev.width - width) < 1 && Math.abs(prev.height - height) < 1
          ? prev
          : { width, height }
      );
    }
  }, []);

  useLayoutEffect(() => {
    measureNaturalSize();
  }, [
    measureNaturalSize,
    style.page.widthMm,
    style.page.heightMm,
    doc.blocks,
    pendingDiff,
    actions.editingId,
  ]);

  useEffect(() => {
    const el = contentRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      measureNaturalSize();
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [measureNaturalSize]);

  // Outline / Find / PendingDiffStrip scroll-to-block handler with brief azure pulse highlight
  useEffect(() => {
    if (!scrollToBlockId) return;
    const root = scrollContainerRef.current;
    if (!root) return;
    const escaped =
      typeof CSS !== "undefined" && typeof CSS.escape === "function"
        ? CSS.escape(scrollToBlockId.id)
        : scrollToBlockId.id.replace(/"/g, '\\"');
    const targetEl = root.querySelector<HTMLElement>(
      `[data-block-id="${escaped}"]`
    );
    if (targetEl) {
      targetEl.scrollIntoView({ behavior: "smooth", block: "center" });
      const diffKey = targetEl.getAttribute("data-diff-key");
      if (diffKey) {
        setActiveDiffKey(diffKey);
        targetEl.focus({ preventScroll: true });
      }
      setPulsedBlockId(scrollToBlockId.id);
      const timer = window.setTimeout(() => {
        setPulsedBlockId((cur) => (cur === scrollToBlockId.id ? null : cur));
      }, 1400);
      return () => window.clearTimeout(timer);
    }
  }, [scrollToBlockId]);

  const changedDiffEntries = useMemo(
    () =>
      pendingDiff
        ? pendingDiff.entries.filter((e) => e.kind !== "unchanged")
        : [],
    [pendingDiff]
  );

  const effectiveActiveDiffKey = useMemo(() => {
    if (!pendingDiff || changedDiffEntries.length === 0) return null;
    if (
      activeDiffKey &&
      changedDiffEntries.some((e) => e.key === activeDiffKey)
    ) {
      return activeDiffKey;
    }
    return null;
  }, [pendingDiff, changedDiffEntries, activeDiffKey]);

  // Scoped Enter/Escape shortcuts for focused/active DiffReviewBlock Lens
  useEffect(() => {
    if (!pendingDiff || changedDiffEntries.length === 0) return;

    const isEditableElement = (el: HTMLElement | null): boolean => {
      if (!el) return false;
      const tag = el.tagName;
      return (
        tag === "INPUT" ||
        tag === "TEXTAREA" ||
        tag === "SELECT" ||
        el.isContentEditable ||
        Boolean(el.closest(".cm-editor"))
      );
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing) return;
      if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
      if (e.key !== "Enter" && e.key !== "Escape") return;
      if (actions.editingId !== null) return;
      if (actions.headingContextMenu !== null) return;
      if (useAppStore.getState().findReplaceOpen) return;
      if (
        getModalStackDepth() > 0 ||
        document.querySelector('[role="dialog"][aria-modal="true"]')
      ) {
        return;
      }

      const targetEl = e.target as HTMLElement | null;
      const activeEl = document.activeElement as HTMLElement | null;
      if (isEditableElement(targetEl) || isEditableElement(activeEl)) return;

      const root = scrollContainerRef.current;
      if (!root) return;

      const targetDiffEl =
        targetEl?.closest<HTMLElement>("[data-diff-key]") ??
        activeEl?.closest<HTMLElement>("[data-diff-key]");
      if (!targetDiffEl || !root.contains(targetDiffEl)) return;

      if (
        e.key === "Enter" &&
        (targetEl?.closest(
          'button, a, [role="button"], [role="menuitem"], [role="tab"]'
        ) ||
          activeEl?.closest(
            'button, a, [role="button"], [role="menuitem"], [role="tab"]'
          ))
      ) {
        return;
      }

      const resolvedKey =
        targetDiffEl.getAttribute("data-diff-key") ?? effectiveActiveDiffKey;
      if (!resolvedKey) return;

      const entry = changedDiffEntries.find((item) => item.key === resolvedKey);
      if (!entry || entry.kind === "numbering_batch") return;

      e.preventDefault();
      if (e.key === "Enter") {
        acceptDiffEntry(entry.key);
      } else {
        rejectDiffEntry(entry.key);
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    pendingDiff,
    changedDiffEntries,
    effectiveActiveDiffKey,
    actions.editingId,
    actions.headingContextMenu,
    acceptDiffEntry,
    rejectDiffEntry,
  ]);

  const fallbackWidth = Math.ceil((style.page.widthMm * 96) / 25.4);
  const fallbackHeight = Math.ceil((style.page.heightMm * 96) / 25.4) + 36;
  const naturalWidth =
    naturalSize.width > 0 ? naturalSize.width : fallbackWidth;
  const naturalHeight =
    naturalSize.height > 0 ? naturalSize.height : fallbackHeight;
  const scaledWidth = Math.ceil(naturalWidth * zoom);
  const scaledHeight = Math.ceil(naturalHeight * zoom);

  const baseHeadingDisplayMap = useMemo(
    () => computeHeadingDisplay(doc.blocks, style.numbering),
    [doc.blocks, style.numbering]
  );

  const proposedHeadingDisplayMap = useMemo(
    () =>
      pendingDiff
        ? computeHeadingDisplay(pendingDiff.proposedBlocks, style.numbering)
        : baseHeadingDisplayMap,
    [pendingDiff, baseHeadingDisplayMap, style.numbering]
  );

  const activeBlocksForMeta = useMemo(
    () =>
      pendingDiff
        ? pendingDiff.entries
            .map((e) => e.newBlock ?? e.oldBlock)
            .filter((b): b is DocBlock => Boolean(b))
        : doc.blocks,
    [pendingDiff, doc.blocks]
  );

  const allHeadings = useMemo(
    () =>
      activeBlocksForMeta.filter(
        (b): b is HeadingBlock => b.type === "heading"
      ),
    [activeBlocksForMeta]
  );

  const pageBreakCount = activeBlocksForMeta.filter(
    (b) => b.type === "page_break"
  ).length;
  const estimatedPages = Math.max(1, pageBreakCount + 1);
  const activeFindQuery = findReplaceOpen && findQuery.trim() ? findQuery : "";

  const inactiveHighlight = useMemo<HighlightConfig | undefined>(
    () =>
      activeFindQuery
        ? {
            query: activeFindQuery,
            caseSensitive: findCaseSensitive,
            isActiveBlock: false,
          }
        : undefined,
    [activeFindQuery, findCaseSensitive]
  );

  const activeHighlight = useMemo<HighlightConfig | undefined>(
    () =>
      activeFindQuery
        ? {
            query: activeFindQuery,
            caseSensitive: findCaseSensitive,
            isActiveBlock: true,
          }
        : undefined,
    [activeFindQuery, findCaseSensitive]
  );

  const selectedIdSet = useMemo(
    () => new Set(selectedBlockIds),
    [selectedBlockIds]
  );

  const renderInteractiveBlock = (b: DocBlock) => {
    const pageNum = !pendingDiff
      ? pageBreakBeforeBlock?.get(b.id)
      : undefined;
    const isTruthStale =
      !pendingDiff && Boolean(staleTruthBlockIds?.has(b.id));
    const card = (
      <BlockCard
        fileKind={fileKind}
        key={b.id}
        block={b}
        style={style}
        odAssets={odAssets}
        allHeadings={allHeadings}
        headingDisplayMap={proposedHeadingDisplayMap}
        highlight={
          activeFindQuery
            ? activeFindBlockId === b.id
              ? activeHighlight
              : inactiveHighlight
            : undefined
        }
        isSelected={selectedIdSet.has(b.id)}
        fixed={fixedIds?.has(b.id)}
        isEditing={!fixedIds?.has(b.id) && actions.editingId === b.id}
        isPulsed={pulsedBlockId === b.id}
        hasPendingDiff={Boolean(pendingDiff)}
        isTruthStale={isTruthStale}
        onSelect={toggleBlockSelection}
        onBeginEdit={actions.handleBeginEdit}
        onCancelEdit={actions.handleCancelEdit}
        onCommitEdit={actions.handleCommitEdit}
        onOpenHeadingContextMenu={actions.handleOpenHeadingContextMenu}
        onToggleHeadingNumbered={actions.toggleHeadingNumbered}
        onFocusPromptForBlock={onFocusPromptForBlock}
        onMoveBlock={actions.moveBlock}
        onDeleteBlock={actions.deleteBlock}
        onJumpToHeading={requestScrollToBlock}
      />
    );
    if (pageNum !== undefined && pageNum >= 2) {
      return (
        <Fragment key={b.id}>
          <WordPageBreakLine
            page={pageNum}
            onClick={onWordPageBreakClick}
          />
          {card}
        </Fragment>
      );
    }
    return card;
  };

  const renderDiffEntry = (entry: BlockDiffEntry) => {
    if (entry.kind === "unchanged" && (entry.newBlock || entry.oldBlock)) {
      return renderInteractiveBlock((entry.newBlock ?? entry.oldBlock)!);
    }
    return (
      <DiffReviewBlock
        key={entry.key}
        writingBatch={pendingDiff?.writingBatch}
        entry={entry}
        style={style}
        odAssets={odAssets}
        allHeadings={allHeadings}
        baseHeadingDisplayMap={baseHeadingDisplayMap}
        proposedHeadingDisplayMap={proposedHeadingDisplayMap}
        isNumberingBatchExpanded={Boolean(expandedNumberingBatches[entry.key])}
        forceBlockDiff={Boolean(blockDiffModeIds[entry.key])}
        isActiveReview={effectiveActiveDiffKey === entry.key}
        onActivateReview={setActiveDiffKey}
        onToggleNumberingBatch={(key) =>
          setExpandedNumberingBatches((prev) => ({ ...prev, [key]: !prev[key] }))
        }
        onToggleBlockDiffMode={(key) =>
          setBlockDiffModeIds((prev) => ({ ...prev, [key]: !prev[key] }))
        }
        onAcceptEntry={acceptDiffEntry}
        onRejectEntry={rejectDiffEntry}
        onJumpToHeading={requestScrollToBlock}
      />
    );
  };

  const changedValues = pendingDiff?.proposedFields && policy
    ? policy.editableFieldKeys.filter(key => pendingDiff.proposedFields?.[key] !== doc.fields?.[key]).length
    : 0;
  const changedEntriesCount = changedDiffEntries.length + changedValues;

  const docSections = pendingDiff
    ? splitIntoSections(
        pendingDiff.entries,
        (e) => e.newBlock ?? e.oldBlock
      )
    : splitIntoSections(doc.blocks, (b) => b);

  let runningPageNum = 1;

  const contextMenuTargetHeading = actions.headingContextMenu
    ? doc.blocks.find(
        (item): item is HeadingBlock =>
          item.id === actions.headingContextMenu!.blockId &&
          item.type === "heading"
      )
    : undefined;

  return (
    <div
      ref={assignScrollContainerRef}
      className="onedoc-print-desk h-full w-full overflow-auto bg-[var(--surface-canvas)] relative"
      onClick={() => {
        useAppStore.getState().clearSelection();
        setActiveDiffKey(null);
      }}
    >
      <WritingValues form={policy?.form} fields={doc.fields} proposed={pendingDiff?.proposedFields}>
      {pendingDiff && (
        <PendingDiffBanner
          changedEntriesCount={changedEntriesCount}
          summary={pendingDiff.summary}
          onRejectAll={rejectAllDiffs}
          onAcceptAll={acceptAllDiffs}
        />
      )}

      <div
        className={
          compactFluid
            ? "onedoc-print-desk py-5 px-3 w-full"
            : "onedoc-print-desk py-10 px-6 min-w-full w-fit"
        }
      >
        <div
          className="onedoc-print-scale-box"
          style={
            compactFluid
              ? {
                  width: "100%",
                  maxWidth: `${fallbackWidth}px`,
                  margin: "0 auto",
                  position: "relative",
                }
              : {
                  width: `${scaledWidth}px`,
                  height: `${scaledHeight}px`,
                  margin: "0 auto",
                  position: "relative",
                }
          }
        >
          <div
            className="onedoc-print-zoom-wrap transition-transform duration-150"
            style={
              compactFluid
                ? { width: "100%" }
                : {
                    width: `${naturalWidth}px`,
                    transform: `scale(${zoom})`,
                    transformOrigin: "top left",
                  }
            }
          >
            <div
              ref={contentRef}
              className={
                compactFluid
                  ? "w-full flex flex-col items-center"
                  : "w-fit flex flex-col items-center"
              }
            >
              {topSlot}
              {docSections.map((sec, secIdx) => {
                const sb = sec.breakBlock;
                const secStartNum = sb?.pageNumberStart ?? runningPageNum;
                const secPageBreaks = sec.items.filter((item) => {
                  const blk = pendingDiff
                    ? (item as BlockDiffEntry).newBlock ??
                      (item as BlockDiffEntry).oldBlock
                    : (item as DocBlock);
                  return blk?.type === "page_break";
                }).length;
                runningPageNum = secStartNum + secPageBreaks + 1;

                const isLastSection = secIdx === docSections.length - 1;
                const isOnlyEmptyDoc =
                  docSections.length === 1 && sec.items.length === 0;
                const breakEntry = sec.breakItem as BlockDiffEntry | undefined;
                const breakHasDiff = Boolean(
                  pendingDiff && breakEntry && breakEntry.kind !== "unchanged"
                );

                return (
                  <SectionSheetChrome
                    key={sec.key}
                    style={style}
                    compactFluid={compactFluid}
                    sectionIndex={secIdx}
                    totalSections={docSections.length}
                    estimatedPages={estimatedPages}
                    sectionStartPage={secStartNum}
                    breakBlock={sb}
                    isEmptyOnlyDoc={isOnlyEmptyDoc}
                    hasPendingDiff={Boolean(pendingDiff)}
                    dividerSlot={
                      sb ? (
                        breakHasDiff && breakEntry ? (
                          renderDiffEntry(breakEntry)
                        ) : (
                          <>
                            {!pendingDiff &&
                              (() => {
                                const sbPage = pageBreakBeforeBlock?.get(sb.id);
                                return sbPage !== undefined && sbPage >= 2 ? (
                                  <div
                                    className={`w-full ${
                                      compactFluid ? "" : "max-w-[794px]"
                                    }`}
                                  >
                                    <WordPageBreakLine
                                      page={sbPage}
                                      onClick={onWordPageBreakClick}
                                    />
                                  </div>
                                ) : null;
                              })()}
                            <SectionDividerPill
                              key={`sb-pill-${sb.id}`}
                              sb={sb}
                              fixed={fixedIds?.has(sb.id)}
                              isSelected={selectedIdSet.has(sb.id)}
                              isPulsed={pulsedBlockId === sb.id}
                              hasPendingDiff={Boolean(pendingDiff)}
                              onSelect={toggleBlockSelection}
                              onToggleOrientation={
                                actions.toggleSectionOrientation
                              }
                              onFocusPromptForBlock={onFocusPromptForBlock}
                              onMoveBlock={actions.moveBlock}
                              onDeleteBlock={actions.deleteBlock}
                            />
                          </>
                        )
                      ) : undefined
                    }
                    insertToolbarSlot={
                      isLastSection && !pendingDiff ? (
                        <InsertToolbar
                          manualImageOpen={actions.manualImageOpen}
                          manualImageSrc={actions.manualImageSrc}
                          snippets={
                            activeNativeTemplate?.id === style.id
                              ? activeNativeTemplate.snippets
                              : undefined
                          }
                          onInsertParagraph={actions.handleInsertParagraph}
                          onInsertImage={() => void actions.handleInsertImage()}
                          onInsertToc={actions.handleInsertToc}
                          onInsertSectionBreak={
                            actions.handleInsertSectionBreak
                          }
                          onInsertSnippet={insertTemplateSnippet}
                          onManualImageSrcChange={actions.setManualImageSrc}
                          onConfirmManualImage={
                            actions.handleConfirmManualImage
                          }
                          onCloseManualImage={() =>
                            actions.setManualImageOpen(false)
                          }
                        />
                      ) : undefined
                    }
                  >
                    {pendingDiff
                      ? (sec.items as BlockDiffEntry[]).map((entry) =>
                          renderDiffEntry(entry)
                        )
                      : (sec.items as DocBlock[]).map((b) =>
                          renderInteractiveBlock(b)
                        )}
                  </SectionSheetChrome>
                );
              })}
              {bottomSlot}

              <div className="no-print mt-3.5 inline-flex items-center gap-2 px-2.5 py-0.5 rounded-full text-[11px] text-[#94A3B8] tabular-nums select-none">
                <span>
                  {docSections.length > 1
                    ? `共 ${docSections.length} 节`
                    : estimatedPages > 1
                    ? `共 ${estimatedPages} 节分页`
                    : "第 1 页"}
                </span>
                <span className="text-[#CBD5E1]">·</span>
                <span>
                  {style.page.size} ({style.page.widthMm} × {style.page.heightMm}{" "}
                  mm)
                </span>
              </div>
            </div>
          </div>
        </div>
      </div>

      </WritingValues>
      {actions.headingContextMenu && contextMenuTargetHeading && (
        <HeadingContextMenu
          x={actions.headingContextMenu.x}
          y={actions.headingContextMenu.y}
          excluded={isHeadingExcludedFromNumbering(
            contextMenuTargetHeading,
            style.numbering
          )}
          onToggleNumbered={() =>
            actions.toggleHeadingNumbered(contextMenuTargetHeading.id)
          }
        />
      )}
    </div>
  );
}
