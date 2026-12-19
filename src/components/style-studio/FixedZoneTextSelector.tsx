import { useEffect, useMemo, useRef, useState } from "react";
import { Lock, Pencil, Plus } from "lucide-react";
import { UI_INPUT_CLS } from "../common/FormControls";
import type { FixedZoneParaItem, FixedZoneTextView, StudioFieldPlan } from "../../types/style";
import {
  buildGlobalFieldsInventory,
  buildParaSegments,
  fieldLockReason,
  formatCellCoordLabel,
  formatParaLocationLabel,
  linkedScopeText,
  paraKeyOf,
  ZONE_LABELS,
} from "./fixedZoneSelectorModel";
import { buildFieldIndex, fieldSpotId, isTitleResult, selectFieldSpot, type FieldSpot } from "./studioFieldMutations";
import { revealFieldCard, StudioFieldEditor } from "./StudioFieldEditor";
import type { TargetHighlightState } from "./useStudioFixedZoneFields";

export interface FixedZoneLocateTarget {
  key: string;
  part: string;
  zone: string;
  paraIndex: number;
  clueSummary?: string;
}

export interface FixedZoneTextSelectorProps {
  view: FixedZoneTextView;
  fieldPlan: StudioFieldPlan;
  paragraphs: readonly FixedZoneParaItem[];
  activeTargetHighlight?: TargetHighlightState | null;
  canEdit: boolean;
  applying: boolean;
  locatedTarget?: FixedZoneLocateTarget | null;
  onApplyFieldPlan: (plan: StudioFieldPlan) => Promise<boolean>;
  onSelectFallbackCell?: (para: FixedZoneParaItem) => void;
  onEditInWord?: () => void;
  focused?: boolean;
}

function resolveOffset(node: Node, offset: number) {
  const el = node instanceof HTMLElement ? node : node.parentElement;
  const para = el?.closest<HTMLElement>("[data-fz-para-key]");
  if (!para) return;
  if (node === para) {
    const previous = para.children[offset - 1] as HTMLElement | undefined;
    return { para, pos: previous ? Number(previous.dataset.fzSegEnd) : 0 };
  }
  const segment = el?.closest<HTMLElement>("[data-fz-seg-start]");
  if (!segment) return;
  const start = Number(segment.dataset.fzSegStart);
  const end = Number(segment.dataset.fzSegEnd);
  if (node.nodeType !== Node.TEXT_NODE) return { para, pos: offset > 0 ? end : start };
  const text = node.textContent ?? "";
  // DOM offsets are UTF-16 code units, the Word reader uses Unicode scalars.
  if (offset && offset < text.length && text.codePointAt(offset - 1)! > 0xffff) return;
  return { para, pos: start + Array.from(text.slice(0, offset)).length };
}

function keyOf(para: FixedZoneParaItem) {
  return paraKeyOf(para.part, para.paraIndex);
}

interface EditTarget {
  view: FixedZoneTextView;
  scope: string;
  selection: FieldSpot | string;
}

export function FixedZoneTextSelector({
  view,
  fieldPlan,
  paragraphs,
  activeTargetHighlight: highlight = null,
  canEdit,
  applying,
  locatedTarget,
  onApplyFieldPlan,
  onSelectFallbackCell,
  onEditInWord,
  focused = false,
}: FixedZoneTextSelectorProps) {
  const [edit, setEdit] = useState<EditTarget>();
  const [filter, setFilter] = useState("");
  const list = useRef<HTMLDivElement>(null);
  const index = useMemo(() => buildFieldIndex(view, fieldPlan), [view, fieldPlan]);
  const groups = useMemo(() => buildGlobalFieldsInventory(view), [view]);
  const scope = JSON.stringify([highlight?.nonce, locatedTarget?.key, paragraphs.map(keyOf), fieldPlan.ops, fieldPlan.labels]);
  const target = edit?.view === view && edit.scope === scope ? edit.selection : undefined;
  const selected = typeof target === "object" ? target : undefined;
  const canMark = canEdit && view.canEdit && !applying && !index.unresolved.size;
  useEffect(() => {
    setFilter("");
    setEdit(undefined);
  }, [scope, view]);

  const visible = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return paragraphs;
    return paragraphs.filter(p => [p.text, p.part, ZONE_LABELS[p.zone]].some(value => value.toLowerCase().includes(q)));
  }, [paragraphs, filter]);

  const tableCells = highlight?.tableId ? paragraphs.filter(p =>
    p.tableId === highlight.tableId && (!highlight.part || p.part === highlight.part)) : [];
  useEffect(() => {
    if (focused || (!highlight && !locatedTarget)) return;
    const root = list.current;
    const el = root?.querySelector<HTMLElement>('[data-active-field="true"]') ??
      root?.querySelector<HTMLElement>('[data-located-para="true"], [data-para-targeted="true"]');
    revealFieldCard(el);
  }, [scope, filter, view, locatedTarget, highlight, focused]);

  function select(selection: FieldSpot | string) {
    setEdit({ view, scope, selection });
  }

  function captureSelection() {
    if (!canMark) return;
    const selection = window.getSelection();
    if (!selection || !selection.rangeCount || selection.isCollapsed) return;
    const range = selection.getRangeAt(0);
    const start = resolveOffset(range.startContainer, range.startOffset);
    const end = resolveOffset(range.endContainer, range.endOffset);
    if (!start || !end || !list.current?.contains(start.para) || !list.current.contains(end.para)) {
      select("选区超出原文或截断了字符，请在同一段内重新选择。");
      return;
    }
    if (start.para !== end.para) {
      select("不支持跨段落划词，请在同一个段落或单元格内选择。");
      return;
    }
    const para = paragraphs.find(p => keyOf(p) === start.para.dataset.fzParaKey);
    if (!para) return;
    select(selectFieldSpot(view, fieldPlan, para, start.pos, end.pos));
  }

  const unresolved = locatedTarget && !paragraphs.some(p =>
    p.part === locatedTarget.part && p.paraIndex === locatedTarget.paraIndex);
  return (
    <div data-testid="fixed-zone-text-selector" className="space-y-2 text-xs leading-5 text-slate-600">
      <div>
        <h4 className="font-semibold text-[13px] text-slate-900">{focused ? "标记填写项" : "固定区原文"}</h4>
        {canEdit && <p>划选要替换的原文或空格，也可选中整段。蓝色为已标记的位置。</p>}
      </div>
      {paragraphs.length > 6 && !tableCells.length && (
        <input
          aria-label="搜索固定区原文"
          className={UI_INPUT_CLS}
          placeholder="搜索文字或部件"
          value={filter}
          onChange={event => { setFilter(event.target.value); setEdit(undefined); }}
        />
      )}
      {(index.unresolved.size > 0 || unresolved) && (
        <p role="alert" className="text-amber-800">部分位置无法与原文对应，请刷新并重新定位。</p>
      )}
      {typeof target === "string" && (
        <p data-testid="fz-selection-warning" role="alert" className="rounded-md bg-amber-50 p-2 text-amber-900">
          {target}
          {onEditInWord && target.includes("Word") && (
            <button type="button" onClick={onEditInWord} className="block text-blue-700">在 Word 中微调固定区</button>
          )}
        </p>
      )}
      {tableCells.length > 0 && (
        <div data-testid="fz-table-fallback-picker" className="space-y-1.5 rounded-lg bg-blue-50 p-2">
          <p className="font-medium text-blue-900">选择表格中的单元格</p>
          <div className="max-h-36 overflow-y-auto space-y-1">
            {tableCells.map(cell => (
              <button
                key={keyOf(cell)}
                type="button"
                data-testid={`fz-table-cell-pick-${cell.part}-${cell.paraIndex}`}
                onClick={() => onSelectFallbackCell?.(cell)}
                className="block w-full px-2 py-1.5 text-left bg-white text-slate-800 rounded-md cursor-pointer hover:text-blue-700"
              >
                {formatCellCoordLabel(cell)}，第 {cell.paraIndex + 1} 段
                <span className="block truncate text-slate-500">{cell.text || "空单元格"}</span>
              </button>
            ))}
          </div>
        </div>
      )}
      <div ref={list} className="space-y-2">
        {!visible.length && <p className="py-2 text-slate-500">{filter ? "没有匹配的段落。" : "此处没有可标记的固定文字。"}</p>}
        {!(focused && tableCells.length > 0) && visible.map(para => {
          const key = keyOf(para);
          const current = index.byParagraph.get(key) ?? [];
          const reason = fieldLockReason(para, view);
          const writable = canMark && !reason;
          const isTargeted = highlight?.part === para.part && highlight.paraIndex === para.paraIndex;
          const isLocated = locatedTarget?.part === para.part && locatedTarget.paraIndex === para.paraIndex;
          const inTable = tableCells.includes(para);
          const isEditing = selected && selected.para === para;
          const sync = linkedScopeText(view, para);
          const locks = para.lockedSpans.filter(lock =>
            !current.some(item => item.charStart === lock.charStart && isTitleResult(para, item)));
          const titles = locks.filter(lock => isTitleResult(para, lock));
          const segments = buildParaSegments({
            ...para,
            lockedSpans: locks,
            existingTokens: current.filter(s => s.literal.length).map(s => ({
              charStart: s.charStart, charEnd: s.charEnd, fieldKey: s.current!.fieldKey, rawToken: s.literal,
            })),
          });
          return (
            <section
              key={key}
              data-testid={`fz-para-${para.part}-${para.paraIndex}`}
              data-located-para={Boolean(isLocated)}
              data-para-targeted={isTargeted}
              data-table-fallback-highlighted={inTable}
              className={`rounded-lg border p-2.5 space-y-2 bg-white [overflow-wrap:anywhere] ${
                isTargeted || isLocated || inTable || isEditing ? "border-blue-400" : "border-slate-200"
              }`}
            >
              <div>
                <p className="font-medium text-slate-700">{formatParaLocationLabel(para, view.hfScopes)}</p>
                <p className="text-[11px] text-slate-500">
                  {para.part}　段落 {para.paraIndex + 1}
                  {para.sourceChildIdx !== undefined && `　原文第 ${para.sourceChildIdx + 1} 块`}
                </p>
                {sync && <p className="text-blue-800">{sync}</p>}
                {isLocated && (
                  <span className="text-blue-700" data-testid={`fz-located-pill-${locatedTarget.key}`}>
                    核对 {locatedTarget.key}
                  </span>
                )}
                {para.altPairingStatus === "paired" && <p>Word 显示分支已配对，将同步修改。</p>}
                {reason && <p className="text-amber-800"><Lock size={12} className="inline" /> {reason}</p>}
              </div>
              {para.text ? (
                <div
                  data-fz-para-key={key}
                  tabIndex={0}
                  aria-label="固定区原文"
                  className="select-text leading-6 [white-space:break-spaces] rounded-md bg-slate-50 px-2 py-1.5 text-[13px] text-slate-900 cursor-text"
                  onMouseUp={captureSelection}
                  onKeyUp={event => { if (event.shiftKey) captureSelection(); }}
                >
                  {segments.map(seg => (
                    <span
                      key={seg.key}
                      data-fz-seg-start={seg.start}
                      data-fz-seg-end={seg.end}
                      data-locked-span={seg.kind === "locked" ? "true" : undefined}
                      data-fz-visual-layer={seg.kind === "tagged" ? "tagged" : seg.kind === "fixedLiteral" ? "fixed_literal" : undefined}
                      data-field-key={seg.fieldKey}
                      title={seg.badgeLabel}
                      className={seg.kind === "locked" ? "bg-amber-100 text-amber-900"
                        : seg.kind === "tagged" ? "rounded-sm bg-[#2563EB] text-white"
                          : "text-[#0F172A]"}
                    >{seg.text}</span>
                  ))}
                </div>
              ) : <p className="text-slate-500">{para.inTableCell ? "空单元格" : "空段落"}</p>}
              {writable && titles.map(title => (
                <button
                  key={title.charStart}
                  type="button"
                  data-testid={`fz-rebind-title-${para.part}-${para.paraIndex}-${title.charStart}`}
                  onClick={() => select(selectFieldSpot(view, fieldPlan, para, title.charStart, title.charEnd))}
                  className="flex w-full items-center gap-1.5 rounded-md border border-blue-200 bg-blue-50 px-2 py-1.5 text-left text-xs text-blue-800 hover:border-blue-400"
                >
                  <Pencil size={12} className="shrink-0" />
                  <span className="min-w-0 truncate" title={title.text}>「{title.text}」</span>
                  <span className="shrink-0">改为独立填写项</span>
                </button>
              ))}
              {writable && !titles.length && !current.length && !fieldPlan.ops.some(op => paraKeyOf(op.part, op.paraIndex) === key) &&
                (para.text || para.insertableCell) && (
                  <button
                    type="button"
                    data-testid={`fz-${para.text ? "whole" : "insert"}-${para.part}-${para.paraIndex}`}
                    onClick={() => select(selectFieldSpot(view, fieldPlan, para, 0, Array.from(para.text).length, !para.text))}
                    className="inline-flex items-center gap-1 text-blue-700 hover:underline cursor-pointer"
                  >
                    <Plus size={13} />{para.text ? "选中整段" : "在空单元格插入填写项"}
                  </button>
                )}
              {current.map(item => {
                const token = item.current!;
                const exact = isTargeted && highlight.charStart === token.charStart;
                const title = groups.find(g => g.fieldKey === token.fieldKey)?.label;
                const locked = locks.some(l => item.charStart < l.charEnd && item.charEnd > l.charStart);
                return (
                  <button
                    key={fieldSpotId(item)}
                    data-testid={`fz-edit-${para.part}-${para.paraIndex}-${token.charStart}`}
                    data-active-field={exact}
                    type="button"
                    disabled={!writable || locked}
                    onClick={() => select(item)}
                    className={`flex items-center justify-between gap-2 rounded-md border p-1.5 w-full text-left text-blue-800 cursor-pointer disabled:cursor-default disabled:text-slate-500 ${exact
                      ? "border-blue-500 bg-blue-50" : "border-slate-200 hover:border-blue-300"}`}
                  >
                    <span>
                      {title && title !== token.fieldKey ? title + " " : ""}{token.rawToken}
                      <span className="block text-[11px] text-slate-500">
                        {item.literal ? `原文第 ${item.charStart + 1}–${item.charEnd} 字符` : "已插入空单元格"}
                      </span>
                    </span>
                    {writable && !locked && <span className="shrink-0 inline-flex items-center gap-1"><Pencil size={12} />编辑</span>}
                  </button>
                );
              })}
              {fieldPlan.ops.filter(op => op.action === "replace" && paraKeyOf(op.part, op.paraIndex) === key).map(op => (
                <p key={op.charStart} className="text-slate-600 whitespace-pre-wrap">
                  {op.expectedSelectedText} {op.replacementText === "" ? "已清空" : `改为固定文字「${op.replacementText}」`}
                </p>
              ))}
              {isEditing && (
                <StudioFieldEditor
                  key={fieldSpotId(selected)} view={view} fieldPlan={fieldPlan}
                  index={index} spot={selected} groups={groups}
                  applying={applying || !canEdit} onApply={onApplyFieldPlan}
                  onCancel={() => setEdit(previous => previous?.selection === selected ? undefined : previous)}
                />
              )}
            </section>
          );
        })}
      </div>
    </div>
  );
}
