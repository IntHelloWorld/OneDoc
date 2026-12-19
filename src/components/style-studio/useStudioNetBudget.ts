import { useCallback, useEffect, useMemo, useState } from "react";
import { estimateStudioNetBudget, isTauriRuntime } from "../../lib/tauri";
import type { DocBlock } from "../../types/document";
import type {
  OdtplNetBudgetReport,
  StudioZoneSelection,
  TemplateSkeleton,
} from "../../types/style";

const BUDGET_ESTIMATE_DEBOUNCE_MS = 180;

export interface UseStudioNetBudgetParams {
  active: boolean;
  sessionId?: string | null;
  sourceFilePath?: string | null;
  templateId?: string | null;
  zoneSelection?: StudioZoneSelection;
  skeletonBlocks?: readonly DocBlock[];
  fixedZoneRevision?: number;
}

export function useStudioNetBudget({
  active,
  sessionId,
  sourceFilePath,
  templateId,
  zoneSelection,
  skeletonBlocks,
  fixedZoneRevision = 0,
}: UseStudioNetBudgetParams) {
  const [report, setReport] = useState<OdtplNetBudgetReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);

  const trimmedSessionId = sessionId?.trim() || undefined;
  const trimmedSourcePath = sourceFilePath?.trim() || undefined;
  const trimmedTemplateId = templateId?.trim() || undefined;

  const zoneKey = useMemo(
    () => (zoneSelection ? JSON.stringify(zoneSelection) : ""),
    [zoneSelection]
  );
  const skeletonPayload: TemplateSkeleton | undefined = useMemo(
    () =>
      skeletonBlocks && skeletonBlocks.length > 0
        ? { version: 1, blocks: [...skeletonBlocks] }
        : undefined,
    [skeletonBlocks]
  );
  const skeletonKey = useMemo(
    () => (skeletonPayload ? JSON.stringify(skeletonPayload) : ""),
    [skeletonPayload]
  );

  const canQuery =
    active &&
    isTauriRuntime() &&
    Boolean(trimmedSessionId || trimmedSourcePath || trimmedTemplateId);

  useEffect(() => {
    if (!canQuery) {
      setReport(null);
      setLoading(false);
      setError(null);
      return;
    }

    let cancelled = false;
    setLoading(true);
    const timer = setTimeout(() => {
      void estimateStudioNetBudget({
        sessionId: trimmedSessionId,
        expectedFieldRevision: trimmedSessionId ? fixedZoneRevision : undefined,
        sourceFilePath: trimmedSessionId ? undefined : trimmedSourcePath,
        templateId:
          trimmedSessionId || trimmedSourcePath ? undefined : trimmedTemplateId,
        zoneSelection,
        skeleton: skeletonPayload,
      })
        .then((res) => {
          if (cancelled) return;
          setReport(res);
          setError(null);
        })
        .catch((err) => {
          if (cancelled) return;
          const msg = String(err);
          if (msg.includes("Cannot read properties of undefined")) {
            setReport(null);
            setError(null);
            return;
          }
          setError(msg);
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    }, BUDGET_ESTIMATE_DEBOUNCE_MS);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [
    canQuery,
    trimmedSessionId,
    trimmedSourcePath,
    trimmedTemplateId,
    zoneKey,
    skeletonKey,
    fixedZoneRevision,
    nonce,
  ]);

  const refresh = useCallback(() => {
    setNonce((n) => n + 1);
  }, []);

  return { report, loading, error, refresh };
}
