import type { SourceFormatProperty, SourceFormatReport, SourcePropertyKey } from "../../types/sourceFormat";
import type { PicturePlacementStyle, StyleProfile, TextStyleSpec } from "../../types/style";
import type { TypographyRole } from "./styleStudioHelpers";
import { sourceFormatRows } from "./studioFormatComparison";

export type DirectStyleChange =
  | { tableLayouts: NonNullable<StyleProfile["tableLayouts"]> }
  | { role: TypographyRole; spec: TextStyleSpec }
  | { placement: PicturePlacementStyle };

export interface DirectStyleContext {
  profile: StyleProfile;
  headingMode?: string;
  inspect(index: number, id: string, childIdx: number, runIndex?: number): Promise<SourceFormatReport>;
  apply(index: number, id: string, change: DirectStyleChange): void;
}

type Field = keyof TextStyleSpec;
interface CapturePlan {
  spec: TextStyleSpec;
  changed: Field[];
  skipped: string[];
  error?: string;
}

function measure(property: SourceFormatProperty, unit: SourceFormatProperty["unit"], divisor: number) {
  if (property.unit !== unit || !property.raw || !/^\d+$/.test(property.raw)) return;
  const n = Number(property.raw);
  if (Number.isSafeInteger(n)) return n / divisor;
}

/** Capture only effective values that the existing role can express. A run
 * choice refines the source. It never edits or flattens the source runs. */
export function captureTextStyle(report: SourceFormatReport, profile: StyleProfile, role: TypographyRole): CapturePlan {
  const before = profile.typography[role];
  const spec = { ...before };
  const changed: Field[] = [];
  const skipped: string[] = [];
  let supported = 0;
  function assign<K extends Field>(key: K, value: TextStyleSpec[K]) {
    ++supported;
    if (before[key] === value) return;
    changed.push(key);
    spec[key] = value;
  }

  const properties = new Map<SourcePropertyKey, SourceFormatProperty>();
  for (const property of report.properties) {
    if (properties.has(property.key)) return { spec, changed, skipped, error: "格式信息重复，请重新定位。" };
    properties.set(property.key, property);
  }
  for (const { label, property } of sourceFormatRows(report.properties, profile, role)) {
    const { key, status, raw, unit, reason } = property;
    if (status === "mixed") {
      skipped.push(label + "不一致，可选择单段文字提取");
      continue;
    }
    if (status !== "known" || raw === undefined) continue;
    // Known run values may carry a note about inheritance or a toggle.
    // Paragraph notes below describe settings shadowed by another unit.
    if (reason && (key === "spaceBeforePt" || key === "spaceAfterPt" || key === "firstLineIndentChars")) {
      skipped.push(label + "未采用，" + reason);
      continue;
    }
    switch (key) {
      case "fontZh":
      case "fontEn":
        if (!unit && raw.trim()) {
          assign(key, raw);
          continue;
        }
        break;
      case "sizePt": {
        const size = measure(property, "halfPoint", 2);
        if (size) {
          assign(key, size);
          continue;
        }
        break;
      }
      case "color":
        if (!unit && /^#?[\da-f]{6}$/i.test(raw)) {
          const color = "#" + raw.replace(/^#/, "").toUpperCase();
          assign(key, before.color.toUpperCase() === color ? before.color : color);
          continue;
        }
        break;
      case "italic":
      case "bold":
      case "keepWithNext":
        if (unit === "boolean" && (raw === "true" || raw === "false")) {
          assign(key, raw === "true");
          continue;
        }
        break;
      case "align":
        if (!unit && ["left", "right", "center", "justify", "both"].includes(raw)) {
          assign(key, raw === "both" ? "justify" : raw);
          continue;
        }
        break;
      case "spaceBeforePt":
      case "spaceAfterPt": {
        const lines = properties.get(key === "spaceBeforePt" ? "spaceBeforeLines" : "spaceAfterLines");
        const points = measure(property, "twip", 20);
        if (points !== undefined && (!lines || lines.status === "unknown")) {
          assign(key, points);
          continue;
        }
        break;
      }
      case "firstLineIndentChars": {
        const indent = measure(property, "hundredthChar", 100);
        const hanging = properties.get("hangingIndent");
        if (indent !== undefined && (!hanging || hanging.status === "unknown")) {
          assign(key, indent);
          continue;
        }
        break;
      }
      case "lineSpacingRule": {
        // The rule and the scalar are inseparable. Never reinterpret the old
        // role's point value as a multiplier or vice versa.
        const value = properties.get("lineSpacingValue");
        if (!unit && value?.status === "known" && !value.reason) {
          const multiple = raw === "auto";
          const n = multiple ? measure(value, "line240", 240) : measure(value, "twip", 20);
          if (n && (multiple || raw === "atLeast" || raw === "exact")) {
            assign("lineSpacingRule", multiple ? "multiple" : raw);
            assign("lineSpacingValue", n);
            continue;
          }
        }
        break;
      }
      case "lineSpacingValue":
        if (properties.get("lineSpacingRule")?.status === "known") continue;
        break;
      default:
        // The comparison shows other properties in their original units.
        // Style IDs, numbering, section grid and layout-only settings stay local.
        continue;
    }
    skipped.push(label + "无法转换，保留目标设置");
  }
  return { spec, changed, skipped, ...(!supported && { error: "没有可直接复用的格式，请选择其他文字。" }) };
}

/** Conversion allocates paragraph references in document order. Keep that
 * same ordering on the next conversion so existing block IDs and the edit
 * log's base hash remain stable. This is already part of the saved profile. */
export function applyStyleChange(
  profile: StyleProfile, change: DirectStyleChange, inspected: StyleProfile,
): StyleProfile {
  if ("tableLayouts" in change) return { ...profile, tableLayouts: change.tableLayouts };
  if ("role" in change) {
    return { ...profile, typography: { ...profile.typography, [change.role]: change.spec } };
  }
  const ref = change.placement.layout.paragraphLayoutRef;
  const next = { ...profile, picturePlacement: change.placement };
  if (!ref || profile.paragraphLayouts?.some(p => p.id === ref)) return next;
  if (!inspected.paragraphLayouts?.some(p => p.id === ref)) throw Error("未找到图片所在段落的版式。");
  return { ...next, paragraphLayouts: inspected.paragraphLayouts };
}
