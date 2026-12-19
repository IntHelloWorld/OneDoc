import type {
  BodyChildRange,
  DocxBodyStructureReport,
  DocxCutBoundary,
  DocxTocNotice,
} from "../../types/studioCompare";

export function containsChild(range: BodyChildRange, childIdx: number): boolean {
  return range.startChildIdx <= childIdx && childIdx < range.endChildIdxExclusive;
}

export function rangesOverlap(a: BodyChildRange, b: BodyChildRange): boolean {
  return a.startChildIdx < b.endChildIdxExclusive && b.startChildIdx < a.endChildIdxExclusive;
}

export function describeBlock(report: DocxBodyStructureReport, childIdx: number): string {
  const child = report.children[childIdx];
  const kind = child.kind === "table" ? "表格" : child.kind === "paragraph" ? "段落" : "结构块";
  return `第 ${child.childIdx + 1} 块 ${kind} ${child.previewText || "（无文字）"}`;
}

export function availableCuts(
  report: DocxBodyStructureReport,
  cut: number,
  min: number,
  max: number,
  accepts: (idx: number) => boolean = () => true
): number[] {
  const alternatives: number[] = [];
  for (const step of [-1, 1]) {
    for (let idx = cut + step; min <= idx && idx <= max; idx += step) {
      const boundary = report.cutBoundaries[idx];
      if (boundary?.allowed && boundary.cutIdx === idx && accepts(idx)) {
        alternatives.push(idx);
        break;
      }
    }
  }
  return alternatives;
}

export function describeIllegalCut(
  report: DocxBodyStructureReport, cut: number, min = 0, max = report.totalTopLevelChildren
): string {
  const reason = report.cutBoundaries[cut]?.disabledReason ?? `边界 #${cut} 不能切分`;
  const choices = availableCuts(report, cut, min, max);
  if (choices.length === 0) return `${reason}。当前范围内没有其他合法切点。`;
  return `${reason}。可选切点 ${choices.map(i => `#${i}`).join("、")}。`;
}

function validateEdges(report: DocxBodyStructureReport, range: BodyChildRange): string | undefined {
  const { startChildIdx: start, endChildIdxExclusive: end } = range;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) ||
      start < 0 || end > report.totalTopLevelChildren || end <= start) {
    return "请选择文档内连续且非空的范围。";
  }
  for (const idx of [start, end]) {
    const cut = report.cutBoundaries[idx];
    if (!cut || cut.cutIdx !== idx || !cut.allowed) {
      return describeIllegalCut(report, idx, idx === start ? 0 : start + 1, idx === start ? end - 1 : report.totalTopLevelChildren);
    }
  }
  return undefined;
}

// Only the native scanner can authorize replacement of an entire field.
// Ordinary hyperlinks, excluded pieces and partial cuts keep their guards.
function completePrefix(
  report: DocxBodyStructureReport,
  excluded: readonly BodyChildRange[],
): DocxTocNotice | undefined {
  const matches = report.tocNotices.filter(n => n.defaultAction === "rebuildPrefix");
  if (matches.length !== 1) return undefined;
  const notice = matches[0];
  if (validateEdges(report, notice.range) || excluded.some(r => rangesOverlap(r, notice.range))) {
    return undefined;
  }
  return notice;
}

export function rebuiltToc(
  report: DocxBodyStructureReport,
  body: BodyChildRange | null,
  excluded: readonly BodyChildRange[],
): DocxTocNotice | undefined {
  if (!body) return undefined;
  const notice = completePrefix(report, excluded);
  return notice && body.startChildIdx >= notice.range.endChildIdxExclusive ? notice : undefined;
}

// Legal boundary pairs can still remove the target of a retained hyperlink.
export function partitionError(
  report: DocxBodyStructureReport,
  body: BodyChildRange | null,
  excluded: readonly BodyChildRange[]
): string | undefined {
  if (body) {
    const reason = validateEdges(report, body);
    if (reason) return reason;
    if (report.existingSlotChildIndices.some((idx) => !containsChild(body, idx))) {
      return "正文范围需包含文档中的原有正文插槽 ({{body}} / od:body)。";
    }
  }
  let last = 0;
  for (const range of excluded) {
    const reason = validateEdges(report, range);
    if (reason) return reason;
    if (range.startChildIdx < last) return "剔除范围不能重叠或逆序。";
    if (body && rangesOverlap(body, range)) return "正文与已剔除内容重叠，请先恢复相关片段。";
    last = range.endChildIdxExclusive;
  }
  const rebuilt = rebuiltToc(report, body, excluded);
  const removed = (idx: number) =>
    (rebuilt && containsChild(rebuilt.range, idx)) ||
    (body && containsChild(body, idx)) || excluded.some((range) => containsChild(range, idx));
  for (const { name, sourceChildIdx: source, targetChildIdx: target, sourcePart } of report.bookmarkLinks ?? []) {
    // The session preflight checks which linked header/footer parts actually survive.
    if (sourcePart !== undefined) continue;
    if (!removed(target) || (source !== undefined && removed(source))) continue;
    const from = source === undefined ? "保留的页眉或页脚" : `第 ${source + 1} 块`;
    const choice = source !== undefined && report.children[source].containsToc
      ? "请将目录一同纳入正文，或保留目标内容。"
      : "请保留目标内容，或调整引用所在区域。";
    return `${from} 引用的书签「${name}」指向第 ${target + 1} 块。更改后链接会失效。${choice}`;
  }
}

// For each possible start, visit blocks until the first legal end that
// includes every source referencing removed content. A source before the
// start (or in a retained story) rules out every longer range at that start.
export function hasLegalRange(
  report: DocxBodyStructureReport, excluded: readonly BodyChildRange[]
): boolean {
  const prefix = completePrefix(report, excluded);
  return scanRanges(report, excluded, 0, prefix?.range.startChildIdx)
    || (!!prefix && scanRanges(report, [...excluded, prefix.range], prefix.range.endChildIdxExclusive));
}

function scanRanges(
  report: DocxBodyStructureReport,
  excluded: readonly BodyChildRange[],
  minStart: number,
  lastStart?: number
): boolean {
  const count = report.totalTopLevelChildren;
  const excludedChildren = new Uint8Array(count);
  for (const range of excluded) {
    excludedChildren.fill(1, range.startChildIdx, range.endChildIdxExclusive);
  }
  let latestStart = lastStart ?? count - 1;
  let requiredEnd = 0;
  const requireChild = (child: number) => {
    latestStart = Math.min(latestStart, child);
    requiredEnd = Math.max(requiredEnd, child + 1);
  };
  report.existingSlotChildIndices.forEach(requireChild);
  const sources = new Map<number, number[]>();
  for (const { sourceChildIdx: source, targetChildIdx: target, sourcePart } of report.bookmarkLinks ?? []) {
    if (sourcePart !== undefined) continue;
    if (source !== undefined && excludedChildren[source]) continue;
    if (excludedChildren[target]) {
      if (source === undefined) return false;
      requireChild(source);
    } else {
      const refs = sources.get(target) ?? [];
      refs.push(source ?? -1);
      sources.set(target, refs);
    }
  }
  for (let start = minStart; start <= latestStart; start++) {
    if (!report.cutBoundaries[start].allowed) continue;
    let end = requiredEnd;
    for (let i = start; i < count; i++) {
      if (excludedChildren[i]) break;
      const refs = sources.get(i);
      if (refs?.some(source => source < start)) break;
      if (refs) for (const source of refs) end = Math.max(end, source + 1);
      if (i + 1 >= end && report.cutBoundaries[i + 1].allowed) return true;
    }
  }
  return false;
}

export function affectedFieldKeys(
  report: DocxBodyStructureReport,
  previous: BodyChildRange | null,
  next: BodyChildRange | null,
  previousExcluded: readonly BodyChildRange[],
  nextExcluded: readonly BodyChildRange[],
  beforeStyleOnly: boolean,
  afterStyleOnly: boolean
): string[] {
  const keys = new Set<string>();
  for (const child of report.children) {
    if (!child.fieldKeys?.length) continue;
    const idx = child.childIdx;
    const retained = !beforeStyleOnly && !(previous && containsChild(previous, idx)) &&
      !previousExcluded.some(range => containsChild(range, idx));
    const removed = afterStyleOnly || (next && containsChild(next, idx)) ||
      nextExcluded.some(range => containsChild(range, idx));
    if (retained && removed) child.fieldKeys.forEach(key => keys.add(key));
  }
  return [...keys];
}

export function buildSectionCrossingWarning(
  report: DocxBodyStructureReport | null,
  prevBody: BodyChildRange | null,
  nextBody: BodyChildRange | null
): string | null {
  if (!report || !nextBody) return null;
  const crossed: DocxCutBoundary[] = [];
  const checkSpan = (a: number, b: number) => {
    const lo = Math.min(a, b);
    const hi = Math.max(a, b);
    for (let idx = lo + 1; idx < hi; idx++) {
      const bound = report.cutBoundaries[idx];
      if (bound?.sectionBreakAtBoundary) crossed.push(bound);
    }
    const landing = report.cutBoundaries[b];
    if (a !== b && landing?.sectionBreakAtBoundary) {
      crossed.push(landing);
    }
  };
  if (prevBody) {
    checkSpan(prevBody.startChildIdx, nextBody.startChildIdx);
    checkSpan(prevBody.endChildIdxExclusive, nextBody.endChildIdxExclusive);
  } else {
    checkSpan(nextBody.startChildIdx, nextBody.endChildIdxExclusive);
  }
  if (crossed.length === 0) return null;
  const sample = crossed[0];
  const summary =
    sample.sectionChangeSummary ??
    `第 ${sample.sectionIndexAfter ?? 2} 节 分节边界`;
  return `已跨越分节符边界 (${summary})，请注意页码与独立页眉页脚变化`;
}
