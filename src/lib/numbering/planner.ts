import type { DocBlock, DocDocument, HeadingRenumberChange } from "../../types/document";
import { multiBodyIssue, multiBodyOwnerId } from "../multiBodyPolicy";
import { withHeadingPrefix } from "../headingRuns";
import type { HeadingNumbering, MultiBodyPolicy } from "../../types/style";
import {
  NON_NUMBERED_HEADING_RE,
  OPTIONAL_INTRO_HEADING_RE,
  formatHeadingNumberByPattern,
  getPatternForLevel,
  splitHeadingNumPrefix,
  stripAutoNumberingPrefix,
} from "./patterns";

type HeadingBlock = Extract<DocBlock, { type: "heading" }>;

export function matchesConfiguredUnnumberedTitle(
  cleanTitle: string,
  numbering: HeadingNumbering
): { matched: boolean; isOptionalIntro: boolean } {
  const trimmed = cleanTitle.trim();
  if (!trimmed) return { matched: false, isOptionalIntro: false };

  if (numbering.unnumberedTitles === undefined) {
    return {
      matched: NON_NUMBERED_HEADING_RE.test(trimmed),
      isOptionalIntro: OPTIONAL_INTRO_HEADING_RE.test(trimmed),
    };
  }

  const normTitle = trimmed.replace(/\s+/g, " ").toLowerCase();
  const compactTitle = trimmed.replace(/\s+/g, "").toLowerCase();

  for (const rawEntry of numbering.unnumberedTitles) {
    const entry = rawEntry.trim();
    if (!entry) continue;
    const normEntry = entry.replace(/\s+/g, " ").toLowerCase();
    const compactEntry = entry.replace(/\s+/g, "").toLowerCase();

    if (normTitle === normEntry || compactTitle === compactEntry) {
      return { matched: true, isOptionalIntro: false };
    }
    if (
      compactEntry === "摘要" &&
      /^(?:中英文|中文|英文|内容)?摘\s*要$/i.test(trimmed)
    ) {
      return { matched: true, isOptionalIntro: false };
    }
    if (
      compactEntry === "附录" &&
      /^附\s*录(?:\s*[A-Za-z\d一二三四五六七八九十]+)?(?:\s*[:：].*)?$/i.test(
        trimmed
      )
    ) {
      return { matched: true, isOptionalIntro: false };
    }
    if (
      compactEntry === "附件" &&
      /^附\s*件(?:\s*\d+)?(?:\s*[:：].*)?$/i.test(trimmed)
    ) {
      return { matched: true, isOptionalIntro: false };
    }
    if (
      compactEntry === "appendix" &&
      /^appendix(?:\s+[A-Za-z\d]+)?(?:\s*[:：].*)?$/i.test(trimmed)
    ) {
      return { matched: true, isOptionalIntro: false };
    }
  }

  return { matched: false, isOptionalIntro: false };
}

/**
 * Single source of truth for deciding whether a heading title is excluded from automatic
 * numbering by `numbering.unnumberedTitles` or `NON_NUMBERED_HEADING_RE`.
 */
export function isUnnumberedHeadingTitle(
  text: string,
  level: 1 | 2 | 3 | 4,
  numbering: HeadingNumbering
): boolean {
  if (level !== 1) return false;
  return matchesConfiguredUnnumberedTitle(text, numbering).matched;
}

export interface HeadingPlanEntry {
  block: HeadingBlock;
  /** Whether this heading level is governed by a non-empty template pattern */
  managed: boolean;
  shouldNumber: boolean;
  /** Clean title text (with any unsplit legacy manual prefix removed) */
  cleanText: string;
  /** Current effective prefix (explicit numPrefix, or detected unsplit legacy prefix) */
  actualPrefix: string;
  /** Deterministic target prefix according to template pattern (only meaningful when `managed === true`) */
  expectedPrefix: string;
  /** Counter snapshot when this heading is numbered */
  counters: [number, number, number, number] | null;
}

/**
 * Single deterministic multi-level heading numbering state machine shared by
 * both `renumberDocumentHeadings` and `checkHeadingNumberingCompliance`.
 *
 * Level management rule:
 * - If a heading's level has an empty pattern (`""`) in `numbering`, that level is
 *   **unmanaged**: its counters still advance/reset structurally, but its existing
 *   `numPrefix`/`text` is preserved verbatim (never flagged as mismatch and never stripped).
 */
export function computeHeadingNumberingPlan(
  blocks: DocBlock[],
  numbering: HeadingNumbering
): HeadingPlanEntry[] {
  const counters: [number, number, number, number] = [0, 0, 0, 0];
  let inUnnumberedH1 = false;
  const plan: HeadingPlanEntry[] = [];

  for (const b of blocks) {
    if (b.type !== "heading") continue;

    const levelPattern = getPatternForLevel(b.level, numbering).trim();
    const managed = levelPattern.length > 0;

    // Extract actual prefix & clean text (handles both structured `<num>` and legacy inline prefixes)
    let actualPrefix = b.numPrefix ?? "";
    let cleanText = b.text;
    if (!actualPrefix && b.numbered !== false) {
      if (numbering.enabled) {
        const stripped = stripAutoNumberingPrefix(b.text, b.level, numbering, {
          allowGenericSafe: true,
        });
        if (stripped.stripped && stripped.prefix) {
          actualPrefix = stripped.prefix;
          cleanText = stripped.text;
        }
      } else {
        const split = splitHeadingNumPrefix(b.text, b.level, numbering);
        if (split.matched) {
          actualPrefix = split.numPrefix;
          cleanText = split.text;
        }
      }
    }

    const trimmedClean = cleanText.trim();
    const unnumberedMatch =
      b.level === 1
        ? matchesConfiguredUnnumberedTitle(trimmedClean, numbering)
        : { matched: false, isOptionalIntro: false };
    let shouldNumber: boolean;
    if (b.numbered === false) {
      shouldNumber = false;
      if (b.level === 1) inUnnumberedH1 = true;
    } else if (b.numbered === true) {
      shouldNumber = true;
      if (b.level === 1) inUnnumberedH1 = false;
    } else if (b.level === 1 && unnumberedMatch.matched) {
      // Optional "引言" (only in fallback regex mode): respect explicit prefix
      if (unnumberedMatch.isOptionalIntro && actualPrefix.length > 0) {
        shouldNumber = true;
        inUnnumberedH1 = false;
      } else {
        shouldNumber = false;
        inUnnumberedH1 = true;
      }
    } else if (b.level > 1 && inUnnumberedH1) {
      shouldNumber = false;
    } else {
      shouldNumber = true;
      if (b.level === 1) inUnnumberedH1 = false;
    }

    if (!shouldNumber) {
      plan.push({
        block: b,
        managed,
        shouldNumber: false,
        cleanText: b.numbered === false || !managed ? b.text : cleanText,
        actualPrefix: b.numPrefix ?? "",
        expectedPrefix: "",
        counters: null,
      });
      continue;
    }

    const idx = b.level - 1;
    counters[idx] += 1;
    for (let j = idx + 1; j < 4; j++) {
      counters[j] = 0;
    }

    if (!managed) {
      // Unmanaged level (empty pattern): keep existing prefix & text verbatim
      plan.push({
        block: b,
        managed: false,
        shouldNumber: true,
        cleanText: b.text,
        actualPrefix,
        expectedPrefix: b.numPrefix ?? "",
        counters: [counters[0], counters[1], counters[2], counters[3]],
      });
      continue;
    }

    const expectedPrefix = formatHeadingNumberByPattern(
      b.level,
      counters,
      numbering
    );

    plan.push({
      block: b,
      managed: true,
      shouldNumber: true,
      cleanText,
      actualPrefix,
      expectedPrefix,
      counters: [counters[0], counters[1], counters[2], counters[3]],
    });
  }

  return plan;
}

/**
 * Deterministically recompute `numPrefix` for all managed numbered headings in the document.
 * - When `numbering.enabled === false` (unless `opts.force === true`), returns a no-op without modifying any headings.
 * - Levels whose template pattern is empty (`""`) are unmanaged and preserved verbatim (never stripped).
 * - Skips headings with `numbered === false` and non-numbered H1 titles matching `NON_NUMBERED_HEADING_RE`.
 */
export function renumberDocumentHeadings(
  blocks: DocBlock[],
  numbering: HeadingNumbering,
  opts?: { force?: boolean }
): { blocks: DocBlock[]; changes: HeadingRenumberChange[] } {
  if (!numbering.enabled && !opts?.force) {
    return { blocks, changes: [] };
  }

  const plan = computeHeadingNumberingPlan(blocks, numbering);
  const planById = new Map<string, HeadingPlanEntry>();
  for (const entry of plan) {
    planById.set(entry.block.id, entry);
  }

  const changes: HeadingRenumberChange[] = [];
  const nextBlocks = blocks.map((b) => {
    if (b.type !== "heading") return b;
    const entry = planById.get(b.id);
    if (!entry || !entry.managed) return b;

    const currentPrefix = b.numPrefix ?? "";
    const targetPrefix = entry.expectedPrefix;
    const targetText = entry.cleanText;

    if (currentPrefix === targetPrefix && b.text === targetText) {
      return b;
    }

    changes.push({
      blockId: b.id,
      level: b.level,
      oldPrefix: entry.actualPrefix,
      newPrefix: targetPrefix,
      text: targetText,
    });

    const updated: HeadingBlock = { ...withHeadingPrefix(b, targetText) };
    if (targetPrefix) {
      updated.numPrefix = targetPrefix;
    } else {
      delete updated.numPrefix;
    }
    return updated;
  });

  return { blocks: nextBlocks, changes };
}

export interface ComputedHeadingDisplay {
  prefix: string;
  text: string;
}

/**
 * Pure deterministic heading display plan:
 * computes `Map<blockId, { prefix, text }>` for every heading in `blocks`, where `text`
 * is already cleaned of any residual handwritten prefix (`cleanText`) to guard against
 * double numbering in preview/export.
 * - Returns an empty `Map` immediately when `!numbering.enabled`.
 */
export function computeHeadingDisplay(
  blocks: DocBlock[],
  numbering: HeadingNumbering
): Map<string, ComputedHeadingDisplay> {
  const result = new Map<string, ComputedHeadingDisplay>();
  if (!numbering.enabled) {
    return result;
  }

  const plan = computeHeadingNumberingPlan(blocks, numbering);
  for (const entry of plan) {
    result.set(entry.block.id, {
      prefix:
        entry.managed && entry.shouldNumber ? entry.expectedPrefix : "",
      text: entry.cleanText,
    });
  }
  return result;
}

export interface OwnedHeading extends ComputedHeadingDisplay {
  ownerId: string;
  blockId: string;
  level: HeadingBlock["level"];
}

/** One document-wide outline. Owner changes and printed-page restarts are not counter events. */
export function multiBodyOutline(
  policy: MultiBodyPolicy,
  doc: DocDocument,
  numbering: HeadingNumbering,
): OwnedHeading[] {
  const issue = multiBodyIssue(policy, doc);
  if (issue) throw new Error(issue);
  const display = computeHeadingDisplay(doc.blocks, numbering);
  const result: OwnedHeading[] = [];
  for (const block of doc.blocks) {
    if (block.type !== "heading") continue;
    const ownerId = multiBodyOwnerId(block.id);
    if (!ownerId) throw new Error("标题缺少所属正文区");
    const managed = numbering.enabled && getPatternForLevel(block.level, numbering).trim() !== "";
    const label = managed ? display.get(block.id) : { prefix: block.numPrefix ?? "", text: block.text };
    if (!label) throw new Error("标题缺少编号信息");
    result.push({ ownerId, blockId: block.id, level: block.level, ...label });
  }
  return result;
}

/**
 * Pure deterministic heading numbering function:
 * computes a `Map<blockId, prefix>` for every managed, numbered heading in `blocks`
 * (thin wrapper over `computeHeadingDisplay`).
 */
export function computeHeadingNumbers(
  blocks: DocBlock[],
  numbering: HeadingNumbering
): Map<string, string> {
  const result = new Map<string, string>();
  if (!numbering.enabled) {
    return result;
  }

  const displayMap = computeHeadingDisplay(blocks, numbering);
  for (const [id, info] of displayMap.entries()) {
    if (info.prefix) {
      result.set(id, info.prefix);
    }
  }
  return result;
}

/**
 * Compare two computed heading number maps (`prevNumbers` -> `nextNumbers`)
 * and produce a `HeadingRenumberChange[]` list for `findReferencesToChangedNumbers`.
 */
export function diffHeadingNumbers(
  prevNumbers: Map<string, string>,
  nextNumbers: Map<string, string>,
  blocks: DocBlock[]
): HeadingRenumberChange[] {
  const changes: HeadingRenumberChange[] = [];
  for (const b of blocks) {
    if (b.type !== "heading") continue;
    const oldPrefix = prevNumbers.get(b.id) ?? "";
    const newPrefix = nextNumbers.get(b.id) ?? "";
    if (oldPrefix !== newPrefix) {
      changes.push({
        blockId: b.id,
        level: b.level,
        oldPrefix,
        newPrefix,
        text: b.text,
      });
    }
  }
  return changes;
}
