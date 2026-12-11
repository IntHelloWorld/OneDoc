import { useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  FileText,
  Hash,
  Layers,
  RotateCcw,
  SlidersHorizontal,
  Type,
} from "lucide-react";
import type { StudioActiveSegment } from "../../lib/pdf/dualCompareSync";
import type { StudioEntryIntent } from "../../store/types";
import type { DocBlock, DocDocument } from "../../types/document";
import type {
  DotxRoleMap,
  DotxTemplateEntry,
  ExemplarStylePool,
  HeadingNumbering,
  HeadingNumberingSchemeId,
  StyleProfile,
  TemplateHeaderFooterLockInfo,
  TextStyleSpec,
} from "../../types/style";
import { UI_BTN_GHOST_CLS, UI_INPUT_CLS } from "../common/FormControls";
import { NumberingAndTableTab } from "./NumberingAndTableTab";
import { PageAndHeaderTab } from "./PageAndHeaderTab";
import { StudioFixedZoneFieldsPanel } from "./StudioFixedZoneFieldsPanel";
import type { StudioHeaderFooterSectionSummary } from "./studioTrackModel";
import {
  type MigrationPromptMeta,
  type NumberingLevelMeta,
  type StudioTab,
  type TypographyRole,
} from "./styleStudioHelpers";
import { RoleQuickClaimTrigger, TypographyTab } from "./TypographyTab";
import type { useStudioFixedZoneFields } from "./useStudioFixedZoneFields";
import type { useStudioZoning } from "./useStudioZoning";

export interface StudioInspectorPanelProps {
  isNarrowDrawer: boolean;
  tab: StudioTab;
  onChangeTab: (tab: StudioTab) => void;
  entryIntent: StudioEntryIntent;
  draft: StyleProfile;
  baseTemplate: StyleProfile;
  onChangeDraft: (next: StyleProfile) => void;
  overrideCount: number;
  overrideTooltip: string;
  canResetToBase: boolean;
  onResetToTemplateDefault: () => void;
  role: TypographyRole;
  onRoleChange: (next: TypographyRole) => void;
  templateColors: string[];
  onUpdateSpec: (patch: Partial<TextStyleSpec>) => void;
  exemplarStylePool?: ExemplarStylePool;
  draftRoleMap?: DotxRoleMap;
  onQuickClaimRoleSource?: (
    claimRole: string,
    sourceStyleId: string | null
  ) => void;
  onOpenBatchClaim?: () => void;
  onPickExemplar?: () => void;
  headerFooterLock?: TemplateHeaderFooterLockInfo;
  matchedNativeTemplate?: DotxTemplateEntry | null;
  onEditFixedZonesInWord?: () => void;
  draftSkeletonBlocks: DocBlock[];
  onChangeSkeletonBlocks: (next: DocBlock[]) => void;
  activeDoc: DocDocument;
  activeFileName: string;
  draftResetSeq: number;
  sampleOutlineNumbers: Map<string, string>;
  migrationPromptMeta: MigrationPromptMeta | null;
  headingMigrationChoice: "apply" | "skip" | null;
  onHeadingMigrationChoiceChange: (choice: "apply" | "skip") => void;
  onUpdateNumbering: (
    updater: (prev: HeadingNumbering) => HeadingNumbering
  ) => void;
  onToggleNumberingEnabled: (enabled: boolean) => void;
  onSelectNumberingScheme: (schemeId: HeadingNumberingSchemeId) => void;
  onToggleLevelParticipate: (
    meta: NumberingLevelMeta,
    participate: boolean
  ) => void;
  onAddUnnumberedTitles: (rawText: string) => void;
  onRemoveUnnumberedTitle: (idx: number) => void;
  onResetUnnumberedTitles: () => void;
  zoning?: ReturnType<typeof useStudioZoning>;
  activeSegment: StudioActiveSegment | null;
  focusedHeaderSection: StudioHeaderFooterSectionSummary | null;
  fixedZoneFields: ReturnType<typeof useStudioFixedZoneFields>;
  onNumberingExpandedChange?: (expanded: boolean) => void;
}

export function StudioInspectorPanel({
  isNarrowDrawer,
  tab,
  onChangeTab,
  entryIntent,
  draft,
  baseTemplate,
  onChangeDraft,
  overrideCount,
  overrideTooltip,
  canResetToBase,
  onResetToTemplateDefault,
  role,
  onRoleChange,
  templateColors,
  onUpdateSpec,
  exemplarStylePool,
  draftRoleMap,
  onQuickClaimRoleSource,
  onOpenBatchClaim,
  onPickExemplar,
  headerFooterLock,
  matchedNativeTemplate,
  onEditFixedZonesInWord,
  draftSkeletonBlocks,
  onChangeSkeletonBlocks,
  activeDoc,
  activeFileName,
  draftResetSeq,
  sampleOutlineNumbers,
  migrationPromptMeta,
  headingMigrationChoice,
  onHeadingMigrationChoiceChange,
  onUpdateNumbering,
  onToggleNumberingEnabled,
  onSelectNumberingScheme,
  onToggleLevelParticipate,
  onAddUnnumberedTitles,
  onRemoveUnnumberedTitle,
  onResetUnnumberedTitles,
  zoning,
  activeSegment,
  focusedHeaderSection,
  fixedZoneFields,
  onNumberingExpandedChange,
}: StudioInspectorPanelProps) {
  const [typographyOpen, setTypographyOpen] = useState(true);
  const [pageOpen, setPageOpen] = useState(false);
  const [numberingOpen, setNumberingOpen] = useState(false);
  const [batchClaimTip, setBatchClaimTip] = useState<string | null>(null);

  const pendingConfirmCount = exemplarStylePool?.pendingConfirmCount ?? 0;
  const markedFieldCount = fixedZoneFields.view?.fields.length ?? 0;
  const pendingCandidateCount = fixedZoneFields.view?.candidates.length ?? 0;

  const focusedGroup =
    zoning?.report?.groups.find((g) => g.groupId === activeSegment?.id) ??
    zoning?.report?.groups[0] ??
    null;

  const focusedZoneState: "fixed" | "body" | "excluded" = (() => {
    if (zoning?.styleOnly) return "excluded";
    if (!focusedGroup) {
      return activeSegment?.excluded ? "excluded" : "fixed";
    }
    if (focusedGroup.kind === "toc" && !zoning?.isTocIncluded(focusedGroup.range)) {
      return "excluded";
    }
    if (
      zoning?.selectedRange &&
      (focusedGroup.range.endChildIdxExclusive <=
        zoning.selectedRange.startChildIdx ||
        focusedGroup.range.startChildIdx >=
          zoning.selectedRange.endChildIdxExclusive)
    ) {
      return "fixed";
    }
    return "body";
  })();

  const handleSetFocusedZone = (targetState: "fixed" | "body" | "excluded") => {
    if (!zoning || !focusedGroup) return;
    if (targetState === "excluded") {
      if (focusedGroup.kind === "toc" && zoning.isTocIncluded(focusedGroup.range)) {
        if (
          zoning.selectedRange &&
          focusedGroup.range.startChildIdx === zoning.selectedRange.startChildIdx
        ) {
          zoning.setStartCut(focusedGroup.range.endChildIdxExclusive);
        } else {
          zoning.setEndCut(focusedGroup.range.startChildIdx);
        }
      } else {
        zoning.toggleStyleOnly(true);
      }
      return;
    }

    if (zoning.styleOnly) {
      zoning.toggleStyleOnly(false);
    }

    if (targetState === "body") {
      if (focusedGroup.kind === "toc") {
        zoning.includeTocRange(focusedGroup.range);
        return;
      }
      const cur = zoning.selectedRange;
      if (cur) {
        zoning.applyRange({
          startChildIdx: Math.min(cur.startChildIdx, focusedGroup.range.startChildIdx),
          endChildIdxExclusive: Math.max(
            cur.endChildIdxExclusive,
            focusedGroup.range.endChildIdxExclusive
          ),
        });
      } else {
        zoning.applyRange(focusedGroup.range);
      }
      return;
    }

    // fixed
    const cur = zoning.selectedRange;
    if (!cur) return;
    if (focusedGroup.range.startChildIdx <= cur.startChildIdx) {
      zoning.setStartCut(focusedGroup.range.endChildIdxExclusive);
    } else if (focusedGroup.range.endChildIdxExclusive >= cur.endChildIdxExclusive) {
      zoning.setEndCut(focusedGroup.range.startChildIdx);
    }
  };

  const handleToggleNumbering = () => {
    const next = !numberingOpen;
    setNumberingOpen(next);
    onNumberingExpandedChange?.(next);
  };

  const handleBatchClaimClick = () => {
    if (onOpenBatchClaim) {
      onOpenBatchClaim();
      return;
    }
    if (!exemplarStylePool && onPickExemplar) {
      onPickExemplar();
      return;
    }
    setBatchClaimTip(
      "可在下方各角色「来源 ▾」就地切换认领样式；批量匹配弹窗将在下一步接入。"
    );
  };

  const pageMetaSummary = `${draft.page.size} ${draft.page.widthMm}×${draft.page.heightMm}mm`;

  return (
    <aside
      data-testid="template-studio-inspector"
      className={
        isNarrowDrawer
          ? "fixed top-12 right-0 bottom-0 z-10 w-[320px] max-w-[92vw] bg-[#F2F4F7] border-l border-[rgba(15,23,42,0.08)] shadow-[-8px_0_24px_-8px_rgba(15,23,42,0.16)] flex flex-col overflow-hidden"
          : "w-[320px] shrink-0 bg-[#F2F4F7] border-l border-[rgba(15,23,42,0.08)] flex flex-col overflow-hidden"
      }
    >
      {/* Top Strictly 2-Tab Bar */}
      <div
        role="tablist"
        aria-label="模板检查器分类"
        className="h-10 px-3 border-b border-[rgba(15,23,42,0.08)] bg-[#FAFBFC] flex items-center gap-3 shrink-0"
      >
        <button
          type="button"
          role="tab"
          data-testid="studio-tab-segment"
          aria-selected={tab === "segment"}
          onClick={() => onChangeTab("segment")}
          className={`h-full px-1 inline-flex items-center text-[12px] border-b-2 transition-colors cursor-pointer ${
            tab === "segment"
              ? "border-[#2563EB] text-[#0F172A] font-semibold"
              : "border-transparent text-[#64748B] hover:text-[#0F172A] font-medium"
          }`}
        >
          当前片段
        </button>

        <button
          type="button"
          role="tab"
          data-testid="studio-tab-global"
          aria-selected={tab === "global"}
          onClick={() => onChangeTab("global")}
          className={`h-full px-1 inline-flex items-center gap-1.5 text-[12px] border-b-2 transition-colors cursor-pointer ${
            tab === "global"
              ? "border-[#2563EB] text-[#0F172A] font-semibold"
              : "border-transparent text-[#64748B] hover:text-[#0F172A] font-medium"
          }`}
        >
          <span>全局样式</span>
          {pendingConfirmCount > 0 ? (
            <span
              data-testid="studio-global-pending-badge"
              className="px-1.5 py-0 rounded-full bg-[#FEF3C7] text-[#92400E] font-mono text-[10px] tabular-nums"
            >
              {pendingConfirmCount}
            </span>
          ) : null}
        </button>
      </div>

      {/* Inspector Scrollable Body */}
      <div className="flex-1 overflow-y-auto p-3 space-y-3">
        {tab === "segment" ? (
          <>
            {/* Focused Segment Card */}
            {(activeSegment || focusedGroup || focusedHeaderSection) ? (
              <div
                data-testid="studio-segment-focus-card"
                className="rounded-xl border border-[rgba(15,23,42,0.08)] bg-white p-3 space-y-2.5"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-[12.5px] font-semibold text-[#0F172A] truncate">
                      {focusedHeaderSection
                        ? `${focusedHeaderSection.label} 页眉与页脚`
                        : activeSegment?.label ?? focusedGroup?.title ?? "当前片段"}
                    </div>
                    <div className="text-[11px] text-[#64748B]">
                      {focusedHeaderSection
                        ? focusedHeaderSection.statusLabel
                        : activeSegment?.startPage
                          ? activeSegment.endPage &&
                            activeSegment.endPage > activeSegment.startPage
                            ? `第 ${activeSegment.startPage}–${activeSegment.endPage} 页`
                            : `第 ${activeSegment.startPage} 页`
                          : "已选结构片段"}
                    </div>
                  </div>
                  {(markedFieldCount > 0 || pendingCandidateCount > 0) ? (
                    <div className="flex items-center gap-1 shrink-0 text-[10.5px]">
                      <span className="px-1.5 py-0.5 rounded-full bg-[#EFF6FF] text-[#1D4ED8] tabular-nums">
                        已标 {markedFieldCount}
                      </span>
                      <span className="px-1.5 py-0.5 rounded-full bg-[#FEF3C7] text-[#92400E] tabular-nums">
                        待核 {pendingCandidateCount}
                      </span>
                    </div>
                  ) : null}
                </div>

                {zoning?.report && focusedGroup && !focusedHeaderSection ? (
                  <div
                    data-testid="studio-segment-zone-control"
                    className="grid grid-cols-3 p-0.5 rounded-lg bg-[#ECEEF1] border border-[rgba(15,23,42,0.08)] text-[11px]"
                  >
                    {(
                      [
                        { id: "fixed", label: "固定" },
                        { id: "body", label: "正文" },
                        { id: "excluded", label: "剔除" },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        aria-pressed={focusedZoneState === opt.id}
                        onClick={() => handleSetFocusedZone(opt.id)}
                        className={`py-1 rounded-md font-medium transition-colors cursor-pointer ${
                          focusedZoneState === opt.id
                            ? "bg-white text-[#0F172A] shadow-xs"
                            : "text-[#475569] hover:text-[#0F172A]"
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                ) : null}

                {focusedHeaderSection ? (
                  <div className="pt-1 border-t border-[rgba(15,23,42,0.06)] flex items-center justify-between gap-2 text-[11px]">
                    <span className="text-[#475569] truncate">
                      {draft.headerFooter.showHeader
                        ? `页眉：${draft.headerFooter.headerText || "已启用"}`
                        : "当前节未启用页眉"}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        onChangeTab("global");
                        setPageOpen(true);
                      }}
                      className="text-[#2563EB] hover:underline shrink-0 cursor-pointer"
                    >
                      编辑页眉页脚
                    </button>
                  </div>
                ) : null}
              </div>
            ) : null}

            {entryIntent === "tune_active_doc" ? (
              <div
                data-testid="studio-active-doc-context-card"
                className="rounded-xl border border-[rgba(15,23,42,0.08)] bg-white p-3 space-y-2"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[12px] font-semibold text-[#0F172A] truncate">
                    当前文档：{activeFileName || activeDoc.title}
                  </span>
                  <button
                    type="button"
                    onClick={() => onChangeTab("global")}
                    className="text-[11px] text-[#2563EB] hover:underline shrink-0 cursor-pointer"
                  >
                    调整样式
                  </button>
                </div>
                <p className="text-[11px] text-[#64748B] leading-relaxed">
                  当前共 {activeDoc.blocks.length} 个区块，所有微调仅写入当前文档样式覆盖，不改写模板库母版。
                </p>
              </div>
            ) : null}

            {entryIntent === "browse_builtin" ? (
              <div className="rounded-xl border border-[rgba(15,23,42,0.08)] bg-white p-3 text-[11.5px] text-[#475569] space-y-2">
                <div className="font-semibold text-[#0F172A]">内置预置样式</div>
                <p className="leading-relaxed">
                  内置样式不含固定区字段，请切换至「全局样式」查看或派生自定义模板。
                </p>
              </div>
            ) : (
              <StudioFixedZoneFieldsPanel
                fieldsState={fixedZoneFields}
                onEditFixedZonesInWord={
                  matchedNativeTemplate ? onEditFixedZonesInWord : undefined
                }
              />
            )}
          </>
        ) : (
          <>
            {/* Batch Style-Claim Entry Button */}
            <button
              type="button"
              data-testid="studio-open-batch-claim-btn"
              onClick={handleBatchClaimClick}
              className="w-full px-3 py-2 rounded-lg bg-white border border-[rgba(15,23,42,0.10)] hover:border-[#2563EB]/50 transition-colors flex items-center justify-between gap-2 text-left shadow-xs cursor-pointer"
            >
              <span className="flex items-center gap-1.5 min-w-0">
                <Layers className="w-3.5 h-3.5 text-[#2563EB] shrink-0" strokeWidth={1.5} />
                <span className="text-[12px] font-medium text-[#0F172A] truncate">
                  批量匹配 / 认领范文样式
                </span>
              </span>
              <span className="text-[#64748B] text-[13px] shrink-0">›</span>
            </button>

            {batchClaimTip ? (
              <div className="px-2.5 py-1.5 rounded-lg bg-[#EFF6FF] border border-[#BFDBFE] text-[11px] text-[#1E3A8A] flex items-center justify-between gap-2">
                <span>{batchClaimTip}</span>
                <button
                  type="button"
                  onClick={() => setBatchClaimTip(null)}
                  className="underline shrink-0 cursor-pointer"
                >
                  关闭
                </button>
              </div>
            ) : null}

            {/* Template Name / Description / Reset Card */}
            <div className="rounded-xl border border-[rgba(15,23,42,0.08)] bg-white p-3 space-y-2">
              <div>
                <label className="block text-[10.5px] font-medium text-[#475569] mb-1">
                  模板名称
                </label>
                <input
                  type="text"
                  aria-label="模板名称"
                  value={draft.name}
                  onChange={(e) =>
                    onChangeDraft({ ...draft, name: e.target.value })
                  }
                  className={`${UI_INPUT_CLS} py-1 text-[12px]`}
                />
              </div>
              <div>
                <label className="block text-[10.5px] font-medium text-[#475569] mb-1">
                  模板用途说明
                </label>
                <input
                  type="text"
                  aria-label="模板用途说明"
                  value={draft.description}
                  onChange={(e) =>
                    onChangeDraft({ ...draft, description: e.target.value })
                  }
                  className={`${UI_INPUT_CLS} py-1 text-[11.5px] text-[#475569]`}
                />
              </div>
              <div className="flex items-center justify-between gap-2 pt-0.5">
                <div className="min-w-0">
                  {overrideCount > 0 ? (
                    <span
                      title={overrideTooltip}
                      className="px-2 py-0.5 rounded-full text-[10.5px] font-medium bg-[#EFF6FF] text-[#1D4ED8] border border-[#BFDBFE] tabular-nums"
                    >
                      +{overrideCount} 项微调
                    </span>
                  ) : (
                    <span className="text-[10.5px] text-[#64748B] truncate block">
                      基准：{baseTemplate.name}
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  disabled={!canResetToBase}
                  onClick={onResetToTemplateDefault}
                  title="将当前草稿重置回基准模板的默认参数"
                  className={`${UI_BTN_GHOST_CLS} px-2 py-1 text-[11px] shrink-0`}
                >
                  <RotateCcw className="w-3 h-3" strokeWidth={1.5} />
                  <span>恢复模板默认</span>
                </button>
              </div>
            </div>

            {/* Accordion Group 1: Typography & Paragraphs (Expanded by default) */}
            <section
              data-testid="studio-global-group-typography"
              className="rounded-xl border border-[rgba(15,23,42,0.08)] bg-[#FAFBFC] overflow-hidden"
            >
              <button
                type="button"
                data-testid="studio-accordion-typography-btn"
                aria-expanded={typographyOpen}
                onClick={() => setTypographyOpen((v) => !v)}
                className="w-full px-3 py-2 flex items-center justify-between gap-2 text-left hover:bg-[#ECEEF1]/60 transition-colors cursor-pointer"
              >
                <span className="flex items-center gap-1.5 text-[12px] font-semibold text-[#0F172A]">
                  <Type className="w-3.5 h-3.5 text-[#2563EB]" strokeWidth={1.5} />
                  <span>字体与段落</span>
                </span>
                {typographyOpen ? (
                  <ChevronDown className="w-3.5 h-3.5 text-[#64748B]" strokeWidth={1.5} />
                ) : (
                  <ChevronRight className="w-3.5 h-3.5 text-[#64748B]" strokeWidth={1.5} />
                )}
              </button>

              {typographyOpen ? (
                <div className="px-2.5 pb-2.5">
                  <TypographyTab
                    draft={draft}
                    role={role}
                    templateColors={templateColors}
                    exemplarStylePool={exemplarStylePool}
                    draftRoleMap={draftRoleMap}
                    onRoleChange={onRoleChange}
                    onUpdateSpec={onUpdateSpec}
                    onQuickClaimRoleSource={onQuickClaimRoleSource}
                  />
                </div>
              ) : null}
            </section>

            {/* Accordion Group 2: Page & Header/Footer (Collapsed by default) */}
            <section
              data-testid="studio-global-group-page"
              className="rounded-xl border border-[rgba(15,23,42,0.08)] bg-[#FAFBFC] overflow-visible"
            >
              <div className="px-3 py-2 flex items-center justify-between gap-2">
                <button
                  type="button"
                  data-testid="studio-accordion-page-btn"
                  aria-expanded={pageOpen}
                  onClick={() => setPageOpen((v) => !v)}
                  className="flex-1 min-w-0 flex items-center justify-between gap-2 text-left cursor-pointer"
                >
                  <span className="flex items-center gap-1.5 text-[12px] font-semibold text-[#0F172A] truncate">
                    <FileText className="w-3.5 h-3.5 text-[#2563EB] shrink-0" strokeWidth={1.5} />
                    <span>页面与页眉页脚</span>
                  </span>
                  <span className="text-[10.5px] text-[#64748B] truncate">
                    {pageMetaSummary}
                  </span>
                </button>
                <div className="flex items-center gap-1 shrink-0">
                  <RoleQuickClaimTrigger
                    claimRole="headerFooter"
                    roleTestKey="headerFooter"
                    pool={exemplarStylePool}
                    draftRoleMap={draftRoleMap}
                    onQuickClaim={onQuickClaimRoleSource}
                  />
                  <button
                    type="button"
                    aria-label="切换页面与页眉页脚面板"
                    onClick={() => setPageOpen((v) => !v)}
                    className="p-0.5 text-[#64748B] cursor-pointer"
                  >
                    {pageOpen ? (
                      <ChevronDown className="w-3.5 h-3.5" strokeWidth={1.5} />
                    ) : (
                      <ChevronRight className="w-3.5 h-3.5" strokeWidth={1.5} />
                    )}
                  </button>
                </div>
              </div>

              {pageOpen ? (
                <div className="px-2.5 pb-2.5 border-t border-[rgba(15,23,42,0.06)] pt-2.5">
                  <PageAndHeaderTab
                    draft={draft}
                    onChangeDraft={onChangeDraft}
                    headerFooterLock={headerFooterLock}
                    onEditFixedZonesInWord={
                      matchedNativeTemplate ? onEditFixedZonesInWord : undefined
                    }
                    showOutlineSkeleton={entryIntent !== "tune_active_doc"}
                    skeletonBlocks={draftSkeletonBlocks}
                    onChangeSkeletonBlocks={onChangeSkeletonBlocks}
                    activeDocumentBlocks={activeDoc.blocks}
                  />
                </div>
              ) : null}
            </section>

            {/* Accordion Group 3: Numbering & Table (Collapsed by default) */}
            <section
              data-testid="studio-global-group-numbering"
              className="rounded-xl border border-[rgba(15,23,42,0.08)] bg-[#FAFBFC] overflow-hidden"
            >
              <button
                type="button"
                data-testid="studio-accordion-numbering-btn"
                aria-expanded={numberingOpen}
                onClick={handleToggleNumbering}
                className="w-full px-3 py-2 flex items-center justify-between gap-2 text-left hover:bg-[#ECEEF1]/60 transition-colors cursor-pointer"
              >
                <span className="flex items-center gap-1.5 text-[12px] font-semibold text-[#0F172A]">
                  <Hash className="w-3.5 h-3.5 text-[#2563EB]" strokeWidth={1.5} />
                  <span>多级编号与表格</span>
                </span>
                <span className="flex items-center gap-1.5 text-[10.5px] text-[#64748B]">
                  <span>
                    {draft.numbering.enabled ? "自动编号" : "无编号"}
                  </span>
                  {numberingOpen ? (
                    <ChevronDown className="w-3.5 h-3.5" strokeWidth={1.5} />
                  ) : (
                    <ChevronRight className="w-3.5 h-3.5" strokeWidth={1.5} />
                  )}
                </span>
              </button>

              {numberingOpen ? (
                <div className="px-2.5 pb-2.5 border-t border-[rgba(15,23,42,0.06)] pt-2.5">
                  <NumberingAndTableTab
                    draft={draft}
                    draftResetSeq={draftResetSeq}
                    templateColors={templateColors}
                    sampleOutlineNumbers={sampleOutlineNumbers}
                    migrationPromptMeta={migrationPromptMeta}
                    headingMigrationChoice={headingMigrationChoice}
                    onHeadingMigrationChoiceChange={
                      onHeadingMigrationChoiceChange
                    }
                    onChangeDraft={onChangeDraft}
                    onUpdateNumbering={onUpdateNumbering}
                    onToggleNumberingEnabled={onToggleNumberingEnabled}
                    onSelectNumberingScheme={onSelectNumberingScheme}
                    onToggleLevelParticipate={onToggleLevelParticipate}
                    onAddUnnumberedTitles={onAddUnnumberedTitles}
                    onRemoveUnnumberedTitle={onRemoveUnnumberedTitle}
                    onResetUnnumberedTitles={onResetUnnumberedTitles}
                  />
                </div>
              ) : null}
            </section>
          </>
        )}
      </div>

      {/* Footer Micro Status */}
      <div className="px-3 py-1.5 border-t border-[rgba(15,23,42,0.06)] bg-[#FAFBFC] flex items-center justify-between text-[10.5px] text-[#64748B] shrink-0">
        <span className="inline-flex items-center gap-1">
          <SlidersHorizontal className="w-3 h-3" strokeWidth={1.5} />
          <span>{tab === "segment" ? "片段属性与字段" : "全局排版规范"}</span>
        </span>
        <span className="tabular-nums">
          {tab === "segment"
            ? `已标 ${markedFieldCount} / 待核 ${pendingCandidateCount}`
            : `已调 ${overrideCount}`}
        </span>
      </div>
    </aside>
  );
}
