import { invoke } from "@tauri-apps/api/core";
import type { RecoveryDraft } from "../../types/document";

export type { RecoveryDraft };

export async function saveRecoveryDraft(
  draft: RecoveryDraft
): Promise<RecoveryDraft> {
  return invoke<RecoveryDraft>("save_recovery_draft", { draft });
}

export async function loadRecoveryDraft(
  filePath?: string | null,
  docId?: string | null
): Promise<RecoveryDraft | null> {
  return invoke<RecoveryDraft | null>("load_recovery_draft", {
    filePath: filePath ?? null,
    docId: docId ?? null,
  });
}

export async function clearRecoveryDraft(
  filePath?: string | null,
  docId?: string | null
): Promise<boolean> {
  return invoke<boolean>("clear_recovery_draft", {
    filePath: filePath ?? null,
    docId: docId ?? null,
  });
}
