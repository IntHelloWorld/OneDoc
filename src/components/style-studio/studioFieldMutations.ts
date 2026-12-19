import type {
  FixedZoneExistingToken,
  FixedZoneFieldRewriteOp,
  FixedZoneParaItem,
  FixedZoneTextView,
  StudioFieldPlan,
} from "../../types/style";
import { fieldLockReason, paraKeyOf, primaryParagraph, sourceParagraphs } from "./fixedZoneSelectorModel";

type Span = { charStart: number; charEnd: number };

/** Offsets and occurrence indexes always describe the immutable paragraph. */
export interface FieldSpot extends Span {
  para: FixedZoneParaItem;
  literal: string;
  savedKey?: string;
  current?: FixedZoneExistingToken;
}

export interface FieldIndex {
  byParagraph: Map<string, FieldSpot[]>;
  byKey: Map<string, FieldSpot[]>;
  unresolved: Set<string>;
}

const id = (p: { part: string; paraIndex: number }) => paraKeyOf(p.part, p.paraIndex);
export const fieldSpotId = (s: FieldSpot) => `${id(s.para)}::${s.charStart}`;
const same = (a: Span, b: Span) => a.charStart === b.charStart && a.charEnd === b.charEnd;
const overlaps = (a: Span, b: Span) => a.charStart < b.charEnd && a.charEnd > b.charStart;

export function isTitleResult(para: FixedZoneParaItem, span: Span): boolean {
  if ((para.zone !== "prefix" && para.zone !== "suffix") || para.part !== para.zone) return false;
  const locks = para.lockedSpans.filter(item => overlaps(item, span));
  return locks.length === 1 && locks[0].kind === "rebindable_title" && same(locks[0], span)
    && locks[0].text === Array.from(para.text).slice(span.charStart, span.charEnd).join("");
}

function protectedSelection(view: FixedZoneTextView, para: FixedZoneParaItem, span: Span) {
  const reason = fieldLockReason(para, view);
  if (reason) return reason;
  const lock = para.lockedSpans.find(item => overlaps(item, span));
  if (lock?.kind === "rebindable_title") {
    if (isTitleResult(para, span)) return;
    return "只能将完整的标题域改为填写项，请使用该段下方的按钮。";
  }
  if (lock) return `选区包含受保护的${lock.label}，请仅选择普通文字。`;
}

export function countNonOverlappingOccurrencesBefore(text: string, needle: string, start: number) {
  if (!needle || !start) return 0;
  const prefix = Array.from(text).slice(0, start).join("");
  let offset = 0;
  let count = 0;
  while (offset <= prefix.length - needle.length) {
    const next = prefix.indexOf(needle, offset);
    if (next < 0) break;
    count++;
    offset = next + needle.length;
  }
  return count;
}

export function selectFieldSpot(
  view: FixedZoneTextView,
  plan: StudioFieldPlan,
  para: FixedZoneParaItem,
  charStart: number,
  charEnd: number,
  insertCell = false
): FieldSpot | string {
  const span = { charStart, charEnd };
  const text = Array.from(para.text);
  const reason = protectedSelection(view, para, span);
  if (reason) return reason;
  if (insertCell) {
    if (!para.inTableCell || !para.insertableCell || text.length || charStart !== 0 || charEnd !== 0) {
      return "此处没有可写入的空单元格，请选择其他位置。";
    }
  } else if (charStart < 0 || charEnd > text.length || charStart >= charEnd) {
    return "请选择同一段落内的文字或空格。";
  }
  if (para.existingTokens.some(item => overlaps(item, span)) ||
      plan.ops.some(item => id(item) === id(para) && (overlaps(item, span) || same(item, span)))) {
    return "选区中已有填写项或已替换的文字，请选择其他文字，或编辑已有填写项。";
  }
  return { para, ...span, literal: text.slice(charStart, charEnd).join("") };
}

/**
 * Match projected tokens to source offsets by replaying only the length deltas.
 * Multiple occurrences can share a key, and the first rewrite can move all
 * subsequent tokens. Never search for a token or literal by proximity.
 */
function projectParagraph(para: FixedZoneParaItem, projected: FixedZoneParaItem, ops: FixedZoneFieldRewriteOp[]) {
  const source = Array.from(para.text);
  const pending = [...ops];
  const entries = para.existingTokens.map(token => {
    const index = pending.findIndex(op => same(op, token));
    const op = index === -1 ? undefined : pending.splice(index, 1)[0];
    return { span: token as Span, savedKey: token.fieldKey as string | undefined, op };
  });
  for (const op of pending) entries.push({ span: op, savedKey: undefined, op });
  entries.sort((a, b) => a.span.charStart - b.span.charStart);
  const spots: FieldSpot[] = [];
  let delta = 0;
  for (const { span, savedKey, op } of entries) {
    const { charStart, charEnd } = span;
    const literal = source.slice(charStart, charEnd).join("");
    if (op && (op.expectedSelectedText !== literal ||
      (op.sourceChildIdx !== undefined && op.sourceChildIdx !== para.sourceChildIdx))) return;
    if (op?.action === "replace") {
      if (!savedKey || op.replacementText === undefined) return;
      delta += Array.from(op.replacementText).length - (charEnd - charStart);
      continue;
    }
    const current = projected.existingTokens[spots.length];
    if (!current || current.fieldKey !== (op?.fieldKey ?? savedKey) ||
        current.charStart !== charStart + delta) return;
    spots.push({ para, charStart, charEnd, literal, savedKey, current });
    delta += current.charEnd - current.charStart - (charEnd - charStart);
  }
  if (spots.length === projected.existingTokens.length) return spots;
}

export function buildFieldIndex(view: FixedZoneTextView, plan: StudioFieldPlan): FieldIndex {
  const byParagraph = new Map<string, FieldSpot[]>();
  const byKey = new Map<string, FieldSpot[]>();
  const unresolved = new Set<string>();
  const projected = new Map(view.paragraphs.filter(primaryParagraph).map(para => [id(para), para]));
  const ops = new Map<string, FixedZoneFieldRewriteOp[]>();
  for (const op of plan.ops) {
    const list = ops.get(id(op)) ?? [];
    list.push(op);
    ops.set(id(op), list);
  }
  for (const para of sourceParagraphs(view)) {
    const key = id(para);
    const active = projected.get(key);
    const spots = active && projectParagraph(para, active, ops.get(key) ?? []);
    if (!spots) {
      unresolved.add(key);
      continue;
    }
    projected.delete(key);
    byParagraph.set(key, spots);
    for (const spot of spots) {
      const fieldKey = spot.current!.fieldKey;
      const group = byKey.get(fieldKey) ?? [];
      group.push(spot);
      byKey.set(fieldKey, group);
    }
  }
  for (const key of projected.keys()) unresolved.add(key);
  for (const key of ops.keys()) if (!byParagraph.has(key)) unresolved.add(key);
  return { byParagraph, byKey, unresolved };
}

function operation(spot: FieldSpot, fieldKey: string, replacement?: string): FixedZoneFieldRewriteOp {
  const { para, charStart, charEnd, literal } = spot;
  return {
    part: para.part,
    paraIndex: para.paraIndex,
    ...(para.sourceChildIdx !== undefined ? { sourceChildIdx: para.sourceChildIdx } : {}),
    charStart,
    charEnd,
    expectedSelectedText: literal,
    occurrenceIndex: countNonOverlappingOccurrencesBefore(para.text, literal, charStart),
    fieldKey,
    ...(replacement !== undefined ? { action: "replace" as const, replacementText: replacement }
      : spot.savedKey ? { action: "rename" as const }
        : isTitleResult(para, spot) ? { action: "mark" as const }
          : charStart === charEnd ? { action: "insertCell" as const } : {}),
  };
}

export type FieldEdit =
  | { kind: "set"; fieldKey: string; label: string; reuse: boolean }
  | { kind: "remove"; replacement?: string };

export function prepareFieldEdit(
  view: FixedZoneTextView,
  plan: StudioFieldPlan,
  index: FieldIndex,
  spot: FieldSpot,
  all: boolean,
  edit: FieldEdit
): StudioFieldPlan | string {
  if (index.unresolved.size) return "部分填写项与原文不一致，请刷新后重新定位。";
  const oldKey = spot.current?.fieldKey;
  const peers = oldKey ? index.byKey.get(oldKey) ?? [] : [];
  const targets = all && oldKey ? peers : [spot];
  if (oldKey && !peers.some(peer => id(peer.para) === id(spot.para) && same(peer, spot))) return "填写项位置已变化，请重新选择。";
  for (const item of targets) {
    const reason = protectedSelection(view, item.para, item);
    if (reason) return reason;
  }
  const removedKey = oldKey && peers.length === targets.length ? oldKey : undefined;
  const keys = new Set(targets.map(fieldSpotId));
  const ops = plan.ops.filter(op => !keys.has(`${id(op)}::${op.charStart}`));
  const labels = plan.labels.filter(label => label.fieldKey !== removedKey);
  if (edit.kind === "remove") {
    if (edit.replacement && /[\u0000-\u001F\u007F-\u009F\uFFFE\uFFFF]|\{\{|\}\}|｛｛|｝｝/u.test(edit.replacement)) {
      return "固定文字不能含控制字符或连续的双花括号。";
    }
    // New marks disappear by omission. A stored token contains no recoverable
    // literal. Its replacement (including an explicit empty string) is required.
    for (const item of targets) {
      if (!item.savedKey) continue;
      if (edit.replacement === undefined) return "请选择要保留的文字或明确清空。";
      ops.push(operation(item, item.savedKey, edit.replacement));
    }
    return { ops, labels };
  }
  const { fieldKey, label } = edit;
  if (fieldKey.toLowerCase() === "title" && targets.some(item => isTitleResult(item.para, item))) {
    return "此处已关联 Word 文档标题，请为独立填写项使用其他键名。";
  }
  if (!label.trim() || /[\u0000-\u001F\u007F-\u009F\uFFFE\uFFFF]/u.test(label)) {
    return "名称不能为空或含控制字符。";
  }
  if (fieldKey !== oldKey && plan.reservedKeys?.includes(fieldKey)) {
    return "该键名在移出固定区的标记中使用。请换一个键名，或恢复原位置后确认关联。";
  }
  const existing = view.fields.find(field => field.key === fieldKey);
  const reuse = fieldKey !== oldKey && (existing || index.byKey.has(fieldKey));
  if (reuse && !edit.reuse) return "请确认关联到已有填写项。";
  if (fieldKey === oldKey && !removedKey) return "仅修改此处时，请使用不同的键名。修改名称会影响同一键名的所有位置。";
  if (fieldKey === oldKey && label === (existing?.label ?? fieldKey)) return "请先修改名称或键名。";
  for (const item of targets) {
    if (item.savedKey !== fieldKey) ops.push(operation(item, fieldKey));
  }
  if (!reuse && (label !== fieldKey || (existing && existing.label !== label))) {
    labels.push({ fieldKey, label });
  }
  return { ops, labels };
}
