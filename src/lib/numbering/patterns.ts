import type { DocBlock, HeadingRenumberChange } from "../../types/document";
import type { HeadingNumbering } from "../../types/style";

type HeadingBlock = Extract<DocBlock, { type: "heading" }>;

export function toChineseNumeral(num: number): string {
  if (num <= 0) return "零";
  const digits = ["", "一", "二", "三", "四", "五", "六", "七", "八", "九"];
  if (num <= 9) return digits[num];
  if (num < 20) return `十${digits[num - 10]}`;
  if (num < 100) {
    const tens = Math.floor(num / 10);
    const ones = num % 10;
    return `${digits[tens]}十${digits[ones]}`;
  }
  if (num < 1000) {
    const h = Math.floor(num / 100);
    const rem = num % 100;
    if (rem === 0) return `${digits[h]}百`;
    const tens = Math.floor(rem / 10);
    const ones = rem % 10;
    if (tens === 0) return `${digits[h]}百零${digits[ones]}`;
    return `${digits[h]}百${digits[tens]}十${digits[ones]}`;
  }
  return String(num);
}

/**
 * Format a heading number prefix using the template's numbering pattern contract.
 * Evaluates patterns regardless of `numbering.enabled`, respecting `numbering.suffix`
 * (`"space"` appends a single trailing space if missing; `"none"` strips trailing space).
 */
export function formatHeadingNumberByPattern(
  level: 1 | 2 | 3 | 4,
  counters: [number, number, number, number],
  numbering: HeadingNumbering
): string {
  const pattern =
    level === 1
      ? numbering.h1Pattern
      : level === 2
      ? numbering.h2Pattern
      : level === 3
      ? numbering.h3Pattern
      : numbering.h4Pattern;

  if (!pattern.trim()) return "";

  const formatted = pattern
    .replaceAll("{n1}", String(counters[0]))
    .replaceAll("{n2}", String(counters[1]))
    .replaceAll("{n3}", String(counters[2]))
    .replaceAll("{n4}", String(counters[3]))
    .replaceAll("{zh1}", toChineseNumeral(counters[0]))
    .replaceAll("{zh2}", toChineseNumeral(counters[1]))
    .replaceAll("{zh3}", toChineseNumeral(counters[2]))
    .replaceAll("{zh4}", toChineseNumeral(counters[3]));

  if (numbering.suffix === "space") {
    return `${formatted.replace(/[ \t]+$/, "")} `;
  }
  if (numbering.suffix === "none") {
    return formatted.replace(/[ \t]+$/, "");
  }
  return formatted;
}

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
  /^(?:周年|年度|年|月|日|天|周|岁|季度|阶段|大|个|项(?!目)|类|种|步|次|条|点|方面|倍|万|亿|元|名|位|家|套|台|强|版|版本|时代|G\b|GB\b|MB\b|TB\b|%|％)/i;

const DECIMAL_UNIT_AFTER_MULTILEVEL_RE =
  /^(?:版|版本|时代|亿|万|元|倍|%|％|G(?![a-z])|GB\b|MB\b|TB\b|年|月|日|米|公里|吨|千瓦|万千瓦|度)/i;

const STRICT_NUMERIC_UNIT_RE = /^(?:亿元|万元|亿|万|元|%|％|倍)/i;

function matchesConfiguredUnnumberedTitle(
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

function normalizePatternWithSuffix(
  rawPattern: string,
  suffix?: "none" | "space"
): string {
  if (!rawPattern.trim()) return "";
  if (suffix === "space") {
    return `${rawPattern.replace(/[ \t]+$/, "")} `;
  }
  if (suffix === "none") {
    return rawPattern.replace(/[ \t]+$/, "");
  }
  return rawPattern;
}

/**
 * Compile a template pattern like "第{zh1}章 ", "{zh1}、", "（{zh2}）", "{n1}.{n2} ", "{n1} "
 * into a strict anchored prefix RegExp that refuses 4-digit years and prose false positives.
 */
function compileTemplatePatternRegex(
  rawPattern: string,
  suffix?: "none" | "space"
): CompiledPatternSpec | null {
  const pattern = normalizePatternWithSuffix(rawPattern, suffix);
  const trimmedRight = pattern.replace(/\s+$/, "");
  if (!trimmedRight) return null;

  const hasTrailingSpace = /\s+$/.test(pattern);
  const tokenRe = /\{(n[1-4]|zh[1-4])\}/g;

  let regexStr = "^(";
  let lastIndex = 0;
  let tokenCount = 0;
  let arabicTokenCount = 0;
  let hasLeadingLiteral = false;
  let lastTokenKind: "arabic" | "zh" | null = null;
  let lastWasToken = false;
  let hasPunctDelimiterAfterLastToken = false;

  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(trimmedRight)) !== null) {
    const literal = trimmedRight.slice(lastIndex, m.index);
    if (literal) {
      if (tokenCount === 0) hasLeadingLiteral = true;
      regexStr += buildLiteralPattern(literal);
    }
    const tokenName = m[1];
    tokenCount++;
    if (tokenName.startsWith("n")) {
      arabicTokenCount++;
      lastTokenKind = "arabic";
      // Strictly 1..999 (never 4-digit years like 2024, never leading zeros like 03)
      regexStr += "[1-9]\\d{0,2}";
    } else {
      lastTokenKind = "zh";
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
  // prevent matching a prefix of a deeper sequence like "1.2.3" or mid-number like "1.2026"
  const isMultiLevelArabic =
    arabicTokenCount >= 2 && /\{n\d\}\.\{n\d\}/.test(trimmedRight);
  const isBareSpaceNumber =
    tokenCount === 1 &&
    arabicTokenCount === 1 &&
    !hasLeadingLiteral &&
    !hasPunctDelimiterAfterLastToken;

  if (trimmedRight.endsWith(".")) {
    // Prevent "3.5亿元" from matching "{n1}." as "3." + "5亿元"
    regexStr += "(?!\\d)";
  } else if (isMultiLevelArabic && lastWasToken) {
    regexStr += "(?![\\d.])";
  } else if (lastWasToken && lastTokenKind === "arabic") {
    // Prevent splitting 4-digit years like "2026年" as "202" + "6年"
    regexStr += "(?!\\d)";
  }

  if (lastWasToken) {
    // Bare token at end (e.g. "{n1}", "{n1} ", "{zh1}", "{n1}.{n2}"):
    // never match mid-word prose like "2026年", "3大优势", or "一带一路".
    if (isMultiLevelArabic) {
      // Multi-level like "1.1 核心" or "1.1核心" (when followed by CJK, guarded below)
      regexStr += "(?:\\s+|(?![\\d.])(?=[\\u4e00-\\u9fff]))";
    } else {
      regexStr += "\\s+";
    }
  } else if (hasPunctDelimiterAfterLastToken) {
    // Ended with explicit punctuation/noun like "章", ".", "、" -> trailing space optional
    regexStr += "\\s*";
  } else if (hasTrailingSpace) {
    regexStr += "\\s+";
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

function tryMatchCompiledPattern(
  trimmedStart: string,
  rawText: string,
  compiled: CompiledPatternSpec
): SplitHeadingPrefixResult | null {
  const m = trimmedStart.match(compiled.regex);
  if (!m) return null;
  const prefix = m[1];
  const rest = trimmedStart.slice(prefix.length);
  if (rest.trim().length === 0) return null;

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
    ((!/\s$/.test(prefix) && DECIMAL_UNIT_AFTER_MULTILEVEL_RE.test(rest)) ||
      STRICT_NUMERIC_UNIT_RE.test(rest))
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

function tryMatchGenericSafePatterns(
  trimmedStart: string,
  rawText: string
): SplitHeadingPrefixResult | null {
  for (const candidate of GENERIC_SAFE_PATTERNS) {
    const m = trimmedStart.match(candidate.regex);
    if (!m) continue;
    const prefix = m[1];
    const rest = trimmedStart.slice(prefix.length);
    if (rest.trim().length === 0) continue;

    if (
      candidate.isMultiLevelArabic &&
      ((!/\s$/.test(prefix) && DECIMAL_UNIT_AFTER_MULTILEVEL_RE.test(rest)) ||
        STRICT_NUMERIC_UNIT_RE.test(rest))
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
  return null;
}

export interface StripAutoNumberingPrefixResult {
  stripped: boolean;
  prefix?: string;
  text: string;
}

export function isHeadingLevelManaged(
  level: 1 | 2 | 3 | 4,
  numbering: HeadingNumbering
): boolean {
  return getPatternForLevel(level, numbering).trim().length > 0;
}

/**
 * Strip a handwritten numbering prefix when automatic numbering is enabled (`numbering.enabled === true`).
 * - Returns `{ stripped: false, text }` immediately when `numbering.enabled !== true` or when
 *   `level` is unmanaged (its pattern in `numbering` is empty).
 * - Prioritizes the current level's pattern and other level patterns from `numbering`.
 * - When `opts?.allowGenericSafe` is `true`, falls back to `GENERIC_SAFE_PATTERNS` while
 *   strictly protecting years/decimals/phrases like "2026年", "3.5亿元", "一带一路", "第一阶段".
 */
export function stripAutoNumberingPrefix(
  text: string,
  level: 1 | 2 | 3 | 4,
  numbering: HeadingNumbering,
  opts?: { allowGenericSafe?: boolean }
): StripAutoNumberingPrefixResult {
  if (!numbering.enabled || !isHeadingLevelManaged(level, numbering)) {
    return { stripped: false, text };
  }
  const trimmedStart = text.trimStart();
  if (!trimmedStart) {
    return { stripped: false, text };
  }

  const levelsToTry: (1 | 2 | 3 | 4)[] = [
    level,
    ...([1, 2, 3, 4] as const).filter((l) => l !== level),
  ];

  for (const lvl of levelsToTry) {
    const compiled = compileTemplatePatternRegex(
      getPatternForLevel(lvl, numbering),
      numbering.suffix
    );
    if (!compiled) continue;
    const res = tryMatchCompiledPattern(trimmedStart, text, compiled);
    if (res?.matched) {
      return { stripped: true, prefix: res.numPrefix, text: res.text };
    }
    if (res?.ambiguous) {
      return { stripped: false, text };
    }
  }

  if (opts?.allowGenericSafe) {
    const genericRes = tryMatchGenericSafePatterns(trimmedStart, text);
    if (genericRes?.matched) {
      return {
        stripped: true,
        prefix: genericRes.numPrefix,
        text: genericRes.text,
      };
    }
  }

  return { stripped: false, text };
}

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
  const compiled = compileTemplatePatternRegex(levelPattern, numbering.suffix);
  if (compiled) {
    const res = tryMatchCompiledPattern(trimmedStart, rawText, compiled);
    if (res) return res;
  }

  // 2. Fallback to strict structural numbering patterns (e.g. when switching templates or pasting)
  const genericRes = tryMatchGenericSafePatterns(trimmedStart, rawText);
  if (genericRes) return genericRes;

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
