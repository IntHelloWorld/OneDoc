import { pathsEqual } from "../../lib/pathUtils";
import {
  clearRecoveryDraft,
  isTauriRuntime,
  loadRecoveryDraft,
  saveRecoveryDraft,
} from "../../lib/tauri";
import type { AppState, OdRecoveryDraft } from "../types";

let odRecoveryTimer: ReturnType<typeof setTimeout> | null = null;
let odRecoveryTimerMeta: {
  docId: string;
  filePath: string | null;
  editRevision: number;
} | null = null;

/**
 * Module-local FIFO promise chain serializing all native recovery disk IPCs
 * (`save` / `load` / `clear`) so concurrent fire-and-forget calls never race
 * out of order across Tokio's multi-threaded `spawn_blocking` pool.
 */
let recoveryOpTail: Promise<void> = Promise.resolve();

export function enqueueRecoveryOp<T>(op: () => Promise<T>): Promise<T> {
  const run = recoveryOpTail.then(op, op);
  // Keep queue tail settled so a failed IPC never poisons subsequent operations.
  recoveryOpTail = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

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
export function saveOdRecoveryDraftNow(
  filePath: string | null,
  docId: string,
  xml: string,
  baseUpdatedAt?: string,
  editRevision?: number,
  diskRevision?: string
): Promise<OdRecoveryDraft | null> {
  if (!isTauriRuntime()) return Promise.resolve(null);
  const trimmedDocId = docId.trim();
  const trimmedPath = filePath?.trim() || undefined;
  if (!trimmedDocId || !xml.trim()) return Promise.resolve(null);

  const draft: OdRecoveryDraft = {
    ...(trimmedPath ? { path: trimmedPath } : {}),
    docId: trimmedDocId,
    xml,
    savedAt: new Date().toISOString(),
    ...(baseUpdatedAt ? { baseUpdatedAt } : {}),
    ...(diskRevision !== undefined ? { diskRevision } : {}),
    ...(editRevision !== undefined ? { editRevision } : {}),
  };

  return enqueueRecoveryOp(async () => {
    try {
      return await saveRecoveryDraft(draft);
    } catch (err) {
      console.error("[odRecovery] Failed to save native recovery draft:", err);
      return null;
    }
  });
}

/**
 * Load an `.od` crash-recovery draft from `<app_data_dir>/recovery/`
 * via the Rust `load_recovery_draft` command (OD-4 B).
 */
export function readOdRecoveryDraft(
  filePath: string | null,
  docId: string
): Promise<OdRecoveryDraft | null> {
  if (!isTauriRuntime()) return Promise.resolve(null);
  const trimmedPath = filePath?.trim() || null;
  const trimmedDocId = docId.trim() || null;
  if (!trimmedPath && !trimmedDocId) return Promise.resolve(null);

  return enqueueRecoveryOp(async () => {
    try {
      const draft = await loadRecoveryDraft(trimmedPath, trimmedDocId);
      if (
        !draft ||
        typeof draft.xml !== "string" ||
        typeof draft.savedAt !== "string"
      ) {
        return null;
      }
      return draft;
    } catch (err) {
      console.error("[odRecovery] Failed to load native recovery draft:", err);
      return null;
    }
  });
}

/**
 * Clear an `.od` crash-recovery draft from `<app_data_dir>/recovery/`
 * via the Rust `clear_recovery_draft` command (OD-4 B).
 */
export function clearOdRecoveryDraft(
  filePath: string | null,
  docId: string
): Promise<boolean> {
  if (!isTauriRuntime()) return Promise.resolve(false);
  const trimmedPath = filePath?.trim() || null;
  const trimmedDocId = docId.trim() || null;
  if (!trimmedPath && !trimmedDocId) return Promise.resolve(false);

  return enqueueRecoveryOp(async () => {
    try {
      return await clearRecoveryDraft(trimmedPath, trimmedDocId);
    } catch (err) {
      console.error("[odRecovery] Failed to clear native recovery draft:", err);
      return false;
    }
  });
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
        latest.editRevision,
        latest.odDiskRevision
      );
    }
  }, 500);
}
