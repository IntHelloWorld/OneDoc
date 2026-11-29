import type {
  DocStyleOverrides,
  StyleOverrideConflict,
  StyleProfile,
  TextStyleSpec,
  TypographySet,
} from "../../types/style";

const UNSAFE_KEYS = new Set(["__proto__", "constructor", "prototype"]);

const ARRAY_INDEX_RE = /^(?:0|[1-9]\d*)$/;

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

const OPTIONAL_HEADER_FOOTER_FIELDS = new Set<string>([
  "differentFirstPage",
  "differentOddEven",
  "evenHeaderText",
  "firstPageHeaderText",
  "firstPageFooterText",
]);

const OPTIONAL_NUMBERING_FIELDS = new Set<string>([
  "schemeId",
  "suffix",
  "unnumberedTitles",
  "exportMode",
]);

const OPTIONAL_TOP_LEVEL_FIELDS = new Set<string>(["schemaVersion"]);

/**
 * Pure TypeScript synchronous FIPS 180-4 SHA-256 implementation.
 * Zero external dependencies; identical output in Browser and Node.js.
 */
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1,
  0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
  0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
  0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
  0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
  0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
  0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

export function sha256HexUtf8(input: string): string {
  const bytes = new TextEncoder().encode(input);
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;

  const view = new DataView(padded.buffer);
  const hiBits = Math.floor(bitLen / 0x100000000);
  const loBits = bitLen >>> 0;
  view.setUint32(paddedLen - 8, hiBits, false);
  view.setUint32(paddedLen - 4, loBits, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 =
        ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^
        ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^
        (w[i - 15] >>> 3);
      const s1 =
        ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^
        ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^
        (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i++) {
      const S1 =
        ((e >>> 6) | (e << 26)) ^
        ((e >>> 11) | (e << 21)) ^
        ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 =
        ((a >>> 2) | (a << 30)) ^
        ((a >>> 13) | (a << 19)) ^
        ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((n) => n.toString(16).padStart(8, "0"))
    .join("");
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function deepClone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
      return false;
    }
    for (let i = 0; i < a.length; i++) {
      if (!deepEqual(a[i], b[i])) return false;
    }
    return true;
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const keysA = Object.keys(a).filter((k) => a[k] !== undefined);
    const keysB = Object.keys(b).filter((k) => b[k] !== undefined);
    if (keysA.length !== keysB.length) return false;
    for (const k of keysA) {
      if (!Object.prototype.hasOwnProperty.call(b, k)) return false;
      if (!deepEqual(a[k], b[k])) return false;
    }
    return true;
  }
  return false;
}

/** RFC 6901 §3 token escaping: `~` -> `~0`, `/` -> `~1`. */
export function escapePointerToken(token: string): string {
  return token.replace(/~/g, "~0").replace(/\//g, "~1");
}

/** RFC 6901 §4 token unescaping: `~1` -> `/` MUST run before `~0` -> `~`. */
export function unescapePointerToken(token: string): string {
  return token.replace(/~1/g, "/").replace(/~0/g, "~");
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
 * Parse an RFC 6901 JSON Pointer into reference tokens.
 * Aligned with Rust `style_store::decode_json_pointer`: rejects empty `""`,
 * non-`/` prefixes, malformed `~` escapes, and prototype pollution keys.
 */
export function parseJsonPointer(pointer: string): string[] | null {
  if (!pointer.startsWith("/")) return null;
  const rawTokens = pointer.slice(1).split("/");
  const tokens: string[] = [];
  for (const raw of rawTokens) {
    // Reject malformed escape sequences like `~2` or trailing `~`
    if (/~(?![01])/.test(raw)) return null;
    const unescaped = unescapePointerToken(raw);
    if (UNSAFE_KEYS.has(unescaped)) return null;
    tokens.push(unescaped);
  }
  return tokens;
}

/** Encode reference tokens into an RFC 6901 JSON Pointer. */
export function encodeJsonPointer(tokens: readonly string[]): string {
  if (tokens.length === 0) return "";
  return "/" + tokens.map(escapePointerToken).join("/");
}

/** Read a value addressed by an RFC 6901 JSON Pointer. */
export function getByPointer(
  target: unknown,
  pointer: string
): { exists: boolean; value: unknown } {
  const tokens = parseJsonPointer(pointer);
  if (!tokens) return { exists: false, value: undefined };

  let cur: unknown = target;
  for (const token of tokens) {
    if (Array.isArray(cur)) {
      if (!ARRAY_INDEX_RE.test(token)) {
        return { exists: false, value: undefined };
      }
      const idx = Number(token);
      if (idx < 0 || idx >= cur.length) {
        return { exists: false, value: undefined };
      }
      cur = cur[idx];
    } else if (isPlainObject(cur)) {
      if (!Object.prototype.hasOwnProperty.call(cur, token)) {
        return { exists: false, value: undefined };
      }
      cur = cur[token];
    } else {
      return { exists: false, value: undefined };
    }
  }
  return { exists: true, value: cur };
}

/**
 * Set a value at an RFC 6901 JSON Pointer in-place on `target`.
 * Arrays are replaced as whole values (never deep-merged).
 * Returns `false` if the pointer is invalid, unsafe, or missing parent/target key (unless `createMissing`).
 */
export function setByPointer(
  target: unknown,
  pointer: string,
  value: unknown,
  opts?: { createMissing?: boolean }
): boolean {
  const tokens = parseJsonPointer(pointer);
  if (!tokens || tokens.length === 0) return false;

  let cur: unknown = target;
  for (let i = 0; i < tokens.length - 1; i++) {
    const token = tokens[i];
    if (Array.isArray(cur)) {
      if (!ARRAY_INDEX_RE.test(token)) return false;
      const idx = Number(token);
      if (idx < 0 || idx >= cur.length) return false;
      cur = cur[idx];
    } else if (isPlainObject(cur)) {
      if (!Object.prototype.hasOwnProperty.call(cur, token)) {
        if (opts?.createMissing) {
          cur[token] = {};
        } else {
          return false;
        }
      }
      cur = cur[token];
    } else {
      return false;
    }
  }

  const last = tokens[tokens.length - 1];
  const clonedValue = value === undefined ? undefined : deepClone(value);

  if (Array.isArray(cur)) {
    if (last === "-" && opts?.createMissing) {
      cur.push(clonedValue);
      return true;
    }
    if (!ARRAY_INDEX_RE.test(last)) return false;
    const idx = Number(last);
    if (idx < 0 || idx >= cur.length) return false;
    cur[idx] = clonedValue;
    return true;
  }

  if (isPlainObject(cur)) {
    if (
      !opts?.createMissing &&
      !Object.prototype.hasOwnProperty.call(cur, last)
    ) {
      return false;
    }
    cur[last] = clonedValue;
    return true;
  }

  return false;
}

/** Delete a property or array element addressed by an RFC 6901 JSON Pointer. */
export function deleteByPointer(target: unknown, pointer: string): boolean {
  const tokens = parseJsonPointer(pointer);
  if (!tokens || tokens.length === 0) return false;

  let cur: unknown = target;
  for (let i = 0; i < tokens.length - 1; i++) {
    const token = tokens[i];
    if (Array.isArray(cur)) {
      if (!ARRAY_INDEX_RE.test(token)) return false;
      const idx = Number(token);
      if (idx < 0 || idx >= cur.length) return false;
      cur = cur[idx];
    } else if (isPlainObject(cur)) {
      if (!Object.prototype.hasOwnProperty.call(cur, token)) return false;
      cur = cur[token];
    } else {
      return false;
    }
  }

  const last = tokens[tokens.length - 1];
  if (Array.isArray(cur)) {
    if (!ARRAY_INDEX_RE.test(last)) return false;
    const idx = Number(last);
    if (idx < 0 || idx >= cur.length) return false;
    cur.splice(idx, 1);
    return true;
  }
  if (isPlainObject(cur)) {
    if (!Object.prototype.hasOwnProperty.call(cur, last)) return false;
    delete cur[last];
    return true;
  }
  return false;
}

/**
 * Checks whether a JSON Pointer targets a valid optional field in the StyleProfile schema
 * that may be omitted on `templateSnapshot`.
 */
function isKnownOptionalStylePointer(tokens: readonly string[]): boolean {
  if (tokens.length === 1) {
    return OPTIONAL_TOP_LEVEL_FIELDS.has(tokens[0]);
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
  ] as const) {
    if (
      headerFooter[field] !== undefined &&
      typeof headerFooter[field] !== "string"
    ) {
      return `页眉页脚可选字段 "headerFooter.${field}" 必须为字符串`;
    }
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
    if (!tokens || tokens.length === 0) {
      orphanPointers.push(pointer);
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

const SECTION_LABELS: Record<string, string> = {
  page: "页面设置",
  headerFooter: "页眉页脚",
  colors: "配色方案",
  typography: "排版样式",
  numbering: "标题编号",
  table: "表格样式",
};

const ROLE_LABELS: Record<string, string> = {
  title: "主标题",
  subtitle: "副标题",
  h1: "一级标题",
  h2: "二级标题",
  h3: "三级标题",
  h4: "四级标题",
  body: "正文",
  quote: "引用框",
  caption: "图表题注",
  tableHeader: "表头",
  tableCell: "表格单元格",
};

const FIELD_LABELS: Record<string, string> = {
  size: "纸张规格",
  widthMm: "纸张宽度 (mm)",
  heightMm: "纸张高度 (mm)",
  marginTopMm: "上边距 (mm)",
  marginBottomMm: "下边距 (mm)",
  marginLeftMm: "左边距 (mm)",
  marginRightMm: "右边距 (mm)",
  showHeader: "显示页眉",
  headerText: "页眉文字",
  headerBorderBottom: "页眉底线",
  showFooter: "显示页脚",
  footerText: "页脚文字",
  showPageNumber: "显示页码",
  pageNumberFormat: "页码格式",
  pageNumberAlign: "页码对齐",
  differentFirstPage: "首页不同",
  differentOddEven: "奇偶页不同",
  evenHeaderText: "偶数页页眉",
  firstPageHeaderText: "首页页眉",
  firstPageFooterText: "首页页脚",
  fontZh: "中文字体",
  fontEn: "英文字体",
  sizePt: "字号 (pt)",
  bold: "加粗",
  italic: "斜体",
  color: "文字颜色",
  align: "对齐方式",
  lineSpacingRule: "行距模式",
  lineSpacingValue: "行距值",
  spaceBeforePt: "段前间距 (pt)",
  spaceAfterPt: "段后间距 (pt)",
  firstLineIndentChars: "首行缩进 (字符)",
  keepWithNext: "与下段同页",
  borderBottom: "下边框",
  backgroundColor: "背景色",
  enabled: "启用状态",
  h1Pattern: "一级编号格式",
  h2Pattern: "二级编号格式",
  h3Pattern: "三级编号格式",
  h4Pattern: "四级编号格式",
  schemeId: "编号方案",
  suffix: "编号间隔",
  unnumberedTitles: "免编号标题名单",
  exportMode: "导出编号模式",
  style: "风格",
  borderColor: "边框颜色",
  headerBg: "表头背景色",
  headerTextColor: "表头文字色",
  zebraBg: "斑马纹底色",
  repeatHeader: "跨页重复表头",
  cellPaddingPt: "单元格内边距 (pt)",
  primary: "主色",
  accent: "强调色",
  text: "正文色",
  muted: "辅助文字色",
  border: "边框色",
  tableHeaderBg: "表头底色",
  tableZebraBg: "隔行底色",
  calloutBg: "提示框底色",
};

/** Generate a concise human-readable Chinese label for a StyleProfile JSON Pointer. */
export function getStylePointerLabel(pointer: string): string {
  const tokens = parseJsonPointer(pointer);
  if (!tokens || tokens.length === 0) return pointer;

  if (tokens[0] === "typography" && tokens.length >= 3) {
    const roleLabel = ROLE_LABELS[tokens[1]] ?? tokens[1];
    const fieldLabel = FIELD_LABELS[tokens[2]] ?? tokens.slice(2).join(".");
    return `${roleLabel} · ${fieldLabel}`;
  }
  if (tokens.length >= 2) {
    const secLabel = SECTION_LABELS[tokens[0]] ?? tokens[0];
    const fieldLabel = FIELD_LABELS[tokens[1]] ?? tokens.slice(1).join(".");
    return `${secLabel} · ${fieldLabel}`;
  }
  return FIELD_LABELS[tokens[0]] ?? pointer;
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

    if (!deepEqual(oldVal, newVal) && !deepEqual(newVal, overrideValue)) {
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

/** Canonical JSON serialization with recursively sorted object keys and omitted undefined fields. */
export function canonicalJsonStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return "[" + value.map((item) => canonicalJsonStringify(item)).join(",") + "]";
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record)
    .filter((k) => record[k] !== undefined)
    .sort();
  return (
    "{" +
    keys
      .map((k) => `${JSON.stringify(k)}:${canonicalJsonStringify(record[k])}`)
      .join(",") +
    "}"
  );
}

/**
 * Compute a deterministic canonical SHA-256 fingerprint for a StyleProfile.
 * Independent of JavaScript object property insertion order.
 */
export function computeStyleFingerprint(profile: StyleProfile): string {
  return sha256HexUtf8(canonicalJsonStringify(profile));
}
