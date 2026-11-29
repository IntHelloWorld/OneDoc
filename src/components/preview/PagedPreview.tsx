import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { isSafeImageSrc } from "../../lib/imagePolicy";
import {
  computeHeadingDisplay,
  isHeadingLevelManaged,
} from "../../lib/numbering";
import { readLocalImageDataUri } from "../../lib/tauri/documentApi";
import { isTauriRuntime, pickImageFile } from "../../lib/tauri/runtime";
import { useActiveStyle, useAppStore } from "../../store/useAppStore";
import type { BlockDiffEntry, DocBlock } from "../../types/document";
import { BlockCard } from "./BlockCard";
import { DiffReviewBlock, PendingDiffBanner } from "./DiffReviewBlock";
import {
  applyInlineEditToDocument,
  isHeadingExcludedByDefaultTitle,
  isHeadingExcludedFromNumbering,
  splitIntoSections,
  uid,
  type HeadingBlock,
  type HighlightConfig,
  type InlineEditPayload,
  type SectionBreakBlock,
} from "./previewHelpers";
import {
  HeadingContextMenu,
  InsertToolbar,
  SectionDividerPill,
} from "./SectionChrome";
import { SectionSheetChrome } from "./SectionSheetChrome";

export interface PagedPreviewProps {
  onFocusPromptForBlock?: (blockId: string) => void;
  findCaseSensitive?: boolean;
  activeFindBlockId?: string | null;
}

export function PagedPreview({
  onFocusPromptForBlock,
  findCaseSensitive = false,
  activeFindBlockId = null,
}: PagedPreviewProps) {
  const doc = useAppStore((s) => s.document);
  const style = useActiveStyle();
  const odAssets = useAppStore((s) => s.odAssets);
  const zoom = useAppStore((s) => s.zoom);
  const selectedBlockIds = useAppStore((s) => s.selectedBlockIds);
  const pendingDiff = useAppStore((s) => s.pendingDiff);
  const workspacePath = useAppStore((s) => s.workspacePath);
  const scrollToBlockId = useAppStore((s) => s.scrollToBlockId);
  const findReplaceOpen = useAppStore((s) => s.findReplaceOpen);
  const findQuery = useAppStore((s) => s.findQuery);

  const toggleBlockSelection = useAppStore((s) => s.toggleBlockSelection);
  const updateDocument = useAppStore((s) => s.updateDocument);
  const insertBlockAfterSelected = useAppStore(
    (s) => s.insertBlockAfterSelected
  );
  const requestScrollToBlock = useAppStore((s) => s.requestScrollToBlock);
  const acceptDiffEntry = useAppStore((s) => s.acceptDiffEntry);
  const rejectDiffEntry = useAppStore((s) => s.rejectDiffEntry);
  const acceptAllDiffs = useAppStore((s) => s.acceptAllDiffs);
  const rejectAllDiffs = useAppStore((s) => s.rejectAllDiffs);
  const showToast = useAppStore((s) => s.showToast);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [manualImageOpen, setManualImageOpen] = useState(false);
  const [manualImageSrc, setManualImageSrc] = useState("");
  const [blockDiffModeIds, setBlockDiffModeIds] = useState<
    Record<string, boolean>
  >({});
  const [expandedNumberingBatches, setExpandedNumberingBatches] = useState<
    Record<string, boolean>
  >({});
  const [pulsedBlockId, setPulsedBlockId] = useState<string | null>(null);
  const [headingContextMenu, setHeadingContextMenu] = useState<{
    blockId: string;
    x: number;
    y: number;
  } | null>(null);

  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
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
    editingId,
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

  // Outline / Find scroll-to-block handler with brief indigo pulse highlight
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
      setPulsedBlockId(scrollToBlockId.id);
      const timer = window.setTimeout(() => {
        setPulsedBlockId((cur) => (cur === scrollToBlockId.id ? null : cur));
      }, 1400);
      return () => window.clearTimeout(timer);
    }
  }, [scrollToBlockId]);

  useEffect(() => {
    if (!headingContextMenu) return;
    const closeMenu = () => setHeadingContextMenu(null);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setHeadingContextMenu(null);
    };
    window.addEventListener("click", closeMenu);
    window.addEventListener("contextmenu", closeMenu);
    window.addEventListener("scroll", closeMenu, true);
    window.addEventListener("resize", closeMenu);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("click", closeMenu);
      window.removeEventListener("contextmenu", closeMenu);
      window.removeEventListener("scroll", closeMenu, true);
      window.removeEventListener("resize", closeMenu);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [headingContextMenu]);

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

  const toggleHeadingNumbered = useCallback(
    (blockId: string) => {
      const state = useAppStore.getState();
      if (state.pendingDiff) return;
      const numbering = state.effectiveStyle.numbering;
      let nextExcluded = false;
      const nextBlocks = state.document.blocks.map((item) => {
        if (item.id !== blockId || item.type !== "heading") return item;
        const currentlyExcluded = isHeadingExcludedFromNumbering(
          item,
          numbering
        );
        nextExcluded = !currentlyExcluded;
        const nextHeading: HeadingBlock = { ...item };
        if (currentlyExcluded) {
          if (
            numbering.enabled &&
            isHeadingExcludedByDefaultTitle(item, numbering)
          ) {
            nextHeading.numbered = true;
          } else {
            delete nextHeading.numbered;
          }
          if (numbering.enabled && isHeadingLevelManaged(item.level, numbering)) {
            delete nextHeading.numPrefix;
          }
        } else {
          nextHeading.numbered = false;
          delete nextHeading.numPrefix;
        }
        return nextHeading;
      });
      updateDocument({ ...state.document, blocks: nextBlocks }, true);
      setHeadingContextMenu(null);
      showToast(
        "info",
        nextExcluded ? "已将该标题设为不参与编号" : "已恢复该标题参与自动编号"
      );
    },
    [updateDocument, showToast]
  );

  const handleBeginEdit = useCallback((blockId: string) => {
    setEditingId(blockId);
  }, []);

  const handleCancelEdit = useCallback(() => {
    setEditingId(null);
  }, []);

  const handleCommitEdit = useCallback(
    (blockId: string, payload: InlineEditPayload) => {
      const state = useAppStore.getState();
      const nextDoc = applyInlineEditToDocument(
        state.document,
        blockId,
        payload,
        state.effectiveStyle.numbering
      );
      updateDocument(nextDoc, true);
      setEditingId(null);
    },
    [updateDocument]
  );

  const handleOpenHeadingContextMenu = useCallback(
    (blockId: string, x: number, y: number) => {
      setHeadingContextMenu({ blockId, x, y });
    },
    []
  );

  const moveBlock = useCallback(
    (id: string, delta: -1 | 1) => {
      const curDoc = useAppStore.getState().document;
      const idx = curDoc.blocks.findIndex((b) => b.id === id);
      const target = idx + delta;
      if (idx < 0 || target < 0 || target >= curDoc.blocks.length) return;
      const copy = [...curDoc.blocks];
      const [item] = copy.splice(idx, 1);
      copy.splice(target, 0, item);
      updateDocument({ ...curDoc, blocks: copy }, true);
    },
    [updateDocument]
  );

  const deleteBlock = useCallback(
    (id: string) => {
      const curDoc = useAppStore.getState().document;
      updateDocument(
        { ...curDoc, blocks: curDoc.blocks.filter((b) => b.id !== id) },
        true
      );
    },
    [updateDocument]
  );

  const toggleSectionOrientation = useCallback(
    (sb: SectionBreakBlock) => {
      const curDoc = useAppStore.getState().document;
      const nextOrientation: "portrait" | "landscape" =
        sb.orientation === "landscape" ? "portrait" : "landscape";
      const nextBlocks = curDoc.blocks.map((item) =>
        item.id === sb.id && item.type === "section_break"
          ? { ...item, orientation: nextOrientation }
          : item
      );
      updateDocument({ ...curDoc, blocks: nextBlocks }, true);
    },
    [updateDocument]
  );

  const handleInsertParagraph = () => {
    insertBlockAfterSelected({
      type: "paragraph",
      id: uid("p"),
      runs: [{ text: "在此输入新段落内容..." }],
    });
  };

  const handleInsertImage = async () => {
    if (isTauriRuntime()) {
      const picked = await pickImageFile();
      if (!picked) return;
      try {
        const dataUri = await readLocalImageDataUri(picked, workspacePath);
        const fileName = picked.split(/[\\/]/).pop() ?? "图片";
        insertBlockAfterSelected({
          type: "image",
          id: uid("img"),
          src: dataUri,
          alt: fileName,
          caption: fileName.replace(/\.[^.]+$/, ""),
          widthMm: 120,
          align: "center",
        });
      } catch (e) {
        showToast("error", `读取所选图片失败: ${String(e)}`);
      }
      return;
    }
    setManualImageOpen((v) => !v);
  };

  const handleConfirmManualImage = () => {
    const src = manualImageSrc.trim();
    if (!src) {
      showToast("info", "请输入图片 URL 或 data:image/...;base64,...");
      return;
    }
    if (!isSafeImageSrc(src)) {
      showToast(
        "error",
        "仅支持 https:// 图片链接、光栅 data:image/... 或 assets/ 内嵌资产，禁止写入本机路径"
      );
      return;
    }
    insertBlockAfterSelected({
      type: "image",
      id: uid("img"),
      src,
      alt: "插图",
      widthMm: 120,
      align: "center",
    });
    setManualImageSrc("");
    setManualImageOpen(false);
  };

  const handleInsertToc = () => {
    insertBlockAfterSelected({
      type: "toc",
      id: uid("toc"),
      title: "目录",
      maxLevel: 3,
    });
  };

  const handleInsertSectionBreak = (orientation: "portrait" | "landscape") => {
    insertBlockAfterSelected({
      type: "section_break",
      id: uid("sec"),
      breakType: "nextPage",
      orientation,
      pageNumberStyle: "decimal",
      label: orientation === "landscape" ? "横向宽表节" : "新分节",
    });
  };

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

  const renderInteractiveBlock = (b: DocBlock) => (
    <BlockCard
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
      isEditing={editingId === b.id}
      isPulsed={pulsedBlockId === b.id}
      hasPendingDiff={Boolean(pendingDiff)}
      onSelect={toggleBlockSelection}
      onBeginEdit={handleBeginEdit}
      onCancelEdit={handleCancelEdit}
      onCommitEdit={handleCommitEdit}
      onOpenHeadingContextMenu={handleOpenHeadingContextMenu}
      onToggleHeadingNumbered={toggleHeadingNumbered}
      onFocusPromptForBlock={onFocusPromptForBlock}
      onMoveBlock={moveBlock}
      onDeleteBlock={deleteBlock}
      onJumpToHeading={requestScrollToBlock}
    />
  );

  const renderDiffEntry = (entry: BlockDiffEntry) => {
    if (entry.kind === "unchanged" && (entry.newBlock || entry.oldBlock)) {
      return renderInteractiveBlock((entry.newBlock ?? entry.oldBlock)!);
    }
    return (
      <DiffReviewBlock
        key={entry.key}
        entry={entry}
        style={style}
        odAssets={odAssets}
        allHeadings={allHeadings}
        baseHeadingDisplayMap={baseHeadingDisplayMap}
        proposedHeadingDisplayMap={proposedHeadingDisplayMap}
        isNumberingBatchExpanded={Boolean(expandedNumberingBatches[entry.key])}
        forceBlockDiff={Boolean(blockDiffModeIds[entry.key])}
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

  const changedEntriesCount =
    pendingDiff?.entries.filter((e) => e.kind !== "unchanged").length ?? 0;

  const docSections = pendingDiff
    ? splitIntoSections(
        pendingDiff.entries,
        (e) => e.newBlock ?? e.oldBlock
      )
    : splitIntoSections(doc.blocks, (b) => b);

  let runningPageNum = 1;

  const contextMenuTargetHeading = headingContextMenu
    ? doc.blocks.find(
        (item): item is HeadingBlock =>
          item.id === headingContextMenu.blockId && item.type === "heading"
      )
    : undefined;

  return (
    <div
      ref={scrollContainerRef}
      className="onedoc-print-desk h-full w-full overflow-auto bg-[#F2F3F5] relative"
      onClick={() => useAppStore.getState().clearSelection()}
    >
      {pendingDiff && (
        <PendingDiffBanner
          changedEntriesCount={changedEntriesCount}
          summary={pendingDiff.summary}
          onRejectAll={rejectAllDiffs}
          onAcceptAll={acceptAllDiffs}
        />
      )}

      <div className="onedoc-print-desk py-10 px-6 min-w-full w-fit">
        <div
          className="onedoc-print-scale-box"
          style={{
            width: `${scaledWidth}px`,
            height: `${scaledHeight}px`,
            margin: "0 auto",
            position: "relative",
          }}
        >
          <div
            className="onedoc-print-zoom-wrap transition-transform duration-150"
            style={{
              width: `${naturalWidth}px`,
              transform: `scale(${zoom})`,
              transformOrigin: "top left",
            }}
          >
            <div ref={contentRef} className="w-fit flex flex-col items-center">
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
                          <SectionDividerPill
                            key={`sb-pill-${sb.id}`}
                            sb={sb}
                            isSelected={selectedIdSet.has(sb.id)}
                            isPulsed={pulsedBlockId === sb.id}
                            hasPendingDiff={Boolean(pendingDiff)}
                            onSelect={toggleBlockSelection}
                            onToggleOrientation={toggleSectionOrientation}
                            onFocusPromptForBlock={onFocusPromptForBlock}
                            onMoveBlock={moveBlock}
                            onDeleteBlock={deleteBlock}
                          />
                        )
                      ) : undefined
                    }
                    insertToolbarSlot={
                      isLastSection && !pendingDiff ? (
                        <InsertToolbar
                          manualImageOpen={manualImageOpen}
                          manualImageSrc={manualImageSrc}
                          onInsertParagraph={handleInsertParagraph}
                          onInsertImage={() => void handleInsertImage()}
                          onInsertToc={handleInsertToc}
                          onInsertSectionBreak={handleInsertSectionBreak}
                          onManualImageSrcChange={setManualImageSrc}
                          onConfirmManualImage={handleConfirmManualImage}
                          onCloseManualImage={() => setManualImageOpen(false)}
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

              <div className="no-print mt-3.5 inline-flex items-center gap-2 px-2.5 py-0.5 rounded-full text-[11px] text-zinc-400 tabular-nums select-none">
                <span>
                  {docSections.length > 1
                    ? `共 ${docSections.length} 节`
                    : estimatedPages > 1
                    ? `共 ${estimatedPages} 节分页`
                    : "第 1 页"}
                </span>
                <span className="text-zinc-300">·</span>
                <span>
                  {style.page.size} ({style.page.widthMm} × {style.page.heightMm}{" "}
                  mm)
                </span>
              </div>
            </div>
          </div>
        </div>
      </div>

      {headingContextMenu && contextMenuTargetHeading && (
        <HeadingContextMenu
          x={headingContextMenu.x}
          y={headingContextMenu.y}
          excluded={isHeadingExcludedFromNumbering(
            contextMenuTargetHeading,
            style.numbering
          )}
          onToggleNumbered={() =>
            toggleHeadingNumbered(contextMenuTargetHeading.id)
          }
        />
      )}
    </div>
  );
}
