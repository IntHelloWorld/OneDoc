import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  alignAttachedExemplar,
  isTauriRuntime,
  pickStudioCompareSourceFile,
} from "../../lib/tauri";
import type { StudioEntryIntent } from "../../store/types";
import type { StudioZoneSelection, StyleProfile, TemplateFieldDef } from "../../types/style";
import type { AttachExemplarAlignmentReport } from "../../types/studioCompare";

export interface UseStudioAttachExemplarParams {
  draftId: string;
  entryIntent: StudioEntryIntent;
  isBuiltinDraft: boolean;
  templateId?: string;
  expectedShellHash?: string;
  matchedFields?: readonly TemplateFieldDef[];
  draft: StyleProfile;
  zoneSelection?: StudioZoneSelection;
  extractionSourcePath: string | null;
  onSetCompareSourcePath: (path: string | null) => void;
  onSetSourceDocxPath: (path: string | undefined) => void;
  onSetEntryIntent: (intent: StudioEntryIntent) => void;
  onSetCompareBeforeActive: (active: boolean) => void;
  onResetPendingStyleOnly: () => void;
  onResetBuiltinDismissed: () => void;
  onDismissBuiltinExemplar: () => void;
}

export function useStudioAttachExemplar({
  draftId,
  entryIntent,
  isBuiltinDraft,
  templateId,
  expectedShellHash,
  matchedFields,
  draft,
  zoneSelection,
  extractionSourcePath,
  onSetCompareSourcePath,
  onSetSourceDocxPath,
  onSetEntryIntent,
  onSetCompareBeforeActive,
  onResetPendingStyleOnly,
  onResetBuiltinDismissed,
  onDismissBuiltinExemplar,
}: UseStudioAttachExemplarParams) {
  const [alignReport, setAlignReport] =
    useState<AttachExemplarAlignmentReport | null>(null);
  const [aligning, setAligning] = useState(false);
  const [alignError, setAlignError] = useState<string | null>(null);
  const [bannerDismissed, setBannerDismissed] = useState(false);
  const requestSeq = useRef(0);
  const initialAlignment = useRef<{
    draftId: string;
    source: string;
    report: AttachExemplarAlignmentReport;
  } | null>(null);
  const [knownFieldKeys, setKnownFieldKeys] = useState<string[]>([]);

  useEffect(() => {
    setAlignReport(null);
    setAligning(false);
    setAlignError(null);
    setBannerDismissed(false);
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
    if (!fields) return;
    setKnownFieldKeys(fields.map((f) => f.key));
  }, []);

  // A range check reads the current draft and explicit fields once. Inspector
  // focus, field-view refreshes and unrelated style changes never start a check.
  const range = zoneSelection?.mode === "userTopLevelRange" ? zoneSelection : undefined;
  const rangeKey = JSON.stringify(range);
  const alignmentInputs = useRef({ draft, existingFieldKeys, range });
  alignmentInputs.current = { draft, existingFieldKeys, range };

  const checkAlignment = useCallback(
    async (sourceFilePath: string, seq: number, selection?: StudioZoneSelection) => {
      const inputs = alignmentInputs.current;
      setBannerDismissed(false);
      setAligning(true);
      setAlignError(null);
      try {
        const report = await alignAttachedExemplar({
          sourceFilePath,
          ...(templateId ? { templateId } : {}),
          ...(expectedShellHash ? { expectedShellHash } : {}),
          ...(selection ? { zoneSelection: selection } : {}),
          currentDraft: inputs.draft,
          existingFieldKeys: inputs.existingFieldKeys,
        });
        if (seq !== requestSeq.current) return false;
        if (!selection) {
          initialAlignment.current = { draftId, source: sourceFilePath, report };
        }
        setAlignReport(report);
        return true;
      } catch (error) {
        if (seq === requestSeq.current) setAlignError(String(error));
        return false;
      } finally {
        if (seq === requestSeq.current) setAligning(false);
      }
    },
    [draftId, expectedShellHash, templateId]
  );

  useEffect(() => {
    setAligning(false);
    if (entryIntent === "attach_exemplar" && extractionSourcePath) {
      const selected = alignmentInputs.current.range;
      const initial = initialAlignment.current;
      setAlignError(null);
      if (templateId && selected && isTauriRuntime()) {
        setAlignReport(null);
        void checkAlignment(extractionSourcePath, ++requestSeq.current, selected);
      } else {
        setAlignReport(
          initial?.draftId === draftId && initial.source === extractionSourcePath
            ? initial.report
            : null
        );
      }
    }
    return () => {
      requestSeq.current++;
    };
  }, [entryIntent, draftId, extractionSourcePath, templateId, rangeKey, checkAlignment]);

  const applyAttachedSource = useCallback(
    (nextPath: string) => {
      onResetBuiltinDismissed();
      onSetCompareSourcePath(nextPath);
      onSetSourceDocxPath(nextPath);
      if (entryIntent !== "from_exemplar") {
        onSetEntryIntent("attach_exemplar");
      }
      onSetCompareBeforeActive(false);
    },
    [
      entryIntent,
      onResetBuiltinDismissed,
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
      const seq = ++requestSeq.current;
      if (entryIntent !== "from_exemplar" && isTauriRuntime()) {
        const aligned = await checkAlignment(trimmed, seq);
        if (!aligned || seq !== requestSeq.current) return false;
      } else {
        setAlignReport(null);
        setAlignError(null);
        setBannerDismissed(false);
      }
      applyAttachedSource(trimmed);
      return true;
    },
    [applyAttachedSource, checkAlignment, entryIntent]
  );

  const pickAndAttachExemplar = useCallback(async () => {
    const seq = ++requestSeq.current;
    setAligning(false);
    const picked = await pickStudioCompareSourceFile();
    if (!picked || seq !== requestSeq.current) return false;
    return attachExemplarFromPath(picked);
  }, [attachExemplarFromPath]);

  const cancelPending = useCallback(() => {
    requestSeq.current++;
    setAligning(false);
  }, []);

  const detachExemplar = useCallback(() => {
    cancelPending();
    initialAlignment.current = null;
    setAlignReport(null);
    setAlignError(null);
    setBannerDismissed(false);
    onResetPendingStyleOnly();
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
    cancelPending,
    entryIntent,
    isBuiltinDraft,
    onDismissBuiltinExemplar,
    onResetPendingStyleOnly,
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
    showBanner:
      !bannerDismissed &&
      Boolean((entryIntent === "attach_exemplar" && alignReport) || aligning || alignError),
    syncKnownFieldKeys,
    attachExemplarFromPath,
    pickAndAttachExemplar,
    cancelPending,
    detachExemplar,
    handleChangeCompareSource,
    dismissBanner: useCallback(() => setBannerDismissed(true), []),
  };
}
