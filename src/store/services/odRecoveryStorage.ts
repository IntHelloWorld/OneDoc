import { pathsEqual } from "../../lib/pathUtils";
import type { AppState, OdRecoveryDraft } from "../types";

export const STORAGE_OD_RECOVERY_PREFIX = "onedoc.odRecovery.v1:";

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

export function getOdRecoveryKeys(filePath: string | null, docId: string): string[] {
  const keys: string[] = [];
  if (filePath && filePath.trim()) {
    keys.push(`${STORAGE_OD_RECOVERY_PREFIX}path:${filePath.trim()}`);
  }
  if (docId && docId.trim()) {
    keys.push(`${STORAGE_OD_RECOVERY_PREFIX}doc:${docId.trim()}`);
  }
  return keys;
}

export function saveOdRecoveryDraftNow(
  filePath: string | null,
  docId: string,
  xml: string,
  baseUpdatedAt?: string,
  editRevision?: number
): OdRecoveryDraft | null {
  const keys = getOdRecoveryKeys(filePath, docId);
  if (keys.length === 0) return null;
  const draft: OdRecoveryDraft = {
    path: filePath,
    docId,
    xml,
    savedAt: new Date().toISOString(),
    ...(baseUpdatedAt ? { baseUpdatedAt } : {}),
    ...(editRevision !== undefined ? { editRevision } : {}),
  };
  try {
    // Store under primary key (filePath if present, else docId)
    localStorage.setItem(keys[0], JSON.stringify(draft));
    return draft;
  } catch {
    return null;
  }
}

export function readOdRecoveryDraft(
  filePath: string | null,
  docId: string
): OdRecoveryDraft | null {
  for (const key of getOdRecoveryKeys(filePath, docId)) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) continue;
      const parsed = JSON.parse(raw) as Partial<OdRecoveryDraft>;
      if (typeof parsed.xml === "string" && typeof parsed.savedAt === "string") {
        return {
          path: parsed.path ?? filePath,
          docId: parsed.docId ?? docId,
          xml: parsed.xml,
          savedAt: parsed.savedAt,
          baseUpdatedAt: parsed.baseUpdatedAt,
          editRevision: parsed.editRevision,
        };
      }
    } catch {
      // ignore corrupted storage item
    }
  }
  return null;
}

export function clearOdRecoveryDraft(filePath: string | null, docId: string): void {
  for (const key of getOdRecoveryKeys(filePath, docId)) {
    try {
      localStorage.removeItem(key);
    } catch {
      // ignore
    }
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
      saveOdRecoveryDraftNow(
        latest.activeFilePath,
        latest.document.id,
        latest.odDocXml,
        latest.odManifest?.updatedAt ?? latest.document.updatedAt,
        latest.editRevision
      );
    }
  }, 500);
}
