import type { DocBlock, HeadingRenumberChange } from "../../types/document";
import type { HeadingNumbering } from "../../types/style";
import { assertNever } from "../assertNever";
import {
  ZH_NUM_CLASS,
  parseChineseNumeral,
  stripAutoNumberingPrefix,
} from "./patterns";
import {
  computeHeadingNumberingPlan,
  diffHeadingNumbers,
} from "./planner";

export interface HeadingComplianceIssue {
  kind:
    | "heading-numbering-mismatch"
    | "heading-manual-prefix"
    | "stale-cross-reference";
  severity: "warning" | "info";
  blockId: string;
  message: string;
  suggestion: string;
  autoFixable: boolean;
  expectedPrefix?: string;
  actualPrefix?: string;
  referenceText?: string;
}

export interface HeadingComplianceResult {
  issues: HeadingComplianceIssue[];
  expectedPrefixes: Map<string, string>;
  validHeadingNumbers: Set<string>;
}

function extractActualNumberTokensFromHeading(
  prefix: string,
  level: 1 | 2 | 3 | 4
): {
  chapterNum?: number;
  sectionNum?: number;
  multiLevelKey?: string;
  rawNormalized?: string;
} {
  const trimmed = prefix.trim();
  if (!trimmed) return {};

  const out: {
    chapterNum?: number;
    sectionNum?: number;
    multiLevelKey?: string;
    rawNormalized?: string;
  } = { rawNormalized: trimmed };

  // Multi-level arabic: e.g. "2.3", "2.3.1"
  const multiMatch = trimmed.match(/(\d{1,3}(?:\.\d{1,3}){1,3})/);
  if (multiMatch) {
    out.multiLevelKey = multiMatch[1];
    return out;
  }

  // Chapter form: "第三章", "第3章"
  const chapMatch = trimmed.match(
    new RegExp(`第(${ZH_NUM_CLASS}+|\\d+)章`)
  );
  if (chapMatch) {
    const n = parseChineseNumeral(chapMatch[1]);
    if (n !== null) out.chapterNum = n;
    return out;
  }

  // Section form: "第二节"
  const secMatch = trimmed.match(new RegExp(`第(${ZH_NUM_CLASS}+|\\d+)节`));
  if (secMatch) {
    const n = parseChineseNumeral(secMatch[1]);
    if (n !== null) out.sectionNum = n;
    return out;
  }

  // Single Chinese or Arabic numeral (H1 -> chapterNum, H2 -> sectionNum)
  const singleMatch = trimmed.match(
    new RegExp(`(${ZH_NUM_CLASS}+|\\d{1,3})`)
  );
  if (singleMatch) {
    const n = parseChineseNumeral(singleMatch[1]);
    if (n !== null) {
      if (level === 1) out.chapterNum = n;
      else if (level === 2) out.sectionNum = n;
    }
  }

  return out;
}

function extractBlockBodyText(block: DocBlock): string | null {
  switch (block.type) {
    case "paragraph":
      return block.runs.map((r) => r.text).join("");
    case "quote":
      return `${block.title ?? ""} ${block.text}`.trim();
    case "list":
      return block.items.map((it) => it.map((r) => r.text).join("")).join("\n");
    case "table":
      return [
        block.caption ?? "",
        ...block.headers,
        ...block.rows.flat(),
      ].join("\n");
    case "title":
    case "subtitle":
    case "heading":
    case "code_block":
    case "image":
    case "divider":
    case "page_break":
    case "toc":
    case "section_break":
      return null;
    default:
      return assertNever(block, "extractBlockBodyText");
  }
}

function isExternalLawOrBookReference(text: string, matchStart: number): boolean {
  // Ignore citations preceded closely by 《...》 (e.g., "见《合同法》第五章")
  const windowStart = Math.max(0, matchStart - 24);
  const before = text.slice(windowStart, matchStart);
  return /《[^》]{1,20}》\s*$/.test(before);
}

type CrossRefMatch =
  | { kind: "chapter"; refText: string; numRaw: string; chapNum: number }
  | { kind: "multi"; refText: string; secKey: string }
  | { kind: "section"; refText: string; numRaw: string; secNum: number }
  | { kind: "en_chapter"; refText: string; label: string; num: number }
  | { kind: "en_section"; refText: string; label: string; num: number }
  | { kind: "en_multi"; refText: string; label: string; secKey: string };

function forEachBodyCrossReference(
  blocks: DocBlock[],
  onHit: (blockId: string, ref: CrossRefMatch) => void
): void {
  const chapterRefRe = new RegExp(
    `(?:(?:见|参见|详见|参阅|参考|如|据|在)\\s*第(${ZH_NUM_CLASS}+|\\d+)章|第(${ZH_NUM_CLASS}+|\\d+)章(?:所述|所示|规定|内容|要求))`,
    "g"
  );
  const multiSecRefRe =
    /(?:(?:见|参见|详见|参阅|参考|如)\s*第?\s*(\d{1,3}(?:\.\d{1,3}){1,3})\s*(?:小?节|章|部分)|(?:见|参见|详见|参阅)\s*第?\s*(\d{1,3}(?:\.\d{1,3}){1,3})(?!\s*(?:[\d.%％万亿元倍年月日版米吨]|公里|千瓦|GB\b|MB\b|TB\b|G\b|ms\b|Hz\b))|第?\s*(\d{1,3}(?:\.\d{1,3}){1,3})\s*小?节)/g;
  const singleSecRefRe = new RegExp(
    `(?:见|参见|详见|参阅|参考|如)\\s*第(${ZH_NUM_CLASS}+|\\d+)节`,
    "g"
  );
  const enRefRe =
    /\b(?:see|refer\s+to)\s+(Chapter|Section|Sec\.?)\s+(\d+(?:\.\d+)*)\b/gi;

  for (const b of blocks) {
    const text = extractBlockBodyText(b);
    if (!text) continue;

    chapterRefRe.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = chapterRefRe.exec(text)) !== null) {
      if (isExternalLawOrBookReference(text, m.index)) continue;
      const numRaw = m[1] ?? m[2];
      const chapNum = parseChineseNumeral(numRaw);
      if (chapNum !== null) {
        onHit(b.id, { kind: "chapter", refText: m[0].trim(), numRaw, chapNum });
      }
    }

    multiSecRefRe.lastIndex = 0;
    while ((m = multiSecRefRe.exec(text)) !== null) {
      if (isExternalLawOrBookReference(text, m.index)) continue;
      const secKey = m[1] ?? m[2] ?? m[3];
      if (secKey) {
        onHit(b.id, { kind: "multi", refText: m[0].trim(), secKey });
      }
    }

    singleSecRefRe.lastIndex = 0;
    while ((m = singleSecRefRe.exec(text)) !== null) {
      if (isExternalLawOrBookReference(text, m.index)) continue;
      const numRaw = m[1];
      const secNum = parseChineseNumeral(numRaw);
      if (secNum !== null) {
        onHit(b.id, { kind: "section", refText: m[0].trim(), numRaw, secNum });
      }
    }

    enRefRe.lastIndex = 0;
    while ((m = enRefRe.exec(text)) !== null) {
      const label = m[1];
      const refNum = m[2];
      if (refNum.includes(".")) {
        onHit(b.id, {
          kind: "en_multi",
          refText: m[0].trim(),
          label,
          secKey: refNum,
        });
      } else {
        const num = Number(refNum);
        onHit(b.id, {
          kind: label.toLowerCase().startsWith("chap")
            ? "en_chapter"
            : "en_section",
          refText: m[0].trim(),
          label,
          num,
        });
      }
    }
  }
}

/**
 * Check headings and body cross-references against the template's numbering configuration.
 *
 * - When `numbering.enabled === true` (automatic numbering): skips legacy `heading-numbering-mismatch`,
 *   checks for residual handwritten prefixes in heading text (`heading-manual-prefix`), and
 *   validates body cross-references (`stale-cross-reference`) against computed heading numbers.
 * - When `numbering.enabled === false`: skips heading prefix checks and validates cross-references
 *   against any manual prefixes present on headings.
 */
export function checkHeadingNumberingCompliance(
  blocks: DocBlock[],
  numbering: HeadingNumbering
): HeadingComplianceResult {
  const plan = computeHeadingNumberingPlan(blocks, numbering);
  const issues: HeadingComplianceIssue[] = [];
  const expectedPrefixes = new Map<string, string>();

  const validChapters = new Set<number>();
  const validSections = new Set<number>();
  const validMultiLevels = new Set<string>();
  const validHeadingNumbers = new Set<string>();

  const autoMode = Boolean(numbering.enabled);

  for (const entry of plan) {
    const {
      block,
      managed,
      shouldNumber,
      actualPrefix,
      expectedPrefix,
      counters,
    } = entry;

    if (autoMode && managed && shouldNumber && expectedPrefix) {
      expectedPrefixes.set(block.id, expectedPrefix);
    }

    const effectivePrefixForTokens = autoMode
      ? managed && shouldNumber
        ? expectedPrefix
        : ""
      : actualPrefix;

    if (effectivePrefixForTokens) {
      const tokens = extractActualNumberTokensFromHeading(
        effectivePrefixForTokens,
        block.level
      );
      if (tokens.rawNormalized) validHeadingNumbers.add(tokens.rawNormalized);
      if (tokens.chapterNum !== undefined) {
        validChapters.add(tokens.chapterNum);
        validHeadingNumbers.add(`ch:${tokens.chapterNum}`);
      }
      if (tokens.sectionNum !== undefined) {
        validSections.add(tokens.sectionNum);
        validHeadingNumbers.add(`sec:${tokens.sectionNum}`);
      }
      if (tokens.multiLevelKey) {
        validMultiLevels.add(tokens.multiLevelKey);
        validHeadingNumbers.add(tokens.multiLevelKey);
      }
    }

    if (autoMode && managed && shouldNumber && counters) {
      if (block.level === 1 && counters[0] > 0) {
        validChapters.add(counters[0]);
      } else if (block.level === 2 && counters[0] > 0 && counters[1] > 0) {
        validMultiLevels.add(`${counters[0]}.${counters[1]}`);
        validSections.add(counters[1]);
      } else if (
        block.level === 3 &&
        counters[0] > 0 &&
        counters[1] > 0 &&
        counters[2] > 0
      ) {
        validMultiLevels.add(`${counters[0]}.${counters[1]}.${counters[2]}`);
      } else if (
        block.level === 4 &&
        counters[0] > 0 &&
        counters[1] > 0 &&
        counters[2] > 0 &&
        counters[3] > 0
      ) {
        validMultiLevels.add(
          `${counters[0]}.${counters[1]}.${counters[2]}.${counters[3]}`
        );
      }
    }

    if (!autoMode || !managed || block.numbered === false) continue;

    // In auto-numbering mode, flag residual manual prefixes or leftover numPrefix
    const storedPrefix = block.numPrefix?.trim() ?? "";
    const stripped = stripAutoNumberingPrefix(block.text, block.level, numbering, {
      allowGenericSafe: true,
    });
    const residualPrefix = storedPrefix || (stripped.stripped ? stripped.prefix ?? "" : "");

    if (residualPrefix) {
      issues.push({
        kind: "heading-manual-prefix",
        severity: "warning",
        blockId: block.id,
        message: `自动编号模式下，标题“${block.text}”仍残留手写编号前缀“${residualPrefix}”，可能导致渲染或导出出现双重编号`,
        suggestion: "自动剥离残留的手写编号前缀，仅保留纯语义标题文本",
        autoFixable: true,
        expectedPrefix: shouldNumber ? expectedPrefix : "",
        actualPrefix: residualPrefix,
      });
    }
  }

  // Cross-reference scanning (only when document actually has numbered headings)
  const hasAnyNumberedHeadings =
    validChapters.size > 0 || validMultiLevels.size > 0 || validSections.size > 0;

  if (hasAnyNumberedHeadings) {
    const seenRefsPerBlock = new Set<string>();

    const emitStale = (
      blockId: string,
      refText: string,
      expectedTarget: string
    ) => {
      const dedupKey = `${blockId}::${refText}`;
      if (seenRefsPerBlock.has(dedupKey)) return;
      seenRefsPerBlock.add(dedupKey);
      issues.push({
        kind: "stale-cross-reference",
        severity: "warning",
        blockId,
        message: `正文交叉引用“${refText}”指向的“${expectedTarget}”在当前文档章节中不存在，可能因增删或重排章节已过期`,
        suggestion: "核对文档大纲并更新该处交叉引用的章节编号",
        autoFixable: false,
        referenceText: refText,
      });
    };

    forEachBodyCrossReference(blocks, (blockId, ref) => {
      switch (ref.kind) {
        case "chapter":
          if (validChapters.size > 0 && !validChapters.has(ref.chapNum)) {
            emitStale(blockId, ref.refText, `第${ref.numRaw}章`);
          }
          break;
        case "multi":
          if (
            !validMultiLevels.has(ref.secKey) &&
            (validMultiLevels.size > 0 || validChapters.size > 0)
          ) {
            emitStale(blockId, ref.refText, `${ref.secKey} 节`);
          }
          break;
        case "section":
          if (!validSections.has(ref.secNum) && !validChapters.has(ref.secNum)) {
            emitStale(blockId, ref.refText, `第${ref.numRaw}节`);
          }
          break;
        case "en_multi":
          if (!validMultiLevels.has(ref.secKey)) {
            emitStale(blockId, ref.refText, `${ref.label} ${ref.secKey}`);
          }
          break;
        case "en_chapter":
          if (validChapters.size > 0 && !validChapters.has(ref.num)) {
            emitStale(blockId, ref.refText, `${ref.label} ${ref.num}`);
          }
          break;
        case "en_section":
          if (!validSections.has(ref.num) && !validChapters.has(ref.num)) {
            emitStale(blockId, ref.refText, `${ref.label} ${ref.num}`);
          }
          break;
      }
    });
  }

  return {
    issues,
    expectedPrefixes,
    validHeadingNumbers,
  };
}

export interface ChangedNumberReferenceHit {
  blockId: string;
  referenceText: string;
  headingBlockId: string;
  headingText: string;
  oldPrefix: string;
  newPrefix: string;
  message: string;
  suggestion: string;
}

/**
 * Find body cross-references pointing to headings whose numbers shifted between
 * edits. Accepts either an explicit `HeadingRenumberChange[]` list or before/after
 * `Map<string, string>` heading number maps produced by `computeHeadingNumbers`.
 */
export function findReferencesToChangedNumbers(
  blocks: DocBlock[],
  changes: HeadingRenumberChange[]
): ChangedNumberReferenceHit[];
export function findReferencesToChangedNumbers(
  blocks: DocBlock[],
  prevNumbers: Map<string, string>,
  nextNumbers: Map<string, string>
): ChangedNumberReferenceHit[];
export function findReferencesToChangedNumbers(
  blocks: DocBlock[],
  changesOrPrev: HeadingRenumberChange[] | Map<string, string>,
  nextNumbers?: Map<string, string>
): ChangedNumberReferenceHit[] {
  const changes = Array.isArray(changesOrPrev)
    ? changesOrPrev
    : diffHeadingNumbers(changesOrPrev, nextNumbers ?? new Map(), blocks);

  if (changes.length === 0) return [];

  const shiftedChapters = new Map<number, HeadingRenumberChange>();
  const shiftedSections = new Map<number, HeadingRenumberChange>();
  const shiftedMultiLevels = new Map<string, HeadingRenumberChange>();

  for (const ch of changes) {
    if (!ch.oldPrefix.trim()) continue;
    const lvl = ch.level ?? 1;
    const oldTok = extractActualNumberTokensFromHeading(ch.oldPrefix, lvl);
    const newTok = extractActualNumberTokensFromHeading(ch.newPrefix, lvl);

    if (
      oldTok.chapterNum !== undefined &&
      oldTok.chapterNum !== newTok.chapterNum
    ) {
      shiftedChapters.set(oldTok.chapterNum, ch);
    }
    if (
      oldTok.sectionNum !== undefined &&
      oldTok.sectionNum !== newTok.sectionNum
    ) {
      shiftedSections.set(oldTok.sectionNum, ch);
    }
    if (
      oldTok.multiLevelKey !== undefined &&
      oldTok.multiLevelKey !== newTok.multiLevelKey
    ) {
      shiftedMultiLevels.set(oldTok.multiLevelKey, ch);
    }
  }

  if (
    shiftedChapters.size === 0 &&
    shiftedSections.size === 0 &&
    shiftedMultiLevels.size === 0
  ) {
    return [];
  }

  const hits: ChangedNumberReferenceHit[] = [];
  const seen = new Set<string>();

  const recordHit = (
    blockId: string,
    referenceText: string,
    change: HeadingRenumberChange
  ) => {
    const key = `${blockId}::${referenceText}::${change.blockId}`;
    if (seen.has(key)) return;
    seen.add(key);
    const oldP = change.oldPrefix.trim();
    const newP = change.newPrefix.trim() || "(无编号)";
    hits.push({
      blockId,
      referenceText,
      headingBlockId: change.blockId,
      headingText: change.text,
      oldPrefix: change.oldPrefix,
      newPrefix: change.newPrefix,
      message: `正文交叉引用“${referenceText}”对应的原标题“${oldP} ${change.text}”已重排为“${newP} ${change.text}”，请确认引用是否需要同步更新`,
      suggestion: `将“${referenceText}”核对更新为新编号“${newP}”`,
    });
  };

  forEachBodyCrossReference(blocks, (blockId, ref) => {
    switch (ref.kind) {
      case "chapter": {
        const ch = shiftedChapters.get(ref.chapNum);
        if (ch) recordHit(blockId, ref.refText, ch);
        break;
      }
      case "multi":
      case "en_multi": {
        const ch = shiftedMultiLevels.get(ref.secKey);
        if (ch) recordHit(blockId, ref.refText, ch);
        break;
      }
      case "section": {
        const ch = shiftedSections.get(ref.secNum);
        if (ch) recordHit(blockId, ref.refText, ch);
        break;
      }
      case "en_chapter": {
        const ch = shiftedChapters.get(ref.num);
        if (ch) recordHit(blockId, ref.refText, ch);
        break;
      }
      case "en_section": {
        const ch =
          shiftedSections.get(ref.num) ?? shiftedChapters.get(ref.num);
        if (ch) recordHit(blockId, ref.refText, ch);
        break;
      }
    }
  });

  return hits;
}
