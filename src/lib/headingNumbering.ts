import type { DocBlock, HeadingRenumberChange } from "../types/document";
import type { HeadingNumbering } from "../types/style";
import { formatHeadingNumberByPattern } from "./styleCssMapper";

type HeadingBlock = Extract<DocBlock, { type: "heading" }>;

/**
 * Typical non-numbered H1 headings in Chinese & English academic, government, and business documents.
 * Headings matching this regex (at level 1, unless `numbered === true`) are skipped during
 * deterministic numbering and compliance checking.
 */
export const NON_NUMBERED_HEADING_RE =
  /^(?:(?:中英文|中文|英文|内容)?摘\s*要|Abstract|Executive\s+Summary|目\s*录|(?:Table\s+of\s+)?Contents|参\s*考\s*文\s*献|References|Bibliography|致\s*谢|鸣\s*谢|谢\s*辞|Acknowledg(?:e)?ments?|前\s*言|序\s*言|Preface|Foreword|引\s*言|后\s*记|附\s*录(?:\s*[A-Za-z\d一二三四五六七八九十]+)?(?:\s*[:：].*)?|Appendix(?:\s+[A-Za-z\d]+)?(?:\s*[:：].*)?|附\s*件(?:\s*\d+)?(?:\s*[:：].*)?)$/i;

const OPTIONAL_INTRO_HEADING_RE = /^引\s*言$/;

const ZH_NUM_CLASS = "[一二三四五六七八九十百零]";

/**
 * Measure words / classifiers / time units that frequently follow a bare number in Chinese prose
 * (e.g. "2024年工作总结", "3 大核心优势", "2 个关键问题", "3.5亿元投资").
 */
const AMBIGUOUS_AFTER_SPACE_NUMBER_RE =
  /^(?:周年|年度|年|月|日|天|周|岁|季度|阶段|大|个|项|类|种|步|次|条|点|方面|倍|万|亿|元|名|位|家|套|台|强|版|版本|时代|G\b|GB\b|MB\b|TB\b|%|％)/i;

const DECIMAL_UNIT_AFTER_MULTILEVEL_RE =
  /^(?:版|版本|时代|亿|万|元|倍|%|％|G(?![a-z])|GB\b|MB\b|TB\b|年|月|日|米|公里|吨|千瓦|万千瓦|度)/i;

const CHINESE_DIGIT_MAP: Record<string, number> = {
  零: 0,
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
};

/** Parse common Chinese numerals (1..999) into an integer; returns `null` if invalid. */
export function parseChineseNumeral(input: string): number | null {
  const s = input.trim();
  if (!s) return null;
  if (/^\d+$/.test(s)) {
    const n = Number(s);
    return Number.isSafeInteger(n) && n > 0 ? n : null;
  }

  let total = 0;
  let current = 0;
  let sawValid = false;

  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch in CHINESE_DIGIT_MAP) {
      current = CHINESE_DIGIT_MAP[ch];
      sawValid = true;
    } else if (ch === "十") {
      total += (current === 0 ? 1 : current) * 10;
      current = 0;
      sawValid = true;
    } else if (ch === "百") {
      if (current === 0) return null;
      total += current * 100;
      current = 0;
      sawValid = true;
    } else {
      return null;
    }
  }
  total += current;
  return sawValid && total > 0 ? total : null;
}

export interface SplitHeadingPrefixResult {
  numPrefix: string;
  text: string;
  matched: boolean;
  ambiguous?: boolean;
  warning?: string;
}

function escapeRegexLiteral(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function getPatternForLevel(
  level: 1 | 2 | 3 | 4,
  numbering: HeadingNumbering
): string {
  switch (level) {
    case 1:
      return numbering.h1Pattern;
    case 2:
      return numbering.h2Pattern;
    case 3:
      return numbering.h3Pattern;
    case 4:
      return numbering.h4Pattern;
  }
}

interface CompiledPatternSpec {
  regex: RegExp;
  isBareSpaceNumber: boolean;
  isMultiLevelArabic: boolean;
}

/**
 * Compile a template pattern like "第{zh1}章 ", "{zh1}、", "（{zh2}）", "{n1}.{n2} ", "{n1} "
 * into a strict anchored prefix RegExp that refuses 4-digit years and prose false positives.
 */
function compileTemplatePatternRegex(pattern: string): CompiledPatternSpec | null {
  const trimmedRight = pattern.replace(/\s+$/, "");
  if (!trimmedRight) return null;

  const hasTrailingSpace = /\s+$/.test(pattern);
  const tokenRe = /\{(n[1-4]|zh[1-4])\}/g;

  let regexStr = "^(";
  let lastIndex = 0;
  let tokenCount = 0;
  let arabicTokenCount = 0;
  let lastWasToken = false;
  let hasPunctDelimiterAfterLastToken = false;

  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(trimmedRight)) !== null) {
    const literal = trimmedRight.slice(lastIndex, m.index);
    if (literal) {
      regexStr += buildLiteralPattern(literal);
    }
    const tokenName = m[1];
    tokenCount++;
    if (tokenName.startsWith("n")) {
      arabicTokenCount++;
      // Strictly 1..999 (never 4-digit years like 2024, never leading zeros like 03)
      regexStr += "[1-9]\\d{0,2}";
    } else {
      regexStr += `${ZH_NUM_CLASS}{1,6}`;
    }
    lastIndex = m.index + m[0].length;
    lastWasToken = true;
  }

  if (tokenCount === 0) return null;

  const trailingLiteral = trimmedRight.slice(lastIndex);
  if (trailingLiteral) {
    regexStr += buildLiteralPattern(trailingLiteral);
    lastWasToken = false;
    hasPunctDelimiterAfterLastToken = true;
  }

  // If the pattern ends with an arabic dot-separated sequence like "{n1}.{n2}",
  // prevent matching a prefix of a deeper sequence like "1.2.3" (no trailing ".digit")
  const isMultiLevelArabic =
    arabicTokenCount >= 2 && /\{n\d\}\.\{n\d\}/.test(trimmedRight);
  const isBareSpaceNumber =
    tokenCount === 1 &&
    arabicTokenCount === 1 &&
    !hasPunctDelimiterAfterLastToken &&
    trimmedRight.startsWith("{n") &&
    hasTrailingSpace;

  if (trimmedRight.endsWith(".")) {
    // Prevent "3.5亿元" from matching "{n1}." as "3." + "5亿元"
    regexStr += "(?!\\d)";
  } else if (isMultiLevelArabic && lastWasToken) {
    regexStr += "(?!\\.\\d)";
  }

  if (hasTrailingSpace) {
    if (lastWasToken) {
      // Bare token before space (e.g. "{n1} " or "{n1}.{n2} "):
      // For single bare number "{n1} ", require mandatory whitespace!
      if (isBareSpaceNumber) {
        regexStr += "\\s+";
      } else if (isMultiLevelArabic) {
        // Multi-level like "1.1 核心" or "1.1核心" (when followed by CJK, guarded below)
        regexStr += "(?:\\s+|(?![\\d.])(?=[\\u4e00-\\u9fff]))";
      } else {
        regexStr += "\\s+";
      }
    } else {
      // Ended with explicit punctuation/noun like "章", ".", "、" -> trailing space optional
      regexStr += "\\s*";
    }
  } else if (hasPunctDelimiterAfterLastToken) {
    // Allow optional trailing whitespace after "、" / "）" / "."
    regexStr += "\\s*";
  }

  regexStr += ")";
  return {
    regex: new RegExp(regexStr),
    isBareSpaceNumber,
    isMultiLevelArabic,
  };
}

function buildLiteralPattern(literal: string): string {
  let out = "";
  for (const ch of literal) {
    if (ch === "（" || ch === "(") {
      out += "[（(]";
    } else if (ch === "）" || ch === ")") {
      out += "[）)]";
    } else if (ch === "." || ch === "．") {
      out += "[.．]";
    } else if (/\s/.test(ch)) {
      out += "\\s+";
    } else {
      out += escapeRegexLiteral(ch);
    }
  }
  return out;
}

const GENERIC_SAFE_PATTERNS: {
  regex: RegExp;
  isMultiLevelArabic?: boolean;
}[] = [
  // 第X章 / 第X节 / 第X篇 / 第X编 (explicitly EXCLUDING 阶段/步/季度/批/名/次!)
  {
    regex: new RegExp(
      `^(第(?:${ZH_NUM_CLASS}{1,6}|[1-9]\\d{0,2})[章节篇编]\\s*)`
    ),
  },
  // （一） / (一) / （1） / (1)
  {
    regex: new RegExp(
      `^([（(](?:${ZH_NUM_CLASS}{1,6}|[1-9]\\d{0,2})[）)]\\s*)`
    ),
  },
  // 一、 / 十二、 / 一. (mandatory delimiter -> never matches "一带一路建设"!)
  {
    regex: new RegExp(`^(${ZH_NUM_CLASS}{1,6}[、．.]\\s*)`),
  },
  // Multi-level arabic: 1.1 / 1.2.3 / 1.2.3.4 (1..999 segments, no leading zero, no 4-digit year)
  {
    regex:
      /^([1-9]\d{0,2}(?:\.[1-9]\d{0,2}){1,3}(?!\.\d)(?:\s+|(?![\d.])(?=[\u4e00-\u9fff])))/,
    isMultiLevelArabic: true,
  },
  // Single arabic with explicit delimiter: "1. " / "1." / "1、" (not followed by digit -> never splits "3.5亿元")
  {
    regex: /^([1-9]\d{0,2}[、．.](?!\d)\s*)/,
  },
];

// Ambiguous leading patterns that should NOT be split but may warrant a warning
const AMBIGUOUS_YEAR_OR_SPACE_ZH_RE = new RegExp(
  `^(?:(?:19|20)\\d{2}\\s+|${ZH_NUM_CLASS}{1,4}\\s+)`
);

/**
 * Strictly split a leading `<num>` prefix from raw heading text according to the
 * active template's numbering contract and safe structural heading conventions.
 *
 * Designed to avoid false-splitting ordinary phrases like:
 * - "2024年工作总结"
 * - "一带一路建设"
 * - "第一阶段目标"
 * - "3.5亿元投资计划"
 */
export function splitHeadingNumPrefix(
  rawText: string,
  level: 1 | 2 | 3 | 4,
  numbering: HeadingNumbering
): SplitHeadingPrefixResult {
  const trimmedStart = rawText.trimStart();
  if (!trimmedStart) {
    return { numPrefix: "", text: rawText, matched: false };
  }

  // 1. Try current template's explicit pattern for this level first
  const levelPattern = getPatternForLevel(level, numbering);
  const compiled = compileTemplatePatternRegex(levelPattern);
  if (compiled) {
    const m = trimmedStart.match(compiled.regex);
    if (m) {
      const prefix = m[1];
      const rest = trimmedStart.slice(prefix.length);
      if (rest.trim().length > 0) {
        if (
          compiled.isBareSpaceNumber &&
          AMBIGUOUS_AFTER_SPACE_NUMBER_RE.test(rest)
        ) {
          return {
            numPrefix: "",
            text: rawText,
            matched: false,
            ambiguous: true,
            warning: `标题“${trimmedStart}”开头疑似数量词/年份，未自动拆分为编号前缀`,
          };
        }
        if (
          compiled.isMultiLevelArabic &&
          !/\s$/.test(prefix) &&
          DECIMAL_UNIT_AFTER_MULTILEVEL_RE.test(rest)
        ) {
          return {
            numPrefix: "",
            text: rawText,
            matched: false,
            ambiguous: true,
            warning: `标题“${trimmedStart}”开头疑似小数/版本号，未自动拆分为编号前缀`,
          };
        }
        return {
          numPrefix: prefix,
          text: rest,
          matched: true,
        };
      }
    }
  }

  // 2. Fallback to strict structural numbering patterns (e.g. when switching templates or pasting)
  for (const candidate of GENERIC_SAFE_PATTERNS) {
    const m = trimmedStart.match(candidate.regex);
    if (!m) continue;
    const prefix = m[1];
    const rest = trimmedStart.slice(prefix.length);
    if (rest.trim().length === 0) continue;

    if (
      candidate.isMultiLevelArabic &&
      !/\s$/.test(prefix) &&
      DECIMAL_UNIT_AFTER_MULTILEVEL_RE.test(rest)
    ) {
      return {
        numPrefix: "",
        text: rawText,
        matched: false,
        ambiguous: true,
        warning: `标题“${trimmedStart}”开头疑似小数/版本号，未自动拆分为编号前缀`,
      };
    }

    return {
      numPrefix: prefix,
      text: rest,
      matched: true,
    };
  }

  // 3. Check for ambiguous cases (e.g. "一 总体思路" without `、`, or "2024 年度计划")
  if (AMBIGUOUS_YEAR_OR_SPACE_ZH_RE.test(trimmedStart)) {
    const isFourDigitYear = /^(?:19|20)\d{2}\s+/.test(trimmedStart);
    if (!isFourDigitYear) {
      return {
        numPrefix: "",
        text: rawText,
        matched: false,
        ambiguous: true,
        warning: `标题“${trimmedStart}”开头存在歧义序号格式，已保留为纯文本`,
      };
    }
  }

  return { numPrefix: "", text: rawText, matched: false };
}

interface HeadingPlanEntry {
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
function computeHeadingNumberingPlan(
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
      const split = splitHeadingNumPrefix(b.text, b.level, numbering);
      if (split.matched) {
        actualPrefix = split.numPrefix;
        cleanText = split.text;
      }
    }

    const trimmedClean = cleanText.trim();
    let shouldNumber: boolean;
    if (b.numbered === false) {
      shouldNumber = false;
      if (b.level === 1) inUnnumberedH1 = true;
    } else if (b.numbered === true) {
      shouldNumber = true;
      if (b.level === 1) inUnnumberedH1 = false;
    } else if (b.level === 1 && NON_NUMBERED_HEADING_RE.test(trimmedClean)) {
      // Optional "引言": if the author already gave it an explicit prefix, respect numbering
      if (OPTIONAL_INTRO_HEADING_RE.test(trimmedClean) && actualPrefix.length > 0) {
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

    const updated: HeadingBlock = {
      ...b,
      text: targetText,
    };
    if (targetPrefix) {
      updated.numPrefix = targetPrefix;
    } else {
      delete updated.numPrefix;
    }
    return updated;
  });

  return { blocks: nextBlocks, changes };
}

export interface HeadingComplianceIssue {
  kind: "heading-numbering-mismatch" | "stale-cross-reference";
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
    default:
      return null;
  }
}

function isExternalLawOrBookReference(text: string, matchStart: number): boolean {
  // Ignore citations preceded closely by 《...》 (e.g., "见《合同法》第五章")
  const windowStart = Math.max(0, matchStart - 24);
  const before = text.slice(windowStart, matchStart);
  return /《[^》]{1,20}》\s*$/.test(before);
}

/**
 * Check all headings against the template's multi-level numbering rules and
 * detect potentially stale chapter/section cross-references in body content.
 *
 * - When `numbering.enabled === false`, heading prefix compliance checks are skipped
 *   (no-op), while body cross-reference validation still runs when numbered headings exist.
 * - Heading levels whose template pattern is empty (`""`) are unmanaged and never flagged.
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

  const checkPatterns = Boolean(numbering.enabled);

  for (const entry of plan) {
    const {
      block,
      managed,
      shouldNumber,
      cleanText,
      actualPrefix,
      expectedPrefix,
      counters,
    } = entry;

    if (checkPatterns && managed && shouldNumber && expectedPrefix) {
      expectedPrefixes.set(block.id, expectedPrefix);
    }

    // Collect currently present heading numbers for cross-reference validation
    if (actualPrefix) {
      const tokens = extractActualNumberTokensFromHeading(
        actualPrefix,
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
    } else if (checkPatterns && managed && shouldNumber && counters) {
      // Also record structural counter for managed headings that haven't been prefixed yet
      if (block.level === 1 && counters[0] > 0) {
        validChapters.add(counters[0]);
      } else if (block.level === 2 && counters[0] > 0 && counters[1] > 0) {
        validMultiLevels.add(`${counters[0]}.${counters[1]}`);
        validSections.add(counters[1]);
      } else if (block.level === 3 && counters[0] > 0 && counters[1] > 0 && counters[2] > 0) {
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

    if (!checkPatterns || !managed) continue;

    // Compliance check: mismatch in prefix or unsplit legacy prefix
    const storedPrefix = block.numPrefix ?? "";
    const hasMismatch =
      shouldNumber
        ? storedPrefix !== expectedPrefix || block.text !== cleanText
        : storedPrefix.length > 0;

    if (hasMismatch) {
      const displayTitle = `${actualPrefix}${cleanText}`;
      const detail =
        !shouldNumber
          ? `非编号标题“${displayTitle}”不应带有编号前缀“${storedPrefix}”`
          : !actualPrefix
          ? `标题“${cleanText}”缺少符合模板规范的编号前缀（期望“${expectedPrefix}”）`
          : actualPrefix !== expectedPrefix
          ? `标题“${displayTitle}”编号与模板规范或序号顺序不符（当前为“${actualPrefix}”，期望为“${expectedPrefix}”）`
          : `标题“${displayTitle}”的编号前缀未结构化存储为 <num>（建议规范化为“${expectedPrefix}”）`;

      issues.push({
        kind: "heading-numbering-mismatch",
        severity: "warning",
        blockId: block.id,
        message: detail,
        suggestion: shouldNumber
          ? `一键确定性重排标题编号为“${expectedPrefix}”`
          : "清除该非编号标题的编号前缀",
        autoFixable: true,
        expectedPrefix,
        actualPrefix,
      });
    }
  }

  // Cross-reference scanning (only when document actually has numbered headings)
  const hasAnyNumberedHeadings =
    validChapters.size > 0 || validMultiLevels.size > 0 || validSections.size > 0;

  if (hasAnyNumberedHeadings) {
    const seenRefsPerBlock = new Set<string>();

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

      const emitStale = (refText: string, expectedTarget: string) => {
        const dedupKey = `${b.id}::${refText}`;
        if (seenRefsPerBlock.has(dedupKey)) return;
        seenRefsPerBlock.add(dedupKey);
        issues.push({
          kind: "stale-cross-reference",
          severity: "warning",
          blockId: b.id,
          message: `正文交叉引用“${refText}”指向的“${expectedTarget}”在当前文档章节中不存在，可能因增删或重排章节已过期`,
          suggestion: "核对文档大纲并更新该处交叉引用的章节编号",
          autoFixable: false,
          referenceText: refText,
        });
      };

      // 1. Chinese chapter references: 见第五章 / 第三章所述
      chapterRefRe.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = chapterRefRe.exec(text)) !== null) {
        if (isExternalLawOrBookReference(text, m.index)) continue;
        const numRaw = m[1] ?? m[2];
        const chapNum = parseChineseNumeral(numRaw);
        if (chapNum !== null && validChapters.size > 0 && !validChapters.has(chapNum)) {
          emitStale(m[0].trim(), `第${numRaw}章`);
        }
      }

      // 2. Multi-level section references: 见2.3节 / 参见 3.1.2
      multiSecRefRe.lastIndex = 0;
      while ((m = multiSecRefRe.exec(text)) !== null) {
        if (isExternalLawOrBookReference(text, m.index)) continue;
        const secKey = m[1] ?? m[2] ?? m[3];
        // Ignore likely version numbers if there are no multi-level headings at all
        if (
          secKey &&
          !validMultiLevels.has(secKey) &&
          (validMultiLevels.size > 0 || validChapters.size > 0)
        ) {
          emitStale(m[0].trim(), `${secKey} 节`);
        }
      }

      // 3. Single Chinese section reference: 见第五节
      singleSecRefRe.lastIndex = 0;
      while ((m = singleSecRefRe.exec(text)) !== null) {
        if (isExternalLawOrBookReference(text, m.index)) continue;
        const numRaw = m[1];
        const secNum = parseChineseNumeral(numRaw);
        if (
          secNum !== null &&
          !validSections.has(secNum) &&
          !validChapters.has(secNum)
        ) {
          emitStale(m[0].trim(), `第${numRaw}节`);
        }
      }

      // 4. English references: see Chapter 5 / see Section 2.4
      enRefRe.lastIndex = 0;
      while ((m = enRefRe.exec(text)) !== null) {
        const kind = m[1].toLowerCase();
        const refNum = m[2];
        if (refNum.includes(".")) {
          if (!validMultiLevels.has(refNum)) {
            emitStale(m[0].trim(), `${m[1]} ${refNum}`);
          }
        } else {
          const n = Number(refNum);
          if (kind.startsWith("chap")) {
            if (validChapters.size > 0 && !validChapters.has(n)) {
              emitStale(m[0].trim(), `${m[1]} ${refNum}`);
            }
          } else if (!validSections.has(n) && !validChapters.has(n)) {
            emitStale(m[0].trim(), `${m[1]} ${refNum}`);
          }
        }
      }
    }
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
 * After `renumberDocumentHeadings` shifts heading numbers (e.g. Chapter 2 -> Chapter 3),
 * body references like "见第二章" may still point to an *existing* chapter number that now
 * refers to a different chapter! This helper finds all body cross-references that matched
 * a heading's old number whose numeric value shifted, so Wave 2 UI can alert the user.
 */
export function findReferencesToChangedNumbers(
  blocks: DocBlock[],
  changes: HeadingRenumberChange[]
): ChangedNumberReferenceHit[] {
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

  for (const b of blocks) {
    const text = extractBlockBodyText(b);
    if (!text) continue;

    chapterRefRe.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = chapterRefRe.exec(text)) !== null) {
      if (isExternalLawOrBookReference(text, m.index)) continue;
      const chapNum = parseChineseNumeral(m[1] ?? m[2]);
      if (chapNum !== null) {
        const ch = shiftedChapters.get(chapNum);
        if (ch) recordHit(b.id, m[0].trim(), ch);
      }
    }

    multiSecRefRe.lastIndex = 0;
    while ((m = multiSecRefRe.exec(text)) !== null) {
      if (isExternalLawOrBookReference(text, m.index)) continue;
      const secKey = m[1] ?? m[2] ?? m[3];
      if (secKey) {
        const ch = shiftedMultiLevels.get(secKey);
        if (ch) recordHit(b.id, m[0].trim(), ch);
      }
    }

    singleSecRefRe.lastIndex = 0;
    while ((m = singleSecRefRe.exec(text)) !== null) {
      if (isExternalLawOrBookReference(text, m.index)) continue;
      const secNum = parseChineseNumeral(m[1]);
      if (secNum !== null) {
        const ch = shiftedSections.get(secNum);
        if (ch) recordHit(b.id, m[0].trim(), ch);
      }
    }

    enRefRe.lastIndex = 0;
    while ((m = enRefRe.exec(text)) !== null) {
      const kind = m[1].toLowerCase();
      const refNum = m[2];
      if (refNum.includes(".")) {
        const ch = shiftedMultiLevels.get(refNum);
        if (ch) recordHit(b.id, m[0].trim(), ch);
      } else {
        const n = Number(refNum);
        const ch = kind.startsWith("chap")
          ? shiftedChapters.get(n)
          : shiftedSections.get(n) ?? shiftedChapters.get(n);
        if (ch) recordHit(b.id, m[0].trim(), ch);
      }
    }
  }

  return hits;
}
