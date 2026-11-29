/**
 * Pure Hex/RGB color normalization, luminance, and safety checks shared across
 * `odxml/normalizer`, `presets/colorPalette`, and style utilities.
 */

const NAMED_HEX_COLORS: Record<string, string> = {
  black: "#000000",
  white: "#ffffff",
};

/**
 * Normalize `#RGB`, `#RRGGBB`, or `"black"`/`"white"` to lowercase `#rrggbb`.
 * Returns `null` for empty, `"transparent"`, `"none"`, or invalid inputs.
 */
export function normalizeHexColorLower(raw: string | undefined): string | null {
  if (!raw) return null;
  const s = raw.trim().toLowerCase();
  if (!s || s === "transparent" || s === "none") return null;
  if (s in NAMED_HEX_COLORS) return NAMED_HEX_COLORS[s];
  if (/^#[0-9a-f]{6}$/.test(s)) return s;
  if (/^#[0-9a-f]{3}$/.test(s)) {
    return `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}`;
  }
  return null;
}

/**
 * Normalize strict `#RGB` / `#RRGGBB` to uppercase `#RRGGBB`.
 * Returns `null` for `transparent`, named colors, or invalid inputs.
 */
export function normalizeHexColorUpper(input: string): string | null {
  if (typeof input !== "string") return null;
  const trimmed = input.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) {
    return trimmed.toUpperCase();
  }
  if (/^#[0-9a-fA-F]{3}$/.test(trimmed)) {
    const r = trimmed[1];
    const g = trimmed[2];
    const b = trimmed[3];
    return `#${r}${r}${g}${g}${b}${b}`.toUpperCase();
  }
  return null;
}

export function isTransparentColor(input: string): boolean {
  return (
    typeof input === "string" && input.trim().toLowerCase() === "transparent"
  );
}

export function parseHexRgb(raw: string): [number, number, number] | null {
  const norm = normalizeHexColorLower(raw);
  if (!norm) return null;
  return [
    Number.parseInt(norm.slice(1, 3), 16),
    Number.parseInt(norm.slice(3, 5), 16),
    Number.parseInt(norm.slice(5, 7), 16),
  ];
}

export function computePerceivedLuminance(rgb: readonly [number, number, number]): number {
  return (0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2]) / 255;
}

export function isBlackOrNearBlackColor(raw: string): boolean {
  const rgb = parseHexRgb(raw);
  if (!rgb) return false;
  const [r, g, b] = rgb;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  return max <= 0x33 && max - min <= 16;
}

/**
 * Text/role brightness threshold (`> 0.65`) used by ODXML delta-only color normalization.
 */
export function isLightTextColor(raw: string | undefined): boolean {
  const rgb = parseHexRgb(raw ?? "");
  if (!rgb) return false;
  return computePerceivedLuminance(rgb) > 0.65;
}

/**
 * Swatch background brightness threshold (`>= 0.72`) used to render visible borders on light swatches.
 */
export function isLightSwatchBg(hex: string): boolean {
  const norm = normalizeHexColorUpper(hex);
  if (!norm) return false;
  const rgb = parseHexRgb(norm);
  if (!rgb) return false;
  return computePerceivedLuminance(rgb) >= 0.72;
}

/**
 * Restricted `<span color="...">` whitelist aligned with Rust `od_format`:
 * accepts `#RGB`, `#RRGGBB`, or simple ASCII color keywords (`[a-zA-Z]{3,20}`).
 */
export function isSafeColorValue(color: string): boolean {
  const c = color.trim();
  return (
    /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(c) ||
    /^[a-zA-Z]{3,20}$/.test(c)
  );
}
