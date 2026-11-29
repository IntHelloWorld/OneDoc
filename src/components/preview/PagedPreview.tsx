import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { isSafeImageSrc } from "../../lib/imagePolicy";
import { parseInlineRuns, runsToMarkdown } from "../../lib/markdownCodec";
import {
  computeHeadingDisplay,
  isHeadingLevelManaged,
  splitHeadingNumPrefix,
} from "../../lib/numbering";
import {
  getHeadingDisplayPrefix,
  getHeadingDisplayText,
} from "../../lib/styleCssMapper";
import { readLocalImageDataUri } from "../../lib/tauri/documentApi";
import { isTauriRuntime, pickImageFile } from "../../lib/tauri/runtime";
import { useAppStore } from "../../store/useAppStore";
import type { BlockDiffEntry, DocBlock } from "../../types/document";
import { BlockCard } from "./BlockCard";
import { BlockInlineEditor } from "./BlockInlineEditor";
import { DiffReviewBlock, PendingDiffBanner } from "./DiffReviewBlock";
import {
  isHeadingExcludedByDefaultTitle,
  isHeadingExcludedFromNumbering,
  splitIntoSections,
  uid,
  type HeadingBlock,
  type HighlightConfig,
  type ImageEditDraft,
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
  const activeStyleId = useAppStore((s) => s.activeStyleId);
  const customStyles = useAppStore((s) => s.customStyles);
  const templateSnapshot = useAppStore((s) => s.templateSnapshot);
  const docOverrides = useAppStore((s) => s.docOverrides);
  const odAssets = useAppStore((s) => s.odAssets);
  const getActiveStyle = useAppStore((s) => s.getActiveStyle);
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
  const [editDraft, setEditDraft] = useState("");
  const [imageDraft, setImageDraft] = useState<ImageEditDraft>({
    alt: "",
    caption: "",
    widthMm: "",
    align: "center",
  });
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
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const [naturalSize, setNaturalSize] = useState<{
    width: number;
    height: number;
  }>({ width: 0, height: 0 });

  void activeStyleId;
  void customStyles;
  void templateSnapshot;
  void docOverrides;
  const style = getActiveStyle();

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

  const toggleHeadingNumbered = (blockId: string) => {
    if (pendingDiff) return;
    let nextExcluded = false;
    const nextBlocks = doc.blocks.map((item) => {
      if (item.id !== blockId || item.type !== "heading") return item;
      const currentlyExcluded = isHeadingExcludedFromNumbering(
        item,
        style.numbering
      );
      nextExcluded = !currentlyExcluded;
      const nextHeading: HeadingBlock = { ...item };
      if (currentlyExcluded) {
        if (
          style.numbering.enabled &&
          isHeadingExcludedByDefaultTitle(item, style.numbering)
        ) {
          nextHeading.numbered = true;
        } else {
          delete nextHeading.numbered;
        }
        if (
          style.numbering.enabled &&
          isHeadingLevelManaged(item.level, style.numbering)
        ) {
          delete nextHeading.numPrefix;
        }
      } else {
        nextHeading.numbered = false;
        delete nextHeading.numPrefix;
      }
      return nextHeading;
    });
    updateDocument({ ...doc, blocks: nextBlocks }, true);
    setHeadingContextMenu(null);
    showToast(
      "info",
      nextExcluded ? "已将该标题设为不参与编号" : "已恢复该标题参与自动编号"
    );
  };

  const beginInlineEdit = (b: DocBlock) => {
    if (b.type === "title" || b.type === "subtitle") {
      setEditingId(b.id);
      setEditDraft(b.text);
    } else if (b.type === "heading") {
      setEditingId(b.id);
      if (
        style.numbering.enabled &&
        isHeadingLevelManaged(b.level, style.numbering)
      ) {
        const autoPrefix = getHeadingDisplayPrefix(
          b,
          proposedHeadingDisplayMap,
          style.numbering
        );
        const fullText = getHeadingDisplayText(
          b,
          proposedHeadingDisplayMap,
          style.numbering
        );
        const cleanText =
          autoPrefix && fullText.startsWith(autoPrefix)
            ? fullText.slice(autoPrefix.length)
            : fullText;
        setEditDraft(cleanText);
      } else {
        setEditDraft(
          getHeadingDisplayText(b, proposedHeadingDisplayMap, style.numbering)
        );
      }
    } else if (b.type === "paragraph") {
      setEditingId(b.id);
      setEditDraft(runsToMarkdown(b.runs));
    } else if (b.type === "quote") {
      setEditingId(b.id);
      setEditDraft(b.text);
    } else if (b.type === "image") {
      setEditingId(b.id);
      setImageDraft({
        alt: b.alt ?? "",
        caption: b.caption ?? "",
        widthMm: b.widthMm ? String(b.widthMm) : "",
        align: b.align ?? "center",
      });
    }
  };

  const commitInlineEdit = (b: DocBlock) => {
    let nextTitle = doc.title;
    const nextBlocks = doc.blocks.map((item) => {
      if (item.id !== b.id) return item;
      if (item.type === "title") {
        nextTitle = editDraft;
        return { ...item, text: editDraft };
      }
      if (item.type === "subtitle") {
        return { ...item, text: editDraft };
      }
      if (item.type === "heading") {
        if (
          style.numbering.enabled &&
          isHeadingLevelManaged(item.level, style.numbering)
        ) {
          const nextHeading: HeadingBlock = { ...item, text: editDraft };
          delete nextHeading.numPrefix;
          return nextHeading;
        }
        if (item.numbered === false) {
          const nextHeading: HeadingBlock = { ...item, text: editDraft };
          delete nextHeading.numPrefix;
          return nextHeading;
        }
        const split = splitHeadingNumPrefix(
          editDraft,
          item.level,
          style.numbering
        );
        if (split.matched) {
          return {
            ...item,
            numPrefix: split.numPrefix,
            text: split.text,
          };
        }
        const nextHeading: HeadingBlock = { ...item, text: editDraft };
        delete nextHeading.numPrefix;
        return nextHeading;
      }
      if (item.type === "paragraph") {
        return { ...item, runs: parseInlineRuns(editDraft) };
      }
      if (item.type === "quote") {
        return { ...item, text: editDraft };
      }
      if (item.type === "image") {
        const parsedWidth = imageDraft.widthMm.trim()
          ? Number(imageDraft.widthMm.trim())
          : undefined;
        return {
          ...item,
          alt: imageDraft.alt.trim() || undefined,
          caption: imageDraft.caption.trim() || undefined,
          widthMm:
            parsedWidth && Number.isFinite(parsedWidth) && parsedWidth > 0
              ? parsedWidth
              : undefined,
          align: imageDraft.align,
        };
      }
      return item;
    });
    updateDocument({ ...doc, title: nextTitle, blocks: nextBlocks }, true);
    setEditingId(null);
  };

  const wrapSelectionInEditor = (
    prefix: string,
    suffix: string,
    placeholder: string
  ) => {
    const ta = textareaRef.current;
    if (!ta) {
      setEditDraft((prev) => `${prev}${prefix}${placeholder}${suffix}`);
      return;
    }
    const start = ta.selectionStart ?? editDraft.length;
    const end = ta.selectionEnd ?? editDraft.length;
    const selected = editDraft.slice(start, end);
    const inner = selected || placeholder;
    const nextText =
      editDraft.slice(0, start) + prefix + inner + suffix + editDraft.slice(end);
    setEditDraft(nextText);
    const selStart = start + prefix.length;
    const selEnd = selStart + inner.length;
    requestAnimationFrame(() => {
      ta.focus();
      ta.setSelectionRange(selStart, selEnd);
    });
  };

  const moveBlock = (id: string, delta: -1 | 1) => {
    const idx = doc.blocks.findIndex((b) => b.id === id);
    const target = idx + delta;
    if (idx < 0 || target < 0 || target >= doc.blocks.length) return;
    const copy = [...doc.blocks];
    const [item] = copy.splice(idx, 1);
    copy.splice(target, 0, item);
    updateDocument({ ...doc, blocks: copy }, true);
  };

  const deleteBlock = (id: string) => {
    updateDocument(
      { ...doc, blocks: doc.blocks.filter((b) => b.id !== id) },
      true
    );
  };

  const toggleSectionOrientation = (sb: SectionBreakBlock) => {
    const nextOrientation: "portrait" | "landscape" =
      sb.orientation === "landscape" ? "portrait" : "landscape";
    const nextBlocks = doc.blocks.map((item) =>
      item.id === sb.id && item.type === "section_break"
        ? { ...item, orientation: nextOrientation }
        : item
    );
    updateDocument({ ...doc, blocks: nextBlocks }, true);
  };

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

  const makeHighlight = (blockId: string): HighlightConfig | undefined =>
    activeFindQuery
      ? {
          query: activeFindQuery,
          caseSensitive: findCaseSensitive,
          isActiveBlock: activeFindBlockId === blockId,
        }
      : undefined;

  const renderInteractiveBlock = (b: DocBlock) => {
    const isEditing = editingId === b.id;
    return (
      <BlockCard
        key={b.id}
        block={b}
        style={style}
        odAssets={odAssets}
        allHeadings={allHeadings}
        headingDisplayMap={proposedHeadingDisplayMap}
        highlight={makeHighlight(b.id)}
        isSelected={selectedBlockIds.includes(b.id)}
        isEditing={isEditing}
        isPulsed={pulsedBlockId === b.id}
        hasPendingDiff={Boolean(pendingDiff)}
        inlineEditor={
          isEditing ? (
            <BlockInlineEditor
              block={b}
              style={style}
              headingDisplayMap={proposedHeadingDisplayMap}
              editDraft={editDraft}
              imageDraft={imageDraft}
              textareaRef={textareaRef}
              onChangeEditDraft={setEditDraft}
              onChangeImageDraft={setImageDraft}
              onWrapSelection={wrapSelectionInEditor}
              onToggleHeadingNumbered={toggleHeadingNumbered}
              onCancel={() => setEditingId(null)}
              onCommit={commitInlineEdit}
            />
          ) : undefined
        }
        onSelect={toggleBlockSelection}
        onBeginEdit={beginInlineEdit}
        onOpenHeadingContextMenu={(blockId, x, y) =>
          setHeadingContextMenu({ blockId, x, y })
        }
        onToggleHeadingNumbered={toggleHeadingNumbered}
        onFocusPromptForBlock={onFocusPromptForBlock}
        onMoveBlock={moveBlock}
        onDeleteBlock={deleteBlock}
        onJumpToHeading={requestScrollToBlock}
      />
    );
  };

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
                            isSelected={selectedBlockIds.includes(sb.id)}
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
