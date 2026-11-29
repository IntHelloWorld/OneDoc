import type fs from "node:fs";
import type {
  AuthOperationOptions,
  CredentialStore,
} from "@earendil-works/pi-ai";

export type ConditionalDeleteReason = "deleted" | "not_found" | "type_mismatch";

export interface ConditionalDeleteResult {
  removed: boolean;
  reason: ConditionalDeleteReason;
}

export type ClearApiKeyReason =
  | "key_cleared_env_preserved"
  | "deleted"
  | "not_found"
  | "type_mismatch";

export interface ClearApiKeyResult {
  removed: boolean;
  preservedEnv: boolean;
  reason: ClearApiKeyReason;
}

export interface AtomicReplaceContext {
  realPath: string;
  payload: Buffer;
  existingStat: fs.Stats | null;
  verifyOwnership: () => void;
  signal?: AbortSignal;
  fsImpl: typeof fs;
}

export type AtomicReplaceImpl = (ctx: AtomicReplaceContext) => Promise<void>;

export interface PosixAtomicReplaceHooks {
  geteuid?: () => number | undefined;
  detectExtendedAcl?: (filePath: string) => boolean;
}

export interface WindowsAtomicReplaceHooks {
  beforeCommit?: (tmpPath: string) => void | Promise<void>;
  simulateStageError?: string;
  simulateReplaceError?: string;
}

export interface FileCredentialStoreOptions {
  /** Override auth.json path (or lazy resolver); defaults to getAuthFilePath(). */
  filePath?: string | (() => string);
  /** Max time to wait for cross-process <realpath>.lock in ms (default: 30000). */
  lockTimeoutMs?: number;
  /** Age threshold after which an orphaned lock dir is treated as stale in ms (default: 30000). */
  staleLockMs?: number;
  /** Optional heartbeat renewal interval in ms (clamped by proper-lockfile to [1000, stale/2]). */
  updateLockMs?: number;
  /** Initial retry delay for lock contention in ms (default: 10). */
  retryBaseMs?: number;
  /** Optional filesystem adapter (defaults to node:fs; useful for barrier tests). */
  fs?: typeof fs;
  /** Optional injectable low-level atomic replace implementation (useful for fault-injection tests). */
  atomicReplace?: AtomicReplaceImpl;
}

export interface AcquiredLockHandle {
  lockDirPath: string;
  verifyOwnership: () => void;
  release: () => Promise<void>;
}

export interface AtomicCredentialStore extends CredentialStore {
  deleteIfType(
    providerId: string,
    authType: "oauth" | "api_key",
    options?: AuthOperationOptions
  ): Promise<ConditionalDeleteResult>;
  deleteWithResult(
    providerId: string,
    options?: AuthOperationOptions
  ): Promise<ConditionalDeleteResult>;
  clearApiKey(
    providerId: string,
    options?: AuthOperationOptions
  ): Promise<ClearApiKeyResult>;
}
