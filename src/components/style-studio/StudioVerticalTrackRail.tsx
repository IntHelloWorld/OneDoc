import { useEffect, useMemo, useState, type MouseEvent } from "react";
import { ChevronsLeft, Pin, Search } from "lucide-react";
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
  dismissedCandidateIds?: ReadonlySet<string>;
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
  dismissedCandidateIds,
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
    if (!drawerOpen || isWideViewport) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || getModalStackDepth() > 0) return;
      e.preventDefault();
      setDrawerOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [drawerOpen, isWideViewport]);

  const model = useMemo(
    () =>
      buildStudioTrackModel({
        report: zoning?.report ?? null,
        styleOnly: zoning?.styleOnly ?? false,
        selectedRange: zoning?.selectedRange ?? null,
        isTocIncluded: zoning?.isTocIncluded ?? (() => false),
        segments: zoning?.segments,
        leftLayoutMap,
        leftPages,
        fixedZoneView,
        dismissedCandidateIds,
        headerFooter,
        headerFooterLock,
        matchedTemplate,
        skeletonBlocks,
      }),
    [
      zoning?.report,
      zoning?.styleOnly,
      zoning?.selectedRange,
      zoning?.isTocIncluded,
      zoning?.segments,
      leftLayoutMap,
      leftPages,
      fixedZoneView,
      dismissedCandidateIds,
      headerFooter,
      headerFooterLock,
      matchedTemplate,
      skeletonBlocks,
    ]
  );

  const normalizedQuery = searchQuery.trim().toLowerCase();
  const filteredClips = useMemo(() => {
    if (!normalizedQuery) return model.clips;
    return model.clips.filter(
      (clip) =>
        clip.title.toLowerCase().includes(normalizedQuery) ||
        clip.previewText.toLowerCase().includes(normalizedQuery) ||
        clip.subHeadings.some((s) =>
          s.title.toLowerCase().includes(normalizedQuery)
        )
    );
  }, [model.clips, normalizedQuery]);

  const selectedClipId =
    zoning?.primarySelectedClipId ?? activeSegment?.id ?? model.clips[0]?.id ?? null;
  const multiSelectedSet = new Set(zoning?.selectedClipIds ?? []);
  const selectedSegmentIds = useMemo(() => {
    const ids: string[] = [];
    for (const clip of model.clips) {
      if (multiSelectedSet.has(clip.id)) {
        ids.push(...(clip.segmentIds ?? [clip.id]));
      }
    }
    return ids;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [model.clips, zoning?.selectedClipIds]);

  const fallbackZoning = zoning ?? ({} as StudioZoningController);
  useStudioZoningShortcuts({
    enabled: Boolean(visible && zoning?.report && getModalStackDepth() === 0),
    zoning: fallbackZoning,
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

  const selectedClipIndex = Math.max(
    0,
    filteredClips.findIndex((c) => c.id === selectedClipId)
  );
  const activePage =
    filteredClips[selectedClipIndex]?.startPage ??
    activeSegment?.startPage ??
    1;
  const playheadTopPx = 14 + selectedClipIndex * 66;

  const handleExpand = () => {
    if (isWideViewport) {
      setWideCollapsed(false);
    } else {
      setDrawerOpen(true);
    }
  };

  const handleCollapse = () => {
    if (isWideViewport) {
      setWideCollapsed(true);
    } else {
      setDrawerOpen(false);
      setPinned(false);
    }
  };

  const handleTogglePin = () => {
    if (isWideViewport) {
      setPinned((p) => !p);
      setWideCollapsed(false);
    } else {
      setPinned((prev) => !prev);
      setDrawerOpen(true);
    }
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
      aria-label="文档结构轨"
      className={
        railMode === "drawer"
          ? "fixed top-12 left-0 bottom-0 z-20 w-[236px] bg-[#F2F4F7] border-r border-[rgba(15,23,42,0.10)] shadow-[8px_0_24px_-8px_rgba(15,23,42,0.18)] flex flex-col overflow-hidden select-none"
          : "w-[236px] shrink-0 h-full bg-[#F2F4F7] border-r border-[rgba(15,23,42,0.08)] flex flex-col overflow-hidden select-none"
      }
    >
      {/* Rail Header */}
      <div className="px-3 pt-2.5 pb-1.5 flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="text-[13px] font-semibold text-[#0F172A] truncate">
            结构轨
          </span>
          <span
            data-testid="studio-rail-progress-badge"
            className="px-1.5 py-0.5 rounded bg-white border border-[rgba(15,23,42,0.08)] text-[10px] text-[#475569] tabular-nums shrink-0"
          >
            已标 {model.totalMarkedCount} / 待核 {model.totalPendingCount}
          </span>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            data-testid="studio-rail-pin-btn"
            aria-pressed={pinned}
            aria-label={pinned ? "取消钉住结构轨" : "钉住结构轨"}
            title={pinned ? "取消钉住" : "钉住展开"}
            onClick={handleTogglePin}
            className={`w-6 h-6 rounded flex items-center justify-center transition-colors cursor-pointer ${
              pinned
                ? "bg-[#DBEAFE] text-[#1D4ED8]"
                : "text-[#64748B] hover:text-[#0F172A] hover:bg-[#E2E8F0]"
            }`}
          >
            <Pin className="w-3.5 h-3.5" strokeWidth={1.5} />
          </button>
          <button
            type="button"
            data-testid="studio-rail-collapse-btn"
            aria-label="收起结构轨"
            title="收起结构轨"
            onClick={handleCollapse}
            className="w-6 h-6 rounded flex items-center justify-center text-[#64748B] hover:text-[#0F172A] hover:bg-[#E2E8F0] transition-colors cursor-pointer"
          >
            <ChevronsLeft className="w-3.5 h-3.5" strokeWidth={1.5} />
          </button>
        </div>
      </div>

      {/* Search Bar */}
      <div className="px-2.5 pb-2 shrink-0">
        <div className="relative flex items-center bg-white border border-[rgba(15,23,42,0.10)] rounded-lg px-2 py-1">
          <Search className="w-3.5 h-3.5 text-[#94A3B8] mr-1.5 shrink-0" strokeWidth={1.5} />
          <input
            type="text"
            data-testid="studio-rail-search-input"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="搜索片段..."
            aria-label="搜索结构片段"
            className="w-full bg-transparent border-0 p-0 text-[11.5px] text-[#0F172A] placeholder:text-[#94A3B8] outline-none"
          />
        </div>
      </div>

      {/* Pinned Header/Footer Per-Section Group */}
      <div className="px-2.5 pb-2 shrink-0">
        <div
          data-testid="studio-rail-hf-section"
          className="rounded-lg bg-[#ECEEF1] border border-[rgba(15,23,42,0.08)] p-1.5 space-y-1"
        >
          <div className="flex items-center justify-between px-0.5 text-[10.5px] font-medium text-[#475569]">
            <span>页眉与页脚（按节）</span>
            <span className="tabular-nums text-[10px] text-[#64748B]">
              {model.sections.length} 节
            </span>
          </div>
          <div className="grid grid-cols-2 gap-1">
            {model.sections.map((sec) => {
              const secActive = focusedHeaderSection === sec.sectionIndex;
              return (
                <button
                  key={sec.sectionIndex}
                  type="button"
                  data-testid={`studio-rail-hf-sec-${sec.sectionIndex}`}
                  onClick={() => onSelectHeaderSection(sec)}
                  className={`px-1.5 py-1 rounded text-[10.5px] truncate text-left transition-colors cursor-pointer border ${
                    secActive
                      ? "bg-[#EFF6FF] border-[#2563EB] text-[#1D4ED8] font-medium"
                      : sec.markedCount > 0 || sec.hasHeader
                        ? "bg-[#DBEAFE]/65 border-[#93C5FD]/60 text-[#1E40AF] hover:border-[#60A5FA]"
                        : "bg-white border-[rgba(15,23,42,0.08)] text-[#475569] hover:border-[rgba(15,23,42,0.2)]"
                  }`}
                >
                  {sec.label} {sec.statusLabel}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* StyleOnly, Multi-select Batch & Boundary Controls */}
      {zoning ? (
        <StudioRailZoningToolbar
          zoning={zoning}
          selectedClipCount={zoning.selectedClipIds.length}
          selectedSegmentIds={selectedSegmentIds}
          onJumpToAnchor={onJumpToAnchor}
        />
      ) : null}

      {/* Vertical Multi-Track NLE Timeline Well */}
      <div
        data-testid="studio-rail-timeline-well"
        className="flex-1 mx-2 mb-2 rounded-lg bg-[#ECEEF1] border border-[rgba(15,23,42,0.08)] overflow-y-auto relative flex"
      >
        {/* Left Vertical Page-Number Ruler */}
        <div
          data-testid="studio-rail-page-ruler"
          className="w-8 shrink-0 border-r border-[rgba(15,23,42,0.10)] bg-[#F2F4F7]/75 py-2 select-none flex flex-col justify-between"
        >
          <div className="space-y-4">
            {model.pageTicks.map((pageNum) => {
              const isPlayhead = pageNum === activePage;
              return (
                <div
                  key={pageNum}
                  className="flex items-center justify-end gap-0.5 pr-1 relative"
                >
                  <span
                    className={`font-mono text-[9.5px] tabular-nums ${
                      isPlayhead ? "text-[#2563EB] font-semibold" : "text-[#64748B]"
                    }`}
                  >
                    P{pageNum}
                  </span>
                  <span
                    className={`h-px ${
                      isPlayhead ? "w-2 bg-[#2563EB]" : "w-1.5 bg-[rgba(115,118,134,0.5)]"
                    }`}
                  />
                  {isPlayhead ? (
                    <span
                      data-testid="studio-rail-playhead-marker"
                      className="absolute -right-[5px] top-1/2 -translate-y-1/2 w-0 h-0 border-y-[4px] border-y-transparent border-l-[6px] border-l-[#2563EB] z-20"
                    />
                  ) : null}
                </div>
              );
            })}
          </div>
        </div>

        {/* Main Vertical Clip Track */}
        <div className="flex-1 p-1.5 relative flex flex-col gap-1.5 min-w-0">
          <div
            data-testid="studio-rail-playhead-line"
            style={{ top: `${playheadTopPx}px` }}
            className="absolute left-0 right-0 h-px bg-[#2563EB]/60 z-10 pointer-events-none"
          />

          {filteredClips.length === 0 ? (
            <div className="py-8 px-2 text-center text-[11px] text-[#64748B]">
              {normalizedQuery ? "未匹配到相关片段" : "选择参考范文后显示文档结构轨"}
            </div>
          ) : (
            filteredClips.map((clip, idx) => {
              const isSelected = clip.id === selectedClipId;
              const isMulti = multiSelectedSet.has(clip.id);
              const segIds = clip.segmentIds ?? [clip.id];
              const showSectionSeam =
                (clip.sectionBreakAfter || clip.hasSectionBreak) &&
                idx < filteredClips.length - 1;
              const nextClip = filteredClips[idx + 1];
              const seamSummary =
                nextClip?.sectionChangeSummary ??
                clip.sectionChangeSummary ??
                "独立页眉";
              return (
                <div key={clip.id} className="space-y-1.5">
                  <StudioTrackClipCard
                    clip={clip}
                    selected={isSelected}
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
                            zoning.splitAtCut(cutIdx, { snapToNearestLegal: true })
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
                              position: { x: e.clientX, y: e.clientY },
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
                      className="relative flex items-center justify-center py-0.5 shrink-0"
                    >
                      <div className="w-full h-px bg-[rgba(115,118,134,0.45)]" />
                      <span className="absolute px-1.5 py-0 rounded-full bg-white border border-[rgba(115,118,134,0.35)] text-[#475569] text-[9.5px] shadow-xs whitespace-nowrap">
                        分节符 第 {clip.sectionIndex + 1} 节 {seamSummary}
                      </span>
                    </div>
                  ) : null}
                </div>
              );
            })
          )}
        </div>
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
              ? menuSplitBound.nearestLegalCutIndex ?? null
              : menuSplitCut
          }
          splitDisabledReason={menuSplitBound?.disabledReason}
          onClose={() => setContextMenu(null)}
          onSplitAtCut={(cutIdx) =>
            zoning.splitAtCut(cutIdx, { snapToNearestLegal: true })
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
