import { useState } from "react";
import { isHeadingLevelManaged } from "../../lib/numbering";
import { useAppStore } from "../../store/useAppStore";
import type { StudioDraftSessionInfo } from "../../types/studioCompare";
import type { DotxTemplateEntry, DoubleNumberingReport, HeadingNumbering } from "../../types/style";

type NumberingChoice = "native" | "suppress";

interface Resolution {
  key: string;
  mode: NumberingChoice;
  numbered: boolean;
}

export interface ResolvedDoubleNumberingState {
  status: "none" | "suspected" | "confirm_needed" | "resolved";
  report: DoubleNumberingReport | null;
}

function hasActiveNumbering(report: DoubleNumberingReport | null, numbering: HeadingNumbering) {
  if (!numbering.enabled || !report) return false;
  return report.affectedRoles.some(({ role }) => {
    const level = role === "h1" ? 1 : role === "h2" ? 2 : role === "h3" ? 3 : role === "h4" ? 4 : null;
    return level !== null && isHeadingLevelManaged(level, numbering);
  });
}

/** Only numbering diagnostics may affect delivery. The source has no authority
 * to change the selected style profile, its bindings or the user's draft. */
export function useStudioNumberingSafety(
  template: DotxTemplateEntry | null,
  numbering: HeadingNumbering
) {
  const resolvedDoubleNumberingKeys = useAppStore((s) => s.resolvedDoubleNumberingKeys);
  const resolveChoice = useAppStore((s) => s.resolveDoubleNumberingChoice);
  const [session, setExemplarSession] = useState<StudioDraftSessionInfo | null>(null);
  const [resolution, setResolution] = useState<Resolution | null>(null);
  const source = session?.doubleNumbering?.hasNativeHeadingNumbering ? session : null;
  const inspected = source?.doubleNumbering ??
    (template?.doubleNumbering?.hasNativeHeadingNumbering ? template.doubleNumbering : null);
  // The session inspects once, before the author can enable OneDoc numbering.
  // A newly participating level turns a suspected overlap into a confirmed one.
  const numbered = hasActiveNumbering(inspected, numbering);
  const report = numbered && inspected && inspected.severity !== "confirmed"
    ? { ...inspected, severity: "confirmed" }
    : inspected;
  const templateKey = template ? `${template.id}:${template.shellHash}` : null;
  const key = source ? `session:${source.sessionId}:${source.sourceFilePath}` : templateKey;
  const previous = resolution?.key === key ? resolution : null;
  // A decision made with automatic numbering off needs reconsideration when enabled.
  const savedApplies = !source && template && templateKey &&
    (!numbered || hasActiveNumbering(report, template.profile.numbering));
  const choice = previous
    ? previous.numbered || !numbered ? previous.mode : undefined
    : savedApplies ? resolvedDoubleNumberingKeys[templateKey] : undefined;
  const doubleNumberingState: ResolvedDoubleNumberingState = {
    report: report ?? null,
    status: !report ? "none" : choice ? "resolved"
      : report.severity === "confirmed" ? "confirm_needed" : "suspected",
  };
  const savedChoice = template?.doubleNumbering?.recommendedChoice;
  const effectiveHeadingNumberingMode: NumberingChoice | undefined = report
    ? choice ?? (report.recommendedChoice === "suppress" ? "suppress" : "native")
    : savedChoice === "suppress" || savedChoice === "native" ? savedChoice : undefined;

  async function markDoubleNumberingResolved(mode: NumberingChoice, explicitTemplateId?: string) {
    const targetId = explicitTemplateId ?? (source ? undefined : template?.id);
    if (targetId) {
      await resolveChoice(targetId, mode);
      const state = useAppStore.getState();
      const entry = state.dotxTemplates.find((t) => t.id === targetId) ??
        (state.activeNativeTemplate?.id === targetId ? state.activeNativeTemplate : null);
      if (!entry || state.resolvedDoubleNumberingKeys[`${entry.id}:${entry.shellHash}`] !== mode) {
        return false;
      }
    }
    if (key && (!explicitTemplateId || (!source && explicitTemplateId === template?.id))) {
      setResolution({ key, mode, numbered });
    }
    return true;
  }

  return {
    setExemplarSession,
    doubleNumberingState,
    effectiveHeadingNumberingMode,
    resolvedDoubleNumberingKeys,
    markDoubleNumberingResolved,
    clearNumberingDecision: () => setResolution(null),
  };
}

export interface DoubleNumberingComparisonTokens {
  prefixToStrike: string | null;
  cleanHeading: string;
  actualCombinedPreview: string;
  expectedHeading: string;
}

export function buildDoubleNumberingComparisonTokens(
  report: DoubleNumberingReport
): DoubleNumberingComparisonTokens {
  const firstConfirmed =
    report.affectedRoles.find((h) => h.severity === "confirmed") ??
    report.affectedRoles[0];
  const expectedHeading = (
    report.sampleExpectedHeading ??
    firstConfirmed?.expectedHeading ??
    ""
  ).trim();
  const actualCombinedPreview = (
    report.sampleActualCombinedPreview ??
    firstConfirmed?.actualCombinedPreview ??
    ""
  ).trim();

  if (
    expectedHeading &&
    actualCombinedPreview &&
    actualCombinedPreview.length > expectedHeading.length &&
    actualCombinedPreview.endsWith(expectedHeading)
  ) {
    const prefix = actualCombinedPreview
      .slice(0, actualCombinedPreview.length - expectedHeading.length)
      .trim();
    if (prefix) {
      return {
        prefixToStrike: prefix,
        cleanHeading: expectedHeading,
        actualCombinedPreview,
        expectedHeading,
      };
    }
  }

  return {
    prefixToStrike: null,
    cleanHeading: expectedHeading || actualCombinedPreview,
    actualCombinedPreview,
    expectedHeading,
  };
}
