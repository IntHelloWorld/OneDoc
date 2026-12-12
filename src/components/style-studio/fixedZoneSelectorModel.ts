import type { PdfTargetAnchorMeta } from "../pdf/PdfJsSurface";
import type {
  FixedZoneFieldCandidate,
  FixedZoneParaItem,
  FixedZoneTextView,
  HfSectionScope,
} from "../../types/style";

export type FixedZoneParaSegKind = "locked" | "tagged" | "candidate" | "fixedLiteral";

export interface FixedZoneParaSeg {
  key: string;
  start: number;
  end: number;
  text: string;
  kind: FixedZoneParaSegKind;
  badgeLabel?: string;
  fieldKey?: string;
  candidate?: FixedZoneFieldCandidate;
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
  occurrenceCount: number;
  locations: FieldOccurrenceLocation[];
  hasFallbackCoverage?: boolean;
}

export type PaneATargetResolution =
  | {
      kind: "hf";
      zone: "header" | "footer";
      sectionIndex: number;
      scope: HfSectionScope | null;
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

export function buildParaSegments(
  para: FixedZoneParaItem,
  paraCandidates: readonly FixedZoneFieldCandidate[],
  dismissedCandidateIds?: ReadonlySet<string>
): FixedZoneParaSeg[] {
  const chars = Array.from(para.text);
  const total = chars.length;

  type Marker = {
    priority: number;
    start: number;
    end: number;
    kind: "locked" | "tagged" | "candidate";
    label: string;
    fieldKey?: string;
    candidate?: FixedZoneFieldCandidate;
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

  for (const cand of paraCandidates) {
    if (dismissedCandidateIds?.has(cand.candidateId)) continue;
    if (cand.part !== para.part || cand.paraIndex !== para.paraIndex) continue;
    markers.push({
      priority: 2,
      start: cand.charStart,
      end: cand.charEnd,
      kind: "candidate",
      label: cand.suggestedKey,
      candidate: cand,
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
    if (clampedStart > m.start && m.priority > 1) {
      continue;
    }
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
        candidate: m.candidate,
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
        snippet: para.text.trim().slice(0, 48),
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

function parseOdpNumericIndex(blockId: string | undefined): number | null {
  if (!blockId) return null;
  const match = blockId.match(/^odp(\d+)$/i);
  if (!match) return null;
  const parsed = Number.parseInt(match[1], 10);
  return Number.isFinite(parsed) ? parsed : null;
}

export function resolvePaneATargetAnchor(
  anchorId: string,
  meta: PdfTargetAnchorMeta,
  view: FixedZoneTextView | null | undefined
): PaneATargetResolution {
  if (meta.zoneHint === "header" || meta.zoneHint === "footer") {
    const scopes = (view?.hfScopes ?? []).filter((s) => s.zone === meta.zoneHint);
    const refOdp = parseOdpNumericIndex(meta.nearestBlockId || anchorId);
    let sectionIndex = 1;
    if (refOdp !== null && scopes.length > 0) {
      let bestSec = 1;
      let bestAnchor = -1;
      for (const s of scopes) {
        const sNum = parseOdpNumericIndex(s.anchorBlockId);
        if (sNum !== null && sNum <= refOdp && sNum >= bestAnchor) {
          bestAnchor = sNum;
          bestSec = s.sectionIndex;
        }
      }
      sectionIndex = bestSec;
    } else if (scopes.length > 0) {
      sectionIndex = scopes[0].sectionIndex;
    }

    const secScopes = scopes.filter((s) => s.sectionIndex === sectionIndex);
    const desiredKind =
      meta.page === 1 ? "first" : meta.page % 2 === 0 ? "even" : "default";
    const chosen =
      secScopes.find((s) => s.headerFooterKind === desiredKind) ??
      secScopes.find((s) => s.headerFooterKind === "default") ??
      secScopes[0] ??
      scopes[0] ??
      null;

    return {
      kind: "hf",
      zone: meta.zoneHint,
      sectionIndex: chosen?.sectionIndex ?? sectionIndex,
      scope: chosen,
    };
  }

  const matchedParas = (view?.paragraphs ?? []).filter(
    (p) => p.anchorBlockId === anchorId
  );
  if (matchedParas.length > 0) {
    const tableFallbackPara = matchedParas.find(
      (p) => p.anchorConfidence === "table_fallback" && p.tableId
    );
    if (tableFallbackPara?.tableId) {
      const cellParas = (view?.paragraphs ?? []).filter(
        (p) => p.tableId === tableFallbackPara.tableId
      );
      return {
        kind: "table_fallback",
        anchorId,
        tableId: tableFallbackPara.tableId,
        zone: tableFallbackPara.zone,
        part: tableFallbackPara.part,
        cellParas: cellParas.length > 0 ? cellParas : matchedParas,
      };
    }
    return {
      kind: "paragraph",
      anchorId,
      para: matchedParas[0],
    };
  }

  return { kind: "segment", anchorId };
}
