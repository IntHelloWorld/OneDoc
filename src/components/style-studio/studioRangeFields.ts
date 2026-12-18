import type {
  FixedZoneFieldRewriteOp,
  FixedZoneParaItem,
  FixedZoneTextView,
  StudioZoneSelection,
  TemplateFieldDef,
} from "../../types/style";

import type { DocxBodyStructureReport } from "../../types/studioCompare";

type Batch = FixedZoneFieldRewriteOp[];
export interface SessionMarks {
  zone: StudioZoneSelection;
  batches: Batch[];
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
  retained: Batch[];
}

// A paragraph index is relative to the extracted prefix/suffix, not the
// original document. Only the immutable source child and the ordinal inside
// it survive a boundary move. Never match repeated text or table labels.
export function planRangeFields(
  marks: SessionMarks,
  current: FixedZoneTextView,
  next: StudioZoneSelection | undefined,
  destination: FixedZoneTextView | undefined,
): RangeFieldPlan {
  const before = indexParagraphs(current.paragraphs);
  const after = indexParagraphs(destination?.paragraphs ?? []);
  const removed = new Set<string>();
  const retained: Batch[] = [];
  for (const batch of marks.batches) {
    const moved: Batch = [];
    for (const op of batch) {
      const old = before.addresses.get(JSON.stringify([op.part, op.paraIndex]));
      if (!old) {
        throw Error("无法确认填写项「" + op.fieldKey + "」的原文位置，请撤销标记后再调整范围。");
      }
      const child = old.paragraph.sourceChildIdx;
      if (!destination || (child !== undefined && !remainsFixed(child, next))) {
        removed.add(op.fieldKey);
        continue;
      }
      const group = after.stories.get(old.story);
      if (!group && child === undefined) {
        // Section pruning can legitimately remove an entire header/footer story.
        removed.add(op.fieldKey);
        continue;
      }
      const target = group?.[old.position];
      if (!target || group?.length !== before.stories.get(old.story)?.length ||
          !sameCell(old.paragraph, target)) {
        throw Error("填写项「" + op.fieldKey + "」的位置无法核实，已保留原范围。");
      }
      moved.push({ ...op, part: target.part, paraIndex: target.paraIndex });
    }
    if (moved.length) retained.push(moved);
  }
  return { removed: [...removed], retained };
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
