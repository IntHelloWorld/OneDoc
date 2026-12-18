import { useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { FileMinus2, FilePenLine, LockKeyhole, PanelLeftClose, Pin, RotateCcw, Search } from "lucide-react";
import type { LayoutMap } from "../../lib/pdf/layoutMap";
import type { StudioActiveSegment } from "../../lib/pdf/dualCompareSync";
import type { DocBlock } from "../../types/document";
import type {
  DotxTemplateEntry,
  FixedZoneTextView,
  HeaderFooterConfig,
  TemplateHeaderFooterLockInfo,
} from "../../types/style";
import {
  useStudioZoningShortcuts,
  type StudioZoningController,
} from "./useStudioZoning";
import { getModalStackDepth } from "../common/ModalDialog";
import { StudioClipActionsMenu } from "./StudioClipActionsMenu";
import { StudioRailZoningToolbar } from "./StudioRailZoningToolbar";
import { StudioTrackClipCard } from "./StudioTrackClipCard";
import { StudioTrackCollapsedBar } from "./StudioTrackCollapsedBar";
import {
  RAIL_EXPANDED_MIN_WIDTH,
  buildStudioTrackModel,
  clipToActiveSegment,
  type StudioHeaderFooterSectionSummary,
  type StudioTrackClipItem,
} from "./studioTrackModel";

export interface StudioVerticalTrackRailProps {
  windowWidth: number;
  visible: boolean;
  zoning?: StudioZoningController;
  leftLayoutMap?: LayoutMap | null;
  leftPages?: number;
  activeSegment: StudioActiveSegment | null;
  focusedHeaderSection: number | null;
  fixedZoneView?: FixedZoneTextView | null;
  onReset?: () => void;
  headerFooter: HeaderFooterConfig;
  headerFooterLock?: TemplateHeaderFooterLockInfo;
  matchedTemplate?: DotxTemplateEntry | null;
  skeletonBlocks?: readonly DocBlock[];
  onSelectSegment: (segment: StudioActiveSegment) => void;
  onSelectHeaderSection: (section: StudioHeaderFooterSectionSummary) => void;
  onJumpToAnchor?: (anchorBlockId?: string) => void;
}

export function StudioVerticalTrackRail({
  windowWidth,
  visible,
  zoning,
  leftLayoutMap,
  leftPages = 0,
  activeSegment,
  focusedHeaderSection,
  fixedZoneView,
  onReset,
  headerFooter,
  headerFooterLock,
  matchedTemplate,
  skeletonBlocks,
  onSelectSegment,
  onSelectHeaderSection,
  onJumpToAnchor,
}: StudioVerticalTrackRailProps) {
  const isWideViewport = windowWidth >= RAIL_EXPANDED_MIN_WIDTH;
  const [pinned, setPinned] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [wideCollapsed, setWideCollapsed] = useState(false);
  const [searching, setSearching] = useState(false);
  const collapseRef = useRef<HTMLButtonElement>(null);
  const expandRef = useRef<HTMLButtonElement>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [collapsedChapterIds, setCollapsedChapterIds] = useState<Set<string>>(
    () => new Set()
  );
  const [contextMenu, setContextMenu] = useState<{
    clip: StudioTrackClipItem;
    position: { x: number; y: number };
  } | null>(null);

  useEffect(() => {
    if (isWideViewport) {
      setWideCollapsed(false);
      setDrawerOpen(false);
    } else if (!pinned) {
      setDrawerOpen(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isWideViewport]);

  useEffect(() => {
    if (drawerOpen && !pinned && !isWideViewport) collapseRef.current?.focus();
  }, [drawerOpen, pinned, isWideViewport]);

  useEffect(() => {
    if (!drawerOpen || pinned || isWideViewport || contextMenu) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || getModalStackDepth() > 0) return;
      e.preventDefault();
      e.stopPropagation();
      setDrawerOpen(false);
      expandRef.current?.focus();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [drawerOpen, pinned, isWideViewport, contextMenu]);

  const savedTemplate = zoning ? null : matchedTemplate;
  const model = useMemo(
    () =>
      buildStudioTrackModel({
        report: zoning?.report ?? null,
        styleOnly: zoning?.styleOnly ?? false,
        segments: zoning?.segments ?? [],
        leftLayoutMap,
        leftPages,
        fixedZoneView,
        headerFooter,
        headerFooterLock,
        matchedTemplate: savedTemplate,
        skeletonBlocks,
      }),
    [
      zoning?.report,
      zoning?.styleOnly,
      zoning?.segments,
      leftLayoutMap,
      leftPages,
      fixedZoneView,
      headerFooter,
      headerFooterLock,
      savedTemplate,
      skeletonBlocks,
    ]
  );

  const treeRef = useRef<HTMLDivElement>(null);
  const focusedChild = focusedHeaderSection === null ? zoning?.selectedChildIdx : null;
  const normalizedQuery = searchQuery.trim().toLowerCase();
  const filteredClips = useMemo(() => {
    if (!normalizedQuery) return model.clips;
    return model.clips.filter(
      (clip) =>
        clip.title.toLowerCase().includes(normalizedQuery) ||
        clip.previewText.toLowerCase().includes(normalizedQuery) ||
        clip.children?.some(c => c.previewText.toLowerCase().includes(normalizedQuery)) ||
        clip.subHeadings.some((s) =>
          s.title.toLowerCase().includes(normalizedQuery)
        )
    );
  }, [model.clips, normalizedQuery]);

  const selectedClipId = focusedHeaderSection !== null ? null : focusedChild != null
    ? model.clips.find(clip => clip.range && clip.range.startChildIdx <= focusedChild &&
        focusedChild < clip.range.endChildIdxExclusive)?.id ?? null
    : zoning?.primarySelectedClipId ?? activeSegment?.id ?? null;

  useEffect(() => {
    if (focusedChild == null || !selectedClipId) return;
    setCollapsedChapterIds(prev => {
      if (!prev.has(selectedClipId)) return prev;
      const next = new Set(prev);
      next.delete(selectedClipId);
      return next;
    });
    const frame = requestAnimationFrame(() => {
      treeRef.current?.querySelector<HTMLElement>(`[data-child-idx="${focusedChild}"]`)
        ?.scrollIntoView({ block: "nearest" });
    });
    return () => cancelAnimationFrame(frame);
  }, [focusedChild, selectedClipId, drawerOpen, wideCollapsed]);
  const multiSelectedSet = useMemo(() => new Set(zoning?.selectedClipIds), [zoning?.selectedClipIds]);
  const selectedSegmentIds = useMemo(() => {
    const ids: string[] = [];
    for (const clip of model.clips) {
      if (multiSelectedSet.has(clip.id)) {
        ids.push(...(clip.segmentIds ?? [clip.id]));
      }
    }
    return ids;
  }, [model.clips, multiSelectedSet]);

  useStudioZoningShortcuts({
    enabled: Boolean(visible && zoning?.report && !zoning.styleOnly && !contextMenu && focusedHeaderSection === null),
    zoning,
    isBlocked: () => Boolean((treeRef.current ?? expandRef.current)?.closest('[inert], [aria-busy="true"]')),
    resolveSegmentIdsForClip: (clipId) =>
      model.clips.find((c) => c.id === clipId)?.segmentIds ?? [clipId],
  });

  if (!visible) return null;

  const isExpanded = isWideViewport ? !wideCollapsed : pinned || drawerOpen;
  const railMode = isWideViewport
    ? "inline"
    : pinned
      ? "pinned"
      : drawerOpen
        ? "drawer"
        : "collapsed";

  const handleExpand = () => {
    if (isWideViewport) {
      setWideCollapsed(false);
      requestAnimationFrame(() => collapseRef.current?.focus());
    } else {
      setDrawerOpen(true);
    }
  };

  const handleCollapse = () => {
    setContextMenu(null);
    requestAnimationFrame(() => expandRef.current?.focus());
    if (isWideViewport) {
      setWideCollapsed(true);
    } else {
      setDrawerOpen(false);
      setPinned(false);
    }
  };

  const handleTogglePin = () => {
    setPinned((prev) => !prev);
    setDrawerOpen(true);
  };

  const handleFocusHeaderFooter = () => {
    handleExpand();
    const firstSection = model.sections[0];
    if (firstSection) {
      onSelectHeaderSection(firstSection);
    }
  };

  const handleSelectClip = (clip: StudioTrackClipItem, e?: MouseEvent) => {
    if (zoning) {
      zoning.selectClip(
        clip.id,
        e
          ? { shiftKey: e.shiftKey, ctrlOrMetaKey: e.ctrlKey || e.metaKey }
          : undefined,
        filteredClips.map((c) => c.id)
      );
    }
    onSelectSegment(clipToActiveSegment(clip));
  };

  if (!isExpanded) {
    return (
      <StudioTrackCollapsedBar
        expandRef={expandRef}
        clips={model.clips}
        selectedClipId={selectedClipId}
        totalPages={model.totalPages}
        onExpand={handleExpand}
        onFocusHeaderFooter={handleFocusHeaderFooter}
        onSelectClip={(clip) => handleSelectClip(clip)}
      />
    );
  }

  const menuClip = contextMenu?.clip ?? null;
  const menuClipSegIds = menuClip ? (menuClip.segmentIds ?? [menuClip.id]) : [];
  const menuSplitCut =
    menuClip?.canSplit && menuClip.range
      ? menuClip.range.startChildIdx +
        Math.max(
          1,
          Math.floor(
            (menuClip.range.endChildIdxExclusive - menuClip.range.startChildIdx) / 2
          )
        )
      : null;
  const menuSplitBound =
    menuSplitCut !== null ? zoning?.report?.cutBoundaries[menuSplitCut] : undefined;
  const menuFirstSegIdx = menuClipSegIds.length
    ? (zoning?.segments.findIndex((s) => s.id === menuClipSegIds[0]) ?? -1)
    : -1;
  const menuLastSegIdx = menuClipSegIds.length
    ? (zoning?.segments.findIndex(
        (s) => s.id === menuClipSegIds[menuClipSegIds.length - 1]
      ) ?? -1)
    : -1;

  const expandedRailNode = (
    <aside
      data-testid="studio-vertical-track-rail"
      data-rail-mode={railMode}
      aria-label="文档结构"
      className={`w-[240px] flex flex-col bg-slate-50 border-r border-slate-200 select-none overflow-hidden ${
        railMode === "drawer" ? "fixed top-12 left-0 bottom-0 z-20 shadow-xl" : "shrink-0 h-full"
      }`}
    >
      <div className="h-12 px-4 border-b border-slate-200 flex items-center gap-1 shrink-0">
        <h2 className="flex-1 text-sm font-semibold text-slate-900">文档结构</h2>
        <button
          type="button"
          aria-label="搜索文档结构"
          aria-expanded={searching}
          onClick={() => {
            setSearching(!searching);
            setSearchQuery("");
          }}
          className="p-1.5 text-slate-500 hover:bg-slate-200 rounded cursor-pointer"
        >
          <Search size={15} />
        </button>
        {!isWideViewport ? (
          <button
            type="button"
            data-testid="studio-rail-pin-btn"
            aria-pressed={pinned}
            aria-label={pinned ? "取消钉住文档结构" : "钉住文档结构"}
            onClick={handleTogglePin}
            className={`p-1.5 hover:bg-slate-200 rounded cursor-pointer ${pinned ? "text-blue-700" : "text-slate-500"}`}
          >
            <Pin size={15} />
          </button>
        ) : null}
        <button
          type="button"
          ref={collapseRef}
          data-testid="studio-rail-collapse-btn"
          aria-label="收起文档结构"
          title="收起文档结构"
          onClick={handleCollapse}
          className="p-1.5 text-slate-500 hover:bg-slate-200 rounded cursor-pointer"
        >
          <PanelLeftClose size={17} strokeWidth={1.6} />
        </button>
      </div>

      {searching ? (
        <div className="px-3 pt-3">
          <input
            autoFocus
            type="search"
            data-testid="studio-rail-search-input"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="搜索文档结构"
            aria-label="搜索结构片段"
            className="w-full rounded-lg bg-white border border-slate-200 px-2 py-1.5 text-xs"
          />
        </div>
      ) : null}

      <div className="flex-1 min-h-0 overflow-y-auto pb-3">
        <div ref={treeRef} className="px-2.5 pb-3" data-testid="studio-document-tree">
          {filteredClips.length === 0 ? (
            <div className="py-8 px-2 text-center text-[11px] text-[#64748B]">
              {normalizedQuery ? "未匹配到相关片段" : "暂无文档结构"}
            </div>
          ) : (
            filteredClips.map((clip, idx) => {
              const isSelected = clip.id === selectedClipId;
              const isMulti = focusedChild == null && focusedHeaderSection === null && multiSelectedSet.has(clip.id);
              const segIds = clip.segmentIds ?? [clip.id];
              const showSectionSeam =
                (clip.sectionBreakAfter || clip.hasSectionBreak) &&
                idx < filteredClips.length - 1;
              const nextClip = filteredClips[idx + 1];
              const seamSummary = nextClip?.sectionChangeSummary ?? clip.sectionChangeSummary;
              const groupStart = filteredClips[idx - 1]?.zoneState !== clip.zoneState;
              let groupSize = 0;
              if (groupStart) {
                for (let i = idx; filteredClips[i]?.zoneState === clip.zoneState; i++) {
                  groupSize += filteredClips[i].children?.length ?? 1;
                }
              }
              return (
                <div key={clip.id}>
                  {groupStart ? (
                    <div className="flex items-center px-1.5 gap-2 pt-4 pb-2 text-xs font-medium text-slate-500">
                      {clip.zoneState === "fixed" ? (
                        <><LockKeyhole size={14} className="text-amber-600" /> 固定保留</>
                      ) : clip.zoneState === "body" ? (
                        <><FilePenLine size={14} className="text-blue-600" /> 正文范围</>
                      ) : (
                        <><FileMinus2 size={14} /> 已剔除</>
                      )}
                      <span className="ml-auto text-slate-400 tabular-nums">{groupSize}</span>
                    </div>
                  ) : null}
                  <StudioTrackClipCard
                    clip={clip}
                    selected={isSelected}
                    selectedChildIdx={focusedChild}
                    onSelectChild={zoning ? (child) => {
                      const owner = zoning.segments.find(seg =>
                        seg.range.startChildIdx <= child.childIdx && child.childIdx < seg.range.endChildIdxExclusive
                      );
                      if (!owner) return;
                      zoning.selectChild(child.childIdx);
                      onSelectSegment({
                        id: owner.id,
                        label: child.previewText || `第 ${child.childIdx + 1} 块`,
                        sourceAnchorId: child.anchorBlockId,
                        excluded: clip.zoneState === "excluded",
                      });
                    } : undefined}
                    onSetChildZone={zoning?.setChildZoneState}
                    multiSelected={isMulti}
                    chapterCollapsed={collapsedChapterIds.has(clip.id)}
                    styleOnly={zoning?.styleOnly ?? false}
                    onToggleChapterCollapse={() =>
                      setCollapsedChapterIds((prev) => {
                        const next = new Set(prev);
                        if (next.has(clip.id)) next.delete(clip.id);
                        else next.add(clip.id);
                        return next;
                      })
                    }
                    onSelect={(e) => handleSelectClip(clip, e)}
                    onChangeZoneState={
                      zoning
                        ? (zone) => {
                            if (
                              zone === "body" &&
                              clip.containsToc &&
                              !clip.tocIncluded &&
                              clip.range
                            ) {
                              zoning.includeTocRange(clip.range);
                            } else {
                              zoning.setClipZoneState(segIds, zone);
                            }
                          }
                        : undefined
                    }
                    onSplitAtCut={
                      zoning
                        ? (cutIdx) =>
                            zoning.splitAtCut(cutIdx)
                        : undefined
                    }
                    onRestoreClip={
                      zoning ? () => zoning.restoreClip(segIds) : undefined
                    }
                    onContextMenu={
                      zoning && !clip.isSyntheticSaved
                        ? (e) => {
                            e.preventDefault();
                            setContextMenu({
                              clip,
                              position: e.detail === 0 && e.type === "click"
                                ? { x: e.currentTarget.getBoundingClientRect().left, y: e.currentTarget.getBoundingClientRect().bottom }
                                : { x: e.clientX, y: e.clientY },
                            });
                          }
                        : undefined
                    }
                    onSetStartCut={zoning ? (c) => zoning.setStartCut(c) : undefined}
                    onSetEndCut={zoning ? (c) => zoning.setEndCut(c) : undefined}
                    onApplyGroupRange={zoning ? (r) => zoning.applyRange(r) : undefined}
                    onIncludeToc={zoning ? (r) => zoning.includeTocRange(r) : undefined}
                  />

                  {showSectionSeam ? (
                    <div
                      data-testid={`studio-section-seam-${clip.sectionIndex + 1}`}
                      title={seamSummary}
                      className="mx-1 py-1 border-t border-dashed border-slate-300 truncate text-[11px] text-slate-500"
                    >
                      分节符 第 {clip.sectionIndex + 1} 节 {seamSummary}
                    </div>
                  ) : null}
                </div>
              );
            })
          )}
        </div>
        <div className="mx-3 py-3 border-t border-slate-200 space-y-1" data-testid="studio-rail-hf-section">
          <div className="flex justify-between px-1.5 text-xs text-slate-500 font-medium">
            <span>页眉与页脚</span>
            <span className="text-slate-400">{model.sections.length} 节</span>
          </div>
          {model.sections.map((sec) => (
            <button
              key={sec.sectionIndex}
              type="button"
              data-testid={`studio-rail-hf-sec-${sec.sectionIndex}`}
              onClick={() => onSelectHeaderSection(sec)}
              title={sec.statusLabel}
              className={`block w-full px-2 py-1.5 text-xs rounded-md truncate text-left cursor-pointer ${
                focusedHeaderSection === sec.sectionIndex
                  ? "bg-blue-50 text-blue-700"
                  : "text-slate-600 hover:bg-slate-200"
              }`}
            >
              {sec.label} {sec.statusLabel}
            </button>
          ))}
        </div>
        {zoning ? (
          <StudioRailZoningToolbar
            zoning={zoning}
            selectedClipCount={zoning.selectedClipIds.length}
            selectedSegmentIds={selectedSegmentIds}
            onJumpToAnchor={onJumpToAnchor}
          />
        ) : null}
      </div>

      <div className="px-4 py-3 border-t border-slate-200 text-xs text-slate-500 space-y-2.5">
        {zoning ? (
          <p data-testid="studio-tree-range-status">
            {zoning.styleOnly ? "仅使用样式" : zoning.selectedRange
              ? `正文 ${zoning.selectedRange.endChildIdxExclusive - zoning.selectedRange.startChildIdx} 块`
              : "尚未划分正文范围"}
          </p>
        ) : null}
        {model.totalMarkedCount > 0 ? (
          <p data-testid="studio-rail-progress-badge">已标 {model.totalMarkedCount} 个字段</p>
        ) : null}
        {onReset ? (
          <button
            type="button"
            onClick={onReset}
            data-testid="studio-reset-draft"
            className="w-full h-9 flex items-center justify-center gap-2 text-[13px] text-slate-700 font-medium bg-white border border-slate-200 rounded-lg hover:bg-slate-100 cursor-pointer"
          >
            <RotateCcw size={14} /> 从零配置
          </button>
        ) : null}
      </div>

      {contextMenu && menuClip && zoning ? (
        <StudioClipActionsMenu
          clip={menuClip}
          position={contextMenu.position}
          canMergePrev={menuFirstSegIdx > 0}
          canMergeNext={
            menuLastSegIdx >= 0 && menuLastSegIdx < zoning.segments.length - 1
          }
          splitCutIdx={
            menuSplitBound && !menuSplitBound.allowed
              ? null
              : menuSplitCut
          }
          splitDisabledReason={menuSplitBound?.disabledReason}
          onClose={() => setContextMenu(null)}
          onSplitAtCut={(cutIdx) =>
            zoning.splitAtCut(cutIdx)
          }
          onMergeWithNeighbor={(dir) => {
            const targetId =
              dir === "prev"
                ? menuClipSegIds[0]
                : menuClipSegIds[menuClipSegIds.length - 1];
            if (targetId) zoning.mergeWithNeighbor(targetId, dir);
          }}
          onSetZoneState={(zone) => zoning.setClipZoneState(menuClipSegIds, zone)}
          onMakeBodyFromClip={() => {
            if (menuClipSegIds[0]) zoning.makeBodyFromClip(menuClipSegIds[0]);
          }}
          onRestoreClip={() => zoning.restoreClip(menuClipSegIds)}
          onIncludeToc={
            menuClip.range
              ? () => zoning.includeTocRange(menuClip.range!)
              : undefined
          }
        />
      ) : null}
    </aside>
  );

  if (railMode === "drawer") {
    return (
      <>
        <StudioTrackCollapsedBar
          expandRef={expandRef}
          clips={model.clips}
          selectedClipId={selectedClipId}
          totalPages={model.totalPages}
          onExpand={handleExpand}
          onFocusHeaderFooter={handleFocusHeaderFooter}
          onSelectClip={(clip) => handleSelectClip(clip)}
        />
        <div
          data-testid="studio-rail-drawer-backdrop"
          onClick={() => setDrawerOpen(false)}
          className="fixed inset-0 z-[19] bg-black/15"
        />
        {expandedRailNode}
      </>
    );
  }

  return expandedRailNode;
}
