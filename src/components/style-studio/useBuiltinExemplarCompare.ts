import { useCallback, useEffect, useState } from "react";
import { isTauriRuntime, prepareBuiltinExemplarDocx } from "../../lib/tauri";
import type { StudioEntryIntent } from "../../store/types";

export function useBuiltinExemplarCompare(params: {
  entryIntent: StudioEntryIntent;
  draftId: string;
  isBuiltinDraft: boolean;
}) {
  const { entryIntent, draftId, isBuiltinDraft } = params;
  const [exemplarPath, setExemplarPath] = useState<string | null>(null);
  const [exemplarPresetId, setExemplarPresetId] = useState<string | null>(null);
  const [dismissedPresetId, setDismissedPresetId] = useState<string | null>(null);

  const shouldPrepare =
    entryIntent === "browse_builtin" &&
    isBuiltinDraft &&
    Boolean(draftId.trim()) &&
    dismissedPresetId !== draftId &&
    isTauriRuntime();

  useEffect(() => {
    if (!shouldPrepare) {
      setExemplarPath(null);
      setExemplarPresetId(null);
      return;
    }

    let cancelled = false;
    void prepareBuiltinExemplarDocx(draftId)
      .then((info) => {
        if (cancelled) return;
        const nextPath = info.exemplarPath?.trim() || null;
        setExemplarPath(nextPath);
        setExemplarPresetId(nextPath ? draftId : null);
      })
      .catch(() => {
        if (cancelled) return;
        setExemplarPath(null);
        setExemplarPresetId(null);
      });

    return () => {
      cancelled = true;
    };
  }, [shouldPrepare, draftId]);

  const activeExemplarPath =
    shouldPrepare && exemplarPresetId === draftId ? exemplarPath : null;

  const dismissBuiltinExemplar = useCallback(() => {
    setDismissedPresetId(draftId);
  }, [draftId]);

  const resetBuiltinExemplarDismissed = useCallback(() => {
    setDismissedPresetId(null);
  }, []);

  return {
    builtinExemplarPath: activeExemplarPath,
    dismissBuiltinExemplar,
    resetBuiltinExemplarDismissed,
  };
}
