import type {
  FixedZoneFieldRewriteOp,
  FixedZoneParaItem,
  FixedZoneTextView,
  StudioZoneSelection,
  StudioFieldPlan,
  TemplateFieldDef,
} from "../../types/style";

import { isTitleResult } from "./studioFieldMutations";
import type { DocxBodyStructureReport } from "../../types/studioCompare";

interface Suspended {
  op: FixedZoneFieldRewriteOp;
  story: string;
  position: number;
  count: number;
  paragraph: FixedZoneParaItem;
}

export interface SessionMarks extends StudioFieldPlan {
  sessionId: string;
  zone?: StudioZoneSelection;
  suspended?: Suspended[];
  inactiveLabels?: StudioFieldPlan["labels"];
  library?: SessionMarks;
  inactiveWord?: SessionMarks;
}

// With the reference unassigned, the installed template is the active
// destination. Only React retains the inactive Word plan, never its output.
export function returnToLibrary(value: SessionMarks, sessionId: string): SessionMarks | undefined {
  if (!value.suspended?.length && !value.inactiveLabels?.length) return value.library;
  return {
    ...(value.library ?? { sessionId, ops: [], labels: [] }),
    inactiveWord: { ...value, library: undefined },
  };
}

export function reservedFieldKeys(marks?: SessionMarks) {
  return [...new Set([
    ...(marks?.suspended?.map(item => item.op.fieldKey) ?? []),
    ...(marks?.inactiveLabels?.map(item => item.fieldKey) ?? []),
  ])];
}

// A shared label stays active until the last visible occurrence is removed.
// Keep it with any suspended peers so a verified restoration can reuse it.
export function labelsAfterEdit(marks: SessionMarks | undefined, plan: StudioFieldPlan) {
  if (!marks) return;
  const reserved = new Set(reservedFieldKeys(marks));
  const active = new Set(plan.labels.map(label => label.fieldKey));
  return [...marks.labels, ...(marks.inactiveLabels ?? [])].filter(
    label => reserved.has(label.fieldKey) && !active.has(label.fieldKey),
  );
}

export function activePlan(marks?: SessionMarks): StudioFieldPlan {
  return { ops: marks?.ops ?? [], labels: marks?.labels ?? [] };
}

interface ParagraphAddress {
  story: string;
  position: number;
  paragraph: FixedZoneParaItem;
}

function indexParagraphs(paragraphs: readonly FixedZoneParaItem[]) {
  const stories = new Map<string, FixedZoneParaItem[]>();
  const addresses = new Map<string, ParagraphAddress>();
  for (const paragraph of paragraphs) {
    const { part, paraIndex, sourceChildIdx, zone } = paragraph;
    const inBody = zone === "prefix" || zone === "suffix";
    if (inBody && sourceChildIdx === undefined) continue;
    const story = inBody ? "body/" + sourceChildIdx : "part/" + part;
    const group = stories.get(story) ?? [];
    const key = JSON.stringify([part, paraIndex]);
    if (addresses.has(key)) throw Error("固定区段落坐标重复，请重新打开范文。");
    addresses.set(key, { story, position: group.length, paragraph });
    group.push(paragraph);
    stories.set(story, group);
  }
  return { stories, addresses };
}

function sameCell(a: FixedZoneParaItem, b: FixedZoneParaItem) {
  return a.inTableCell === b.inTableCell && a.rowIndex === b.rowIndex &&
    a.colIndex === b.colIndex && a.altBranch === b.altBranch;
}

function remainsFixed(index: number, next: StudioZoneSelection | undefined) {
  if (next?.mode !== "userTopLevelRange") return false;
  if (index >= next.startChildIdx && index < next.endChildIdxExclusive) return false;
  return !next.excludedRanges?.some(r => index >= r.startChildIdx && index < r.endChildIdxExclusive);
}

export interface RangeFieldPlan {
  removed: string[];
  locations: string[];
  restored: string[];
  next: SessionMarks;
}

function addressOf(item: Suspended) {
  const { op, paragraph } = item;
  const child = paragraph.sourceChildIdx;
  const part = child === undefined ? op.part : "原文第 " + (child + 1) + " 项";
  const cell = paragraph.rowIndex !== undefined && paragraph.colIndex !== undefined
    ? "，第 " + (paragraph.rowIndex + 1) + " 行，第 " + (paragraph.colIndex + 1) + " 列" : "";
  return op.fieldKey + " · " + part + cell + "，段落 " + (item.position + 1);
}

// Position is the ordinal within one immutable body child or story. Never
// search for text matches in other rows. Suspended positions stay local.
export function planRangeFields(
  marks: SessionMarks,
  current: FixedZoneTextView | undefined,
  next: StudioZoneSelection | undefined,
  destination: FixedZoneTextView | undefined,
): RangeFieldPlan {
  const before = indexParagraphs(current?.sourceParagraphs ?? current?.paragraphs ?? []);
  const after = indexParagraphs(destination?.sourceParagraphs ?? destination?.paragraphs ?? []);
  const removed = new Set<string>();
  const locations: string[] = [];
  const restored: string[] = [];
  const ops: FixedZoneFieldRewriteOp[] = [];
  const suspended: Suspended[] = [];
  function project(item: Suspended, inactive: boolean) {
    const { op, story, position, count, paragraph } = item;
    const child = paragraph.sourceChildIdx;
    const group = after.stories.get(story);
    if (!destination || (child !== undefined ? !remainsFixed(child, next) : !group)) {
      suspended.push(item);
      if (!inactive) {
        removed.add(op.fieldKey);
        locations.push(addressOf(item));
      }
      return;
    }
    const target = group?.[position];
    if (!target || group?.length !== count || !sameCell(paragraph, target) ||
        paragraph.text !== target.text || paragraph.insertableCell !== target.insertableCell ||
        isTitleResult(paragraph, op) !== isTitleResult(target, op)) {
      throw Error("填写项「" + op.fieldKey + "」的位置无法核实，已保留原范围。");
    }
    if (inactive) restored.push(addressOf(item));
    ops.push({ ...op, part: target.part, paraIndex: target.paraIndex });
  }
  for (const op of marks.ops) {
    const old = before.addresses.get(JSON.stringify([op.part, op.paraIndex]));
    if (!old || (op.sourceChildIdx !== undefined && op.sourceChildIdx !== old.paragraph.sourceChildIdx)) {
      throw Error("无法确认填写项「" + op.fieldKey + "」的原文位置，请撤销标记后再调整范围。");
    }
    project({ op, ...old, count: before.stories.get(old.story)!.length }, false);
  }
  for (const item of marks.suspended ?? []) project(item, true);
  const keys = new Set(ops.filter(op => op.action !== "replace").map(op => op.fieldKey));
  for (const p of destination?.sourceParagraphs ?? destination?.paragraphs ?? []) {
    for (const token of p.existingTokens) {
      if (!ops.some(op => op.part === p.part && op.paraIndex === (p.canonicalParaIndex ?? p.paraIndex)
        && op.charStart === token.charStart && op.charEnd === token.charEnd)) keys.add(token.fieldKey);
    }
  }
  const all = [...marks.labels, ...(marks.inactiveLabels ?? [])];
  const labels = all.filter(label => keys.has(label.fieldKey));
  const inactiveLabels = all.filter(label => !keys.has(label.fieldKey));
  for (const label of marks.labels) if (!keys.has(label.fieldKey)) removed.add(label.fieldKey);
  return {
    removed: [...removed], locations, restored,
    next: { sessionId: marks.sessionId, zone: next, ops, labels, suspended, inactiveLabels, library: marks.library },
  };
}

export function needsStoryCheck(
  report: DocxBodyStructureReport | null | undefined,
  next: StudioZoneSelection | undefined,
) {
  if (!report || !next) return false;
  if (report.headerFooterParts?.some(part => part.fieldKeys.length)) return true;
  return report.bookmarkLinks?.some(link =>
    link.sourcePart && !remainsFixed(link.targetChildIdx, next));
}

// Only the native sanitizer knows which distinct parts survive section
// inheritance. Two headers can contain the same key in different stories.
export function checkStoryChanges(
  report: DocxBodyStructureReport,
  next: StudioZoneSelection,
  from: FixedZoneTextView | undefined,
  to: FixedZoneTextView | undefined,
  removed: Set<string>,
) {
  const before = from ? from.headerFooterParts : report.headerFooterParts;
  const after = new Map(to?.headerFooterParts?.map(part => [part.part, part.fieldKeys]));
  for (const link of report.bookmarkLinks ?? []) {
    if (link.sourcePart && after.has(link.sourcePart) && !remainsFixed(link.targetChildIdx, next)) {
      throw Error("保留的页眉或页脚引用了书签「" + link.name + "」，请保留第 " +
        (link.targetChildIdx + 1) + " 块，或同时移除对应引用。");
    }
  }
  for (const story of before ?? []) {
    for (const key of story.fieldKeys) {
      if (!after.get(story.part)?.includes(key)) removed.add(key);
    }
  }
}

export function checkSavedFields(
  saved: readonly TemplateFieldDef[], to: FixedZoneTextView | undefined, removed: Set<string>,
) {
  const present = new Map(to?.fields.map(field => [field.key, field]));
  for (const field of saved) {
    const replacement = present.get(field.key);
    if (!replacement || field.locations.some(location => !replacement.locations.includes(location))) {
      removed.add(field.key);
    }
  }
}
