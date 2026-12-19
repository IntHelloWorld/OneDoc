import type { DocxBodyChild } from "../../types/studioCompare";
import type { PdfTargetAnchorMeta } from "../pdf/PdfJsSurface";
import type {
  FixedZoneParaItem,
  FixedZoneTextView,
  HfSectionScope,
} from "../../types/style";

export type FixedZoneParaSegKind = "locked" | "tagged" | "fixedLiteral";

export interface FixedZoneParaSeg {
  key: string;
  start: number;
  end: number;
  text: string;
  kind: FixedZoneParaSegKind;
  badgeLabel?: string;
  fieldKey?: string;
}

export interface FieldOccurrenceLocation {
  id: string;
  fieldKey: string;
  part: string;
  zone: "prefix" | "suffix" | "header" | "footer";
  paraIndex: number;
  charStart: number;
  charEnd: number;
  anchorBlockId?: string;
  sectionIndex?: number;
  locationLabel: string;
  snippet: string;
}

export interface GlobalFieldInventoryGroup {
  fieldKey: string;
  label?: string;
  occurrenceCount: number;
  locations: FieldOccurrenceLocation[];
  hasFallbackCoverage?: boolean;
}

export type PaneATargetResolution =
  | { kind: "choose_scope" }
  | {
      kind: "hf";
      zone: "header" | "footer";
      sectionIndex: number;
      scope: HfSectionScope;
    }
  | {
      kind: "table_fallback";
      anchorId: string;
      tableId: string;
      zone: FixedZoneParaItem["zone"];
      part: string;
      cellParas: FixedZoneParaItem[];
    }
  | {
      kind: "paragraph";
      anchorId: string;
      para: FixedZoneParaItem;
    }
  | {
      kind: "segment";
      anchorId: string;
    };

export const ZONE_LABELS: Record<string, string> = {
  prefix: "前置固定区",
  suffix: "后置固定区",
  header: "页眉",
  footer: "页脚",
};

export function paraKeyOf(part: string, paraIndex: number): string {
  return `${part}::${paraIndex}`;
}

/** A paired Word shape can have Choice and Fallback paragraphs for one occurrence. */
export function primaryParagraph(para: FixedZoneParaItem): boolean {
  if (para.canonicalParaIndex !== undefined) return para.canonicalParaIndex === para.paraIndex;
  return !(para.altPairingStatus === "paired" && para.altBranch === "fallback" && para.pairedParaIndex !== undefined);
}

export function sourceParagraphs(view: FixedZoneTextView) {
  return (view.sourceParagraphs ?? view.paragraphs).filter(primaryParagraph);
}

export function fieldLockReason(para: FixedZoneParaItem, view: FixedZoneTextView): string | undefined {
  if (!view.canEdit) return view.readOnlyReason || "当前固定区只读。";
  if (para.altPairingStatus === "unpaired") {
    return para.altBlockedReason || "Word 的两个显示分支不一致，请在 Word 中微调固定区。";
  }
  if (para.zone !== "header" && para.zone !== "footer") return;
  const locked = view.hfScopes?.find(scope => scope.part === para.part && scope.locked);
  const lock = view.headerFooterLock;
  if (locked || (lock?.locked && (!lock.lockedParts.length || lock.lockedParts.includes(para.part)))) {
    return (locked?.lockReasons ?? lock?.reasons)?.join("，") || "本页眉页脚已锁定。";
  }
}

export function linkedScopeText(view: FixedZoneTextView, para: FixedZoneParaItem) {
  const scopes = view.hfScopes?.filter(s => s.part === para.part) ?? [];
  const shared = [...new Set(scopes.flatMap(scope => [scope.sectionIndex, ...scope.syncSectionIndices]))].sort((a, b) => a - b);
  if (!shared.length) return;
  const kinds = [...new Set(scopes.map(s => ({ default: "常规页", first: "首页", even: "偶数页" })[s.headerFooterKind]))];
  return `${kinds.join("、")}　${shared.length > 1 ? "修改将同步第 " : "第 "}${shared.join("、")} 节`;
}

export function buildParaSegments(
  para: FixedZoneParaItem,
): FixedZoneParaSeg[] {
  const chars = Array.from(para.text);
  const total = chars.length;

  type Marker = {
    priority: number;
    start: number;
    end: number;
    kind: "locked" | "tagged";
    label: string;
    fieldKey?: string;
  };
  const markers: Marker[] = [];

  for (const lock of para.lockedSpans) {
    markers.push({
      priority: 0,
      start: lock.charStart,
      end: lock.charEnd,
      kind: "locked",
      label: lock.label,
    });
  }

  for (const tok of para.existingTokens) {
    markers.push({
      priority: 1,
      start: tok.charStart,
      end: tok.charEnd,
      kind: "tagged",
      label: tok.fieldKey,
      fieldKey: tok.fieldKey,
    });
  }

  markers.sort(
    (a, b) => a.start - b.start || a.priority - b.priority || b.end - a.end
  );

  const out: FixedZoneParaSeg[] = [];
  let cursor = 0;

  for (let i = 0; i < markers.length; i += 1) {
    const m = markers[i];
    if (m.end <= cursor) continue;
    const clampedStart = Math.max(cursor, m.start);
    if (clampedStart > cursor) {
      out.push({
        key: `lit-${cursor}-${clampedStart}`,
        start: cursor,
        end: clampedStart,
        text: chars.slice(cursor, clampedStart).join(""),
        kind: "fixedLiteral",
      });
    }
    const clampedEnd = Math.min(total, Math.max(clampedStart, m.end));
    if (clampedEnd > clampedStart) {
      out.push({
        key: `${m.kind}-${i}-${clampedStart}`,
        start: clampedStart,
        end: clampedEnd,
        text: chars.slice(clampedStart, clampedEnd).join(""),
        kind: m.kind,
        badgeLabel: m.label,
        fieldKey: m.fieldKey,
      });
      cursor = clampedEnd;
    }
  }

  if (cursor < total) {
    out.push({
      key: `lit-${cursor}-${total}`,
      start: cursor,
      end: total,
      text: chars.slice(cursor).join(""),
      kind: "fixedLiteral",
    });
  }

  return out;
}

export function formatCellCoordLabel(para: FixedZoneParaItem): string | null {
  if (!para.inTableCell) return null;
  if (para.rowIndex !== undefined && para.colIndex !== undefined) {
    return `第 ${para.rowIndex + 1} 行 第 ${para.colIndex + 1} 列`;
  }
  return "表格单元格";
}

export function formatParaLocationLabel(
  para: FixedZoneParaItem,
  hfScopes?: readonly HfSectionScope[]
): string {
  const cellCoord = formatCellCoordLabel(para);
  if (para.zone === "header" || para.zone === "footer") {
    const matching = hfScopes?.filter((s) => s.part === para.part) ?? [];
    const zoneName = ZONE_LABELS[para.zone] ?? para.zone;
    if (matching.length > 0) {
      const primary = matching[0];
      return cellCoord
        ? `${zoneName} ${primary.scopeLabel} ${cellCoord}`
        : `${zoneName} ${primary.scopeLabel} 第 ${para.paraIndex + 1} 段`;
    }
    return cellCoord
      ? `${zoneName} (${para.part}) ${cellCoord}`
      : `${zoneName} (${para.part}) 第 ${para.paraIndex + 1} 段`;
  }
  const zoneName = ZONE_LABELS[para.zone] ?? para.zone;
  return cellCoord
    ? `${zoneName} ${cellCoord}`
    : `${zoneName} 第 ${para.paraIndex + 1} 段`;
}

export function buildGlobalFieldsInventory(
  view: FixedZoneTextView | null | undefined
): GlobalFieldInventoryGroup[] {
  if (!view) return [];
  const fieldMetaByKey = new Map(view.fields.map((f) => [f.key, f]));
  const map = new Map<string, FieldOccurrenceLocation[]>();

  for (const para of view.paragraphs) {
    if (!primaryParagraph(para)) continue;
    const locLabel = formatParaLocationLabel(para, view.hfScopes);
    const matchingScopes =
      para.zone === "header" || para.zone === "footer"
        ? view.hfScopes?.filter((s) => s.part === para.part) ?? []
        : [];
    const secIdx = matchingScopes[0]?.sectionIndex;
    for (const tok of para.existingTokens) {
      const list = map.get(tok.fieldKey) ?? [];
      list.push({
        id: `${para.part}::${para.paraIndex}::${tok.charStart}`,
        fieldKey: tok.fieldKey,
        part: para.part,
        zone: para.zone,
        paraIndex: para.paraIndex,
        charStart: tok.charStart,
        charEnd: tok.charEnd,
        anchorBlockId: para.anchorBlockId,
        sectionIndex: secIdx,
        locationLabel: locLabel,
        snippet: Array.from(para.text).slice(Math.max(0, tok.charStart - 14), tok.charEnd + 14).join(""),
      });
      map.set(tok.fieldKey, list);
    }
  }

  for (const f of view.fields) {
    if (!map.has(f.key)) {
      map.set(f.key, []);
    }
  }

  return Array.from(map.entries()).map(([fieldKey, locations]) => ({
    fieldKey,
    label: fieldMetaByKey.get(fieldKey)?.label,
    occurrenceCount: locations.length,
    locations,
    hasFallbackCoverage: fieldMetaByKey.get(fieldKey)?.hasFallbackCoverage,
  }));
}

export function formatSameNameSyncNotice(
  fieldKey: string,
  groups: readonly GlobalFieldInventoryGroup[]
): string | null {
  const trimmed = fieldKey.trim();
  if (!trimmed) return null;
  const hit = groups.find((g) => g.fieldKey === trimmed);
  if (!hit || hit.occurrenceCount === 0) return null;
  const previewLocs = hit.locations
    .slice(0, 3)
    .map((l) => l.locationLabel)
    .join("、");
  const suffix = hit.locations.length > 3 ? ` 等 ${hit.occurrenceCount} 处` : "";
  return `出现在 ${hit.occurrenceCount} 处：${previewLocs}${suffix}（同名同步）`;
}

export function resolvePaneATargetAnchor(
  anchorId: string,
  meta: PdfTargetAnchorMeta,
  view: FixedZoneTextView | null | undefined,
  children: readonly DocxBodyChild[],
): PaneATargetResolution {
  if (meta.zoneHint === "header" || meta.zoneHint === "footer") {
    const scopes = (view?.hfScopes ?? []).filter((s) => s.zone === meta.zoneHint);
    const exact = scopes.filter(scope => scope.anchorBlockId === anchorId);
    const nearest = meta.nearestBlockId ?? anchorId;
    const anchored = children.filter(child => child.anchorBlockId === nearest);
    // Page parity does not identify a story. Section numbering can restart,
    // and a title-page header may first appear far from PDF page one.
    const inSection = anchored.length === 1
      ? scopes.filter(scope => scope.sectionIndex === anchored[0].sectionIndex)
      : [];
    const matching = exact.length ? exact : inSection;
    if (matching.length !== 1) return { kind: "choose_scope" };
    const scope = matching[0];
    return { kind: "hf", zone: meta.zoneHint, sectionIndex: scope.sectionIndex, scope };
  }

  const paragraphs = view ? sourceParagraphs(view) : [];
  const matchedParas = paragraphs.filter(
    (p) => p.anchorBlockId === anchorId
  );
  if (matchedParas.length > 0) {
    const tableFallbackPara = matchedParas.find(
      (p) => p.anchorConfidence === "table_fallback" && p.tableId
    );
    if (tableFallbackPara?.tableId) {
      const cellParas = paragraphs.filter(
        (p) => p.part === tableFallbackPara.part && p.tableId === tableFallbackPara.tableId
      );
      return {
        kind: "table_fallback",
        anchorId,
        tableId: tableFallbackPara.tableId,
        zone: tableFallbackPara.zone,
        part: tableFallbackPara.part,
        cellParas,
      };
    }
    if (matchedParas.length !== 1) return { kind: "segment", anchorId };
    return {
      kind: "paragraph",
      anchorId,
      para: matchedParas[0],
    };
  }

  return { kind: "segment", anchorId };
}
