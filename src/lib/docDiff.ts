import type {
  BlockDiffEntry,
  DocBlock,
  HeadingRenumberChange,
  InlineDiffSpan,
  PendingDiff,
} from "../types/document";

function serializeBlockBody(b: DocBlock): string {
  const clone: Record<string, unknown> = { ...b };
  delete clone.id;
  if (b.type === "heading" && !b.numPrefix) {
    delete clone.numPrefix;
  }
  return JSON.stringify(clone);
}

function isPureHeadingNumberingChange(
  oldBlock: DocBlock | undefined,
  newBlock: DocBlock | undefined
): boolean {
  if (!oldBlock || !newBlock) return false;
  if (oldBlock.type !== "heading" || newBlock.type !== "heading") return false;
  return (
    oldBlock.level === newBlock.level &&
    oldBlock.text === newBlock.text &&
    (oldBlock.numbered ?? true) === (newBlock.numbered ?? true) &&
    (oldBlock.numPrefix ?? "") !== (newBlock.numPrefix ?? "")
  );
}

const CJK_CHAR_RE = /[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]/;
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
    case "heading":
      return b.text;
    case "paragraph":
      return b.runs.map((r) => r.text).join("");
    case "quote":
      return b.text;
    default:
      return null;
  }
}

function getBlockTextForSimilarity(b: DocBlock): string {
  switch (b.type) {
    case "title":
    case "subtitle":
    case "heading":
      return b.text;
    case "paragraph":
      return b.runs.map((r) => r.text).join("");
    case "list":
      return b.items.map((it) => it.map((r) => r.text).join("")).join(" ");
    case "quote":
      return `${b.title ?? ""} ${b.text}`.trim();
    case "code_block":
      return `${b.language ?? ""} ${b.code}`.trim();
    case "table":
      return `${b.caption ?? ""} ${b.headers.join(" ")} ${b.rows
        .flat()
        .join(" ")}`.trim();
    case "image":
      return `${b.caption ?? ""} ${b.alt ?? ""} ${b.src}`.trim();
    case "toc":
      return `${b.title ?? "目录"} ${b.maxLevel ?? 3}`;
    case "section_break":
      return `${b.label ?? ""} ${b.orientation ?? ""} ${b.headerText ?? ""}`.trim();
    case "divider":
      return b.style ?? "solid";
    case "page_break":
      return "page_break";
  }
}

function buildSimilarityGrams(text: string): string[] {
  const grams: string[] = [];
  const lower = text.toLowerCase();

  // Alphanumeric words
  const words = lower.match(/[a-z0-9_]+/g);
  if (words) {
    for (const w of words) grams.push(`w:${w}`);
  }

  // CJK character bigrams (with single-char fallback for 1-char strings)
  const cjkChars: string[] = [];
  for (const ch of text) {
    if (CJK_CHAR_RE.test(ch)) {
      cjkChars.push(ch);
    } else if (cjkChars.length > 0) {
      if (cjkChars.length === 1) {
        grams.push(`c1:${cjkChars[0]}`);
      } else {
        for (let i = 0; i < cjkChars.length - 1; i++) {
          grams.push(`c2:${cjkChars[i]}${cjkChars[i + 1]}`);
        }
      }
      cjkChars.length = 0;
    }
  }
  if (cjkChars.length === 1) {
    grams.push(`c1:${cjkChars[0]}`);
  } else if (cjkChars.length > 1) {
    for (let i = 0; i < cjkChars.length - 1; i++) {
      grams.push(`c2:${cjkChars[i]}${cjkChars[i + 1]}`);
    }
  }

  return grams;
}

function diceSimilarity(a: string, b: string): number {
  if (a === b) return 1;
  const ga = buildSimilarityGrams(a);
  const gb = buildSimilarityGrams(b);
  if (ga.length === 0 && gb.length === 0) {
    return a.trim() === b.trim() ? 1 : 0;
  }
  if (ga.length === 0 || gb.length === 0) return 0;

  const counts = new Map<string, number>();
  for (const g of ga) {
    counts.set(g, (counts.get(g) ?? 0) + 1);
  }
  let intersection = 0;
  for (const g of gb) {
    const c = counts.get(g) ?? 0;
    if (c > 0) {
      intersection++;
      counts.set(g, c - 1);
    }
  }
  return (2 * intersection) / (ga.length + gb.length);
}

function pairSimilarityScore(a: DocBlock, b: DocBlock): number | null {
  if (a.type !== b.type) return null;
  const threshold =
    a.type === "heading" && b.type === "heading" && a.level === b.level
      ? 0.3
      : 0.35;
  const sim = diceSimilarity(
    getBlockTextForSimilarity(a),
    getBlockTextForSimilarity(b)
  );
  return sim >= threshold ? sim : null;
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

function findMonotonicIdAnchors(
  baseBlocks: DocBlock[],
  proposedBlocks: DocBlock[]
): { bIdx: number; pIdx: number }[] {
  const baseIdxById = new Map<string, number>();
  baseBlocks.forEach((b, idx) => {
    if (!baseIdxById.has(b.id)) baseIdxById.set(b.id, idx);
  });

  const pairs: { bIdx: number; pIdx: number }[] = [];
  proposedBlocks.forEach((nb, pIdx) => {
    const bIdx = baseIdxById.get(nb.id);
    if (bIdx !== undefined) {
      pairs.push({ bIdx, pIdx });
    }
  });

  if (pairs.length <= 1) return pairs;

  // Longest increasing subsequence on bIdx so anchors never cross
  const n = pairs.length;
  const lisLen = new Array<number>(n).fill(1);
  const prev = new Array<number>(n).fill(-1);
  let bestEnd = 0;
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < i; j++) {
      if (pairs[j].bIdx < pairs[i].bIdx && lisLen[j] + 1 > lisLen[i]) {
        lisLen[i] = lisLen[j] + 1;
        prev[i] = j;
      }
    }
    if (lisLen[i] > lisLen[bestEnd]) {
      bestEnd = i;
    }
  }

  const anchors: { bIdx: number; pIdx: number }[] = [];
  for (let k = bestEnd; k !== -1; k = prev[k]) {
    anchors.push(pairs[k]);
  }
  anchors.reverse();
  return anchors;
}

export function computeBlockDiff(
  baseBlocks: DocBlock[],
  proposedBlocks: DocBlock[]
): BlockDiffEntry[] {
  const anchors = findMonotonicIdAnchors(baseBlocks, proposedBlocks);
  const entries: BlockDiffEntry[] = [];

  let prevB = -1;
  let prevP = -1;

  for (const anchor of anchors) {
    const baseGap = baseBlocks.slice(prevB + 1, anchor.bIdx);
    const propGap = proposedBlocks.slice(prevP + 1, anchor.pIdx);
    entries.push(...alignGapBlocks(baseGap, propGap, prevP + 1));

    entries.push(
      makeMatchedEntry(
        baseBlocks[anchor.bIdx],
        proposedBlocks[anchor.pIdx],
        anchor.pIdx
      )
    );

    prevB = anchor.bIdx;
    prevP = anchor.pIdx;
  }

  // Trailing gap after the final anchor
  const tailBase = baseBlocks.slice(prevB + 1);
  const tailProp = proposedBlocks.slice(prevP + 1);
  entries.push(...alignGapBlocks(tailBase, tailProp, prevP + 1));

  return foldHeadingNumberingDiffs(entries);
}

/**
 * Fold headings whose ONLY change is `numPrefix` (same `level`, `text`, and `numbered`)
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
  proposedBlocks: DocBlock[]
): PendingDiff {
  const entries = computeBlockDiff(baseBlocks, proposedBlocks);
  return {
    id: `diff-${Date.now()}`,
    summary,
    baseBlocks,
    proposedBlocks,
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
