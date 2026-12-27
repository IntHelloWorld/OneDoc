import type {
  BlockDiffEntry,
  DocBlock,
  DocDocument,
  HeadingRenumberChange,
  InlineDiffSpan,
  MultiBodyPending,
  PendingDiff,
} from "../types/document";
import type { MultiBodyPolicy } from "../types/style";
import { assertNever } from "./assertNever";
import { multiBodyOwnerId } from "./multiBodyPolicy";
import { deepEqual } from "./style/pointer";
import {
  findMonotonicIdAnchors,
  pairSimilarityScore,
  reconcileBlockIds,
  serializeBlockBody,
} from "./odxml";

function isPureHeadingNumberingChange(
  oldBlock: DocBlock | undefined,
  newBlock: DocBlock | undefined
): boolean {
  if (!oldBlock || !newBlock) return false;
  if (oldBlock.type !== "heading" || newBlock.type !== "heading") return false;
  return (
    (oldBlock.numPrefix ?? "") !== (newBlock.numPrefix ?? "") &&
    (oldBlock.numbered ?? true) === (newBlock.numbered ?? true) &&
    serializeBlockBody({ ...oldBlock, numPrefix: newBlock.numPrefix, numbered: newBlock.numbered }) ===
      serializeBlockBody(newBlock)
  );
}

const INLINE_TOKEN_RE =
  /[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]|[A-Za-z0-9_]+|\s+|./gu;

function tokenizeInline(text: string): string[] {
  if (!text) return [];
  return text.match(INLINE_TOKEN_RE) ?? [];
}

function coalesceInlineSpans(spans: InlineDiffSpan[]): InlineDiffSpan[] {
  const out: InlineDiffSpan[] = [];
  for (const s of spans) {
    if (!s.text) continue;
    const prev = out[out.length - 1];
    if (prev && prev.kind === s.kind) {
      prev.text += s.text;
    } else {
      out.push({ kind: s.kind, text: s.text });
    }
  }
  return out;
}

export function computeInlineDiff(
  oldText: string,
  newText: string
): InlineDiffSpan[] {
  if (oldText === newText) {
    return oldText ? [{ kind: "equal", text: oldText }] : [];
  }
  if (!oldText) return [{ kind: "ins", text: newText }];
  if (!newText) return [{ kind: "del", text: oldText }];

  const a = tokenizeInline(oldText);
  const b = tokenizeInline(newText);

  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) {
    prefix++;
  }

  let suffix = 0;
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix++;
  }

  const aMid = a.slice(prefix, a.length - suffix);
  const bMid = b.slice(prefix, b.length - suffix);
  const m = aMid.length;
  const n = bMid.length;

  const midSpans: InlineDiffSpan[] = [];
  if (m === 0 && n > 0) {
    midSpans.push({ kind: "ins", text: bMid.join("") });
  } else if (n === 0 && m > 0) {
    midSpans.push({ kind: "del", text: aMid.join("") });
  } else if (m * n > 250_000) {
    // Guard against quadratic memory/CPU spike on huge rewrites
    midSpans.push({ kind: "del", text: aMid.join("") });
    midSpans.push({ kind: "ins", text: bMid.join("") });
  } else {
    const stride = n + 1;
    const dp = new Uint32Array((m + 1) * stride);
    for (let i = 1; i <= m; i++) {
      const aTok = aMid[i - 1];
      const rowOffset = i * stride;
      const prevRowOffset = (i - 1) * stride;
      for (let j = 1; j <= n; j++) {
        if (aTok === bMid[j - 1]) {
          dp[rowOffset + j] = dp[prevRowOffset + (j - 1)] + 1;
        } else {
          const up = dp[prevRowOffset + j];
          const left = dp[rowOffset + (j - 1)];
          dp[rowOffset + j] = up >= left ? up : left;
        }
      }
    }

    const rev: InlineDiffSpan[] = [];
    let i = m;
    let j = n;
    while (i > 0 || j > 0) {
      if (i > 0 && j > 0 && aMid[i - 1] === bMid[j - 1]) {
        rev.push({ kind: "equal", text: aMid[i - 1] });
        i--;
        j--;
      } else if (
        j > 0 &&
        (i === 0 || dp[i * stride + (j - 1)] >= dp[(i - 1) * stride + j])
      ) {
        rev.push({ kind: "ins", text: bMid[j - 1] });
        j--;
      } else {
        rev.push({ kind: "del", text: aMid[i - 1] });
        i--;
      }
    }
    rev.reverse();
    midSpans.push(...rev);
  }

  const all: InlineDiffSpan[] = [];
  if (prefix > 0) {
    all.push({ kind: "equal", text: a.slice(0, prefix).join("") });
  }
  all.push(...midSpans);
  if (suffix > 0) {
    all.push({ kind: "equal", text: a.slice(a.length - suffix).join("") });
  }
  return coalesceInlineSpans(all);
}

function getBlockPlainTextForInlineDiff(b: DocBlock): string | null {
  switch (b.type) {
    case "title":
    case "subtitle":
      return b.text;
    case "heading":
      // A plain-text diff would hide styling changes. Show both rendered headings.
      return b.runs ? null : b.text;
    case "paragraph":
      // Show both rendered paragraphs when placement or formatting may change.
      if (b.artwork || b.runs.some((run) => run.superscript || run.typography ||
        run.bold === false || run.italic === false)) return null;
      return b.runs.map((r) => r.text).join("");
    case "quote":
      return b.text;
    case "list":
    case "code_block":
    case "table":
    case "image":
    case "divider":
    case "page_break":
    case "toc":
    case "section_break":
      return null;
    default:
      return assertNever(b, "getBlockPlainTextForInlineDiff");
  }
}

function makeMatchedEntry(
  oldBlock: DocBlock,
  newBlock: DocBlock,
  idxSeed: number
): BlockDiffEntry {
  const changed = serializeBlockBody(oldBlock) !== serializeBlockBody(newBlock);
  const entry: BlockDiffEntry = {
    key: `${changed ? "mod" : "eq"}-${oldBlock.id}-${newBlock.id}-${idxSeed}`,
    kind: changed ? "modified" : "unchanged",
    oldBlock,
    newBlock,
  };

  if (changed && oldBlock.type === newBlock.type) {
    const oldTxt = getBlockPlainTextForInlineDiff(oldBlock);
    const newTxt = getBlockPlainTextForInlineDiff(newBlock);
    if (oldTxt !== null && newTxt !== null) {
      entry.inlineDiff = computeInlineDiff(oldTxt, newTxt);
    }
  }

  return entry;
}

function alignGapBlocks(
  baseSlice: DocBlock[],
  propSlice: DocBlock[],
  propOffset: number
): BlockDiffEntry[] {
  const m = baseSlice.length;
  const n = propSlice.length;

  if (m === 0) {
    return propSlice.map((nb, j) => ({
      key: `add-${nb.id}-${propOffset + j}`,
      kind: "added",
      newBlock: nb,
    }));
  }
  if (n === 0) {
    return baseSlice.map((ob) => ({
      key: `del-${ob.id}`,
      kind: "deleted",
      oldBlock: ob,
    }));
  }

  // DP maximizing total similarity score across compatible block pairs
  const dp: number[][] = Array.from({ length: m + 1 }, () =>
    new Array<number>(n + 1).fill(0)
  );
  const scores: (number | null)[][] = Array.from({ length: m }, (_, i) =>
    Array.from({ length: n }, (_, j) =>
      pairSimilarityScore(baseSlice[i], propSlice[j])
    )
  );

  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      let best = Math.max(dp[i - 1][j], dp[i][j - 1]);
      const sc = scores[i - 1][j - 1];
      if (sc !== null) {
        const diag = dp[i - 1][j - 1] + sc + 0.01;
        if (diag > best) best = diag;
      }
      dp[i][j] = best;
    }
  }

  const aligned: BlockDiffEntry[] = [];
  let i = m;
  let j = n;
  while (i > 0 || j > 0) {
    const sc = i > 0 && j > 0 ? scores[i - 1][j - 1] : null;
    if (
      i > 0 &&
      j > 0 &&
      sc !== null &&
      Math.abs(dp[i][j] - (dp[i - 1][j - 1] + sc + 0.01)) < 1e-9
    ) {
      aligned.push(
        makeMatchedEntry(baseSlice[i - 1], propSlice[j - 1], propOffset + (j - 1))
      );
      i--;
      j--;
    } else if (i > 0 && (j === 0 || dp[i - 1][j] >= dp[i][j - 1])) {
      const ob = baseSlice[i - 1];
      aligned.push({
        key: `del-${ob.id}`,
        kind: "deleted",
        oldBlock: ob,
      });
      i--;
    } else {
      const nb = propSlice[j - 1];
      aligned.push({
        key: `add-${nb.id}-${propOffset + (j - 1)}`,
        kind: "added",
        newBlock: nb,
      });
      j--;
    }
  }

  aligned.reverse();
  return aligned;
}

function computeBlockDiffCore(
  baseBlocks: DocBlock[],
  alignedProposed: DocBlock[]
): BlockDiffEntry[] {
  const anchors = findMonotonicIdAnchors(baseBlocks, alignedProposed);
  const entries: BlockDiffEntry[] = [];

  let prevB = -1;
  let prevP = -1;

  for (const anchor of anchors) {
    const baseGap = baseBlocks.slice(prevB + 1, anchor.bIdx);
    const propGap = alignedProposed.slice(prevP + 1, anchor.pIdx);
    entries.push(...alignGapBlocks(baseGap, propGap, prevP + 1));

    entries.push(
      makeMatchedEntry(
        baseBlocks[anchor.bIdx],
        alignedProposed[anchor.pIdx],
        anchor.pIdx
      )
    );

    prevB = anchor.bIdx;
    prevP = anchor.pIdx;
  }

  // Trailing gap after the final anchor
  const tailBase = baseBlocks.slice(prevB + 1);
  const tailProp = alignedProposed.slice(prevP + 1);
  entries.push(...alignGapBlocks(tailBase, tailProp, prevP + 1));

  return foldHeadingNumberingDiffs(entries);
}

export function computeBlockDiff(
  baseBlocks: DocBlock[],
  proposedBlocks: DocBlock[]
): BlockDiffEntry[] {
  const alignedProposed = reconcileBlockIds(baseBlocks, proposedBlocks);
  return computeBlockDiffCore(baseBlocks, alignedProposed);
}

type ReviewUnit = MultiBodyPending["units"][number];

function reviewLocations(blocks: DocBlock[], labels: Map<string, string>) {
  const positions = new Map<string, number>();
  return new Map(blocks.map(block => {
    const ownerId = multiBodyOwnerId(block.id);
    if (!ownerId || !labels.has(ownerId)) throw new Error("审阅目标缺少有效的区域标识。");
    const position = (positions.get(ownerId) ?? 0) + 1;
    positions.set(ownerId, position);
    return [block.id, { block, ownerId, owner: labels.get(ownerId)!, position }] as const;
  }));
}

// Consecutive proposals can revise the same object more than once. Only the
// endpoints are visible, so offer one combined decision for connected changes.
function reviewGroups(units: ReviewUnit[]) {
  const groups = new Map<string, Set<string>>();
  const keys = units.map(unit => {
    const targets = unit.fieldKey ? [unit.fieldKey] : unit.kind === "title" ? ["title"] : unit.blockIds;
    const group = groups.get(targets[0]) ?? new Set<string>();
    for (const target of targets) {
      const other = groups.get(target);
      if (other === group) continue;
      for (const key of other ?? [target]) {
        group.add(key);
        groups.set(key, group);
      }
    }
    return targets[0];
  });
  const rows = new Map<Set<string>, ReviewUnit[]>();
  units.forEach((unit, i) => {
    const group = groups.get(keys[i])!;
    const row = rows.get(group);
    if (row) row.push(unit);
    else rows.set(group, [unit]);
  });
  return [...rows.values()].map(row => ({
    units: row,
    blockIds: [...new Set(row.flatMap(unit => unit.blockIds))],
  }));
}

/** Both snapshots have already passed the ownership validator. Check that the
 * native review units account for their differences without text alignment. */
export function indexMultiBodyReview(base: DocDocument, pending: MultiBodyPending, policy: MultiBodyPolicy) {
  const { units, document: next } = pending;
  const labels = new Map<string, string>();
  const writable = new Set<string>();
  for (const owner of policy.owners) {
    if (owner.kind === "writable") {
      writable.add(owner.id);
      labels.set(owner.id, "正文 " + writable.size);
    } else labels.set(owner.id, "固定内容 " + (labels.size - writable.size + 1));
  }
  const before = reviewLocations(base.blocks, labels);
  const after = reviewLocations(next.blocks, labels);
  const present = new Set(before.keys());
  const issued = new Set(before.keys());
  const changed = new Set<string>();
  const moved = new Set<string>();
  const fields = new Set<string>();
  let title = false;
  function requireUnit(valid: boolean): void {
    if (!valid) throw new Error("[OD_PROTECTED] 待审阅的修改与文档、区域或填写项不一致。");
  }
  requireUnit(typeof pending.token === "string" && !!pending.token && units.length > 0 &&
    new Set(units.map(unit => unit.id)).size === units.length);
  for (const { id, kind, ownerId, fieldKey, blockIds } of units) {
    requireUnit(typeof id === "string" && !!id && new Set(blockIds).size === blockIds.length);
    if (kind === "title") {
      requireUnit(!blockIds.length && ownerId === undefined && fieldKey === undefined);
      title = true;
    } else if (kind === "field") {
      const hosts = new Set(policy.form?.occurrences.filter(o => o.key === fieldKey).map(o => o.blockId));
      requireUnit(ownerId === undefined && hosts.size > 0 && hosts.size === blockIds.length &&
        blockIds.every(key => hosts.has(key)));
      fields.add(fieldKey!);
    } else {
      requireUnit(!!ownerId && writable.has(ownerId) && fieldKey === undefined &&
        blockIds.length > 0 && blockIds.every(key => multiBodyOwnerId(key) === ownerId));
      const [first, blank] = blockIds;
      if (kind === "insert" || kind === "remove") {
        if (kind === "remove") requireUnit(blockIds.length <= 2 && present.delete(first));
        else requireUnit(blockIds.length === 1);
        const fresh = kind === "insert" ? first : blank;
        if (fresh) {
          requireUnit(!issued.has(fresh));
          issued.add(fresh);
          present.add(fresh);
        }
      } else {
        requireUnit((kind === "source" || ((kind === "replace" || kind === "move") && blockIds.length === 1)) &&
          blockIds.every(key => present.has(key)));
        if (kind === "move") moved.add(first);
        else for (const key of blockIds) changed.add(key);
      }
    }
  }
  requireUnit((title || base.title === next.title) && policy.editableFieldKeys.every(key =>
    fields.has(key) || base.fields?.[key] === next.fields?.[key]));
  requireUnit(present.size === after.size && next.blocks.every(block => present.has(block.id) &&
    (!before.has(block.id) || changed.has(block.id) || deepEqual(block, before.get(block.id)!.block))));
  const stationary = (id: string) => before.has(id) && after.has(id) && !moved.has(id);
  requireUnit(deepEqual([...before.keys()].filter(stationary), [...after.keys()].filter(stationary)));
  return { before, after, rows: reviewGroups(units) };
}

/**
 * Fold headings whose ONLY change is `numPrefix` (same level, text, layout and numbering flag)
 * into a single batch review entry (`kind: "numbering_batch"`), while keeping each
 * heading anchored at its original document position so block order is 100% preserved
 * across partial accept/reject operations.
 */
function foldHeadingNumberingDiffs(entries: BlockDiffEntry[]): BlockDiffEntry[] {
  const foldedIndices = new Set<number>();
  const changes: HeadingRenumberChange[] = [];
  let firstFoldedIdx = -1;

  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    if (
      e.kind === "modified" &&
      isPureHeadingNumberingChange(e.oldBlock, e.newBlock)
    ) {
      const oldH = e.oldBlock as Extract<DocBlock, { type: "heading" }>;
      const newH = e.newBlock as Extract<DocBlock, { type: "heading" }>;
      if (firstFoldedIdx === -1) firstFoldedIdx = i;
      foldedIndices.add(i);
      changes.push({
        blockId: newH.id,
        level: newH.level,
        oldPrefix: oldH.numPrefix ?? "",
        newPrefix: newH.numPrefix ?? "",
        text: newH.text,
      });
    }
  }

  if (changes.length === 0) {
    return entries;
  }

  const batchKey = `num-batch-${changes.length}-${changes[0].blockId}`;
  const batchEntry: BlockDiffEntry = {
    key: batchKey,
    kind: "numbering_batch",
    numberingFolded: {
      count: changes.length,
      changes,
    },
  };

  const result: BlockDiffEntry[] = [];
  for (let i = 0; i < entries.length; i++) {
    if (i === firstFoldedIdx) {
      result.push(batchEntry);
    }
    if (foldedIndices.has(i)) {
      const e = entries[i];
      const oldBlock = e.oldBlock!;
      const newBlock = e.newBlock!;
      result.push({
        key: `eq-num-${oldBlock.id}-${newBlock.id}-${i}`,
        kind: "unchanged",
        oldBlock,
        newBlock: oldBlock,
        foldedByBatchKey: batchKey,
        proposedNumberedBlock: newBlock,
      });
    } else {
      result.push(entries[i]);
    }
  }

  return result;
}

export function createPendingDiff(
  summary: string,
  baseBlocks: DocBlock[],
  proposedBlocks: DocBlock[],
  writingRevision?: string,
  writingBatch?: true
): PendingDiff {
  // Protected snapshots and replayed commands already have authoritative IDs.
  const alignedProposed = writingRevision || writingBatch ? proposedBlocks : reconcileBlockIds(baseBlocks, proposedBlocks);
  const entries = computeBlockDiffCore(baseBlocks, alignedProposed);
  return {
    id: `diff-${Date.now()}`,
    ...(writingRevision ? { writingRevision } : {}),
    ...(writingBatch ? { writingBatch } : {}),
    summary,
    baseBlocks,
    proposedBlocks: alignedProposed,
    entries,
  };
}

/**
 * Compute the final `DocBlock[]` when accepting all remaining pending entries
 * (including any folded `numbering_batch` heading prefix updates), while preserving
 * any entries that were already rejected earlier.
 */
export function acceptAllDiffs(diff: PendingDiff): DocBlock[] {
  const out: DocBlock[] = [];
  for (const e of diff.entries) {
    if (e.kind === "numbering_batch") continue;
    if (e.kind === "deleted") continue;
    if (e.kind === "added" || e.kind === "modified") {
      if (e.newBlock) out.push(e.newBlock);
    } else {
      const block = e.proposedNumberedBlock ?? e.newBlock ?? e.oldBlock;
      if (block) out.push(block);
    }
  }
  return out;
}

/**
 * Compute the `DocBlock[]` when rejecting all remaining pending entries
 * (keeping already-accepted changes in `baseBlocks`).
 */
export function rejectAllDiffs(diff: PendingDiff): DocBlock[] {
  const out: DocBlock[] = [];
  for (const e of diff.entries) {
    if (e.kind === "numbering_batch") continue;
    if (e.oldBlock) out.push(e.oldBlock);
  }
  return out;
}

export function resolveDiffEntry(
  diff: PendingDiff,
  entryKey: string,
  accept: boolean
): { nextBase: DocBlock[]; remaining: PendingDiff | null } {
  const targetEntry = diff.entries.find((e) => e.key === entryKey);
  const newEntries: BlockDiffEntry[] = [];
  const nextBlocks: DocBlock[] = [];

  if (targetEntry?.kind === "numbering_batch") {
    for (const e of diff.entries) {
      if (e.key === entryKey) {
        // Batch banner itself is resolved and removed
        continue;
      }
      if (e.foldedByBatchKey === entryKey) {
        if (accept && e.proposedNumberedBlock) {
          nextBlocks.push(e.proposedNumberedBlock);
          newEntries.push({
            key: `eq-${e.proposedNumberedBlock.id}`,
            kind: "unchanged",
            oldBlock: e.proposedNumberedBlock,
            newBlock: e.proposedNumberedBlock,
          });
        } else if (e.oldBlock) {
          nextBlocks.push(e.oldBlock);
          newEntries.push({
            key: `eq-${e.oldBlock.id}`,
            kind: "unchanged",
            oldBlock: e.oldBlock,
            newBlock: e.oldBlock,
          });
        }
        continue;
      }

      newEntries.push(e);
      if (e.oldBlock) nextBlocks.push(e.oldBlock);
    }
  } else {
    for (const e of diff.entries) {
      if (e.key !== entryKey) {
        newEntries.push(e);
        if (e.oldBlock) nextBlocks.push(e.oldBlock);
        continue;
      }

      if (accept) {
        if (e.kind === "added" && e.newBlock) {
          nextBlocks.push(e.newBlock);
          newEntries.push({
            key: `eq-${e.newBlock.id}`,
            kind: "unchanged",
            oldBlock: e.newBlock,
            newBlock: e.newBlock,
          });
        } else if (e.kind === "modified" && e.newBlock) {
          nextBlocks.push(e.newBlock);
          newEntries.push({
            key: `eq-${e.newBlock.id}`,
            kind: "unchanged",
            oldBlock: e.newBlock,
            newBlock: e.newBlock,
          });
        } else if (e.kind === "deleted") {
          // Accepted deletion: omit from nextBlocks and omit from entries
        }
      } else {
        // Reject change: keep oldBlock if any, drop added block
        if (e.oldBlock) {
          nextBlocks.push(e.oldBlock);
          newEntries.push({
            key: `eq-${e.oldBlock.id}`,
            kind: "unchanged",
            oldBlock: e.oldBlock,
            newBlock: e.oldBlock,
          });
        }
      }
    }
  }

  const stillHasChanges = newEntries.some((e) => e.kind !== "unchanged");
  if (!stillHasChanges) {
    return { nextBase: nextBlocks, remaining: null };
  }

  const nextDiff: PendingDiff = {
    ...diff,
    baseBlocks: nextBlocks,
    entries: newEntries,
  };
  nextDiff.proposedBlocks = acceptAllDiffs(nextDiff);

  return {
    nextBase: nextBlocks,
    remaining: nextDiff,
  };
}
