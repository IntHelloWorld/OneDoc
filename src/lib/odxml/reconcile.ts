import type { DocBlock } from "../../types/document";
import { assertNever } from "../assertNever";
import { canonicalJsonStringify } from "../crypto/canonicalHash";
import { BlockIdAllocator } from "./normalizer";

// ============================================================================
// Block Similarity & Three-Step Runtime ID Reconciliation (`reconcileBlockIds`)
// ============================================================================

/**
 * Deterministic canonical body serialization excluding `id` (and normalizing empty `numPrefix`),
 * shared by `reconcileBlockIds` (exact LCS) and `docDiff`.
 */
export function serializeBlockBody(b: DocBlock): string {
  const clone: Record<string, unknown> = { ...b };
  delete clone.id;
  if (b.type === "heading" && !b.numPrefix) {
    delete clone.numPrefix;
  }
  return canonicalJsonStringify(clone);
}

const SIM_CJK_CHAR_RE = /[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]/;

export function getBlockTextForSimilarity(b: DocBlock): string {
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
      return `${b.layout?.text ?? ""} ${b.caption ?? ""} ${b.alt ?? ""} ${b.src}`.trim();
    case "toc":
      return `${b.title ?? "目录"} ${b.maxLevel ?? 3}`;
    case "section_break":
      return `${b.label ?? ""} ${b.orientation ?? ""} ${b.headerText ?? ""}`.trim();
    case "divider":
      return b.style ?? "solid";
    case "page_break":
      return "page_break";
    default:
      return assertNever(b, "getBlockTextForSimilarity");
  }
}

function buildSimilarityGrams(text: string): string[] {
  const grams: string[] = [];
  const lower = text.toLowerCase();

  const words = lower.match(/[a-z0-9_]+/g);
  if (words) {
    for (const w of words) grams.push(`w:${w}`);
  }

  const cjkChars: string[] = [];
  for (const ch of text) {
    if (SIM_CJK_CHAR_RE.test(ch)) {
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

export function diceSimilarity(a: string, b: string): number {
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

export function pairSimilarityScore(a: DocBlock, b: DocBlock): number | null {
  if (a.type !== b.type) return null;
  // An inline drawing and a blank paragraph both have empty text but distinct identities.
  if (a.type === "paragraph" && b.type === "paragraph" &&
      (a.artwork?.kind === "inline") !== (b.artwork?.kind === "inline")) return null;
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

function findExactLcsPairs(
  prevBodies: string[],
  nextBodies: string[]
): { prevIdx: number; nextIdx: number }[] {
  const mTotal = prevBodies.length;
  const nTotal = nextBodies.length;
  if (mTotal === 0 || nTotal === 0) return [];

  let prefix = 0;
  while (
    prefix < mTotal &&
    prefix < nTotal &&
    prevBodies[prefix] === nextBodies[prefix]
  ) {
    prefix++;
  }

  let suffix = 0;
  while (
    suffix < mTotal - prefix &&
    suffix < nTotal - prefix &&
    prevBodies[mTotal - 1 - suffix] === nextBodies[nTotal - 1 - suffix]
  ) {
    suffix++;
  }

  const pairs: { prevIdx: number; nextIdx: number }[] = [];
  for (let k = 0; k < prefix; k++) {
    pairs.push({ prevIdx: k, nextIdx: k });
  }

  const mMid = mTotal - prefix - suffix;
  const nMid = nTotal - prefix - suffix;

  if (mMid > 0 && nMid > 0) {
    if (mMid * nMid <= 250_000) {
      const stride = nMid + 1;
      const dp = new Uint32Array((mMid + 1) * stride);
      for (let i = 1; i <= mMid; i++) {
        const aBody = prevBodies[prefix + i - 1];
        const row = i * stride;
        const prevRow = (i - 1) * stride;
        for (let j = 1; j <= nMid; j++) {
          if (aBody === nextBodies[prefix + j - 1]) {
            dp[row + j] = dp[prevRow + j - 1] + 1;
          } else {
            const up = dp[prevRow + j];
            const left = dp[row + j - 1];
            dp[row + j] = up >= left ? up : left;
          }
        }
      }

      const midPairs: { prevIdx: number; nextIdx: number }[] = [];
      let i = mMid;
      let j = nMid;
      while (i > 0 && j > 0) {
        if (prevBodies[prefix + i - 1] === nextBodies[prefix + j - 1]) {
          midPairs.push({ prevIdx: prefix + i - 1, nextIdx: prefix + j - 1 });
          i--;
          j--;
        } else if (dp[(i - 1) * stride + j] >= dp[i * stride + (j - 1)]) {
          i--;
        } else {
          j--;
        }
      }
      midPairs.reverse();
      pairs.push(...midPairs);
    } else {
      // Linear fallback for huge documents to prevent quadratic blowup
      const buckets = new Map<string, number[]>();
      for (let i = 0; i < mMid; i++) {
        const key = prevBodies[prefix + i];
        let arr = buckets.get(key);
        if (!arr) {
          arr = [];
          buckets.set(key, arr);
        }
        arr.push(prefix + i);
      }
      let minPrev = prefix;
      for (let j = 0; j < nMid; j++) {
        const candidates = buckets.get(nextBodies[prefix + j]);
        if (!candidates) continue;
        const hit = candidates.find((idx) => idx >= minPrev);
        if (hit !== undefined) {
          pairs.push({ prevIdx: hit, nextIdx: prefix + j });
          minPrev = hit + 1;
        }
      }
    }
  }

  for (let k = suffix - 1; k >= 0; k--) {
    pairs.push({ prevIdx: mTotal - 1 - k, nextIdx: nTotal - 1 - k });
  }

  return pairs;
}

function matchGapPairsBySimilarity(
  prevGap: DocBlock[],
  nextGap: DocBlock[]
): { prevIdx: number; nextIdx: number }[] {
  const m = prevGap.length;
  const n = nextGap.length;
  if (m === 0 || n === 0 || m * n > 250_000) return [];

  const dp: number[][] = Array.from({ length: m + 1 }, () =>
    new Array<number>(n + 1).fill(0)
  );
  const scores: (number | null)[][] = Array.from({ length: m }, (_, i) =>
    Array.from({ length: n }, (_, j) =>
      pairSimilarityScore(prevGap[i], nextGap[j])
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

  const matched: { prevIdx: number; nextIdx: number }[] = [];
  let i = m;
  let j = n;
  while (i > 0 && j > 0) {
    const sc = scores[i - 1][j - 1];
    if (
      sc !== null &&
      Math.abs(dp[i][j] - (dp[i - 1][j - 1] + sc + 0.01)) < 1e-9
    ) {
      matched.push({ prevIdx: i - 1, nextIdx: j - 1 });
      i--;
      j--;
    } else if (dp[i - 1][j] >= dp[i][j - 1]) {
      i--;
    } else {
      j--;
    }
  }
  matched.reverse();
  return matched;
}

/**
 * Compute monotonic longest-increasing-subsequence (LIS) ID anchors between `baseBlocks`
 * and `proposedBlocks` so anchored blocks never cross.
 */
export function findMonotonicIdAnchors(
  baseBlocks: DocBlock[],
  proposedBlocks: DocBlock[],
  opts?: { requireSameType?: boolean }
): { bIdx: number; pIdx: number }[] {
  const baseIdxById = new Map<string, number>();
  baseBlocks.forEach((b, idx) => {
    if (b.id && !baseIdxById.has(b.id)) baseIdxById.set(b.id, idx);
  });

  const requireSameType = opts?.requireSameType ?? false;
  const pairs: { bIdx: number; pIdx: number }[] = [];
  proposedBlocks.forEach((nb, pIdx) => {
    if (!nb.id) return;
    const bIdx = baseIdxById.get(nb.id);
    if (bIdx !== undefined) {
      if (!requireSameType || baseBlocks[bIdx].type === nb.type) {
        pairs.push({ bIdx, pIdx });
      }
    }
  });

  if (pairs.length <= 1) return pairs;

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

/**
 * Four-step runtime block ID reconciliation for `.od` documents:
 * 0. Trusted ID anchors: blocks with `next.id ∈ prev` and matching `block.type` form a monotonic LIS
 *    (preserving identity even for completely rewritten blocks edited in-place).
 *    **Prerequisite contract**: ID-less XML parsed against a baseline MUST pass `opts.existingIds`
 *    to `odXmlToBlocks` so freshly assigned parser IDs never collide with `prev` IDs.
 * 1. Inside each gap between Step 0 anchors, exact content LCS (ignoring `id`) inherits original `prev` IDs.
 * 2. Inside sub-gaps between LCS anchors, similarity DP pairs same-type edited blocks and inherits IDs.
 * 3. Remaining blocks receive fresh non-conflicting IDs (using `"s"` prefix for headings).
 */
export function reconcileBlockIds(
  prev: DocBlock[],
  next: DocBlock[]
): DocBlock[] {
  if (next.length === 0) return [];

  const inheritedIds: (string | undefined)[] = new Array(next.length).fill(
    undefined
  );

  // Step 0: monotonic LIS anchors over trusted matching-type IDs present in `prev`
  const step0Anchors = findMonotonicIdAnchors(prev, next, {
    requireSameType: true,
  });

  const prevBodies = prev.map(serializeBlockBody);
  const nextBodies = next.map(serializeBlockBody);

  const reconcileGap = (
    prevStart: number,
    prevEnd: number,
    nextStart: number,
    nextEnd: number
  ) => {
    if (prevStart >= prevEnd || nextStart >= nextEnd) return;

    const gapPrevBodies = prevBodies.slice(prevStart, prevEnd);
    const gapNextBodies = nextBodies.slice(nextStart, nextEnd);

    // Step 1: exact content LCS within this Step 0 gap
    const lcsAnchors = findExactLcsPairs(gapPrevBodies, gapNextBodies);

    let subPrev = 0;
    let subNext = 0;
    for (const anchor of lcsAnchors) {
      if (anchor.prevIdx > subPrev && anchor.nextIdx > subNext) {
        const subPrevBlocks = prev.slice(
          prevStart + subPrev,
          prevStart + anchor.prevIdx
        );
        const subNextBlocks = next.slice(
          nextStart + subNext,
          nextStart + anchor.nextIdx
        );
        // Step 2: gap similarity DP
        for (const pair of matchGapPairsBySimilarity(
          subPrevBlocks,
          subNextBlocks
        )) {
          const pid = prev[prevStart + subPrev + pair.prevIdx]?.id;
          if (pid) {
            inheritedIds[nextStart + subNext + pair.nextIdx] = pid;
          }
        }
      }

      const pid = prev[prevStart + anchor.prevIdx]?.id;
      if (pid) {
        inheritedIds[nextStart + anchor.nextIdx] = pid;
      }
      subPrev = anchor.prevIdx + 1;
      subNext = anchor.nextIdx + 1;
    }

    // Trailing sub-gap within this Step 0 gap
    const tailPrevLen = prevEnd - prevStart - subPrev;
    const tailNextLen = nextEnd - nextStart - subNext;
    if (tailPrevLen > 0 && tailNextLen > 0) {
      const subPrevBlocks = prev.slice(prevStart + subPrev, prevEnd);
      const subNextBlocks = next.slice(nextStart + subNext, nextEnd);
      for (const pair of matchGapPairsBySimilarity(
        subPrevBlocks,
        subNextBlocks
      )) {
        const pid = prev[prevStart + subPrev + pair.prevIdx]?.id;
        if (pid) {
          inheritedIds[nextStart + subNext + pair.nextIdx] = pid;
        }
      }
    }
  };

  let curPrev = 0;
  let curNext = 0;
  for (const anchor of step0Anchors) {
    reconcileGap(curPrev, anchor.bIdx, curNext, anchor.pIdx);
    const pid = prev[anchor.bIdx]?.id;
    if (pid) {
      inheritedIds[anchor.pIdx] = pid;
    }
    curPrev = anchor.bIdx + 1;
    curNext = anchor.pIdx + 1;
  }
  reconcileGap(curPrev, prev.length, curNext, next.length);

  // Step 3: allocate non-conflicting fresh IDs for remaining unmatched blocks
  const reserved = new Set<string>();
  for (const b of prev) {
    if (b.id) reserved.add(b.id);
  }
  const usedOut = new Set<string>();
  const alloc = new BlockIdAllocator([], reserved);

  return next.map((block, idx) => {
    const candidate = inheritedIds[idx]?.trim();
    let finalId: string;
    if (candidate && !usedOut.has(candidate)) {
      finalId = candidate;
      usedOut.add(finalId);
    } else {
      do {
        finalId = alloc.allocateFresh(block.type);
      } while (usedOut.has(finalId));
      usedOut.add(finalId);
    }
    return block.id === finalId ? block : { ...block, id: finalId };
  });
}
