import type {
  DocStyleOverrides,
  DotxTemplateEntry,
  StyleOverrideConflict,
  StyleProfile,
  TextStyleSpec,
  TypographySet,
} from "../../types/style";
import { BUILTIN_STYLE_PRESETS } from "../../presets/stylePresets";
import { validateHeadingLayouts } from "./headingLayouts";
import { validateTableLayouts } from "./tableLayouts";
import { documentLayoutIssue, validateParagraphLayouts } from "./paragraphLayouts";
import { canonicalJsonStringify, sha256HexUtf8 } from "../crypto/canonicalHash";
import {
  UNSAFE_KEYS,
  deepClone,
  deepEqual,
  encodeJsonPointer,
  getByPointer,
  isPlainObject,
  parseJsonPointer,
  setByPointer,
} from "./pointer";
import { getStylePointerLabel } from "./pointerLabels";

const TYPOGRAPHY_ROLES: (keyof TypographySet)[] = [
  "title",
  "subtitle",
  "h1",
  "h2",
  "h3",
  "h4",
  "body",
  "quote",
  "caption",
  "tableHeader",
  "tableCell",
];

const OPTIONAL_TEXT_STYLE_FIELDS = new Set<string>([
  "keepWithNext",
  "borderBottom",
  "backgroundColor",
]);

const OPTIONAL_PAGE_FIELDS = new Set<string>([
  "docGridType",
  "docGridLinePitchPt",
  "docGridCharSpacePt",
  "headerDistanceMm",
  "footerDistanceMm",
  "gutterMm",
]);

const OPTIONAL_HEADER_FOOTER_FIELDS = new Set<string>([
  "differentFirstPage",
  "differentOddEven",
  "evenHeaderText",
  "firstPageHeaderText",
  "firstPageFooterText",
  "evenFooterAlign",
  "evenPageNumberAlign",
  "pageNumberSizePt",
  "pageNumberFont",
]);

const OPTIONAL_NUMBERING_FIELDS = new Set<string>([
  "schemeId",
  "suffix",
  "unnumberedTitles",
  "exportMode",
]);

const OPTIONAL_TOP_LEVEL_FIELDS = new Set<string>(["schemaVersion", "headingLayouts", "tableLayouts", "paragraphLayouts", "picturePlacement"]);

function isOmittableLayoutList(key: string): key is "tableLayouts" | "paragraphLayouts" {
  return key === "tableLayouts" || key === "paragraphLayouts";
}

export const MAX_STYLE_ID_LEN = 128;

const WINDOWS_RESERVED_STYLE_ID_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

export function isWindowsReservedStyleId(id: string): boolean {
  return WINDOWS_RESERVED_STYLE_ID_RE.test(id);
}

/**
 * Sanitize an arbitrary candidate string into a valid OneDoc style ID
 * aligned with Rust `style_store::validate_style_id`:
 * - Allowed characters: `[A-Za-z0-9_-]`
 * - Trims leading/trailing hyphens
 * - Max length: 128 characters
 * - Guards Windows reserved device names (`CON`, `PRN`, `AUX`, `NUL`, `COM1..9`, `LPT1..9`)
 */
export function sanitizeStyleId(rawId: string): string {
  const cleaned = rawId
    .trim()
    .replace(/[^A-Za-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, MAX_STYLE_ID_LEN);
  if (!cleaned) {
    return `custom-${Date.now().toString(36)}`;
  }
  if (isWindowsReservedStyleId(cleaned)) {
    return `custom-${cleaned.toLowerCase()}`;
  }
  return cleaned;
}

/**
 * Checks whether a JSON Pointer targets a valid optional field in the StyleProfile schema
 * that may be omitted on `templateSnapshot`.
 */
function isKnownOptionalStylePointer(tokens: readonly string[]): boolean {
  if (tokens.length === 1) {
    return OPTIONAL_TOP_LEVEL_FIELDS.has(tokens[0]);
  }
  if (tokens.length === 2 && tokens[0] === "page") {
    return OPTIONAL_PAGE_FIELDS.has(tokens[1]);
  }
  if (tokens.length === 2 && tokens[0] === "headerFooter") {
    return OPTIONAL_HEADER_FOOTER_FIELDS.has(tokens[1]);
  }
  if (tokens.length === 2 && tokens[0] === "numbering") {
    return OPTIONAL_NUMBERING_FIELDS.has(tokens[1]);
  }
  if (
    tokens.length === 3 &&
    tokens[0] === "typography" &&
    (TYPOGRAPHY_ROLES as readonly string[]).includes(tokens[1])
  ) {
    return OPTIONAL_TEXT_STYLE_FIELDS.has(tokens[2]);
  }
  return false;
}

/**
 * Validate effective StyleProfile schema types, geometric, and typographic invariants
 * (strictly aligned with Rust `models::StyleProfile` — zero defensive coercion).
 * Returns a clear Chinese error message if invalid, or `null` if valid.
 */
export function validateStyleProfile(profile: StyleProfile): string | null {
  if (!isPlainObject(profile)) {
    return "样式配置必须为对象";
  }

  for (const field of ["id", "name", "description", "category"] as const) {
    if (typeof profile[field] !== "string") {
      return `样式字段 "${field}" 必须为字符串`;
    }
  }
  if (
    profile.schemaVersion !== undefined &&
    (typeof profile.schemaVersion !== "number" ||
      !Number.isInteger(profile.schemaVersion) ||
      profile.schemaVersion < 0)
  ) {
    return `样式字段 "schemaVersion" 必须为非负整数`;
  }

  const { page, headerFooter, colors, typography, numbering, table } = profile;

  if (!isPlainObject(page)) {
    return "样式缺少有效的页面设置 (page)";
  }
  if (typeof page.size !== "string") {
    return `页面纸张规格 (page.size) 必须为字符串`;
  }
  if (typeof page.widthMm !== "number" || !Number.isFinite(page.widthMm) || page.widthMm <= 0) {
    return `页面宽度必须大于 0（当前为 ${page.widthMm}mm）`;
  }
  if (typeof page.heightMm !== "number" || !Number.isFinite(page.heightMm) || page.heightMm <= 0) {
    return `页面高度必须大于 0（当前为 ${page.heightMm}mm）`;
  }
  const margins = [
    ["上边距", page.marginTopMm],
    ["下边距", page.marginBottomMm],
    ["左边距", page.marginLeftMm],
    ["右边距", page.marginRightMm],
  ] as const;
  for (const [label, val] of margins) {
    if (typeof val !== "number" || !Number.isFinite(val) || val < 0) {
      return `页面${label}不能为负数或非数值（当前为 ${val}mm）`;
    }
  }
  if (page.marginLeftMm + page.marginRightMm >= page.widthMm) {
    return `版心宽度非法：左右页边距之和 (${page.marginLeftMm} + ${page.marginRightMm}mm) 必须小于纸张宽度 (${page.widthMm}mm)`;
  }
  if (page.marginTopMm + page.marginBottomMm >= page.heightMm) {
    return `版心高度非法：上下页边距之和 (${page.marginTopMm} + ${page.marginBottomMm}mm) 必须小于纸张高度 (${page.heightMm}mm)`;
  }
  if (page.docGridType !== undefined) {
    if (
      typeof page.docGridType !== "string" ||
      !["none", "lines", "linesAndChars"].includes(page.docGridType)
    ) {
      return `样式校验失败：不支持的文档网格类型 (${String(page.docGridType)})`;
    }
  }
  if (
    page.docGridLinePitchPt !== undefined &&
    (typeof page.docGridLinePitchPt !== "number" ||
      !Number.isFinite(page.docGridLinePitchPt) ||
      page.docGridLinePitchPt <= 0)
  ) {
    return `样式校验失败：文档网格行跨度必须大于 0pt（当前为 ${page.docGridLinePitchPt}）`;
  }
  if (
    page.docGridCharSpacePt !== undefined &&
    (typeof page.docGridCharSpacePt !== "number" ||
      !Number.isFinite(page.docGridCharSpacePt) ||
      page.docGridCharSpacePt < 0)
  ) {
    return `样式校验失败：文档网格字符跨度不能为负数或非法数值（当前为 ${page.docGridCharSpacePt}）`;
  }
  if (
    page.headerDistanceMm !== undefined &&
    (typeof page.headerDistanceMm !== "number" ||
      !Number.isFinite(page.headerDistanceMm) ||
      page.headerDistanceMm < 0 ||
      page.headerDistanceMm >= page.heightMm)
  ) {
    return `样式校验失败：页眉距边界必须在 [0, 纸张高度) 范围内（当前为 ${page.headerDistanceMm}mm）`;
  }
  if (
    page.footerDistanceMm !== undefined &&
    (typeof page.footerDistanceMm !== "number" ||
      !Number.isFinite(page.footerDistanceMm) ||
      page.footerDistanceMm < 0 ||
      page.footerDistanceMm >= page.heightMm)
  ) {
    return `样式校验失败：页脚距边界必须在 [0, 纸张高度) 范围内（当前为 ${page.footerDistanceMm}mm）`;
  }
  if (page.gutterMm !== undefined) {
    if (
      typeof page.gutterMm !== "number" ||
      !Number.isFinite(page.gutterMm) ||
      page.gutterMm < 0
    ) {
      return `样式校验失败：装订线宽度不能为负数或非法数值（当前为 ${page.gutterMm}mm）`;
    }
    if (page.marginLeftMm + page.marginRightMm + page.gutterMm >= page.widthMm) {
      return `版心宽度非法：左右页边距与装订线之和 (${page.marginLeftMm} + ${page.marginRightMm} + ${page.gutterMm}mm) 必须小于纸张宽度 (${page.widthMm}mm)`;
    }
  }

  if (!isPlainObject(headerFooter)) {
    return "样式缺少有效的页眉页脚设置 (headerFooter)";
  }
  for (const field of [
    "showHeader",
    "headerBorderBottom",
    "showFooter",
    "showPageNumber",
  ] as const) {
    if (typeof headerFooter[field] !== "boolean") {
      return `页眉页脚字段 "headerFooter.${field}" 必须为布尔值`;
    }
  }
  for (const field of [
    "headerText",
    "footerText",
    "pageNumberFormat",
    "pageNumberAlign",
  ] as const) {
    if (typeof headerFooter[field] !== "string") {
      return `页眉页脚字段 "headerFooter.${field}" 必须为字符串`;
    }
  }
  for (const field of ["differentFirstPage", "differentOddEven"] as const) {
    if (
      headerFooter[field] !== undefined &&
      typeof headerFooter[field] !== "boolean"
    ) {
      return `页眉页脚可选字段 "headerFooter.${field}" 必须为布尔值`;
    }
  }
  for (const field of [
    "evenHeaderText",
    "firstPageHeaderText",
    "firstPageFooterText",
    "evenFooterAlign",
    "evenPageNumberAlign",
    "pageNumberFont",
  ] as const) {
    if (
      headerFooter[field] !== undefined &&
      typeof headerFooter[field] !== "string"
    ) {
      return `页眉页脚可选字段 "headerFooter.${field}" 必须为字符串`;
    }
  }
  if (
    headerFooter.pageNumberSizePt !== undefined &&
    (typeof headerFooter.pageNumberSizePt !== "number" ||
      !Number.isFinite(headerFooter.pageNumberSizePt) ||
      headerFooter.pageNumberSizePt <= 0)
  ) {
    return `页眉页脚可选字段 "headerFooter.pageNumberSizePt" 必须大于 0pt（当前为 ${headerFooter.pageNumberSizePt}）`;
  }

  if (!isPlainObject(colors)) {
    return "样式缺少有效的主题色配置 (colors)";
  }
  for (const field of [
    "primary",
    "accent",
    "text",
    "muted",
    "border",
    "tableHeaderBg",
    "tableZebraBg",
    "calloutBg",
  ] as const) {
    if (typeof colors[field] !== "string") {
      return `主题色字段 "colors.${field}" 必须为字符串`;
    }
  }

  if (!isPlainObject(typography)) {
    return "样式缺少有效的字号排版配置 (typography)";
  }
  for (const role of TYPOGRAPHY_ROLES) {
    const spec: TextStyleSpec | undefined = typography[role];
    if (!isPlainObject(spec)) {
      return `样式缺少角色 "${role}" 的排版配置`;
    }
    for (const field of [
      "fontZh",
      "fontEn",
      "color",
      "align",
      "lineSpacingRule",
    ] as const) {
      if (typeof spec[field] !== "string") {
        return `角色 "${role}" 的字段 "${field}" 必须为字符串`;
      }
    }
    for (const field of ["bold", "italic"] as const) {
      if (typeof spec[field] !== "boolean") {
        return `角色 "${role}" 的字段 "${field}" 必须为布尔值`;
      }
    }
    if (typeof spec.sizePt !== "number" || !Number.isFinite(spec.sizePt) || spec.sizePt <= 0) {
      return `角色 "${role}" 的字号必须大于 0pt（当前为 ${spec.sizePt}）`;
    }
    if (
      typeof spec.lineSpacingValue !== "number" ||
      !Number.isFinite(spec.lineSpacingValue) ||
      spec.lineSpacingValue <= 0
    ) {
      return `角色 "${role}" 的行距值必须大于 0（当前为 ${spec.lineSpacingValue}）`;
    }
    if (
      typeof spec.spaceBeforePt !== "number" ||
      !Number.isFinite(spec.spaceBeforePt) ||
      spec.spaceBeforePt < 0
    ) {
      return `角色 "${role}" 的段前间距不能为负数（当前为 ${spec.spaceBeforePt}）`;
    }
    if (
      typeof spec.spaceAfterPt !== "number" ||
      !Number.isFinite(spec.spaceAfterPt) ||
      spec.spaceAfterPt < 0
    ) {
      return `角色 "${role}" 的段后间距不能为负数（当前为 ${spec.spaceAfterPt}）`;
    }
    if (
      typeof spec.firstLineIndentChars !== "number" ||
      !Number.isFinite(spec.firstLineIndentChars) ||
      spec.firstLineIndentChars < 0
    ) {
      return `角色 "${role}" 的首行缩进不能为负数（当前为 ${spec.firstLineIndentChars}）`;
    }
    for (const field of ["keepWithNext", "borderBottom"] as const) {
      if (spec[field] !== undefined && typeof spec[field] !== "boolean") {
        return `角色 "${role}" 的可选字段 "${field}" 必须为布尔值`;
      }
    }
    if (
      spec.backgroundColor !== undefined &&
      typeof spec.backgroundColor !== "string"
    ) {
      return `角色 "${role}" 的可选字段 "backgroundColor" 必须为字符串`;
    }
  }

  const layoutError = validateHeadingLayouts(profile.headingLayouts)
    ?? validateTableLayouts(profile.tableLayouts)
    ?? validateParagraphLayouts(profile.paragraphLayouts)
    ?? documentLayoutIssue([], profile);
  if (layoutError) return layoutError;
  if (!isPlainObject(numbering)) {
    return "样式缺少有效的多级编号配置 (numbering)";
  }
  if (typeof numbering.enabled !== "boolean") {
    return `编号配置字段 "numbering.enabled" 必须为布尔值`;
  }
  for (const field of [
    "h1Pattern",
    "h2Pattern",
    "h3Pattern",
    "h4Pattern",
  ] as const) {
    if (typeof numbering[field] !== "string") {
      return `编号配置字段 "numbering.${field}" 必须为字符串`;
    }
  }
  for (const field of ["schemeId", "suffix", "exportMode"] as const) {
    if (
      numbering[field] !== undefined &&
      typeof numbering[field] !== "string"
    ) {
      return `编号配置可选字段 "numbering.${field}" 必须为字符串`;
    }
  }
  if (
    numbering.unnumberedTitles !== undefined &&
    (!Array.isArray(numbering.unnumberedTitles) ||
      !numbering.unnumberedTitles.every((item) => typeof item === "string"))
  ) {
    return `编号配置可选字段 "numbering.unnumberedTitles" 必须为字符串数组`;
  }

  if (!isPlainObject(table)) {
    return "样式缺少有效的表格样式配置 (table)";
  }
  for (const field of [
    "style",
    "borderColor",
    "headerBg",
    "headerTextColor",
    "zebraBg",
  ] as const) {
    if (typeof table[field] !== "string") {
      return `表格样式字段 "table.${field}" 必须为字符串`;
    }
  }
  if (typeof table.repeatHeader !== "boolean") {
    return `表格样式字段 "table.repeatHeader" 必须为布尔值`;
  }
  if (
    typeof table.cellPaddingPt !== "number" ||
    !Number.isFinite(table.cellPaddingPt) ||
    table.cellPaddingPt < 0
  ) {
    return `表格单元格内边距不能为负数（当前为 ${table.cellPaddingPt}）`;
  }

  return null;
}

export interface ApplyStyleOverridesResult {
  effective: StyleProfile;
  orphanPointers: string[];
  validationError: string | null;
}

/**
 * Apply flat RFC 6901 JSON Pointer overrides onto a template snapshot.
 * - Arrays are replaced as whole values (no deepMerge ambiguity).
 * - Non-existent / orphan pointers are collected into `orphanPointers` without throwing.
 * - Validates resulting page box (margins vs width/height) and font sizes (> 0).
 */
export function applyStyleOverrides(
  templateSnapshot: StyleProfile,
  overrides: DocStyleOverrides
): ApplyStyleOverridesResult {
  const effective = deepClone(templateSnapshot);
  const orphanPointers: string[] = [];

  const entries = Object.entries(overrides).sort(([a], [b]) =>
    a.localeCompare(b)
  );

  for (const [pointer, value] of entries) {
    const tokens = parseJsonPointer(pointer);
    if (!tokens || tokens.length === 0 ||
        ((tokens[0] === "headingLayouts" || tokens[0] === "picturePlacement" || isOmittableLayoutList(tokens[0])) && tokens.length !== 1)) {
      orphanPointers.push(pointer);
      continue;
    }
    // Only an override may express an empty list. The resulting profile omits the field.
    if (isOmittableLayoutList(tokens[0]) && Array.isArray(value) && !value.length) {
      delete effective[tokens[0]];
      continue;
    }

    const existing = getByPointer(effective, pointer);
    const knownOptional = isKnownOptionalStylePointer(tokens);

    if (!existing.exists && !knownOptional) {
      orphanPointers.push(pointer);
      continue;
    }

    // Prevent overwriting an object branch with a primitive if the template expects a structured section,
    // or vice versa, unless overriding an array/leaf value.
    if (
      pointer !== "/picturePlacement" &&
      existing.exists &&
      isPlainObject(existing.value) &&
      !isPlainObject(value)
    ) {
      orphanPointers.push(pointer);
      continue;
    }

    const applied = setByPointer(effective, pointer, value, {
      createMissing: knownOptional,
    });
    if (!applied) {
      orphanPointers.push(pointer);
    }
  }

  const validationError = validateStyleProfile(effective);
  return {
    effective,
    orphanPointers,
    validationError,
  };
}

/**
 * Extract a minimal flat RFC 6901 JSON Pointer override map representing the
 * difference from `templateSnapshot` to `edited`.
 * Arrays are compared and stored as atomic values.
 */
export function diffStyleToOverrides(
  templateSnapshot: StyleProfile,
  edited: StyleProfile
): DocStyleOverrides {
  const overrides: DocStyleOverrides = {};

  function walk(baseVal: unknown, nextVal: unknown, pathTokens: string[]): void {
    if (deepEqual(baseVal, nextVal)) return;

    if (pathTokens.length === 1 && pathTokens[0] === "picturePlacement") {
      overrides["/picturePlacement"] = deepClone(nextVal);
      return;
    }
    if (isPlainObject(baseVal) && isPlainObject(nextVal)) {
      const keys = new Set([
        ...Object.keys(baseVal),
        ...Object.keys(nextVal),
      ]);
      for (const key of [...keys].sort()) {
        if (UNSAFE_KEYS.has(key)) continue;
        const bChild = baseVal[key];
        const nChild = nextVal[key];
        if (bChild === undefined && nChild === undefined) continue;
        if (nChild === undefined) {
          if (!pathTokens.length && isOmittableLayoutList(key)) overrides[`/${key}`] = [];
          // Optional field removed in edited profile; skip emitting undefined into JSON map
          continue;
        }
        walk(bChild, nChild, [...pathTokens, key]);
      }
      return;
    }

    if (pathTokens.length > 0 && nextVal !== undefined) {
      overrides[encodeJsonPointer(pathTokens)] = deepClone(nextVal);
    }
  }

  walk(templateSnapshot, edited, []);
  return overrides;
}

/**
 * Detect conflicts when upgrading a document's template from `oldSnapshot` to `newTemplate`:
 * any overridden pointer whose value also changed between `oldSnapshot` and `newTemplate`
 * (and differs from the user's override) is reported for explicit user choice.
 */
export function detectTemplateUpgradeConflicts(
  oldSnapshot: StyleProfile,
  newTemplate: StyleProfile,
  overrides: DocStyleOverrides
): StyleOverrideConflict[] {
  const conflicts: StyleOverrideConflict[] = [];

  for (const [pointer, overrideValue] of Object.entries(overrides).sort(
    ([a], [b]) => a.localeCompare(b)
  )) {
    const oldRes = getByPointer(oldSnapshot, pointer);
    const newRes = getByPointer(newTemplate, pointer);
    const oldVal = oldRes.exists ? oldRes.value : undefined;
    const newVal = newRes.exists ? newRes.value : undefined;

    // An empty whole-array override removes this optional property.
    const effectiveOverride = pointer.startsWith("/") && isOmittableLayoutList(pointer.slice(1)) && Array.isArray(overrideValue)
      && !overrideValue.length ? undefined : overrideValue;
    if (!deepEqual(oldVal, newVal) && !deepEqual(newVal, effectiveOverride)) {
      conflicts.push({
        pointer,
        label: getStylePointerLabel(pointer),
        oldTemplateValue: oldVal,
        newTemplateValue: newVal,
        overrideValue,
      });
    }
  }

  return conflicts;
}

/**
 * Compute a deterministic canonical SHA-256 fingerprint for a StyleProfile.
 * Independent of JavaScript object property insertion order.
 */
export function computeStyleFingerprint(profile: StyleProfile): string {
  return sha256HexUtf8(canonicalJsonStringify(profile));
}

/**
 * Deduplicates built-in style presets and installed `.odtpl` / `.dotx` library
 * entries by template ID (built-ins take precedence).
 */
export function mergeLibraryStyles(
  dotxTemplates: readonly DotxTemplateEntry[]
): StyleProfile[] {
  const base = [...BUILTIN_STYLE_PRESETS];
  const seen = new Set(base.map((s) => s.id));
  for (const d of dotxTemplates) {
    if (d.sourceKind === "multibody_master") continue;
    if (!seen.has(d.id)) {
      seen.add(d.id);
      base.push(d.profile);
    }
  }
  return base;
}
