import type { StudioActiveSegment } from "../../lib/pdf/dualCompareSync";
import type { FixedZoneParaItem, HfSectionScope } from "../../types/style";
import { UI_SELECT_CLS } from "../common/FormControls";
import { FixedZoneTextSelector } from "./FixedZoneTextSelector";
import { sourceParagraphs } from "./fixedZoneSelectorModel";
import { containsChild } from "./studioRangeRules";
import type { StudioHeaderFooterSectionSummary } from "./studioTrackModel";
import type { useStudioFixedZoneFields } from "./useStudioFixedZoneFields";
import type { useStudioZoning } from "./useStudioZoning";

interface Props {
  fieldsState: ReturnType<typeof useStudioFixedZoneFields>;
  zoning?: ReturnType<typeof useStudioZoning>;
  activeSegment: StudioActiveSegment | null;
  section: StudioHeaderFooterSectionSummary | null;
  onOpenFields: () => void;
}

function fixedParagraphs(
  original: FixedZoneParaItem[],
  zoning: Props["zoning"],
  segment: Props["activeSegment"]
): FixedZoneParaItem[] | undefined {
  if (segment?.id === "saved-prefix" || segment?.id === "saved-suffix") {
    const zone = segment.id === "saved-prefix" ? "prefix" : "suffix";
    return original.filter(p => p.zone === zone);
  }
  const childIdx = zoning?.selectedChildIdx;
  if (childIdx == null || !zoning?.selectedRange || zoning.styleOnly) return;
  const current = zoning.segments.find(s => containsChild(s.range, childIdx));
  if (current?.zoneState !== "fixed") return;
  const children = zoning.report?.children ?? [];
  const anchor = children.find(child => child.childIdx === childIdx)?.anchorBlockId;
  const unique = anchor !== undefined && children.filter(child => child.anchorBlockId === anchor).length === 1;
  return original.filter(p => (p.zone === "prefix" || p.zone === "suffix") &&
    (p.sourceChildIdx === childIdx ||
      (p.sourceChildIdx === undefined && unique && p.anchorBlockId === anchor)));
}

const scopeName = (scope: HfSectionScope) => [
  scope.zone === "header" ? "页眉" : "页脚",
  scope.scopeLabel,
  scope.locked ? "只读" : "",
].join(" ");

export function StudioSegmentFields({ fieldsState, zoning, activeSegment, section, onOpenFields }: Props) {
  const {
    view, loading, applying, errorMsg, statusMsg, altUnpairedMsg, targetMode,
    activeTargetHighlight: highlight, activeHfScopeFilter, focusHfScope,
    focusTargetParagraph, fieldPlan, applyFieldPlan, clearTargetHighlight,
  } = fieldsState;
  const original = view ? sourceParagraphs(view) : [];
  const scopes = section ? view?.hfScopes?.filter(scope =>
    (scope.sectionIndex === section.sectionIndex || scope.syncSectionIndices.includes(section.sectionIndex)) &&
    (!section.sourceZoneHint || section.sourceZoneHint === scope.zone)) ?? [] : [];
  const parts = Array.from(new Map(scopes.map(s => [s.part, s])).values());
  const selectedPart = parts.length === 1 ? parts[0] : parts.find(s =>
    activeHfScopeFilter?.sectionIndex === section?.sectionIndex && activeHfScopeFilter?.part === s.part);
  const choosePart = parts.length > 1 && !selectedPart;
  const candidates = section
    ? original.filter(p => selectedPart && p.part === selectedPart.part)
    : fixedParagraphs(original, zoning, activeSegment);
  if (!candidates) return null;

  // A table anchor only identifies the table. Show the exact cells before
  // offering a writable selection. A tree click has no PDF target metadata.
  const exact = candidates.find(p => p.part === highlight?.part && p.paraIndex === highlight.paraIndex);
  const first = candidates[0];
  const table = !exact && first?.tableId && candidates.every(p =>
    p.part === first.part && p.tableId === first.tableId && p.inTableCell)
    ? { part: first.part, tableId: first.tableId, nonce: -1 } : undefined;
  const target = exact || highlight?.tableId ? highlight : table;
  const paragraphs = exact ? [exact] : candidates;
  const unavailable = altUnpairedMsg || errorMsg;

  return (
    <section data-testid="studio-segment-fields" className="px-[18px] py-4 text-xs leading-5 space-y-2 text-slate-600">
      {parts.length > 1 && (
        <label className="block">
          选择此节的页眉或页脚
          <select
            className={UI_SELECT_CLS}
            data-testid="fz-segment-hf-picker"
            value={selectedPart?.part ?? ""}
            onChange={event => {
              const part = parts.find(scope => scope.part === event.target.value);
              if (section) focusHfScope({ sectionIndex: section.sectionIndex, part: part?.part });
            }}
          >
            <option value="">请选择…</option>
            {parts.map(scope => <option key={scope.part} value={scope.part}>{scopeName(scope)}</option>)}
          </select>
        </label>
      )}
      {unavailable && <p role="alert" className="text-red-700 [overflow-wrap:anywhere]">{unavailable}</p>}
      {statusMsg && <p role="status" className="text-blue-800">{statusMsg}</p>}
      {loading ? <p>正在读取固定区原文…</p> : !choosePart && (
        view && paragraphs.length ? (
          <>
            {exact && candidates.length > 1 && (
              <button
                type="button" data-testid="fz-segment-switch"
                className="text-blue-700 hover:underline cursor-pointer" onClick={clearTargetHighlight}
              >
                {exact.inTableCell ? "重新选择单元格" : "查看本片段所有段落"}
              </button>
            )}
            <FixedZoneTextSelector
              focused
              view={view}
              fieldPlan={fieldPlan}
              onApplyFieldPlan={applyFieldPlan}
              paragraphs={paragraphs}
              activeTargetHighlight={target}
              canEdit={view.canEdit && targetMode === "session"}
              applying={applying}
              onSelectFallbackCell={({ part, paraIndex }) => focusTargetParagraph({ part, paraIndex })}
            />
          </>
        ) : !unavailable && <p>此片段没有可定位的固定段落。请在填写项中核对原文。</p>
      )}
      <button type="button" className="text-blue-700 hover:underline cursor-pointer" onClick={onOpenFields}>
        查看全部填写项
      </button>
    </section>
  );
}
