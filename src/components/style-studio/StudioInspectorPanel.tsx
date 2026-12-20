import { isWritingSnapshot } from "../../lib/writingPolicy";
import { useLayoutEffect, useRef, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  FileText,
  Hash,
  Info,
  RotateCcw,
  Type,
} from "lucide-react";
import type { StudioActiveSegment } from "../../lib/pdf/dualCompareSync";
import type { StudioEntryIntent } from "../../store/types";
import type { DocBlock, DocDocument } from "../../types/document";
import type {
  DotxRoleMap,
  DotxTemplateEntry,
  HeadingNumbering,
  HeadingNumberingSchemeId,
  StyleProfile,
  TemplateEditCopySessionInfo,
  TemplateHeaderFooterLockInfo,
  TextStyleSpec,
  TemplateSnippet,
} from "../../types/style";
import { UI_BTN_GHOST_CLS, UI_INPUT_CLS } from "../common/FormControls";
import type { FixedZoneLocateTarget } from "./FixedZoneTextSelector";
import { NumberingAndTableTab } from "./NumberingAndTableTab";
import { PageAndHeaderTab } from "./PageAndHeaderTab";
import { StudioFixedZoneFieldsPanel } from "./StudioFixedZoneFieldsPanel";
import type { FieldOccurrenceLocation } from "./fixedZoneSelectorModel";
import { useStudioConfirmationFocus } from "./StudioUnsavedExitDialog";
import { StudioSourceSelection } from "./StudioSourceSelection";
import { StudioSegmentFields } from "./StudioSegmentFields";
import { StudioSegmentFocusCard } from "./StudioSegmentFocusCard";
import type { StudioHeaderFooterSectionSummary } from "./studioTrackModel";
import {
  type MigrationPromptMeta,
  type NumberingLevelMeta,
  type StudioTab,
  type TypographyRole,
} from "./styleStudioHelpers";
import type { SourceFormatReport } from "../../types/sourceFormat";
import { StudioQuickStyles } from "./StudioQuickStyles";
import { TypographyTab } from "./TypographyTab";
import { TableLayoutsEditor } from "./TableLayoutsEditor";
import { ParagraphLayoutsEditor } from "./ParagraphLayoutsEditor";
import { HeadingLayoutsEditor } from "./HeadingLayoutsEditor";
import { StudioRangePicker } from "./StudioRailZoningToolbar";
import { ModalDialog } from "../common/ModalDialog";
import type { useStudioFixedZoneFields } from "./useStudioFixedZoneFields";
import type { useStudioZoning } from "./useStudioZoning";

const TABS: { key: StudioTab; label: string }[] = [
  { key: "segment", label: "当前片段" },
  { key: "fields", label: "填写项" },
  { key: "global", label: "全局样式" },
];

export interface StudioInspectorPanelProps {
  isNarrowDrawer: boolean;
  tab: StudioTab;
  onChangeTab: (tab: StudioTab) => void;
  entryIntent: StudioEntryIntent;
  draft: StyleProfile;
  baseTemplate: StyleProfile;
  draftRoleMap?: DotxRoleMap;
  onRefreshPreview?: () => void;
  previewBlocked: boolean;
  onChangeDraft: (next: StyleProfile) => void;
  overrideCount: number;
  overrideTooltip: string;
  canResetToBase: boolean;
  onResetToTemplateDefault: () => void;
  role: TypographyRole;
  onRoleChange: (next: TypographyRole) => void;
  templateColors: string[];
  onUpdateSpec: (patch: Partial<TextStyleSpec>) => void;
  onPickExemplar?: () => void;
  headerFooterLock?: TemplateHeaderFooterLockInfo;
  matchedNativeTemplate?: DotxTemplateEntry | null;
  onEditFixedZonesInWord?: () => void;
  draftSkeletonBlocks: DocBlock[];
  ordinaryBlocks?: DocBlock[];
  draftSnippets: readonly TemplateSnippet[];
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
  sourceSessionId?: string;
  zoning?: ReturnType<typeof useStudioZoning>;
  activeSegment: StudioActiveSegment | null;
  focusedHeaderSection: StudioHeaderFooterSectionSummary | null;
  fixedZoneFields: ReturnType<typeof useStudioFixedZoneFields>;
  locatedFieldTarget?: FixedZoneLocateTarget | null;
  onClearLocatedFieldTarget?: () => void;
  activeEditCopySession?: TemplateEditCopySessionInfo | null;
  onReloadEditCopy?: () => void;
  onCancelEditCopy?: () => void;
  hasSourceAttached?: boolean;
  onNumberingExpandedChange?: (expanded: boolean) => void;
  onJumpToFieldOccurrence?: (location: FieldOccurrenceLocation) => void;
}

export function StudioInspectorPanel({
  isNarrowDrawer,
  tab,
  onChangeTab,
  entryIntent,
  draft,
  baseTemplate,
  draftRoleMap,
  onRefreshPreview,
  previewBlocked,
  onChangeDraft,
  overrideCount,
  overrideTooltip,
  canResetToBase,
  onResetToTemplateDefault,
  role,
  onRoleChange,
  templateColors,
  onUpdateSpec,
  onPickExemplar,
  headerFooterLock,
  matchedNativeTemplate,
  onEditFixedZonesInWord,
  draftSkeletonBlocks,
  ordinaryBlocks,
  draftSnippets,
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
  sourceSessionId,
  zoning,
  activeSegment,
  focusedHeaderSection,
  fixedZoneFields,
  locatedFieldTarget = null,
  onClearLocatedFieldTarget,
  activeEditCopySession = null,
  onReloadEditCopy,
  onCancelEditCopy,
  hasSourceAttached = false,
  onNumberingExpandedChange,
  onJumpToFieldOccurrence,
}: StudioInspectorPanelProps) {
  const formatRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const typographyRef = useRef<HTMLElement>(null);
  const pageRef = useRef<HTMLElement>(null);
  const destination = useRef<"editor" | "page" | "source" | null>(null);
  const focusCard = (card: HTMLElement | null) => {
    const panel = panelRef.current;
    if (!card || !panel) return;
    // Never scroll the adjacent reference, preview or shared workspace.
    panel.scrollTop += card.getBoundingClientRect().top - panel.getBoundingClientRect().top;
    card.focus({ preventScroll: true });
  };
  const sourceIdentity = JSON.stringify([sourceSessionId, focusedHeaderSection
    ? [focusedHeaderSection.sectionIndex, focusedHeaderSection.sourceZoneHint]
    : zoning?.selectedChildIdx]);
  const [comparison, setComparison] = useState<{ sourceIdentity: string; report: SourceFormatReport }>();
  const currentReport = comparison?.sourceIdentity === sourceIdentity ? comparison.report : undefined;
  useLayoutEffect(() => {
    if (comparison && (!currentReport || tab !== "global")) setComparison(undefined);
  }, [comparison, currentReport, tab]);
  useLayoutEffect(() => {
    if (destination.current === "source") focusCard(formatRef.current);
    else if (destination.current === "editor") focusCard(typographyRef.current);
    else if (destination.current === "page") focusCard(pageRef.current);
    else if (panelRef.current) panelRef.current.scrollTop = 0;
    destination.current = null;
  }, [tab]);
  const replaceRole = (key: TypographyRole, spec: TextStyleSpec) => {
    onChangeDraft({ ...draft, typography: { ...draft.typography, [key]: spec } });
  };
  // Replacing the complete role drops optional overrides absent from the base.
  const resetRole = (key: TypographyRole) => replaceRole(key, { ...baseTemplate.typography[key] });
  const [typographyOpen, setTypographyOpen] = useState(true);
  const [pageOpen, setPageOpen] = useState(false);
  const [numberingOpen, setNumberingOpen] = useState(false);
  const layoutBlocks = entryIntent === "tune_active_doc" ? activeDoc.blocks
    : ordinaryBlocks ?? [...draftSkeletonBlocks, ...draftSnippets.flatMap(snippet => snippet.blocks)];

  const [confirmReset, setConfirmReset] = useState(false);
  const cancelResetRef = useStudioConfirmationFocus(confirmReset);
  const markedFieldCount = fixedZoneFields.markedCount;
  const unassigned = !matchedNativeTemplate && zoning && !zoning.styleOnly && !zoning.selectedRange;
  const direct = matchedNativeTemplate?.sourceKind === "direct_master" || isWritingSnapshot(matchedNativeTemplate);
  const showFields = !direct && !zoning?.styleOnly && (entryIntent !== "browse_builtin" || hasSourceAttached);

  const handleToggleNumbering = () => {
    const next = !numberingOpen;
    setNumberingOpen(next);
    onNumberingExpandedChange?.(next);
  };

  const pageMetaSummary = `${draft.page.size} ${draft.page.widthMm}×${draft.page.heightMm}mm`;

  return (
    <aside
      data-testid="template-studio-inspector"
      className={
        isNarrowDrawer
          ? "w-[320px] shrink-0 max-w-[92vw] bg-white border-l border-slate-200 flex flex-col overflow-hidden max-[899px]:fixed max-[899px]:top-14 max-[899px]:right-0 max-[899px]:bottom-0 max-[899px]:z-10 max-[899px]:shadow-xl"
          : "w-[320px] shrink-0 bg-white border-l border-[rgba(15,23,42,0.08)] flex flex-col overflow-hidden"
      }
    >
      <div
        role="tablist"
        aria-label="模板检查器分类"
        className="h-12 px-3 border-b border-slate-200 flex items-center justify-between shrink-0"
        onKeyDown={(event) => {
          const index = TABS.findIndex((item) => item.key === tab);
          const count = TABS.length;
          const next = event.key === "ArrowLeft" ? (index + count - 1) % count
            : event.key === "ArrowRight" ? (index + 1) % count
              : event.key === "Home" ? 0 : event.key === "End" ? count - 1 : null;
          if (next === null) return;
          event.preventDefault();
          onChangeTab(TABS[next].key);
          event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next].focus();
        }}
      >
        {TABS.map(({ key, label }) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-label={label}
            id={`studio-tab-${key}`}
            data-testid={`studio-tab-${key}`}
            aria-selected={tab === key}
            aria-controls="studio-inspector-content"
            tabIndex={tab === key ? 0 : -1}
            onClick={() => onChangeTab(key)}
            className={`h-full px-1.5 inline-flex items-center gap-1 text-[13px] border-b-2 cursor-pointer ${
              tab === key
                ? "border-blue-600 text-blue-600 font-semibold"
                : "border-transparent text-slate-600 hover:text-slate-900"
            }`}
          >
            {label}
            {key === "fields" && (
              <span className="rounded bg-slate-100 text-[11px] leading-4 px-1 tabular-nums">
                {markedFieldCount}
              </span>
            )}
          </button>
        ))}
      </div>

      <div
        role="tabpanel"
        ref={panelRef}
        id="studio-inspector-content"
        aria-labelledby={`studio-tab-${tab}`}
        className={tab === "segment"
          ? "flex-1 overflow-y-auto divide-y divide-slate-200 text-[12px] text-slate-600 leading-5"
          : "flex-1 overflow-y-auto px-3 pb-3 space-y-3"}
      >
        {tab === "segment" ? (
          <>
            {entryIntent !== "tune_active_doc" && (direct || (unassigned && entryIntent === "from_exemplar")) && (
              <section className="px-[18px] py-4 bg-blue-50 text-blue-900 leading-5">
                <h3 className="mb-1 font-semibold text-sm">保留全文</h3>
                可直接保存。新建文档会保留文字、表格和图片，且可独立编辑。
              </section>
            )}
            {zoning && !zoning.styleOnly && (
              <div className="px-[18px] py-4"><StudioRangePicker zoning={zoning} /></div>
            )}
            <StudioSegmentFocusCard
              zoning={zoning}
              activeSegment={activeSegment}
              focusedHeaderSection={focusedHeaderSection}
              headerFooter={draft.headerFooter}
              markedFieldCount={markedFieldCount}
              onInspectSource={sourceSessionId && zoning?.report &&
                (focusedHeaderSection || zoning.selectedChildIdx !== null)
                ? () => focusCard(formatRef.current)
                : undefined}
              onEditHeaderFooter={() => {
                destination.current = "page";
                onChangeTab("global");
                setPageOpen(true);
              }}
            />
            {showFields && !unassigned && (
              <StudioSegmentFields
                fieldsState={fixedZoneFields}
                zoning={zoning}
                activeSegment={activeSegment}
                section={focusedHeaderSection}
                onOpenFields={() => onChangeTab("fields")}
              />
            )}
          </>
        ) : null}
        {/* Preserve the exact paragraph, run and story only during a round trip
            from the comparison to the role editor. No second source request. */}
        {(tab === "segment" || currentReport) && sourceSessionId && zoning?.report &&
          (focusedHeaderSection || zoning.selectedChildIdx !== null) && (
          <div ref={formatRef} tabIndex={-1} hidden={tab !== "segment"} className="outline-none">
            <StudioSourceSelection
              key={sourceSessionId}
              sessionId={sourceSessionId}
              draft={draft}
              zoning={zoning}
              section={focusedHeaderSection}
              onEditRole={(next, report) => {
                destination.current = "editor";
                setComparison({ sourceIdentity, report });
                onRoleChange(next);
                setTypographyOpen(true);
                onChangeTab("global");
              }}
            />
          </div>
        )}
        {tab === "segment" ? (
          <>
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

            {showFields && unassigned && (
              <section className="px-[18px] py-4">
                <h3 className="mb-2 text-sm font-semibold text-slate-900">固定内容</h3>
                <p>
                  在
                  <button type="button" className="text-blue-600 hover:underline cursor-pointer" onClick={() => onChangeTab("fields")}>
                    「填写项」
                  </button>
                  中标记每次都要替换的文字。{zoning && "无需保留的整段可以排除。"}
                </p>
              </section>
            )}
            <section className="px-[18px] py-4">
              <h3 className="mb-2 text-sm font-semibold text-slate-900">排版设置</h3>
              <p>
                在
                <button type="button" className="text-blue-600 hover:underline cursor-pointer" onClick={() => onChangeTab("global")}>
                  「全局样式」
                </button>
                中调整标题、正文和页面布局。
              </p>
            </section>
          </>
        ) : tab === "fields" ? (
          direct ? (
            <p className="py-3 text-xs leading-5 text-slate-600">全文均可编辑，此模板没有固定区填写项。</p>
          ) : !showFields ? (
            <p className="text-xs leading-5 text-slate-600">仅样式模板不含固定内容，无法添加填写项。</p>
          ) : unassigned ? (
            <section className="py-2 space-y-2 text-xs text-slate-600 leading-5">
              <h3 className="text-sm font-semibold text-slate-900">标记填写项</h3>
              <p>先确定正文范围，再从固定内容中选择每次需要替换的文字。</p>
              <button type="button" onClick={() => onChangeTab("segment")} className="text-blue-600 hover:underline cursor-pointer">
                设置正文范围
              </button>
            </section>
          ) : (
            <StudioFixedZoneFieldsPanel
              fieldsState={fixedZoneFields}
              onEditFixedZonesInWord={
                matchedNativeTemplate ? onEditFixedZonesInWord : undefined
              }
              onAttachExemplar={
                entryIntent === "edit_saved_template" ? onPickExemplar : undefined
              }
              hasSourceAttached={hasSourceAttached}
              locatedTarget={locatedFieldTarget}
              onClearLocatedTarget={onClearLocatedFieldTarget}
              activeEditCopySession={activeEditCopySession}
              onReloadEditCopy={onReloadEditCopy}
              onCancelEditCopy={onCancelEditCopy}
              onJumpToFieldOccurrence={onJumpToFieldOccurrence}
            />
          )
        ) : (
          <>
            <StudioQuickStyles
              draft={draft}
              draftRoleMap={draftRoleMap}
              onReplaceRole={replaceRole}
              onResetRole={resetRole}
              onRefreshPreview={onRefreshPreview}
              previewBlocked={previewBlocked}
              styleOnly={Boolean(zoning?.styleOnly)}
              unassigned={Boolean(unassigned)}
              currentDocument={entryIntent === "tune_active_doc"}
            />

            {/* Accordion Group 1: Typography & Paragraphs (Expanded by default) */}
            <section
              ref={typographyRef}
              tabIndex={-1}
              aria-label="字体与段落"
              data-testid="studio-global-group-typography"
              className="rounded-xl border border-[rgba(15,23,42,0.08)] bg-[#FAFBFC] overflow-visible"
            >
              <button
                type="button"
                data-testid="studio-accordion-typography-btn"
                aria-expanded={typographyOpen}
                onClick={() => setTypographyOpen((v) => !v)}
                className="w-full px-3 py-2 rounded-t-xl flex items-center justify-between gap-2 text-left hover:bg-[#ECEEF1]/60 transition-colors cursor-pointer"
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
                    comparison={currentReport}
                    onReturnToSource={() => {
                      destination.current = "source";
                      onChangeTab("segment");
                    }}
                    onResetRole={resetRole}
                    draftRoleMap={draftRoleMap}
                    templateColors={templateColors}
                    onRoleChange={onRoleChange}
                    onUpdateSpec={onUpdateSpec}
                  >
                    {role === "body" && (
                      <ParagraphLayoutsEditor
                        key={JSON.stringify([draft.id, draftResetSeq])}
                        layouts={draft.paragraphLayouts ?? []}
                        headings={draft.headingLayouts ?? []}
                        blocks={layoutBlocks}
                        onChange={paragraphLayouts => {
                          const next = { ...draft };
                          if (paragraphLayouts.length) next.paragraphLayouts = paragraphLayouts;
                          else delete next.paragraphLayouts;
                          onChangeDraft(next);
                        }}
                      />
                    )}
                    {(role === "h1" || role === "h2" || role === "h3" || role === "h4") && (
                      <HeadingLayoutsEditor
                        key={JSON.stringify([draft.id, draftResetSeq, role, draft.headingLayouts])}
                        level={Number(role[1]) as 1 | 2 | 3 | 4}
                        paragraphs={draft.paragraphLayouts}
                        layouts={draft.headingLayouts ?? []}
                        blocks={layoutBlocks}
                        onChange={headingLayouts => onChangeDraft({ ...draft, headingLayouts })}
                      />
                    )}
                  </TypographyTab>
                </div>
              ) : null}
            </section>

            {/* Accordion Group 2: Page & Header/Footer (Collapsed by default) */}
            <section
              ref={pageRef}
              tabIndex={-1}
              aria-label="页面与页眉页脚"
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
                      matchedNativeTemplate && !direct ? onEditFixedZonesInWord : undefined
                    }
                    showOutlineSkeleton={!direct && entryIntent !== "tune_active_doc" &&
                      (!unassigned || draftSkeletonBlocks.length > 0)}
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
                  <TableLayoutsEditor
                    key={JSON.stringify([draft.id, draftResetSeq])}
                    layouts={draft.tableLayouts ?? []}
                    blocks={layoutBlocks}
                    onChange={tableLayouts => {
                      const next = { ...draft };
                      if (tableLayouts.length) next.tableLayouts = tableLayouts;
                      else delete next.tableLayouts;
                      onChangeDraft(next);
                    }}
                  />
                </div>
              ) : null}
            </section>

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
                  onClick={() => setConfirmReset(true)}
                  title="将当前草稿重置回基准模板的默认参数"
                  className={`${UI_BTN_GHOST_CLS} px-2 py-1 text-[11px] shrink-0`}
                >
                  <RotateCcw className="w-3 h-3" strokeWidth={1.5} />
                  <span>恢复模板默认</span>
                </button>
              </div>
            </div>
          </>
        )}
      </div>

      <div className="px-4 py-3 border-t border-slate-200 bg-slate-50 flex items-center gap-1.5 text-[11.5px] leading-4 text-slate-500 shrink-0">
        <Info className="w-3.5 h-3.5 shrink-0" strokeWidth={1.5} />
        {tab === "segment" && zoning && !zoning.styleOnly
          ? "选择起点后再指定终点，表格始终按整表划区。"
          : tab === "fields" ? "填写项只替换标记位置的文字。"
            : entryIntent === "tune_active_doc" ? "调整仅应用到当前文档。"
              : tab === "global" ? "修改后请手动更新预览。样张只用于查看排版，不会写入模板。"
                : "保存前的调整只保留在草稿中。"}
      </div>
      {confirmReset && (
        <ModalDialog
          open
          onClose={() => setConfirmReset(false)}
          layer="confirm"
          size="md"
          ariaLabelledBy="studio-reset-style-title"
          panelClassName="p-5 space-y-4"
        >
          <h2 id="studio-reset-style-title" className="text-sm font-semibold">恢复模板默认设置？</h2>
          <p className="text-sm text-slate-600">
            样式和初始大纲将恢复为「{baseTemplate.name}」的设置。正文范围和填写项保持不变。
          </p>
          <div className="flex justify-end gap-2 text-sm">
            <button ref={cancelResetRef} type="button" className={UI_BTN_GHOST_CLS} onClick={() => setConfirmReset(false)}>取消</button>
            <button type="button" className="px-3 py-1.5 rounded-md text-white bg-blue-600 cursor-pointer"
              onClick={() => { setConfirmReset(false); onResetToTemplateDefault(); }}>
              确认恢复
            </button>
          </div>
        </ModalDialog>
      )}
    </aside>
  );
}
