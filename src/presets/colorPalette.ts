export interface Swatch {
  hex: string;
  name: string;
}

export const AUTO_SWATCH: Swatch = { hex: "#000000", name: "自动" };

export const DOC_COLORS: Swatch[] = [
  { hex: "#000000", name: "黑" },
  { hex: "#404040", name: "深灰" },
  { hex: "#7F7F7F", name: "灰" },
  { hex: "#D9D9D9", name: "浅灰" },
  { hex: "#FFFFFF", name: "白" },
  { hex: "#FF0000", name: "公文红" },
  { hex: "#C00000", name: "深红" },
  { hex: "#2F5496", name: "Word 标题蓝" },
  { hex: "#1F3864", name: "深蓝" },
  { hex: "#0F4C81", name: "藏青" },
];

export const STANDARD_COLORS: Swatch[] = [
  { hex: "#C00000", name: "深红" },
  { hex: "#FF0000", name: "红色" },
  { hex: "#FFC000", name: "橙色" },
  { hex: "#FFFF00", name: "黄色" },
  { hex: "#92D050", name: "浅绿" },
  { hex: "#00B050", name: "绿色" },
  { hex: "#00B0F0", name: "浅蓝" },
  { hex: "#0070C0", name: "蓝色" },
  { hex: "#002060", name: "深蓝" },
  { hex: "#7030A0", name: "紫色" },
];

export const RECENT_COLORS_STORAGE_KEY = "onedoc.recentColors.v1";
export const MAX_RECENT_COLORS = 8;

const SWATCH_NAME_MAP: ReadonlyMap<string, string> = (() => {
  const map = new Map<string, string>();
  for (const swatch of [...DOC_COLORS, ...STANDARD_COLORS]) {
    const key = swatch.hex.toUpperCase();
    if (!map.has(key)) {
      map.set(key, swatch.name);
    }
  }
  return map;
})();

/**
 * 将合法的 `#RGB` / `#RRGGBB` 颜色串归一化为大写 `#RRGGBB`；不合法或 `transparent` 返回 `null`。
 */
export function normalizeHexColor(input: string): string | null {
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
  return typeof input === "string" && input.trim().toLowerCase() === "transparent";
}

/**
 * 判断颜色是否偏浅（用于浅色/白色色块在白底上的可见细边框）。
 */
export function isLightColor(hex: string): boolean {
  const norm = normalizeHexColor(hex);
  if (!norm) return false;
  const r = Number.parseInt(norm.slice(1, 3), 16);
  const g = Number.parseInt(norm.slice(3, 5), 16);
  const b = Number.parseInt(norm.slice(5, 7), 16);
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return luminance >= 0.72;
}

/**
 * 过滤并去重模板颜色（排除 `transparent` 与无效值，保留顺序并归一化为大写 `#RRGGBB`）。
 */
export function dedupeTemplateColors(colors?: readonly string[]): string[] {
  if (!colors || colors.length === 0) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of colors) {
    if (isTransparentColor(raw)) continue;
    const norm = normalizeHexColor(raw);
    if (!norm || seen.has(norm)) continue;
    seen.add(norm);
    result.push(norm);
  }
  return result;
}

export function getSwatchName(hex: string): string | undefined {
  const norm = normalizeHexColor(hex);
  return norm ? SWATCH_NAME_MAP.get(norm) : undefined;
}

export function getSwatchTooltip(hex: string, fallbackLabel?: string): string {
  const norm = normalizeHexColor(hex) ?? hex;
  const knownName = SWATCH_NAME_MAP.get(norm);
  if (knownName) return `${knownName} (${norm})`;
  return fallbackLabel ? `${fallbackLabel} (${norm})` : norm;
}

function sanitizeRecentColors(list: unknown): string[] {
  if (!Array.isArray(list)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of list) {
    if (typeof item !== "string") continue;
    const norm = normalizeHexColor(item);
    if (!norm || seen.has(norm)) continue;
    seen.add(norm);
    out.push(norm);
    if (out.length >= MAX_RECENT_COLORS) break;
  }
  return out;
}

/**
 * 从 `localStorage` 读取最近使用颜色（最多 8 个，大写 `#RRGGBB`；容错隐私模式与非法 JSON）。
 */
export function loadRecentColors(): string[] {
  try {
    if (typeof window === "undefined" || !window.localStorage) {
      return [];
    }
    const raw = window.localStorage.getItem(RECENT_COLORS_STORAGE_KEY);
    if (!raw) return [];
    return sanitizeRecentColors(JSON.parse(raw));
  } catch {
    return [];
  }
}

/**
 * 将新选中的颜色写入最近使用颜色列表头部并持久化到 `localStorage`（最多 8 个）。
 */
export function saveRecentColor(hex: string): string[] {
  const norm = normalizeHexColor(hex);
  const current = loadRecentColors();
  if (!norm) {
    return current;
  }
  const next = [norm, ...current.filter((item) => item !== norm)].slice(
    0,
    MAX_RECENT_COLORS
  );
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      window.localStorage.setItem(
        RECENT_COLORS_STORAGE_KEY,
        JSON.stringify(next)
      );
    }
  } catch {
    // 隐私模式或存储配额受限时静默降级，仍返回最新内存列表
  }
  return next;
}
