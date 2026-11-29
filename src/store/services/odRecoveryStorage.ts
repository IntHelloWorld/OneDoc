import { pathsEqual } from "../../lib/pathUtils";
import {
  clearRecoveryDraft,
  isTauriRuntime,
  loadRecoveryDraft,
  saveRecoveryDraft,
} from "../../lib/tauriBridge";
import type { AppState, OdRecoveryDraft } from "../types";

let odRecoveryTimer: ReturnType<typeof setTimeout> | null = null;
let odRecoveryTimerMeta: {
  docId: string;
  filePath: string | null;
  editRevision: number;
} | null = null;

export function cancelOdRecoveryTimer(): void {
  if (odRecoveryTimer !== null) {
    clearTimeout(odRecoveryTimer);
    odRecoveryTimer = null;
  }
  odRecoveryTimerMeta = null;
}

/**
 * Persist an `.od` crash-recovery draft atomically to `<app_data_dir>/recovery/`
 * via the Rust `save_recovery_draft` command (OD-4 B).
 * Strictly desktop-native persistence — zero browser web-storage fallback.
 */
export async function saveOdRecoveryDraftNow(
  filePath: string | null,
  docId: string,
  xml: string,
  baseUpdatedAt?: string,
  editRevision?: number
): Promise<OdRecoveryDraft | null> {
  if (!isTauriRuntime()) return null;
  const trimmedDocId = docId.trim();
  const trimmedPath = filePath?.trim() || undefined;
  if (!trimmedDocId || !xml.trim()) return null;

  const draft: OdRecoveryDraft = {
    ...(trimmedPath ? { path: trimmedPath } : {}),
    docId: trimmedDocId,
    xml,
    savedAt: new Date().toISOString(),
    ...(baseUpdatedAt ? { baseUpdatedAt } : {}),
    ...(editRevision !== undefined ? { editRevision } : {}),
  };

  try {
    return await saveRecoveryDraft(draft);
  } catch (err) {
    console.error("[odRecovery] Failed to save native recovery draft:", err);
    return null;
  }
}

/**
 * Load an `.od` crash-recovery draft from `<app_data_dir>/recovery/`
 * via the Rust `load_recovery_draft` command (OD-4 B).
 */
export async function readOdRecoveryDraft(
  filePath: string | null,
  docId: string
): Promise<OdRecoveryDraft | null> {
  if (!isTauriRuntime()) return null;
  const trimmedPath = filePath?.trim() || null;
  const trimmedDocId = docId.trim() || null;
  if (!trimmedPath && !trimmedDocId) return null;

  try {
    const draft = await loadRecoveryDraft(trimmedPath, trimmedDocId);
    if (!draft || typeof draft.xml !== "string" || typeof draft.savedAt !== "string") {
      return null;
    }
    return draft;
  } catch (err) {
    console.error("[odRecovery] Failed to load native recovery draft:", err);
    return null;
  }
}

/**
 * Clear an `.od` crash-recovery draft from `<app_data_dir>/recovery/`
 * via the Rust `clear_recovery_draft` command (OD-4 B).
 */
export async function clearOdRecoveryDraft(
  filePath: string | null,
  docId: string
): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  const trimmedPath = filePath?.trim() || null;
  const trimmedDocId = docId.trim() || null;
  if (!trimmedPath && !trimmedDocId) return false;

  try {
    return await clearRecoveryDraft(trimmedPath, trimmedDocId);
  } catch (err) {
    console.error("[odRecovery] Failed to clear native recovery draft:", err);
    return false;
  }
}

export function updateOdRecoveryTimerPath(docId: string, filePath: string): void {
  if (
    odRecoveryTimerMeta &&
    odRecoveryTimerMeta.docId === docId &&
    odRecoveryTimerMeta.filePath === null
  ) {
    odRecoveryTimerMeta = {
      ...odRecoveryTimerMeta,
      filePath,
    };
  }
}

export function scheduleOdRecoveryDraft(get: () => AppState): void {
  cancelOdRecoveryTimer();
  const scheduled = get();
  const meta = {
    docId: scheduled.document.id,
    filePath: scheduled.activeFilePath,
    editRevision: scheduled.editRevision,
  };
  odRecoveryTimerMeta = meta;
  odRecoveryTimer = setTimeout(() => {
    const activeMeta = odRecoveryTimerMeta;
    odRecoveryTimer = null;
    odRecoveryTimerMeta = null;
    if (!activeMeta) return;
    const latest = get();
    const samePath =
      activeMeta.filePath === null
        ? latest.activeFilePath === null
        : pathsEqual(latest.activeFilePath, activeMeta.filePath);
    if (
      latest.document.id === activeMeta.docId &&
      samePath &&
      latest.editRevision === activeMeta.editRevision &&
      latest.odCorruptError &&
      latest.odDocXml
    ) {
      void saveOdRecoveryDraftNow(
        latest.activeFilePath,
        latest.document.id,
        latest.odDocXml,
        latest.odManifest?.updatedAt ?? latest.document.updatedAt,
        latest.editRevision
      );
    }
  }, 500);
}
