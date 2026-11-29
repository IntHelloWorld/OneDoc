import fs from "node:fs";
import type {
  AuthOperationOptions,
  Credential,
  CredentialInfo,
} from "@earendil-works/pi-ai";
import {
  ensureAuthFileExistsForLock,
  writeAuthMapAtomic,
} from "./atomicReplacePosix.js";
import { acquirePiCompatibleLock } from "./lockManager.js";
import {
  getAuthFilePath,
  getFileQueueKey,
  isErrno,
  readAuthMapSync,
  resolveRealAuthFilePath,
  validateCredentialEntry,
  waitForPromiseAbortable,
} from "./pathAndSchema.js";
import type {
  AcquiredLockHandle,
  AtomicCredentialStore,
  AtomicReplaceImpl,
  ClearApiKeyResult,
  ConditionalDeleteResult,
  FileCredentialStoreOptions,
} from "./types.js";

const DEFAULT_LOCK_TIMEOUT_MS = 30_000;
const DEFAULT_STALE_LOCK_MS = 30_000;
const DEFAULT_RETRY_BASE_MS = 10;

/**
 * Shared in-process queue keyed by canonical real auth.json path.
 * Ensures all providers and store instances (including symlink aliases)
 * targeting the same real file serialize cleanly against the shared lock.
 */
const fileQueues = new Map<string, Promise<void>>();

/**
 * Linearizable singleflight batching for concurrent read-only snapshots.
 * Cleared as soon as a write is enqueued OR as soon as the batch enters the
 * cross-process lock and reads from disk, so no stale snapshot is ever reused.
 */
const pendingReadSnapshots = new Map<
  string,
  Promise<Record<string, Credential>>
>();

/**
 * Disk-backed CredentialStore sharing ~/.pi/agent/auth.json with Pi CLI.
 * Uses the exact same `proper-lockfile` `<realpath>.lock` directory protocol as
 * Pi CLI (`FileAuthStorageBackend`) with:
 * - Realpath resolution across file & parent directory symlinks
 * - Automatic mtime heartbeat renewal aligned to sync CLI's 10s stale threshold
 * - Strict refusal of unsafe path-based stale automatic `rmdir` (`ELOCKSTALE`)
 * - Post-acquire live ownership checks before every atomic publish & release
 * - Lock-protected reads AND writes (preventing torn reads against Pi CLI writeFileSync)
 * - Crash-atomic AND security-metadata-equivalent writes (Windows protected-ACL
 *   FileStream CreateNew + WriteThrough + Win32 ReplaceFileW; POSIX O_CREAT|O_EXCL
 *   + fstat/fchown uid/gid/mode verification + extended ACL refusal + atomic rename)
 * - Strict per-entry credential schema validation refusing to overwrite corrupt files
 */
export class FileCredentialStore implements AtomicCredentialStore {
  private readonly resolvePath: () => string;
  private readonly lockTimeoutMs: number;
  private readonly staleLockMs: number;
  private readonly updateLockMs?: number;
  private readonly retryBaseMs: number;
  private readonly fsImpl: typeof fs;
  private readonly atomicReplace?: AtomicReplaceImpl;

  constructor(options?: FileCredentialStoreOptions) {
    const filePathOpt = options?.filePath;
    this.resolvePath =
      typeof filePathOpt === "function"
        ? filePathOpt
        : typeof filePathOpt === "string"
        ? () => filePathOpt
        : getAuthFilePath;
    this.lockTimeoutMs = options?.lockTimeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS;
    this.staleLockMs = options?.staleLockMs ?? DEFAULT_STALE_LOCK_MS;
    this.updateLockMs = options?.updateLockMs;
    this.retryBaseMs = options?.retryBaseMs ?? DEFAULT_RETRY_BASE_MS;
    this.fsImpl = options?.fs ?? fs;
    this.atomicReplace = options?.atomicReplace;
  }

  getFilePath(): string {
    return this.resolvePath();
  }

  private enqueueOnFile<T>(
    realPath: string,
    isWrite: boolean,
    signal: AbortSignal | undefined,
    task: () => Promise<T>
  ): Promise<T> {
    signal?.throwIfAborted();
    const queueKey = getFileQueueKey(realPath);
    if (isWrite) {
      // Any write invalidates pending read coalescing so later reads wait for this write
      pendingReadSnapshots.delete(queueKey);
    }

    const prev = fileQueues.get(queueKey) ?? Promise.resolve();
    let releaseQueue!: () => void;
    const myTurn = new Promise<void>((resolve) => {
      releaseQueue = resolve;
    });
    const queueTail = prev.then(() => myTurn);
    fileQueues.set(queueKey, queueTail);
    void queueTail.finally(() => {
      if (fileQueues.get(queueKey) === queueTail) {
        fileQueues.delete(queueKey);
      }
    });

    return (async () => {
      try {
        await waitForPromiseAbortable(prev, signal);
      } catch (err) {
        releaseQueue();
        throw err;
      }

      try {
        signal?.throwIfAborted();
        return await task();
      } finally {
        releaseQueue();
      }
    })();
  }

  private async runLockedTransaction<T>(
    signal: AbortSignal | undefined,
    options:
      | { isWrite: boolean; createIfMissing: true }
      | { isWrite: boolean; createIfMissing: false; onMissing: () => T },
    task: (ctx: {
      realPath: string;
      verifyOwnership: () => void;
    }) => Promise<T>
  ): Promise<T> {
    signal?.throwIfAborted();
    const rawPath = this.resolvePath();
    const realPath = resolveRealAuthFilePath(rawPath);

    return this.enqueueOnFile(realPath, options.isWrite, signal, async () => {
      // Re-resolve inside the queue in case a symlink target changed
      const canonicalPath = resolveRealAuthFilePath(rawPath);

      if (options.createIfMissing) {
        await ensureAuthFileExistsForLock(canonicalPath, signal, this.fsImpl);
      } else {
        let st: fs.Stats;
        try {
          st = this.fsImpl.statSync(canonicalPath);
        } catch (err) {
          if (isErrno(err, "ENOENT")) {
            // Never execute any write/delete task without a real lock!
            return options.onMissing();
          }
          throw new Error(
            `Failed to read auth.json (${canonicalPath}): ${
              err instanceof Error ? err.message : String(err)
            }`,
            { cause: err }
          );
        }
        if (st.isDirectory()) {
          throw new Error(
            `Failed to read auth.json (${canonicalPath}): target path is a directory`
          );
        }
      }

      let lockHandle: AcquiredLockHandle;
      try {
        lockHandle = await acquirePiCompatibleLock(canonicalPath, {
          signal,
          lockTimeoutMs: this.lockTimeoutMs,
          staleLockMs: this.staleLockMs,
          updateLockMs: this.updateLockMs,
          retryBaseMs: this.retryBaseMs,
          fs: this.fsImpl,
        });
      } catch (err) {
        if (!options.createIfMissing) {
          const cause =
            err && typeof err === "object" && "cause" in err
              ? (err as { cause?: unknown }).cause
              : undefined;
          if (isErrno(err, "ENOENT") || isErrno(cause, "ENOENT")) {
            return options.onMissing();
          }
        }
        throw err;
      }

      try {
        lockHandle.verifyOwnership();
        signal?.throwIfAborted();
        return await task({
          realPath: canonicalPath,
          verifyOwnership: lockHandle.verifyOwnership,
        });
      } finally {
        await lockHandle.release();
      }
    });
  }

  private async readSnapshotLocked(
    signal?: AbortSignal
  ): Promise<Record<string, Credential>> {
    signal?.throwIfAborted();
    const rawPath = this.resolvePath();
    const realPath = resolveRealAuthFilePath(rawPath);
    const queueKey = getFileQueueKey(realPath);

    const existingBatch = pendingReadSnapshots.get(queueKey);
    if (existingBatch) {
      return waitForPromiseAbortable(existingBatch, signal);
    }

    let batchPromise!: Promise<Record<string, Credential>>;
    batchPromise = this.enqueueOnFile(realPath, false, undefined, async () => {
      const canonicalPath = resolveRealAuthFilePath(rawPath);

      let st: fs.Stats;
      try {
        st = this.fsImpl.statSync(canonicalPath);
      } catch (err) {
        if (pendingReadSnapshots.get(queueKey) === batchPromise) {
          pendingReadSnapshots.delete(queueKey);
        }
        if (isErrno(err, "ENOENT")) {
          return {};
        }
        throw new Error(
          `Failed to read auth.json (${canonicalPath}): ${
            err instanceof Error ? err.message : String(err)
          }`,
          { cause: err }
        );
      }

      if (st.isDirectory()) {
        if (pendingReadSnapshots.get(queueKey) === batchPromise) {
          pendingReadSnapshots.delete(queueKey);
        }
        throw new Error(
          `Failed to read auth.json (${canonicalPath}): target path is a directory`
        );
      }

      let lockHandle: AcquiredLockHandle;
      try {
        lockHandle = await acquirePiCompatibleLock(canonicalPath, {
          lockTimeoutMs: this.lockTimeoutMs,
          staleLockMs: this.staleLockMs,
          updateLockMs: this.updateLockMs,
          retryBaseMs: this.retryBaseMs,
          fs: this.fsImpl,
        });
      } catch (err) {
        if (pendingReadSnapshots.get(queueKey) === batchPromise) {
          pendingReadSnapshots.delete(queueKey);
        }
        const cause =
          err && typeof err === "object" && "cause" in err
            ? (err as { cause?: unknown }).cause
            : undefined;
        if (isErrno(err, "ENOENT") || isErrno(cause, "ENOENT")) {
          return {};
        }
        throw err;
      }

      try {
        // Clear coalesced batch right as we begin reading under lock so any
        // caller arriving after this point starts a fresh locked read.
        if (pendingReadSnapshots.get(queueKey) === batchPromise) {
          pendingReadSnapshots.delete(queueKey);
        }
        lockHandle.verifyOwnership();
        const data = readAuthMapSync(canonicalPath, this.fsImpl);
        lockHandle.verifyOwnership();
        return data;
      } finally {
        await lockHandle.release();
      }
    });

    pendingReadSnapshots.set(queueKey, batchPromise);
    void batchPromise.catch(() => {
      if (pendingReadSnapshots.get(queueKey) === batchPromise) {
        pendingReadSnapshots.delete(queueKey);
      }
    });

    return waitForPromiseAbortable(batchPromise, signal);
  }

  async read(
    providerId: string,
    options?: AuthOperationOptions
  ): Promise<Credential | undefined> {
    options?.signal?.throwIfAborted();
    const map = await this.readSnapshotLocked(options?.signal);
    const cred = map[providerId];
    return cred ? structuredClone(cred) : undefined;
  }

  async list(
    options?: AuthOperationOptions
  ): Promise<readonly CredentialInfo[]> {
    options?.signal?.throwIfAborted();
    const map = await this.readSnapshotLocked(options?.signal);
    return Object.entries(map).map(([providerId, cred]) => ({
      providerId,
      type: cred.type,
    }));
  }

  async modify(
    providerId: string,
    fn: (current: Credential | undefined) => Promise<Credential | undefined>,
    options?: AuthOperationOptions
  ): Promise<Credential | undefined> {
    return this.runLockedTransaction(
      options?.signal,
      { isWrite: true, createIfMissing: true },
      async ({ realPath, verifyOwnership }) => {
        options?.signal?.throwIfAborted();
        verifyOwnership();
        const initialMap = readAuthMapSync(realPath, this.fsImpl);
        const current = initialMap[providerId]
          ? structuredClone(initialMap[providerId])
          : undefined;
        const updated = await fn(current);
        verifyOwnership();
        options?.signal?.throwIfAborted();
        if (updated === undefined) {
          return current;
        }
        validateCredentialEntry(providerId, updated);
        // Re-read inside the held lock right before committing and verify lock
        // ownership before atomic/metadata-preserving write so no concurrent
        // corruption or lost lock can ever overwrite auth.json.
        const latestMap = readAuthMapSync(realPath, this.fsImpl);
        latestMap[providerId] = updated;
        await writeAuthMapAtomic(
          realPath,
          latestMap,
          verifyOwnership,
          options?.signal,
          this.fsImpl,
          this.atomicReplace
        );
        return structuredClone(updated);
      }
    );
  }

  async delete(
    providerId: string,
    options?: AuthOperationOptions
  ): Promise<void> {
    await this.deleteWithResult(providerId, options);
  }

  async deleteWithResult(
    providerId: string,
    options?: AuthOperationOptions
  ): Promise<ConditionalDeleteResult> {
    return this.runLockedTransaction(
      options?.signal,
      {
        isWrite: true,
        createIfMissing: false,
        onMissing: () => ({ removed: false, reason: "not_found" as const }),
      },
      async ({ realPath, verifyOwnership }) => {
        options?.signal?.throwIfAborted();
        verifyOwnership();
        const map = readAuthMapSync(realPath, this.fsImpl);
        if (!Object.prototype.hasOwnProperty.call(map, providerId)) {
          return { removed: false, reason: "not_found" };
        }
        delete map[providerId];
        await writeAuthMapAtomic(
          realPath,
          map,
          verifyOwnership,
          options?.signal,
          this.fsImpl,
          this.atomicReplace
        );
        return { removed: true, reason: "deleted" };
      }
    );
  }

  async deleteIfType(
    providerId: string,
    authType: "oauth" | "api_key",
    options?: AuthOperationOptions
  ): Promise<ConditionalDeleteResult> {
    return this.runLockedTransaction(
      options?.signal,
      {
        isWrite: true,
        createIfMissing: false,
        onMissing: () => ({ removed: false, reason: "not_found" as const }),
      },
      async ({ realPath, verifyOwnership }) => {
        options?.signal?.throwIfAborted();
        verifyOwnership();
        const map = readAuthMapSync(realPath, this.fsImpl);
        const current = map[providerId];
        if (!current) {
          return { removed: false, reason: "not_found" };
        }
        if (current.type !== authType) {
          return { removed: false, reason: "type_mismatch" };
        }
        delete map[providerId];
        await writeAuthMapAtomic(
          realPath,
          map,
          verifyOwnership,
          options?.signal,
          this.fsImpl,
          this.atomicReplace
        );
        return { removed: true, reason: "deleted" };
      }
    );
  }

  /**
   * Single-lock atomic clear of a stored API key:
   * - If `auth.json` or the provider entry does not exist -> `not_found`.
   * - If the entry is `oauth` -> `type_mismatch` (untouched).
   * - If the entry is `api_key` with non-empty `env` -> strips ONLY `key`,
   *   preserving the latest `env` in the same lock transaction.
   * - If the entry is `api_key` without `env` -> deletes the entry completely.
   */
  async clearApiKey(
    providerId: string,
    options?: AuthOperationOptions
  ): Promise<ClearApiKeyResult> {
    return this.runLockedTransaction(
      options?.signal,
      {
        isWrite: true,
        createIfMissing: false,
        onMissing: () => ({
          removed: false,
          preservedEnv: false,
          reason: "not_found" as const,
        }),
      },
      async ({ realPath, verifyOwnership }) => {
        options?.signal?.throwIfAborted();
        verifyOwnership();
        const map = readAuthMapSync(realPath, this.fsImpl);
        const current = map[providerId];
        if (!current) {
          return { removed: false, preservedEnv: false, reason: "not_found" };
        }
        if (current.type !== "api_key") {
          return {
            removed: false,
            preservedEnv: false,
            reason: "type_mismatch",
          };
        }

        const hasEnv = Boolean(
          current.env &&
            typeof current.env === "object" &&
            !Array.isArray(current.env) &&
            Object.keys(current.env).length > 0
        );

        if (hasEnv) {
          if (current.key === undefined) {
            return {
              removed: false,
              preservedEnv: true,
              reason: "key_cleared_env_preserved",
            };
          }
          map[providerId] = {
            type: "api_key",
            env: { ...current.env },
          };
          await writeAuthMapAtomic(
            realPath,
            map,
            verifyOwnership,
            options?.signal,
            this.fsImpl
          );
          return {
            removed: true,
            preservedEnv: true,
            reason: "key_cleared_env_preserved",
          };
        }

        delete map[providerId];
        await writeAuthMapAtomic(
          realPath,
          map,
          verifyOwnership,
          options?.signal,
          this.fsImpl,
          this.atomicReplace
        );
        return {
          removed: true,
          preservedEnv: false,
          reason: "deleted",
        };
      }
    );
  }
}
