import { withHeadingPrefix } from "../headingRuns";
import type { DocBlock } from "../../types/document";
import type {
  HeadingNumbering,
  HeadingNumberingSchemeId,
} from "../../types/style";
import {
  isHeadingLevelManaged,
  stripAutoNumberingPrefix,
} from "./patterns";
import {
  type ComputedHeadingDisplay,
  computeHeadingDisplay,
  isUnnumberedHeadingTitle,
} from "./planner";

export interface NumberingPresetScheme {
  id: HeadingNumberingSchemeId;
  label: string;
  preview: string;
  apply?: Pick<
    HeadingNumbering,
    | "enabled"
    | "schemeId"
    | "h1Pattern"
    | "h2Pattern"
    | "h3Pattern"
    | "h4Pattern"
    | "suffix"
  >;
}

export const NUMBERING_PRESET_SCHEMES: readonly NumberingPresetScheme[] = [
  {
    id: "none",
    label: "无编号",
    preview: "自由标题 · 不自动编号",
  },
  {
    id: "gov",
    label: "公文体",
    preview: "一、（一）1.（1）",
    apply: {
      enabled: true,
      schemeId: "gov",
      h1Pattern: "{zh1}、",
      h2Pattern: "（{zh2}）",
      h3Pattern: "{n3}.",
      h4Pattern: "（{n4}）",
      suffix: "none",
    },
  },
  {
    id: "academic",
    label: "学术体",
    preview: "1 / 1.1 / 1.1.1 / 1.1.1.1",
    apply: {
      enabled: true,
      schemeId: "academic",
      h1Pattern: "{n1} ",
      h2Pattern: "{n1}.{n2} ",
      h3Pattern: "{n1}.{n2}.{n3} ",
      h4Pattern: "{n1}.{n2}.{n3}.{n4} ",
      suffix: "space",
    },
  },
  {
    id: "chapter",
    label: "章节体",
    preview: "第一章 / 第一节 / 一、 / （一）",
    apply: {
      enabled: true,
      schemeId: "chapter",
      h1Pattern: "第{zh1}章 ",
      h2Pattern: "第{zh2}节 ",
      h3Pattern: "{zh3}、",
      h4Pattern: "（{zh4}）",
      suffix: "none",
    },
  },
  {
    id: "custom",
    label: "自定义",
    preview: "自由组合各级模板与间隔",
  },
];

const BARE_TOKEN_SUFFIX_RE = /\{(?:n|zh)[1-4]\}$/;

export function resolveNumberingSuffix(
  numbering: HeadingNumbering
): "none" | "space" {
  if (numbering.suffix === "space" || numbering.suffix === "none") {
    return numbering.suffix;
  }
  const hasTrailingSpace = [
    numbering.h1Pattern,
    numbering.h2Pattern,
    numbering.h3Pattern,
    numbering.h4Pattern,
  ].some((p) => p.trim().length > 0 && /\s$/.test(p));
  return hasTrailingSpace ? "space" : "none";
}

export function resolveNumberingSchemeId(
  numbering: HeadingNumbering
): HeadingNumberingSchemeId {
  if (!numbering.enabled) return "none";
  if (numbering.schemeId === "custom") return "custom";
  const p1 = numbering.h1Pattern.trim();
  const p2 = numbering.h2Pattern.trim();
  const p3 = numbering.h3Pattern.trim();
  const p4 = numbering.h4Pattern.trim();
  const effSuffix = resolveNumberingSuffix(numbering);
  for (const preset of NUMBERING_PRESET_SCHEMES) {
    if (!preset.apply) continue;
    if (
      p1 === preset.apply.h1Pattern.trim() &&
      p2 === preset.apply.h2Pattern.trim() &&
      p3 === preset.apply.h3Pattern.trim() &&
      p4 === preset.apply.h4Pattern.trim() &&
      (preset.apply.suffix === undefined || effSuffix === preset.apply.suffix) &&
      (!numbering.schemeId || numbering.schemeId === preset.id)
    ) {
      return preset.id;
    }
  }
  return "custom";
}

export function endsWithBareNumberToken(pattern: string): boolean {
  return pattern.length > 0 && BARE_TOKEN_SUFFIX_RE.test(pattern);
}

export function sanitizeBareNumberPattern(pattern: string): {
  value: string;
  padded: boolean;
} {
  if (!endsWithBareNumberToken(pattern)) {
    return { value: pattern, padded: false };
  }
  return { value: `${pattern} `, padded: true };
}

export function sanitizeNumberingPatternsOnCommit(
  numbering: HeadingNumbering
): HeadingNumbering {
  if (!numbering.enabled) return numbering;
  const h1 = sanitizeBareNumberPattern(numbering.h1Pattern);
  const h2 = sanitizeBareNumberPattern(numbering.h2Pattern);
  const h3 = sanitizeBareNumberPattern(numbering.h3Pattern);
  const h4 = sanitizeBareNumberPattern(numbering.h4Pattern);
  const anyPadded = h1.padded || h2.padded || h3.padded || h4.padded;
  if (!anyPadded) return numbering;
  const hasSingleBarePadded =
    (h1.padded && /^\{(?:n|zh)[1-4]\}\s$/.test(h1.value)) ||
    (h2.padded && /^\{(?:n|zh)[1-4]\}\s$/.test(h2.value)) ||
    (h3.padded && /^\{(?:n|zh)[1-4]\}\s$/.test(h3.value)) ||
    (h4.padded && /^\{(?:n|zh)[1-4]\}\s$/.test(h4.value));
  return {
    ...numbering,
    h1Pattern: h1.value,
    h2Pattern: h2.value,
    h3Pattern: h3.value,
    h4Pattern: h4.value,
    ...(hasSingleBarePadded && numbering.suffix === "none"
      ? { suffix: "space" as const }
      : {}),
  };
}

export function parseUnnumberedTitlesText(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const token of raw.split(/[,，;；\r\n]+/)) {
    const clean = token.trim();
    if (!clean) continue;
    const key = clean.replace(/\s+/g, "").toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
  }
  return out;
}

export interface HeadingMigrationSample {
  id: string;
  before: string;
  after: string;
}

export interface ManualPrefixHit {
  prefix: string;
  cleanText: string;
}

export interface ManualPrefixDetectionResult {
  count: number;
  hitsById: Map<string, ManualPrefixHit>;
  samples: HeadingMigrationSample[];
}

export interface SolidifyHeadingPlan {
  count: number;
  samples: HeadingMigrationSample[];
  displayMap: Map<string, ComputedHeadingDisplay>;
}

/**
 * Inspect headings that currently carry computed numbering prefixes when transitioning
 * auto-numbering from enabled -> disabled, so callers can optionally solidify them into text.
 */
export function planSolidifyHeadingNumbers(
  blocks: readonly DocBlock[],
  sourceNumbering: HeadingNumbering
): SolidifyHeadingPlan {
  const displayMap = computeHeadingDisplay(
    blocks as DocBlock[],
    sourceNumbering
  );
  const samples: HeadingMigrationSample[] = [];
  let count = 0;

  for (const b of blocks) {
    if (b.type !== "heading") continue;
    const entry = displayMap.get(b.id);
    if (entry && entry.prefix) {
      count++;
      if (samples.length < 3) {
        samples.push({
          id: b.id,
          before: b.text,
          after: `${entry.prefix}${entry.text}`,
        });
      }
    }
  }

  return { count, samples, displayMap };
}

/**
 * Detect existing handwritten numbering prefixes or legacy `numPrefix` fields on headings
 * when transitioning auto-numbering from disabled -> enabled.
 */
export function detectManualHeadingPrefixes(
  blocks: readonly DocBlock[],
  targetNumbering: HeadingNumbering
): ManualPrefixDetectionResult {
  const hitsById = new Map<string, ManualPrefixHit>();
  const samples: HeadingMigrationSample[] = [];
  if (!targetNumbering.enabled) {
    return { count: 0, hitsById, samples };
  }

  let inUnnumberedH1 = false;

  for (const b of blocks) {
    if (b.type !== "heading") continue;
    if (b.numbered === false) {
      if (b.level === 1) inUnnumberedH1 = true;
      continue;
    }

    const managed = isHeadingLevelManaged(b.level, targetNumbering);
    const stripped = managed
      ? stripAutoNumberingPrefix(b.text, b.level, targetNumbering, {
          allowGenericSafe: true,
        })
      : { stripped: false, text: b.text };

    const strippedClean = stripped.stripped
      ? stripped.text.trimStart()
      : b.text;

    if (b.level === 1) {
      if (
        b.numbered !== true &&
        isUnnumberedHeadingTitle(strippedClean, 1, targetNumbering)
      ) {
        inUnnumberedH1 = true;
        continue;
      }
      inUnnumberedH1 = false;
    } else if (inUnnumberedH1) {
      continue;
    }

    if (!managed) continue;

    if (stripped.stripped && strippedClean.length > 0) {
      const prefix = `${b.numPrefix ?? ""}${stripped.prefix ?? ""}`;
      hitsById.set(b.id, { prefix, cleanText: strippedClean });
      if (samples.length < 3) {
        samples.push({
          id: b.id,
          before: `${b.numPrefix ?? ""}${b.text}`,
          after: strippedClean,
        });
      }
    } else if (b.numPrefix) {
      hitsById.set(b.id, { prefix: b.numPrefix, cleanText: b.text });
      if (samples.length < 3) {
        samples.push({
          id: b.id,
          before: `${b.numPrefix}${b.text}`,
          after: b.text,
        });
      }
    }
  }

  return { count: hitsById.size, hitsById, samples };
}

/**
 * Bake computed automatic prefixes into heading `text` and remove `numPrefix`
 * when turning automatic numbering off.
 */
export function applySolidifiedHeadingNumbers(
  blocks: readonly DocBlock[],
  displayMap: ReadonlyMap<string, ComputedHeadingDisplay>
): { blocks: DocBlock[]; changedCount: number } {
  let changedCount = 0;
  const nextBlocks = blocks.map((b) => {
    if (b.type !== "heading") return b;
    const entry = displayMap.get(b.id);
    if (!entry || !entry.prefix) return b;
    const solidifiedText = `${entry.prefix}${entry.text}`;
    if (b.text === solidifiedText && b.numPrefix === undefined) {
      return b;
    }
    changedCount++;
    const { numPrefix: _omit, ...rest } = b;
    return withHeadingPrefix(rest, entry.text, entry.prefix);
  });
  return { blocks: nextBlocks, changedCount };
}

/**
 * Strip detected manual prefixes and legacy `numPrefix` values from headings
 * when turning automatic numbering on.
 */
export function applyStrippedHeadingPrefixes(
  blocks: readonly DocBlock[],
  hitsById: ReadonlyMap<string, ManualPrefixHit>
): { blocks: DocBlock[]; changedCount: number } {
  let changedCount = 0;
  const nextBlocks = blocks.map((b) => {
    if (b.type !== "heading") return b;
    const hit = hitsById.get(b.id);
    if (!hit) return b;
    if (b.text === hit.cleanText && b.numPrefix === undefined) {
      return b;
    }
    changedCount++;
    const { numPrefix: _omit, ...rest } = b;
    return withHeadingPrefix(rest, hit.cleanText);
  });
  return { blocks: nextBlocks, changedCount };
}
