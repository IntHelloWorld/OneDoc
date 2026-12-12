import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Lock, Tag } from "lucide-react";
import { UI_BTN_PRIMARY_CLS, UI_INPUT_CLS } from "../common/FormControls";
import type {
  FixedZoneFieldCandidate,
  FixedZoneFieldRewriteOp,
  FixedZoneParaItem,
} from "../../types/style";
import {
  buildParaSegments,
  formatCellCoordLabel,
  formatSameNameSyncNotice,
  paraKeyOf,
  ZONE_LABELS,
  type GlobalFieldInventoryGroup,
} from "./fixedZoneSelectorModel";
import {
  validateAsciiFieldKey,
  type TargetHighlightState,
} from "./useStudioFixedZoneFields";

export interface FixedZoneLocateTarget {
  key: string;
  part: string;
  zone: string;
  paraIndex: number;
  clueSummary?: string;
}

export interface FixedZoneTextSelectorProps {
  paragraphs: readonly FixedZoneParaItem[];
  candidates?: readonly FixedZoneFieldCandidate[];
  dismissedCandidateIds?: ReadonlySet<string>;
  confirmedFixedParaKeys?: ReadonlySet<string>;
  globalFields?: readonly GlobalFieldInventoryGroup[];
  activeTargetHighlight?: TargetHighlightState | null;
  canEdit: boolean;
  applying: boolean;
  locatedTarget?: FixedZoneLocateTarget | null;
  onApplySelection: (ops: FixedZoneFieldRewriteOp[]) => Promise<boolean>;
  onApplyCandidateQuick?: (
    candidateId: string,
    overrideKey?: string
  ) => Promise<boolean>;
  onConfirmCandidateFixed?: (candidateId: string) => void;
  onConfirmParagraphFixed?: (part: string, paraIndex: number) => void;
  onSelectFallbackCell?: (para: FixedZoneParaItem) => void;
  onEditInWord?: () => void;
}

interface DraftSelection {
  part: string;
  paraIndex: number;
  charStart: number;
  charEnd: number;
  occurrenceIndex: number;
  selectedText: string;
  altPaired: boolean;
}

export function countNonOverlappingOccurrencesBefore(
  haystack: string,
  needle: string,
  targetCharStart: number
): number {
  if (!needle || targetCharStart <= 0) return 0;
  const prefix = Array.from(haystack).slice(0, targetCharStart).join("");
  let count = 0;
  let pos = 0;
  while (pos <= prefix.length - needle.length) {
    const idx = prefix.indexOf(needle, pos);
    if (idx === -1) break;
    count += 1;
    pos = idx + needle.length;
  }
  return count;
}

function resolveCharOffsetFromDomNode(
  node: Node | null,
  nodeOffset: number
): { paraEl: HTMLElement; charPos: number } | null {
  if (!node) return null;
  const baseEl =
    node instanceof HTMLElement ? node : (node.parentElement ?? null);
  const paraEl = baseEl?.closest<HTMLElement>("[data-fz-para-key]") ?? null;
  const segEl = baseEl?.closest<HTMLElement>("[data-fz-seg-start]") ?? null;
  if (!paraEl || !segEl) return null;

  const segStart = Number(segEl.dataset.fzSegStart);
  const segEnd = Number(segEl.dataset.fzSegEnd);
  if (!Number.isFinite(segStart) || !Number.isFinite(segEnd)) return null;

  if (node.nodeType === Node.TEXT_NODE) {
    const rawText = node.textContent ?? "";
    const prefixCharLen = Array.from(rawText.slice(0, nodeOffset)).length;
    return {
      paraEl,
      charPos: Math.min(segEnd, segStart + prefixCharLen),
    };
  }
  return {
    paraEl,
    charPos: nodeOffset > 0 ? segEnd : segStart,
  };
}

export function FixedZoneTextSelector({
  paragraphs,
  candidates = [],
  dismissedCandidateIds,
  confirmedFixedParaKeys,
  globalFields = [],
  activeTargetHighlight = null,
  canEdit,
  applying,
  locatedTarget = null,
  onApplySelection,
  onApplyCandidateQuick,
  onConfirmCandidateFixed,
  onConfirmParagraphFixed,
  onSelectFallbackCell,
  onEditInWord,
}: FixedZoneTextSelectorProps) {
  const [draftSel, setDraftSel] = useState<DraftSelection | null>(null);
  const [selWarn, setSelWarn] = useState<string | null>(null);
  const [fieldKey, setFieldKey] = useState("");
  const [filterText, setFilterText] = useState("");
  const paraListRef = useRef<HTMLDivElement | null>(null);
  const paraRefsMap = useRef<Map<string, HTMLDivElement>>(new Map());

  useEffect(() => {
    if (locatedTarget) {
      setFilterText("");
    }
  }, [locatedTarget]);

  useEffect(() => {
    if (!activeTargetHighlight) return;
    let targetEl: HTMLDivElement | undefined;
    if (
      activeTargetHighlight.part !== undefined &&
      activeTargetHighlight.paraIndex !== undefined
    ) {
      targetEl = paraRefsMap.current.get(
        paraKeyOf(activeTargetHighlight.part, activeTargetHighlight.paraIndex)
      );
    } else if (activeTargetHighlight.tableId) {
      const firstCell = paragraphs.find(
        (p) => p.tableId === activeTargetHighlight.tableId
      );
      if (firstCell) {
        targetEl = paraRefsMap.current.get(
          paraKeyOf(firstCell.part, firstCell.paraIndex)
        );
      }
    }
    targetEl?.scrollIntoView?.({ behavior: "smooth", block: "center" });
  }, [activeTargetHighlight, paragraphs]);

  const visibleParas = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    if (!q) return paragraphs;
    return paragraphs.filter(
      (p) =>
        p.text.toLowerCase().includes(q) ||
        p.part.toLowerCase().includes(q) ||
        (ZONE_LABELS[p.zone] ?? p.zone).includes(q)
    );
  }, [paragraphs, filterText]);

  useEffect(() => {
    if (!locatedTarget || !paraListRef.current) return;
    const targetEl = paraListRef.current.querySelector('[data-located-para="true"]');
    if (targetEl && typeof (targetEl as HTMLElement).scrollIntoView === "function") {
      (targetEl as HTMLElement).scrollIntoView({
        block: "nearest",
        behavior: "smooth",
      });
    }
  }, [locatedTarget, visibleParas]);

  const handleMouseUp = useCallback(() => {
    if (!canEdit) return;
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return;

    const range = sel.getRangeAt(0);
    const startHit = resolveCharOffsetFromDomNode(
      range.startContainer,
      range.startOffset
    );
    const endHit = resolveCharOffsetFromDomNode(
      range.endContainer,
      range.endOffset
    );
    if (!startHit || !endHit) return;

    const startParaKey = startHit.paraEl.dataset.fzParaKey;
    const endParaKey = endHit.paraEl.dataset.fzParaKey;
    if (!startParaKey || startParaKey !== endParaKey) {
      setDraftSel(null);
      setSelWarn("不支持跨段落划词，请在单一固定区段落内选择纯文本范围");
      return;
    }

    const para = paragraphs.find(
      (p) => `${p.part}::${p.paraIndex}` === startParaKey
    );
    if (!para) return;

    const charStart = Math.min(startHit.charPos, endHit.charPos);
    const charEnd = Math.max(startHit.charPos, endHit.charPos);
    if (charStart >= charEnd) return;

    if (para.altPairingStatus === "unpaired") {
      setDraftSel(null);
      setSelWarn(
        para.altBlockedReason ??
          "该 AlternateContent 分支结构不对等，无法自动同步双分支，请使用「在 Word 中微调固定区」"
      );
      return;
    }

    const overlappingLock = para.lockedSpans.find(
      (s) => s.charStart < charEnd && s.charEnd > charStart
    );
    if (overlappingLock) {
      setDraftSel(null);
      setSelWarn(
        `选区包含受保护的${overlappingLock.label}，禁止跨区自动改写`
      );
      return;
    }

    const partiallyOverlappingToken = para.existingTokens.find(
      (t) =>
        t.charStart < charEnd &&
        t.charEnd > charStart &&
        !(charStart <= t.charStart && charEnd >= t.charEnd)
    );
    if (partiallyOverlappingToken) {
      setDraftSel(null);
      setSelWarn(`不能截断已有字段占位符 ${partiallyOverlappingToken.rawToken}`);
      return;
    }

    const selectedText = Array.from(para.text)
      .slice(charStart, charEnd)
      .join("");
    if (!selectedText.trim()) return;

    const occ = countNonOverlappingOccurrencesBefore(
      para.text,
      selectedText,
      charStart
    );
    setSelWarn(null);
    setDraftSel({
      part: para.part,
      paraIndex: para.paraIndex,
      charStart,
      charEnd,
      occurrenceIndex: occ,
      selectedText,
      altPaired: para.altPairingStatus === "paired",
    });
  }, [canEdit, paragraphs]);

  const keyValidationErr = draftSel ? validateAsciiFieldKey(fieldKey) : null;

  const handleSubmitSelection = async () => {
    if (!draftSel || keyValidationErr || applying) return;
    const ok = await onApplySelection([
      {
        part: draftSel.part,
        paraIndex: draftSel.paraIndex,
        charStart: draftSel.charStart,
        charEnd: draftSel.charEnd,
        occurrenceIndex: draftSel.occurrenceIndex,
        expectedSelectedText: draftSel.selectedText,
        fieldKey: fieldKey.trim(),
      },
    ]);
    if (ok) {
      setDraftSel(null);
      setFieldKey("");
      setSelWarn(null);
    }
  };

  if (paragraphs.length === 0) {
    return (
      <div className="rounded-lg border border-dashed border-[#CBD5E1] bg-[#F8FAFC] p-4 text-xs text-[#64748B]">
        当前目标暂无可显示的固定区结构化段落。
      </div>
    );
  }

  return (
    <div
      data-testid="fixed-zone-text-selector"
      className="space-y-2.5"
    >
      <div className="flex items-center justify-between gap-2">
        <div>
          <h4 className="text-xs font-semibold text-[#0F172A]">
            固定区结构化文本划词补标
          </h4>
          <p className="text-[11px] text-[#64748B]">
            直接划选下方段落中的任意空白或示例文字（如日期、甲方名称、下划线），不会触碰 PDF 画布。
          </p>
        </div>
        {paragraphs.length > 6 && (
          <input
            type="text"
            value={filterText}
            onChange={(e) => setFilterText(e.target.value)}
            placeholder="过滤段落…"
            className={`${UI_INPUT_CLS} !w-28 !py-1 text-xs`}
          />
        )}
      </div>

      {selWarn && (
        <div
          data-testid="fz-selection-warning"
          className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-300 bg-amber-50 px-2.5 py-2 text-[11px] text-amber-900"
        >
          <span>{selWarn}</span>
          {onEditInWord && selWarn.includes("在 Word 中微调固定区") && (
            <button
              type="button"
              onClick={onEditInWord}
              className="rounded border border-amber-400 bg-white px-2 py-0.5 text-[11px] font-medium text-amber-900 hover:bg-amber-100"
            >
              在 Word 中微调固定区
            </button>
          )}
        </div>
      )}

      {draftSel && (
        <div
          data-testid="fz-manual-selection-bar"
          className="rounded-lg border border-[#BAE6FD] bg-[#F0F9FF] p-2.5 space-y-2"
        >
          <div className="flex flex-wrap items-center justify-between gap-1.5 text-[11px] text-[#0369A1]">
            <span className="font-medium">
              已选片段：
              <code className="mx-1 rounded bg-white px-1.5 py-0.5 font-mono text-[#0F172A] border border-[#BAE6FD]">
                {draftSel.selectedText}
              </code>
              （第 {draftSel.occurrenceIndex + 1} 处，#{draftSel.paraIndex + 1}
              {draftSel.altPaired ? "，Choice/Fallback 双分支将同步" : ""}）
            </span>
            <button
              type="button"
              onClick={() => setDraftSel(null)}
              className="text-[11px] text-[#64748B] hover:text-[#0F172A]"
            >
              取消选区
            </button>
          </div>
          <div className="flex items-center gap-2">
            <input
              type="text"
              data-testid="fz-manual-key-input"
              list="fz-existing-keys-datalist"
              value={fieldKey}
              onChange={(e) => setFieldKey(e.target.value)}
              placeholder="输入 ASCII 字段键（如 party_a）"
              className={`${UI_INPUT_CLS} flex-1 !py-1 text-xs font-mono`}
            />
            <datalist id="fz-existing-keys-datalist">
              {globalFields.map((g) => (
                <option key={g.fieldKey} value={g.fieldKey} />
              ))}
            </datalist>
            <button
              type="button"
              data-testid="fz-manual-apply-btn"
              disabled={!canEdit || applying || Boolean(keyValidationErr)}
              onClick={() => void handleSubmitSelection()}
              className={`${UI_BTN_PRIMARY_CLS} !py-1 !px-3 text-xs shrink-0`}
            >
              <Tag className="w-3.5 h-3.5" />
              {applying ? "写入中..." : "标记为字段"}
            </button>
          </div>
          {globalFields.length > 0 && (
            <div className="flex flex-wrap items-center gap-1">
              <span className="text-[10px] text-[#64748B]">已有字段复用：</span>
              {globalFields.slice(0, 8).map((g) => (
                <button
                  key={g.fieldKey}
                  type="button"
                  data-testid={`fz-suggest-key-${g.fieldKey}`}
                  onClick={() => setFieldKey(g.fieldKey)}
                  className={`rounded px-1.5 py-0.5 font-mono text-[10px] border cursor-pointer transition-colors ${
                    fieldKey.trim() === g.fieldKey
                      ? "bg-[#2563EB] border-[#2563EB] text-white"
                      : "bg-white border-[#CBD5E1] text-[#334155] hover:border-[#2563EB]"
                  }`}
                >
                  {g.fieldKey}
                </button>
              ))}
            </div>
          )}
          {(() => {
            const syncNotice = formatSameNameSyncNotice(fieldKey, globalFields);
            return syncNotice ? (
              <div
                data-testid="fz-same-name-sync-notice"
                className="text-[11px] font-medium text-[#0369A1]"
              >
                {syncNotice}
              </div>
            ) : null;
          })()}
          {fieldKey.trim() && keyValidationErr && (
            <div className="text-[11px] text-rose-600">{keyValidationErr}</div>
          )}
        </div>
      )}

      <div
        ref={paraListRef}
        onMouseUp={handleMouseUp}
        className="max-h-72 overflow-y-auto space-y-2 pr-1"
      >
        {(() => {
          const renderedTablePickers = new Set<string>();
          return visibleParas.map((para) => {
            const pKey = paraKeyOf(para.part, para.paraIndex);
            const paraActiveCands = candidates.filter(
              (c) =>
                c.part === para.part &&
                c.paraIndex === para.paraIndex &&
                !dismissedCandidateIds?.has(c.candidateId)
            );
            const segs = buildParaSegments(
              para,
              paraActiveCands,
              dismissedCandidateIds
            );
            const isLocated = Boolean(
              locatedTarget &&
                ((para.part === locatedTarget.part &&
                  para.paraIndex === locatedTarget.paraIndex) ||
                  (para.zone === locatedTarget.zone &&
                    para.paraIndex === locatedTarget.paraIndex) ||
                  para.text.includes(`{{${locatedTarget.key}}}`))
            );
            const isExactTarget =
              activeTargetHighlight?.part === para.part &&
              activeTargetHighlight?.paraIndex === para.paraIndex;
            const isTableHighlight = Boolean(
              activeTargetHighlight?.tableId &&
                para.tableId === activeTargetHighlight.tableId
            );
            const showFallbackPicker =
              isTableHighlight &&
              para.tableId !== undefined &&
              !renderedTablePickers.has(para.tableId);
            if (showFallbackPicker && para.tableId) {
              renderedTablePickers.add(para.tableId);
            }
            const tableCells =
              showFallbackPicker && para.tableId
                ? paragraphs.filter((p) => p.tableId === para.tableId)
                : [];
            const cellLabel = formatCellCoordLabel(para);
            const confirmedFixed = confirmedFixedParaKeys?.has(pKey) ?? false;

            return (
              <div key={pKey} className="space-y-1.5">
                {showFallbackPicker && (
                  <div
                    data-testid="fz-table-fallback-picker"
                    className="rounded-lg border border-[#2563EB] bg-[#EFF6FF] p-2.5 space-y-1.5"
                  >
                    <div className="text-[11px] font-semibold text-[#1E40AF]">
                      表格含重复占位或跨格结构，请从下方选择目标单元格：
                    </div>
                    <div className="space-y-1">
                      {tableCells.map((cell) => {
                        const coord =
                          formatCellCoordLabel(cell) ?? `段落 #${cell.paraIndex + 1}`;
                        return (
                          <button
                            key={paraKeyOf(cell.part, cell.paraIndex)}
                            type="button"
                            data-testid={`fz-table-cell-pick-${cell.part}-${cell.paraIndex}`}
                            onClick={() => onSelectFallbackCell?.(cell)}
                            className="w-full rounded border border-[#BFDBFE] bg-white px-2 py-1 text-left text-[11px] hover:border-[#2563EB] hover:bg-[#F8FAFC] flex items-center justify-between gap-2 cursor-pointer"
                          >
                            <span className="font-medium text-[#1E3A8A] shrink-0">
                              {coord}
                            </span>
                            <span className="text-[#475569] truncate flex-1">
                              {cell.text.trim() || "(空白单元格)"}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                <div
                  ref={(el) => {
                    if (el) paraRefsMap.current.set(pKey, el);
                    else paraRefsMap.current.delete(pKey);
                  }}
                  data-testid={`fz-para-${para.part}-${para.paraIndex}`}
                  data-located-para={isLocated ? "true" : undefined}
                  data-para-targeted={isExactTarget ? "true" : "false"}
                  data-table-fallback-highlighted={
                    isTableHighlight ? "true" : "false"
                  }
                  className={`rounded-lg border p-2.5 space-y-1.5 transition-colors ${
                    isExactTarget || isTableHighlight || isLocated
                      ? "border-[#2563EB] ring-1 ring-[#93C5FD] bg-[#EFF6FF]/45"
                      : "border-[#E2E8F0] bg-white"
                  }`}
                >
                  <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                    <span className="rounded bg-[#F1F5F9] px-1.5 py-0.5 font-medium text-[#334155]">
                      {ZONE_LABELS[para.zone] ?? para.zone}
                    </span>
                    <span className="text-[#94A3B8]">
                      #{para.paraIndex + 1} ({para.part})
                    </span>
                    {isLocated ? (
                      <span
                        data-testid={`fz-located-pill-${locatedTarget?.key ?? ""}`}
                        className="rounded bg-[#DBEAFE] px-1.5 py-0.5 font-medium text-[#1D4ED8]"
                      >
                        {`定位字段 {{${locatedTarget?.key ?? ""}}}`}
                      </span>
                    ) : null}
                    {para.inTableCell && (
                      <span className="rounded bg-slate-100 px-1.5 py-0.5 text-slate-600">
                        {cellLabel ?? "表格单元格"}
                      </span>
                    )}
                    {para.altBranch && (
                      <span
                        className={`rounded px-1.5 py-0.5 font-medium ${
                          para.altPairingStatus === "paired"
                            ? "bg-emerald-50 text-emerald-700 border border-emerald-200"
                            : "bg-amber-50 text-amber-800 border border-amber-200"
                        }`}
                      >
                        Alt:{para.altBranch === "choice" ? "Choice" : "Fallback"}{" "}
                        {para.altPairingStatus === "paired"
                          ? `已配对 #${(para.pairedParaIndex ?? 0) + 1}`
                          : "未配对"}
                      </span>
                    )}
                  </div>

                  <div
                    data-fz-para-key={pKey}
                    className="select-text text-xs leading-relaxed text-[#0F172A] break-words whitespace-pre-wrap rounded bg-[#F8FAFC] px-2 py-1.5 border border-[#F1F5F9]"
                  >
                    {segs.map((seg) => {
                      if (seg.kind === "locked") {
                        return (
                          <span
                            key={seg.key}
                            data-fz-seg-start={seg.start}
                            data-fz-seg-end={seg.end}
                            data-locked-span="true"
                            title={`受保护区间：${seg.badgeLabel ?? ""}`}
                            className="inline-flex items-center gap-0.5 mx-0.5 rounded border border-amber-200 bg-amber-50 px-1 py-0.2 text-[11px] text-amber-800 select-none"
                          >
                            <Lock className="w-2.5 h-2.5 shrink-0" />
                            <span>{seg.text}</span>
                          </span>
                        );
                      }
                      if (seg.kind === "tagged") {
                        return (
                          <span
                            key={seg.key}
                            data-fz-seg-start={seg.start}
                            data-fz-seg-end={seg.end}
                            data-fz-visual-layer="tagged"
                            data-field-key={seg.fieldKey}
                            className="inline-block mx-0.5 rounded bg-[#2563EB] px-1.5 py-0 font-mono text-[11px] font-medium text-white"
                          >
                            {seg.text}
                          </span>
                        );
                      }
                      if (seg.kind === "candidate") {
                        return (
                          <span
                            key={seg.key}
                            data-fz-seg-start={seg.start}
                            data-fz-seg-end={seg.end}
                            data-fz-visual-layer="candidate"
                            data-candidate-id={seg.candidate?.candidateId}
                            className="border-b-2 border-dashed border-[#D97706] bg-[#FFFBEB]/80 text-[#92400E] px-0.5"
                          >
                            {seg.text}
                          </span>
                        );
                      }
                      return (
                        <span
                          key={seg.key}
                          data-fz-seg-start={seg.start}
                          data-fz-seg-end={seg.end}
                          data-fz-visual-layer="fixed_literal"
                          className="text-[#0F172A]"
                        >
                          {seg.text}
                        </span>
                      );
                    })}
                  </div>

                  {paraActiveCands.length > 0 && (
                    <div className="space-y-1">
                      {paraActiveCands.map((cand) => (
                        <div
                          key={cand.candidateId}
                          data-testid={`fz-inline-cand-${cand.candidateId}`}
                          className="flex items-center justify-between gap-2 rounded bg-[#FFFBEB]/70 border border-[#FDE68A] px-2 py-1 text-[11px]"
                        >
                          <div className="flex items-center gap-1.5 min-w-0">
                            <code className="font-mono text-[#92400E] bg-white px-1 rounded border border-[#FDE68A] shrink-0">
                              {cand.matchedText}
                            </code>
                            <span className="text-[#78350F] truncate">
                              建议字段 {cand.suggestedKey}
                            </span>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            {canEdit && (
                              <button
                                type="button"
                                data-testid={`fz-cand-tag-btn-${cand.candidateId}`}
                                disabled={!cand.canAutoRewrite || applying}
                                onClick={() => {
                                  if (onApplyCandidateQuick) {
                                    void onApplyCandidateQuick(cand.candidateId);
                                  } else {
                                    setDraftSel({
                                      part: cand.part,
                                      paraIndex: cand.paraIndex,
                                      charStart: cand.charStart,
                                      charEnd: cand.charEnd,
                                      occurrenceIndex: cand.occurrenceIndex,
                                      selectedText: cand.matchedText,
                                      altPaired: para.altPairingStatus === "paired",
                                    });
                                    setFieldKey(cand.suggestedKey);
                                  }
                                }}
                                className="rounded bg-[#2563EB] px-2 py-0.5 text-[10.5px] font-medium text-white hover:bg-[#1D4ED8] disabled:opacity-45 cursor-pointer"
                              >
                                标为字段
                              </button>
                            )}
                            <button
                              type="button"
                              data-testid={`fz-cand-keep-btn-${cand.candidateId}`}
                              disabled={applying}
                              onClick={() => onConfirmCandidateFixed?.(cand.candidateId)}
                              className="rounded border border-[#CBD5E1] bg-white px-2 py-0.5 text-[10.5px] font-medium text-[#334155] hover:bg-[#F1F5F9] cursor-pointer"
                            >
                              保留固定
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  {paraActiveCands.length === 0 &&
                    para.existingTokens.length === 0 &&
                    para.text.trim().length > 0 &&
                    (confirmedFixed ? (
                      <div
                        data-testid={`fz-para-confirmed-fixed-${para.part}-${para.paraIndex}`}
                        className="text-[10.5px] text-[#64748B]"
                      >
                        已确认为固定文本
                      </div>
                    ) : (
                      onConfirmParagraphFixed && (
                        <div className="flex items-center justify-end">
                          <button
                            type="button"
                            data-testid={`fz-para-keep-btn-${para.part}-${para.paraIndex}`}
                            disabled={applying}
                            onClick={() =>
                              onConfirmParagraphFixed(para.part, para.paraIndex)
                            }
                            className="rounded border border-[#E2E8F0] bg-[#F8FAFC] px-2 py-0.5 text-[10.5px] text-[#475569] hover:bg-[#F1F5F9] cursor-pointer"
                          >
                            保留固定
                          </button>
                        </div>
                      )
                    ))}
                </div>
              </div>
            );
          });
        })()}
      </div>
    </div>
  );
}
