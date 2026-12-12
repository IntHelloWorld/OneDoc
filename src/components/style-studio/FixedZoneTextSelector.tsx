import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Lock, Tag } from "lucide-react";
import { UI_BTN_PRIMARY_CLS, UI_INPUT_CLS } from "../common/FormControls";
import type {
  FixedZoneFieldRewriteOp,
  FixedZoneParaItem,
} from "../../types/style";
import { validateAsciiFieldKey } from "./useStudioFixedZoneFields";

export interface FixedZoneLocateTarget {
  key: string;
  part: string;
  zone: string;
  paraIndex: number;
  clueSummary?: string;
}

export interface FixedZoneTextSelectorProps {
  paragraphs: readonly FixedZoneParaItem[];
  canEdit: boolean;
  applying: boolean;
  locatedTarget?: FixedZoneLocateTarget | null;
  onApplySelection: (ops: FixedZoneFieldRewriteOp[]) => Promise<boolean>;
  onEditInWord?: () => void;
}

interface TextSeg {
  key: string;
  start: number;
  end: number;
  text: string;
  kind: "editable" | "locked" | "existing";
  badgeLabel?: string;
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

const ZONE_LABELS: Record<string, string> = {
  prefix: "前置固定区",
  suffix: "后置固定区",
  header: "页眉",
  footer: "页脚",
};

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

function buildParaSegments(para: FixedZoneParaItem): TextSeg[] {
  const chars = Array.from(para.text);
  const total = chars.length;
  const markers: {
    start: number;
    end: number;
    kind: "locked" | "existing";
    label: string;
  }[] = [];

  for (const lock of para.lockedSpans) {
    markers.push({
      start: lock.charStart,
      end: lock.charEnd,
      kind: "locked",
      label: lock.label,
    });
  }
  for (const tok of para.existingTokens) {
    const overlapsLock = para.lockedSpans.some(
      (l) => l.charStart < tok.charEnd && l.charEnd > tok.charStart
    );
    if (!overlapsLock) {
      markers.push({
        start: tok.charStart,
        end: tok.charEnd,
        kind: "existing",
        label: tok.fieldKey,
      });
    }
  }
  markers.sort((a, b) => a.start - b.start || a.end - b.end);

  const out: TextSeg[] = [];
  let cursor = 0;
  for (let i = 0; i < markers.length; i += 1) {
    const m = markers[i];
    if (m.start > cursor) {
      out.push({
        key: `e-${cursor}-${m.start}`,
        start: cursor,
        end: m.start,
        text: chars.slice(cursor, m.start).join(""),
        kind: "editable",
      });
    }
    const clampedEnd = Math.min(total, Math.max(cursor, m.end));
    const clampedStart = Math.max(cursor, m.start);
    if (clampedEnd > clampedStart) {
      out.push({
        key: `${m.kind}-${i}-${clampedStart}`,
        start: clampedStart,
        end: clampedEnd,
        text: chars.slice(clampedStart, clampedEnd).join(""),
        kind: m.kind,
        badgeLabel: m.label,
      });
      cursor = clampedEnd;
    }
  }
  if (cursor < total) {
    out.push({
      key: `e-${cursor}-${total}`,
      start: cursor,
      end: total,
      text: chars.slice(cursor).join(""),
      kind: "editable",
    });
  }
  return out;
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
  canEdit,
  applying,
  locatedTarget = null,
  onApplySelection,
  onEditInWord,
}: FixedZoneTextSelectorProps) {
  const [draftSel, setDraftSel] = useState<DraftSelection | null>(null);
  const [selWarn, setSelWarn] = useState<string | null>(null);
  const [fieldKey, setFieldKey] = useState("");
  const [filterText, setFilterText] = useState("");
  const paraListRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (locatedTarget) {
      setFilterText("");
    }
  }, [locatedTarget]);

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
              value={fieldKey}
              onChange={(e) => setFieldKey(e.target.value)}
              placeholder="输入 ASCII 字段键（如 party_a）"
              className={`${UI_INPUT_CLS} flex-1 !py-1 text-xs font-mono`}
            />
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
        {visibleParas.map((para) => {
          const segs = buildParaSegments(para);
          const paraKey = `${para.part}::${para.paraIndex}`;
          const isLocated = Boolean(
            locatedTarget &&
              ((para.part === locatedTarget.part &&
                para.paraIndex === locatedTarget.paraIndex) ||
                (para.zone === locatedTarget.zone &&
                  para.paraIndex === locatedTarget.paraIndex) ||
                para.text.includes(`{{${locatedTarget.key}}}`))
          );
          return (
            <div
              key={paraKey}
              data-testid={`fz-para-${para.part}-${para.paraIndex}`}
              data-located-para={isLocated ? "true" : undefined}
              className={`rounded-lg border p-2.5 space-y-1.5 transition-colors ${
                isLocated
                  ? "border-[#2563EB] bg-[#EFF6FF]/40 ring-1 ring-[#2563EB]/30"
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
                    表格单元格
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
                data-fz-para-key={paraKey}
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
                  if (seg.kind === "existing") {
                    return (
                      <span
                        key={seg.key}
                        data-fz-seg-start={seg.start}
                        data-fz-seg-end={seg.end}
                        className="inline-block mx-0.5 rounded border border-[#BAE6FD] bg-[#E0F2FE] px-1 font-mono text-[11px] text-[#0369A1]"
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
                    >
                      {seg.text}
                    </span>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
