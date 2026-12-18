import { useState } from "react";
import type { SourceFormatTarget } from "../../types/sourceFormat";
import type { HfSectionScope, StyleProfile } from "../../types/style";
import type { StudioHeaderFooterSectionSummary } from "./studioTrackModel";
import type { StudioZoningController } from "./useStudioZoning";
import { containsChild } from "./studioRangeRules";
import { StudioSourceFormatCard, type EditComparedRole } from "./StudioSourceFormatCard";

interface Props {
  sessionId: string;
  onEditRole?: EditComparedRole;
  zoning: StudioZoningController;
  section: StudioHeaderFooterSectionSummary | null;
  draft: StyleProfile;
}

function sourceZoneLabel(zoning: StudioZoningController, index: number) {
  if (zoning.styleOnly) return "仅采用样式";
  const zone = zoning.segments.find(s => containsChild(s.range, index))?.zoneState;
  if (zone === "excluded") return "已剔除";
  if (!zoning.selectedRange) return "尚未划区";
  return zone === "body" ? "正文范围" : "固定区";
}

function storyTarget(scope: HfSectionScope): SourceFormatTarget {
  const { sectionIndex, zone, headerFooterKind } = scope;
  if (zone !== "header" && zone !== "footer") throw Error("无法识别原文页眉页脚类型");
  return { kind: "headerFooter", sectionIndex, zone, variant: headerFooterKind };
}

function storyKey(scope: HfSectionScope) {
  return scope.zone + "/" + scope.headerFooterKind;
}

function storyLabel(scope: HfSectionScope) {
  const label = scope.zone === "header" ? "页眉" : "页脚";
  return label + " " + scope.scopeLabel;
}

function SourceStorySelection({
  scopes, sessionId, draft, onEditRole,
}: Pick<Props, "sessionId" | "draft" | "onEditRole"> & { scopes: HfSectionScope[] }) {
  const [choice, setChoice] = useState("");
  if (!scopes.length) {
    return (
      <p className="px-[18px] py-3" data-testid="studio-source-no-story">
        本节没有可定位的原文页眉或页脚。
      </p>
    );
  }
  const selected = scopes.length === 1 ? scopes[0] : scopes.find(s => storyKey(s) === choice);
  return (
    <>
      {scopes.length > 1 && (
        <label className="block px-[18px] py-3 text-slate-700">
          查看原文
          <select
            className="mt-1.5 block h-9 w-full rounded-lg border border-slate-200 bg-white px-2"
            data-testid="studio-source-story"
            value={choice}
            onChange={event => setChoice(event.target.value)}
          >
            <option value="" disabled>选择本节的页眉或页脚</option>
            {scopes.map(scope => (
              <option key={storyKey(scope)} value={storyKey(scope)}>{storyLabel(scope)}</option>
            ))}
          </select>
        </label>
      )}
      {selected && (
        <StudioSourceFormatCard
          sessionId={sessionId}
          target={storyTarget(selected)}
          draft={draft}
          onEditRole={onEditRole}
          contextLabel={storyLabel(selected)}
        />
      )}
    </>
  );
}

/** The authored shell can prune or renumber sections. Always use the source scopes here. */
export function StudioSourceSelection({ sessionId, zoning, section, draft, onEditRole }: Props) {
  const { report, selectedChildIdx } = zoning;
  if (!report) return null;
  if (section) {
    const scopes = (report.headerFooterScopes ?? []).filter(s =>
      s.sectionIndex === section.sectionIndex && (!section.sourceZoneHint || section.sourceZoneHint === s.zone)
    );
    return (
      <SourceStorySelection
        key={JSON.stringify([section.sectionIndex, section.sourceZoneHint])}
        scopes={scopes}
        sessionId={sessionId}
        draft={draft}
        onEditRole={onEditRole}
      />
    );
  }
  if (selectedChildIdx === null) return null;
  return (
    <StudioSourceFormatCard
      sessionId={sessionId}
      target={{ kind: "body", childIdx: selectedChildIdx }}
      draft={draft}
      onEditRole={onEditRole}
      contextLabel={sourceZoneLabel(zoning, selectedChildIdx)}
    />
  );
}
