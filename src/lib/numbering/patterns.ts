import type { HeadingNumbering } from "../../types/style";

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

export const OPTIONAL_INTRO_HEADING_RE = /^引\s*言$/;

export const ZH_NUM_CLASS = "[一二三四五六七八九十百零]";

/**
 * Measure words / classifiers / time units that frequently follow a bare number in Chinese prose
 * (e.g. "2024年工作总结", "3 大核心优势", "2 个关键问题", "3.5亿元投资").
 */
const AMBIGUOUS_AFTER_SPACE_NUMBER_RE =
  /^(?:周年|年度|年|月|日|天|周|岁|季度|阶段|大|个|项(?!目)|类|种|步|次|条|点|方面|倍|万|亿|元|名|位|家|套|台|强|版|版本|时代|G\b|GB\b|MB\b|TB\b|%|％)/i;

const DECIMAL_UNIT_AFTER_MULTILEVEL_RE =
  /^(?:版|版本|时代|亿|万|元|倍|%|％|G(?![a-z])|GB\b|MB\b|TB\b|年|月|日|米|公里|吨|千瓦|万千瓦|度)/i;

const STRICT_NUMERIC_UNIT_RE = /^(?:亿元|万元|亿|万|元|%|％|倍)/i;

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

export function getPatternForLevel(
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
