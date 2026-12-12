import { useMemo } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronRight,
  ExternalLink,
  FileUp,
  Layers,
  Lock,
  RefreshCw,
  Tag,
  X,
} from "lucide-react";
import type { HfSectionScope, TemplateEditCopySessionInfo } from "../../types/style";
import {
  UI_BTN_GHOST_CLS,
  UI_BTN_PRIMARY_CLS,
  UI_BTN_SECONDARY_CLS,
  UI_INPUT_CLS,
} from "../common/FormControls";
import type { FieldOccurrenceLocation } from "./fixedZoneSelectorModel";
import {
  FixedZoneTextSelector,
  type FixedZoneLocateTarget,
} from "./FixedZoneTextSelector";
import { GlobalFieldsInventoryView } from "./GlobalFieldsInventoryView";
import {
  validateAsciiFieldKey,
  type useStudioFixedZoneFields,
} from "./useStudioFixedZoneFields";

export interface StudioFixedZoneFieldsPanelProps {
  fieldsState: ReturnType<typeof useStudioFixedZoneFields>;
  onEditFixedZonesInWord?: () => void;
  onAttachExemplar?: () => void;
  hasSourceAttached?: boolean;
  locatedTarget?: FixedZoneLocateTarget | null;
  onClearLocatedTarget?: () => void;
  activeEditCopySession?: TemplateEditCopySessionInfo | null;
  onReloadEditCopy?: () => void;
  onCancelEditCopy?: () => void;
  onJumpToFieldOccurrence?: (location: FieldOccurrenceLocation) => void;
}

const TARGET_KIND_LABELS: Record<string, string> = {
  studio_session: "提取草稿会话（未保存前不改写模板库）",
  library_template: "模板库母版（CAS 版本并发保护）",
  source_file: "源文档提取（只读等待会话）",
  od_readonly: "文档内嵌快照（只读）",
};

export function StudioFixedZoneFieldsPanel({
  fieldsState,
  onEditFixedZonesInWord,
  onAttachExemplar,
  hasSourceAttached = false,
  locatedTarget = null,
  onClearLocatedTarget,
  activeEditCopySession = null,
  onReloadEditCopy,
  onCancelEditCopy,
  onJumpToFieldOccurrence,
}: StudioFixedZoneFieldsPanelProps) {
  const {
    view,
    loading,
    applying,
    errorMsg,
    altUnpairedMsg,
    statusMsg,
    checkedCandidateIds,
    candidateKeys,
    activeCandidates,
    dismissedCandidateIds,
    confirmedFixedParaKeys,
    globalFields,
    markedCount,
    activeTargetHighlight,
    activeHfScopeFilter,
    globalInventoryOpen,
    setGlobalInventoryOpen,
    showOwnedLibraryHint,
    ownedLibraryTemplateName,
    reloadView,
    toggleCandidate,
    setCandidateKey,
    dismissCandidate,
    confirmParagraphFixed,
    applySingleCandidate,
    applyCheckedCandidates,
    applyManualSelection,
    focusTargetParagraph,
    focusHfScope,
  } = fieldsState;

  const hfScopes: readonly HfSectionScope[] = view?.hfScopes ?? [];

  const matchedHfScopes = useMemo(() => {
    if (!activeHfScopeFilter || hfScopes.length === 0) return [] as HfSectionScope[];
    return hfScopes.filter((s) => {
      if (activeHfScopeFilter.part && s.part !== activeHfScopeFilter.part) return false;
      if (
        activeHfScopeFilter.sectionIndex !== undefined &&
        s.sectionIndex !== activeHfScopeFilter.sectionIndex
      ) {
        return false;
      }
      if (activeHfScopeFilter.zone && s.zone !== activeHfScopeFilter.zone) {
        return false;
      }
      if (
        activeHfScopeFilter.kind &&
        s.headerFooterKind !== activeHfScopeFilter.kind
      ) {
        return false;
      }
      return true;
    });
  }, [activeHfScopeFilter, hfScopes]);

  const activeHfScope = matchedHfScopes[0] ?? null;

  const scopedParagraphs = useMemo(() => {
    if (!view) return [];
    if (!activeHfScopeFilter) return view.paragraphs;
    if (matchedHfScopes.length > 0) {
      const partSet = new Set(matchedHfScopes.map((s) => s.part));
      return view.paragraphs.filter((p) => partSet.has(p.part));
    }
    if (hfScopes.length === 0 && activeHfScopeFilter.part) {
      const partMatches = view.paragraphs.filter((p) => p.part === activeHfScopeFilter.part);
      if (partMatches.length > 0) return partMatches;
    }
    if (hfScopes.length === 0 && activeHfScopeFilter.zone) {
      const zoneMatches = view.paragraphs.filter((p) => p.zone === activeHfScopeFilter.zone);
      if (zoneMatches.length > 0) return zoneMatches;
    }
    return view.paragraphs;
  }, [view, activeHfScopeFilter, matchedHfScopes, hfScopes.length]);

  const scopedCandidates = useMemo(() => {
    if (!activeHfScopeFilter) return activeCandidates;
    if (matchedHfScopes.length > 0) {
      const partSet = new Set(matchedHfScopes.map((s) => s.part));
      return activeCandidates.filter((c) => partSet.has(c.part));
    }
    if (hfScopes.length === 0 && activeHfScopeFilter.part && view?.paragraphs.some((p) => p.part === activeHfScopeFilter.part)) {
      return activeCandidates.filter((c) => c.part === activeHfScopeFilter.part);
    }
    if (hfScopes.length === 0 && activeHfScopeFilter.zone && view?.paragraphs.some((p) => p.zone === activeHfScopeFilter.zone)) {
      return activeCandidates.filter((c) => c.zone === activeHfScopeFilter.zone);
    }
    return activeCandidates;
  }, [activeCandidates, activeHfScopeFilter, matchedHfScopes, hfScopes.length, view]);

  const activeScopeLocked = Boolean(
    activeHfScope
      ? activeHfScope.locked
      : activeHfScopeFilter &&
          matchedHfScopes.length > 0 &&
          matchedHfScopes.every((s) => s.locked)
  );
  const effectiveCanEdit = Boolean(view?.canEdit && !activeScopeLocked);

  const autoRewritableCheckedCount = scopedCandidates.filter(
    (c) => c.canAutoRewrite && checkedCandidateIds.has(c.candidateId)
  ).length;

  return (
    <div
      data-testid="studio-fixed-zone-fields-panel"
      className="space-y-4"
    >
      <div className="rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-3 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="text-xs font-semibold text-[#0F172A]">
              固定区字段标定
            </div>
            <div className="text-[11px] text-[#64748B]">
              {view
                ? TARGET_KIND_LABELS[view.targetKind] ?? view.targetKind
                : "准备检查当前模板固定区…"}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {onAttachExemplar && !hasSourceAttached && (
              <button
                type="button"
                data-testid="inspector-attach-exemplar-btn"
                onClick={onAttachExemplar}
                className={`${UI_BTN_SECONDARY_CLS} !py-1 !px-2.5 text-[11px]`}
              >
                <FileUp className="w-3 h-3" />
                挂接参考范文
              </button>
            )}
            <button
              type="button"
              data-testid="studio-global-fields-btn"
              onClick={() => setGlobalInventoryOpen(!globalInventoryOpen)}
              className={`${UI_BTN_GHOST_CLS} !py-1 !px-2 text-[11px] border border-[#CBD5E1] bg-white`}
            >
              <Layers className="w-3.5 h-3.5 text-[#2563EB]" />
              <span>全局字段 ({markedCount})</span>
              <ChevronRight className="w-3 h-3" />
            </button>
            <button
              type="button"
              onClick={() => void reloadView()}
              disabled={loading || applying}
              className={`${UI_BTN_GHOST_CLS} !py-1 !px-2 text-[11px]`}
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
              刷新视图
            </button>
            {onEditFixedZonesInWord && (
              <button
                type="button"
                data-testid="fz-edit-in-word-btn"
                onClick={onEditFixedZonesInWord}
                className={`${UI_BTN_SECONDARY_CLS} !py-1 !px-2.5 text-[11px]`}
              >
                <ExternalLink className="w-3 h-3" />
                在 Word 中微调固定区
              </button>
            )}
          </div>
        </div>

        {activeEditCopySession && (
          <div
            data-testid="studio-edit-copy-bar"
            className="rounded-lg border border-[#BAE6FD] bg-[#F0F9FF] px-2.5 py-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#0369A1]"
          >
            <span className="font-medium truncate">
              外部固定区编辑副本已打开，保存后请点击重载校验差异
            </span>
            <div className="flex items-center gap-1.5 shrink-0">
              {onReloadEditCopy && (
                <button
                  type="button"
                  data-testid="studio-reload-edit-copy-btn"
                  onClick={onReloadEditCopy}
                  className={`${UI_BTN_PRIMARY_CLS} !py-1 !px-2.5 text-[11px]`}
                >
                  重载对比 Diff
                </button>
              )}
              {onCancelEditCopy && (
                <button
                  type="button"
                  data-testid="studio-cancel-edit-copy-btn"
                  onClick={onCancelEditCopy}
                  className={`${UI_BTN_GHOST_CLS} !py-1 !px-2 text-[11px]`}
                >
                  取消编辑
                </button>
              )}
            </div>
          </div>
        )}

        {locatedTarget && (
          <div
            data-testid="studio-locate-banner"
            className="rounded-lg border border-[#BFDBFE] bg-[#EFF6FF] px-2.5 py-1.5 flex items-center justify-between gap-2 text-[11px] text-[#1D4ED8]"
          >
            <span className="truncate">
              {`正在核对字段 {{${locatedTarget.key}}}：${locatedTarget.clueSummary ?? ""}`}
            </span>
            {onClearLocatedTarget && (
              <button
                type="button"
                aria-label="关闭定位提示"
                onClick={onClearLocatedTarget}
                className="p-0.5 rounded hover:bg-[#DBEAFE] cursor-pointer shrink-0"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        )}

        {showOwnedLibraryHint && view?.canEdit && (
          <div className="rounded border border-[#BAE6FD] bg-[#F0F9FF] px-2.5 py-1.5 text-[11px] text-[#0369A1]">
            当前处于模板库归属模式：改写将直接同步更新母版「
            {ownedLibraryTemplateName || view.templateId}
            」，不会生成无主文档分叉副本。
          </div>
        )}
      </div>

      {view && !view.canEdit && view.readOnlyReason && (
        <div
          data-testid="fz-readonly-guidance"
          className="rounded-lg border border-amber-300 bg-amber-50 p-3 space-y-2 text-xs text-amber-900"
        >
          <div className="flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-700" />
            <div className="space-y-1">
              <div className="font-semibold">当前固定区为只读保护模式</div>
              <p className="text-[11px] leading-relaxed">
                {view.readOnlyReason}
              </p>
            </div>
          </div>
          {onEditFixedZonesInWord && (
            <button
              type="button"
              onClick={onEditFixedZonesInWord}
              className="rounded-md border border-amber-400 bg-white px-2.5 py-1 text-[11px] font-medium text-amber-900 hover:bg-amber-100"
            >
              在 Word 中微调固定区
            </button>
          )}
        </div>
      )}

      {altUnpairedMsg && (
        <div
          data-testid="fz-alt-unpaired-banner"
          className="rounded-lg border border-rose-300 bg-rose-50 p-3 space-y-2 text-xs text-rose-900"
        >
          <div className="font-semibold">
            AlternateContent 非对称分支已安全拦截（事务已回滚）
          </div>
          <p className="text-[11px] leading-relaxed">{altUnpairedMsg}</p>
          {onEditFixedZonesInWord && (
            <button
              type="button"
              onClick={onEditFixedZonesInWord}
              className="rounded-md border border-rose-300 bg-white px-2.5 py-1 text-[11px] font-medium text-rose-900 hover:bg-rose-100"
            >
              在 Word 中微调固定区
            </button>
          )}
        </div>
      )}

      {errorMsg && (
        <div
          data-testid="fz-error-banner"
          className="rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-[11px] text-rose-800"
        >
          {errorMsg}
        </div>
      )}

      {statusMsg && (
        <div
          data-testid="fz-status-banner"
          className="flex items-center gap-1.5 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 text-[11px] text-emerald-800"
        >
          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
          <span>{statusMsg}</span>
        </div>
      )}

      {view && globalInventoryOpen && (
        <GlobalFieldsInventoryView
          groups={globalFields}
          highlightedFieldKey={activeTargetHighlight?.fieldKey ?? null}
          onBackToInspector={() => setGlobalInventoryOpen(false)}
          onJumpToOccurrence={(loc) => {
            if ((loc.zone === "header" || loc.zone === "footer") && loc.sectionIndex) {
              focusHfScope({
                sectionIndex: loc.sectionIndex,
                part: loc.part,
                zone: loc.zone,
              });
            } else {
              focusHfScope(null);
            }
            focusTargetParagraph({
              part: loc.part,
              paraIndex: loc.paraIndex,
              fieldKey: loc.fieldKey,
            });
            onJumpToFieldOccurrence?.(loc);
          }}
        />
      )}

      {view && !globalInventoryOpen && (
        <>
          {hfScopes.length > 0 && (
            <div
              data-testid="fz-hf-scope-tabs"
              className="flex flex-wrap items-center gap-1"
            >
              <button
                type="button"
                data-testid="fz-scope-all-btn"
                onClick={() => focusHfScope(null)}
                className={`rounded-md px-2 py-1 text-[10.5px] font-medium border cursor-pointer transition-colors ${
                  !activeHfScopeFilter
                    ? "bg-[#2563EB] border-[#2563EB] text-white"
                    : "bg-white border-[#CBD5E1] text-[#475569] hover:border-[#94A3B8]"
                }`}
              >
                全部固定区
              </button>
              {hfScopes.map((scope) => {
                const selected = Boolean(
                  activeHfScope &&
                    activeHfScope.sectionIndex === scope.sectionIndex &&
                    activeHfScope.zone === scope.zone &&
                    activeHfScope.headerFooterKind === scope.headerFooterKind
                );
                return (
                  <button
                    key={`${scope.sectionIndex}-${scope.zone}-${scope.headerFooterKind}-${scope.part}`}
                    type="button"
                    data-testid={`fz-hf-scope-pill-${scope.sectionIndex}-${scope.zone}-${scope.headerFooterKind}`}
                    onClick={() =>
                      focusHfScope({
                        sectionIndex: scope.sectionIndex,
                        part: scope.part,
                        zone: scope.zone === "footer" ? "footer" : "header",
                        kind: scope.headerFooterKind,
                      })
                    }
                    className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-[10.5px] border cursor-pointer transition-colors ${
                      selected
                        ? "bg-[#EFF6FF] border-[#2563EB] text-[#1D4ED8] font-medium"
                        : "bg-white border-[#CBD5E1] text-[#475569] hover:border-[#94A3B8]"
                    }`}
                  >
                    {scope.locked && <Lock className="w-2.5 h-2.5 text-amber-600" />}
                    <span>
                      {scope.zone === "footer" ? "页脚" : "页眉"} {scope.scopeLabel}
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          {activeHfScope && (
            <div
              data-testid="fz-hf-scope-banner"
              className="rounded-lg border border-[#BFDBFE] bg-[#EFF6FF] px-3 py-2 text-[11px] text-[#1E3A8A] space-y-1"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold">
                  {activeHfScope.zone === "footer" ? "页脚作用域" : "页眉作用域"}：
                  {activeHfScope.scopeLabel}
                </span>
                <span className="font-mono text-[10px] text-[#3B82F6]">
                  {activeHfScope.part}
                </span>
              </div>
              {activeHfScope.linkToPrevious &&
                activeHfScope.syncSectionIndices.length > 1 && (
                  <div className="text-[10.5px] text-[#1D4ED8]">
                    该部件已启用「链接到前一节」，字段修改将同步生效于第{" "}
                    {activeHfScope.syncSectionIndices.join("、")} 节。
                  </div>
                )}
            </div>
          )}

          {(activeScopeLocked ||
            (activeHfScope === null && view.headerFooterLock?.locked)) && (
            <div
              data-testid="fz-hf-locked-banner"
              className="rounded-lg border border-amber-300 bg-amber-50 p-3 space-y-1.5 text-[11px] text-amber-900"
            >
              <div className="flex items-center gap-1.5 font-semibold">
                <Lock className="w-3.5 h-3.5 text-amber-700 shrink-0" />
                <span>
                  {activeScopeLocked
                    ? "当前页眉页脚已开启只读写入保护"
                    : "部分页眉页脚包含复杂排版，已自动锁定写入保护"}
                </span>
              </div>
              <div className="leading-relaxed">
                原因：
                {(activeHfScope?.lockReasons?.length
                  ? activeHfScope.lockReasons
                  : view.headerFooterLock?.reasons ?? ["含非页码域或复杂浮动对象"]
                ).join("；")}
                。请点击下方「在 Word 中微调固定区」安全修改，或切回未锁定的文字固定区继续标定。
              </div>
              {onEditFixedZonesInWord && (
                <button
                  type="button"
                  onClick={onEditFixedZonesInWord}
                  className="rounded-md border border-amber-400 bg-white px-2.5 py-1 text-[11px] font-medium text-amber-900 hover:bg-amber-100 cursor-pointer"
                >
                  在 Word 中微调固定区
                </button>
              )}
            </div>
          )}

          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h4 className="text-xs font-semibold text-[#0F172A]">
                  候选占位符扫描（默认不勾选）
                </h4>
                <p className="text-[11px] text-[#64748B]">
                  启发式识别下划线空白、括号占位与日期空白；可单行标定或保留固定文字。
                </p>
              </div>
              {scopedCandidates.length > 0 && effectiveCanEdit && (
                <button
                  type="button"
                  data-testid="fz-apply-candidates-btn"
                  disabled={applying || autoRewritableCheckedCount === 0}
                  onClick={() => void applyCheckedCandidates()}
                  className={`${UI_BTN_PRIMARY_CLS} !py-1 !px-2.5 text-[11px] shrink-0`}
                >
                  <Tag className="w-3.5 h-3.5" />
                  {applying
                    ? "应用中..."
                    : `应用已勾选候选 (${autoRewritableCheckedCount})`}
                </button>
              )}
            </div>

            {scopedCandidates.length === 0 ? (
              <div className="rounded-lg border border-dashed border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2.5 text-[11px] text-[#64748B]">
                当前范围无待核候选占位符；仍可在下方结构化文本中直接划词将任意文字改为{" "}
                <code className="font-mono">{"{{key}}"}</code>。
              </div>
            ) : (
              <div className="space-y-1.5 max-h-56 overflow-y-auto pr-1">
                {scopedCandidates.map((cand) => {
                  const checked = checkedCandidateIds.has(cand.candidateId);
                  const keyVal =
                    candidateKeys[cand.candidateId] ?? cand.suggestedKey;
                  const keyErr = validateAsciiFieldKey(keyVal);
                  const disabled =
                    !effectiveCanEdit || !cand.canAutoRewrite || applying;

                  return (
                    <div
                      key={cand.candidateId}
                      data-testid={`fz-cand-${cand.part}-${cand.paraIndex}-${cand.charStart}-${cand.occurrenceIndex}`}
                      className={`rounded-lg border p-2 space-y-1.5 ${
                        cand.canAutoRewrite && effectiveCanEdit
                          ? "border-[#E2E8F0] bg-white"
                          : "border-amber-200 bg-amber-50/50"
                      }`}
                    >
                      <div className="flex items-start gap-2">
                        <input
                          type="checkbox"
                          data-testid={`fz-cand-checkbox-${cand.part}-${cand.paraIndex}-${cand.charStart}-${cand.occurrenceIndex}`}
                          checked={checked}
                          disabled={disabled}
                          onChange={() => toggleCandidate(cand.candidateId)}
                          className="mt-1 h-3.5 w-3.5 rounded border-[#CBD5E1] text-[#0284C7] focus:ring-[#0284C7]"
                        />
                        <div className="flex-1 min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center justify-between gap-1.5 text-[11px]">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <code className="rounded bg-[#F1F5F9] px-1.5 py-0.5 font-mono text-[#0F172A]">
                                {cand.matchedText}
                              </code>
                              <span className="text-[#64748B]">
                                #{cand.paraIndex + 1} ({cand.part}) 第{" "}
                                {cand.occurrenceIndex + 1} 处
                              </span>
                              {cand.pairedParaIndex !== undefined && (
                                <span className="rounded bg-emerald-50 border border-emerald-200 px-1.5 py-0.5 text-[10px] text-emerald-700">
                                  同步 Choice + Fallback
                                </span>
                              )}
                            </div>
                            <button
                              type="button"
                              data-testid={`fz-cand-dismiss-${cand.part}-${cand.paraIndex}-${cand.charStart}-${cand.occurrenceIndex}`}
                              disabled={applying}
                              onClick={() => dismissCandidate(cand.candidateId)}
                              className="rounded border border-[#CBD5E1] bg-white px-1.5 py-0.5 text-[10px] text-[#475569] hover:bg-[#F1F5F9] cursor-pointer shrink-0"
                            >
                              保留固定
                            </button>
                          </div>
                          {cand.canAutoRewrite && effectiveCanEdit ? (
                            <div className="flex items-center gap-2">
                              <span className="text-[10px] text-[#64748B] shrink-0">
                                字段键
                              </span>
                              <input
                                type="text"
                                value={keyVal}
                                disabled={!effectiveCanEdit || applying}
                                onChange={(e) =>
                                  setCandidateKey(
                                    cand.candidateId,
                                    e.target.value
                                  )
                                }
                                className={`${UI_INPUT_CLS} !py-0.5 text-[11px] font-mono`}
                              />
                            </div>
                          ) : (
                            <div className="text-[11px] text-amber-800">
                              {cand.blockedReason ?? "受保护区间不支持自动改写"}
                            </div>
                          )}
                          {checked && keyErr && (
                            <div className="text-[10px] text-rose-600">
                              {keyErr}
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="border-t border-[#E2E8F0] pt-3">
            <FixedZoneTextSelector
              paragraphs={scopedParagraphs}
              candidates={scopedCandidates}
              dismissedCandidateIds={dismissedCandidateIds}
              confirmedFixedParaKeys={confirmedFixedParaKeys}
              globalFields={globalFields}
              activeTargetHighlight={activeTargetHighlight}
              canEdit={effectiveCanEdit}
              applying={applying}
              locatedTarget={locatedTarget}
              onApplySelection={applyManualSelection}
              onApplyCandidateQuick={applySingleCandidate}
              onConfirmCandidateFixed={dismissCandidate}
              onConfirmParagraphFixed={confirmParagraphFixed}
              onSelectFallbackCell={(cell) =>
                focusTargetParagraph({
                  part: cell.part,
                  paraIndex: cell.paraIndex,
                })
              }
              onEditInWord={onEditFixedZonesInWord}
            />
          </div>

          {(view.fields.length > 0 || view.diagnostics.length > 0) && (
            <div className="border-t border-[#E2E8F0] pt-3 space-y-2">
              <h4 className="text-xs font-semibold text-[#0F172A]">
                已识别字段与分支校验 ({view.fields.length})
              </h4>
              {view.fields.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {view.fields.map((f) => (
                    <span
                      key={f.key}
                      data-testid={`fz-field-pill-${f.key}`}
                      className="inline-flex items-center gap-1 rounded-md border border-[#BAE6FD] bg-[#F0F9FF] px-2 py-0.5 text-[11px] text-[#0369A1]"
                    >
                      <code className="font-mono font-semibold">
                        {`{{${f.key}}}`}
                      </code>
                      {f.hasFallbackCoverage === true && (
                        <span className="rounded bg-emerald-100 px-1 text-[10px] text-emerald-800">
                          双分支已覆盖
                        </span>
                      )}
                      {f.hasFallbackCoverage === false && (
                        <span className="rounded bg-rose-100 px-1 text-[10px] text-rose-800">
                          Fallback缺失
                        </span>
                      )}
                    </span>
                  ))}
                </div>
              )}
              {view.diagnostics.length > 0 && (
                <div className="space-y-1">
                  {view.diagnostics.map((d, idx) => (
                    <div
                      key={`${d.code}-${idx}`}
                      className="rounded border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-[11px] text-amber-900"
                    >
                      [{d.code}] {d.message}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
