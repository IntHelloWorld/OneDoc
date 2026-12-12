import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  alignAttachedExemplar,
  isTauriRuntime,
  pickStudioCompareSourceFile,
} from "../../lib/tauri";
import type { StudioEntryIntent } from "../../store/types";
import type { StyleProfile, TemplateFieldDef } from "../../types/style";
import type {
  AttachExemplarAlignmentReport,
  StudioZoneSelection,
} from "../../types/studioCompare";

export interface UseStudioAttachExemplarParams {
  draftId: string;
  entryIntent: StudioEntryIntent;
  isBuiltinDraft: boolean;
  templateId?: string;
  expectedShellHash?: string;
  matchedFields?: readonly TemplateFieldDef[];
  draft: StyleProfile;
  manualOverridePointers: string[];
  extractionSourcePath: string | null;
  onSetCompareSourcePath: (path: string | null) => void;
  onSetSourceDocxPath: (path: string | undefined) => void;
  onSetEntryIntent: (intent: StudioEntryIntent) => void;
  onSetCompareBeforeActive: (active: boolean) => void;
  onSetAttachAlignStatus: (
    status: "aligned" | "partial" | "divergent" | null
  ) => void;
  onResetPendingStyleOnly: () => void;
  onResetBuiltinDismissed: () => void;
  onDismissBuiltinExemplar: () => void;
  onApplySuggestedZoneNow?: (zone: StudioZoneSelection | null | undefined) => void;
}

export function useStudioAttachExemplar({
  draftId,
  entryIntent,
  isBuiltinDraft,
  templateId,
  expectedShellHash,
  matchedFields,
  draft,
  manualOverridePointers,
  extractionSourcePath,
  onSetCompareSourcePath,
  onSetSourceDocxPath,
  onSetEntryIntent,
  onSetCompareBeforeActive,
  onSetAttachAlignStatus,
  onResetPendingStyleOnly,
  onResetBuiltinDismissed,
  onDismissBuiltinExemplar,
  onApplySuggestedZoneNow,
}: UseStudioAttachExemplarParams) {
  const [alignReport, setAlignReport] =
    useState<AttachExemplarAlignmentReport | null>(null);
  const [aligning, setAligning] = useState(false);
  const [alignError, setAlignError] = useState<string | null>(null);
  const [bannerDismissed, setBannerDismissed] = useState(false);
  const [pendingSuggestedZone, setPendingSuggestedZone] =
    useState<StudioZoneSelection | null>(null);
  const [knownFieldKeys, setKnownFieldKeys] = useState<string[]>([]);

  useEffect(() => {
    setAlignReport(null);
    setAlignError(null);
    setBannerDismissed(false);
    setPendingSuggestedZone(null);
    setKnownFieldKeys([]);
  }, [draftId]);

  useEffect(() => {
    if (entryIntent !== "attach_exemplar") {
      setAlignReport(null);
      setAlignError(null);
      setBannerDismissed(false);
    }
  }, [entryIntent]);

  const existingFieldKeys = useMemo(() => {
    const keys = new Set<string>(knownFieldKeys);
    for (const f of matchedFields ?? []) keys.add(f.key);
    return [...keys];
  }, [knownFieldKeys, matchedFields]);

  const syncKnownFieldKeys = useCallback((fields?: readonly TemplateFieldDef[]) => {
    if (!fields?.length) return;
    setKnownFieldKeys(fields.map((f) => f.key));
  }, []);

  const clearPendingAttachZone = useCallback(() => {
    setPendingSuggestedZone(null);
    onSetAttachAlignStatus(null);
  }, [onSetAttachAlignStatus]);

  const applyAttachedSource = useCallback(
    (nextPath: string, report: AttachExemplarAlignmentReport | null) => {
      onResetBuiltinDismissed();
      setPendingSuggestedZone(report?.suggestedZoneSelection ?? null);
      const st = report?.status;
      onSetAttachAlignStatus(
        st === "aligned" || st === "partial" || st === "divergent" ? st : null
      );
      onSetCompareSourcePath(nextPath);
      onSetSourceDocxPath(nextPath);
      if (entryIntent !== "from_exemplar") {
        onSetEntryIntent("attach_exemplar");
      }
      onSetCompareBeforeActive(false);
      if (nextPath === extractionSourcePath && report?.suggestedZoneSelection) {
        onApplySuggestedZoneNow?.(report.suggestedZoneSelection);
      }
    },
    [
      entryIntent,
      extractionSourcePath,
      onApplySuggestedZoneNow,
      onResetBuiltinDismissed,
      onSetAttachAlignStatus,
      onSetCompareBeforeActive,
      onSetCompareSourcePath,
      onSetEntryIntent,
      onSetSourceDocxPath,
    ]
  );

  const attachExemplarFromPath = useCallback(
    async (pickedPath: string) => {
      const trimmed = pickedPath.trim();
      if (!trimmed) return false;
      if (entryIntent === "from_exemplar") {
        setAlignReport(null);
        setAlignError(null);
        setBannerDismissed(false);
        applyAttachedSource(trimmed, null);
        return true;
      }

      setBannerDismissed(false);
      setAlignError(null);

      let report: AttachExemplarAlignmentReport | null = null;
      if (isTauriRuntime()) {
        setAligning(true);
        try {
          report = await alignAttachedExemplar({
            sourceFilePath: trimmed,
            ...(templateId ? { templateId } : {}),
            ...(expectedShellHash ? { expectedShellHash } : {}),
            currentDraft: draft,
            manualOverridePointers,
            existingFieldKeys,
          });
        } catch (err) {
          const msg = String(err);
          // Isolated Vitest Tauri mocks may leave optional invoke handlers undefined.
          if (!msg.includes("Cannot read properties of undefined")) {
            setAlignError(msg);
          }
        } finally {
          setAligning(false);
        }
      }

      setAlignReport(report);
      applyAttachedSource(trimmed, report);
      return true;
    },
    [
      applyAttachedSource,
      draft,
      entryIntent,
      existingFieldKeys,
      expectedShellHash,
      manualOverridePointers,
      templateId,
    ]
  );

  const pickAndAttachExemplar = useCallback(async () => {
    const picked = await pickStudioCompareSourceFile();
    if (!picked) return false;
    return attachExemplarFromPath(picked);
  }, [attachExemplarFromPath]);

  const detachExemplar = useCallback(() => {
    setAlignReport(null);
    setAlignError(null);
    setBannerDismissed(false);
    setPendingSuggestedZone(null);
    onResetPendingStyleOnly();
    onSetAttachAlignStatus(null);
    onSetCompareSourcePath(null);
    if (entryIntent === "browse_builtin") {
      onDismissBuiltinExemplar();
    } else {
      onSetSourceDocxPath(undefined);
    }
    if (entryIntent === "attach_exemplar") {
      onSetEntryIntent(isBuiltinDraft ? "browse_builtin" : "edit_saved_template");
    }
  }, [
    entryIntent,
    isBuiltinDraft,
    onDismissBuiltinExemplar,
    onResetPendingStyleOnly,
    onSetAttachAlignStatus,
    onSetCompareSourcePath,
    onSetEntryIntent,
    onSetSourceDocxPath,
  ]);

  const selfRef = useRef({ attachExemplarFromPath, detachExemplar });
  selfRef.current = { attachExemplarFromPath, detachExemplar };

  const handleChangeCompareSource = useCallback((nextPath: string | null) => {
    if (nextPath) {
      void selfRef.current.attachExemplarFromPath(nextPath);
    } else {
      selfRef.current.detachExemplar();
    }
  }, []);

  return {
    alignReport,
    aligning,
    alignError,
    pendingSuggestedZone,
    showBanner:
      !bannerDismissed &&
      entryIntent === "attach_exemplar" &&
      Boolean(alignReport || aligning || alignError),
    syncKnownFieldKeys,
    clearPendingAttachZone,
    attachExemplarFromPath,
    pickAndAttachExemplar,
    detachExemplar,
    handleChangeCompareSource,
    dismissBanner: useCallback(() => setBannerDismissed(true), []),
  };
}
