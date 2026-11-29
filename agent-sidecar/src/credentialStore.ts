import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import lockfile from "proper-lockfile";
import type {
  AuthOperationOptions,
  Credential,
  CredentialInfo,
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

const DEFAULT_LOCK_TIMEOUT_MS = 30_000;
const DEFAULT_STALE_LOCK_MS = 30_000;
/**
 * Pi CLI's synchronous `FileAuthStorageBackend.withLock()` calls
 * `proper-lockfile.lockSync(path)` with default `stale = 10_000` ms.
 * Renewing our lock every 3_000 ms leaves >3x safety margin against both
 * sync CLI (`stale=10s`) and async CLI (`stale=30s`).
 */
const DEFAULT_UPDATE_LOCK_MS = 3_000;
const DEFAULT_RETRY_BASE_MS = 10;
const MAX_RETRY_DELAY_MS = 2_000;
const MAX_EPERM_RETRIES = 5;
const MAX_SYMLINK_DEPTH = 40;

export function computeEffectiveUpdateLockMs(
  staleLockMs: number,
  updateLockMs?: number
): number {
  const effectiveStaleMs = Math.max(staleLockMs, 2_000);
  const defaultUpdateMs = Math.min(
    DEFAULT_UPDATE_LOCK_MS,
    Math.floor(effectiveStaleMs / 3)
  );
  const requested = updateLockMs ?? defaultUpdateMs;
  return Math.max(
    1_000,
    Math.min(requested, Math.floor(effectiveStaleMs / 2))
  );
}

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

export function getAuthFilePath(): string {
  const baseDir =
    process.env.PI_CODING_AGENT_DIR?.trim() ||
    path.join(os.homedir(), ".pi", "agent");
  return path.join(baseDir, "auth.json");
}

function isErrno(err: unknown, code: string): boolean {
  return Boolean(
    err &&
      typeof err === "object" &&
      "code" in err &&
      (err as NodeJS.ErrnoException).code === code
  );
}

function getRetryableLockErrorCode(
  err: unknown
): "ELOCKED" | "EPERM" | undefined {
  const code =
    err && typeof err === "object" && "code" in err
      ? (err as NodeJS.ErrnoException).code
      : undefined;
  if (code === "ELOCKED") return "ELOCKED";
  if (code === "EPERM" && process.platform === "win32") return "EPERM";
  return undefined;
}

function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/**
 * Resolves `inputPath` to its canonical real target path, following both file
 * symlinks (including dangling symlinks) and symlinked ancestor directories so
 * symlink aliases share the exact same `<realpath>.lock` and atomic writes
 * replace the real target rather than replacing a symlink with a regular file.
 */
export function resolveRealAuthFilePath(inputPath: string): string {
  let current = path.resolve(inputPath);

  try {
    return fs.realpathSync(current);
  } catch (err) {
    if (!isErrno(err, "ENOENT")) {
      throw err;
    }
  }

  // Follow dangling symlink chains if the leaf itself is a symlink
  for (let depth = 0; depth < MAX_SYMLINK_DEPTH; depth++) {
    let lstat: fs.Stats;
    try {
      lstat = fs.lstatSync(current);
    } catch (err) {
      if (isErrno(err, "ENOENT")) break;
      throw err;
    }

    if (!lstat.isSymbolicLink()) {
      return fs.realpathSync(current);
    }

    const linkTarget = fs.readlinkSync(current);
    current = path.resolve(path.dirname(current), linkTarget);
    try {
      return fs.realpathSync(current);
    } catch (err) {
      if (!isErrno(err, "ENOENT")) {
        throw err;
      }
    }
  }

  // Target does not exist yet: canonicalize the deepest existing ancestor dir
  const tail: string[] = [];
  let probe = current;
  while (true) {
    try {
      const realAncestor = fs.realpathSync(probe);
      return tail.length > 0
        ? path.join(realAncestor, ...tail.reverse())
        : realAncestor;
    } catch (err) {
      if (!isErrno(err, "ENOENT")) {
        throw err;
      }
      const parent = path.dirname(probe);
      if (parent === probe) {
        return current;
      }
      tail.push(path.basename(probe));
      probe = parent;
    }
  }
}

function getFileQueueKey(realPath: string): string {
  return process.platform === "win32" ? realPath.toLowerCase() : realPath;
}

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new Error("Operation aborted"));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function waitForPromiseAbortable<T>(
  promise: Promise<T>,
  signal?: AbortSignal
): Promise<T> {
  if (!signal) return promise;
  signal.throwIfAborted();
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(signal.reason ?? new Error("Operation aborted"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    void promise.then(
      (val) => {
        signal.removeEventListener("abort", onAbort);
        resolve(val);
      },
      (err) => {
        signal.removeEventListener("abort", onAbort);
        reject(err);
      }
    );
  });
}

/**
 * Validates a single credential entry strictly against Pi CLI's auth-storage
 * schema (dist/core/auth-storage.js:188-211):
 * - `api_key`: `key` is undefined or string; `env` is undefined or Record<string, string>
 * - `oauth`: `access` and `refresh` are strings; `expires` is a finite number
 */
export function validateCredentialEntry(
  providerId: string,
  credential: unknown
): asserts credential is Credential {
  if (
    typeof credential !== "object" ||
    credential === null ||
    Array.isArray(credential)
  ) {
    throw new Error(
      `Invalid auth.json credential for provider "${providerId}": expected an object`
    );
  }

  const value = credential as Record<string, unknown>;
  if (value.type === "api_key") {
    const validKey = value.key === undefined || typeof value.key === "string";
    const validEnv =
      value.env === undefined ||
      (typeof value.env === "object" &&
        value.env !== null &&
        !Array.isArray(value.env) &&
        Object.values(value.env as Record<string, unknown>).every(
          (entry) => typeof entry === "string"
        ));
    if (validKey && validEnv) {
      return;
    }
  } else if (
    value.type === "oauth" &&
    typeof value.access === "string" &&
    typeof value.refresh === "string" &&
    typeof value.expires === "number" &&
    Number.isFinite(value.expires)
  ) {
    return;
  }

  throw new Error(
    `Invalid auth.json credential for provider "${providerId}"`
  );
}

/**
 * Strictly reads and validates auth.json (root object AND every credential entry).
 * ONLY returns `{}` when the file does not exist (`ENOENT`).
 * Permission errors, I/O failures, invalid JSON, empty/truncated files,
 * non-object JSON roots, or ANY malformed credential entry MUST throw and
 * MUST NEVER silently return `{}` or overwrite the file.
 */
export function readAuthMapSync(
  filePath: string,
  fsImpl: typeof fs = fs
): Record<string, Credential> {
  let raw: string;
  try {
    raw = fsImpl.readFileSync(filePath, "utf-8");
  } catch (err) {
    if (isErrno(err, "ENOENT")) {
      return {};
    }
    throw new Error(
      `Failed to read auth.json (${filePath}): ${
        err instanceof Error ? err.message : String(err)
      }`,
      { cause: err }
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(stripBom(raw));
  } catch (err) {
    throw new Error(
      `Corrupted auth.json (${filePath}): invalid JSON (${
        err instanceof Error ? err.message : String(err)
      })`,
      { cause: err }
    );
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(
      `Invalid auth.json (${filePath}): root JSON value must be an object`
    );
  }

  const entries = parsed as Record<string, unknown>;
  for (const [providerId, credential] of Object.entries(entries)) {
    validateCredentialEntry(providerId, credential);
  }

  return entries as Record<string, Credential>;
}

/**
 * Ensures parent directory and real target file exist before acquiring
 * `proper-lockfile` (which requires the locked target file to exist).
 * On Windows, creates a brand-new file with a strictly protected current-user-only
 * FileSecurity DACL from kernel CreateFileW creation (zero wide-ACL exposure window)
 * and publishes via non-overwriting Move.
 * On POSIX, uses atomic hardlink-into-place (`linkSync` from a fully written 0o600
 * temp file, falling back to `wx` only on filesystems without hardlinks) so existing
 * files (including corrupted ones) are NEVER overwritten and racing creators never
 * observe a 0-byte newly created file.
 */
async function ensureAuthFileExistsForLock(
  realPath: string,
  signal: AbortSignal | undefined,
  fsImpl: typeof fs = fs
): Promise<void> {
  const dir = path.dirname(realPath);
  fsImpl.mkdirSync(dir, { recursive: true, mode: 0o700 });

  try {
    const st = fsImpl.statSync(realPath);
    if (st.isDirectory()) {
      throw new Error(
        `Failed to read auth.json (${realPath}): target path is a directory`
      );
    }
    return;
  } catch (err) {
    if (!isErrno(err, "ENOENT")) {
      throw err;
    }
  }

  if (process.platform === "win32") {
    try {
      await atomicReplaceWindows({
        realPath,
        payload: Buffer.from("{}\n", "utf-8"),
        existingStat: null,
        verifyOwnership: () => {},
        signal,
        fsImpl,
      });
      return;
    } catch (winErr) {
      // If another process created realPath concurrently while we staged the init
      // file, verify it now exists as a regular file and leave it untouched.
      try {
        const st = fsImpl.statSync(realPath);
        if (!st.isDirectory()) {
          return;
        }
      } catch {
        // realPath still missing -> propagate original creation failure
      }
      throw winErr;
    }
  }

  const initTmp = `${realPath}.init.${process.pid}.${Date.now()}.${crypto
    .randomBytes(4)
    .toString("hex")}`;
  let fd: number | undefined;
  try {
    fd = fsImpl.openSync(initTmp, "wx", 0o600);
    writeBufferFullSync(fd, Buffer.from("{}\n", "utf-8"), fsImpl, signal);
    fsImpl.fsyncSync(fd);
    fsImpl.fchmodSync(fd, 0o600);
    fsImpl.closeSync(fd);
    fd = undefined;

    try {
      fsImpl.linkSync(initTmp, realPath);
    } catch (linkErr) {
      if (isErrno(linkErr, "EEXIST")) {
        // Another process created it concurrently — never touch it
        return;
      }
      // Fallback for exotic filesystems that reject hardlinks
      if (
        isErrno(linkErr, "EXDEV") ||
        isErrno(linkErr, "ENOSYS") ||
        isErrno(linkErr, "EPERM") ||
        isErrno(linkErr, "ENOTSUP")
      ) {
        try {
          const directFd = fsImpl.openSync(realPath, "wx", 0o600);
          try {
            writeBufferFullSync(
              directFd,
              Buffer.from("{}\n", "utf-8"),
              fsImpl,
              signal
            );
            fsImpl.fsyncSync(directFd);
          } finally {
            fsImpl.closeSync(directFd);
          }
        } catch (wxErr) {
          if (!isErrno(wxErr, "EEXIST")) {
            throw wxErr;
          }
        }
        return;
      }
      throw linkErr;
    }
  } finally {
    if (fd !== undefined) {
      try {
        fsImpl.closeSync(fd);
      } catch {
        // ignore close failure
      }
    }
    try {
      fsImpl.unlinkSync(initTmp);
    } catch {
      // ignore temp cleanup failure
    }
  }
}

interface AcquiredLockHandle {
  lockDirPath: string;
  verifyOwnership: () => void;
  release: () => Promise<void>;
}

function createCompromisedError(
  lockDirPath: string,
  detail: string,
  cause?: unknown
): NodeJS.ErrnoException {
  const err = new Error(
    `Auth storage lock was compromised (${lockDirPath}): ${detail}`,
    cause !== undefined ? { cause } : undefined
  ) as NodeJS.ErrnoException;
  err.code = "ECOMPROMISED";
  return err;
}

function createStaleLockError(lockDirPath: string): NodeJS.ErrnoException {
  const err = new Error(
    `Refused unsafe path-based automatic rmdir of stale lock directory (${lockDirPath}): shared Pi CLI directory lock protocol cannot atomically condition rmdir on lock identity; inspect and remove the stale lock directory manually if no holder is active`
  ) as NodeJS.ErrnoException;
  err.code = "ELOCKSTALE";
  return err;
}

/**
 * Acquires a Pi CLI-compatible `proper-lockfile` directory lock (`<realpath>.lock`)
 * with automatic mtime heartbeat renewal (aligned to sync Pi CLI's 10s stale
 * window), strict refusal of unsafe path-based stale automatic `rmdir` (`ELOCKSTALE`),
 * Windows EPERM retry, live ownership verification before commit, and safe release
 * that refuses to remove another holder's lock if ownership was lost.
 */
async function acquirePiCompatibleLock(
  realPath: string,
  options: {
    signal?: AbortSignal;
    lockTimeoutMs: number;
    staleLockMs: number;
    updateLockMs?: number;
    retryBaseMs: number;
    fs?: typeof fs;
  }
): Promise<AcquiredLockHandle> {
  const fsImpl = options.fs ?? fs;
  const lockDirPath = `${realPath}.lock`;
  const effectiveStaleMs = Math.max(options.staleLockMs, 2_000);
  const effectiveUpdateMs = computeEffectiveUpdateLockMs(
    effectiveStaleMs,
    options.updateLockMs
  );
  const deadline = Date.now() + options.lockTimeoutMs;
  let retry = 0;
  let epermRetries = 0;

  while (true) {
    options.signal?.throwIfAborted();

    let lockCompromised = false;
    let lockCompromisedError: Error | undefined;
    let acquired = false;
    let expectedMtimeMs: number | null = null;
    let pendingUtimesMtimeMs: number | null = null;
    let expectedIno: bigint | null = null;

    const checkOwnershipSync = ():
      | { ok: true }
      | { ok: false; reason: string; cause?: unknown } => {
      if (lockCompromised) {
        return {
          ok: false,
          reason:
            lockCompromisedError?.message || "lock compromised callback triggered",
          cause: lockCompromisedError,
        };
      }
      if (!acquired || expectedMtimeMs === null) {
        return { ok: false, reason: "lock ownership metadata not initialized" };
      }

      let st: fs.Stats;
      let stBig: fs.BigIntStats;
      try {
        st = fsImpl.statSync(lockDirPath);
        stBig = fsImpl.statSync(lockDirPath, { bigint: true });
      } catch (err) {
        return {
          ok: false,
          reason: isErrno(err, "ENOENT")
            ? "lock directory disappeared"
            : `failed to stat lock directory: ${
                err instanceof Error ? err.message : String(err)
              }`,
          cause: err,
        };
      }

      if (!st.isDirectory()) {
        return { ok: false, reason: "lock path is no longer a directory" };
      }

      if (
        expectedIno !== null &&
        expectedIno !== 0n &&
        stBig.ino !== 0n &&
        stBig.ino !== expectedIno
      ) {
        return {
          ok: false,
          reason: "lock directory inode changed (lock stolen/recreated)",
        };
      }

      const currentMtimeMs = st.mtime.getTime();
      const matchesExpected = currentMtimeMs === expectedMtimeMs;
      const matchesInFlightHeartbeat =
        pendingUtimesMtimeMs !== null && currentMtimeMs === pendingUtimesMtimeMs;
      if (!matchesExpected && !matchesInFlightHeartbeat) {
        return {
          ok: false,
          reason: `lock directory mtime changed (expected ${expectedMtimeMs}, got ${currentMtimeMs})`,
        };
      }

      return { ok: true };
    };

    const verifyOwnership = (): void => {
      const check = checkOwnershipSync();
      if (!check.ok) {
        lockCompromised = true;
        if (!lockCompromisedError) {
          lockCompromisedError = createCompromisedError(
            lockDirPath,
            check.reason,
            check.cause
          );
        }
        throw lockCompromisedError;
      }
    };

    const lockDirKey = getFileQueueKey(lockDirPath);

    // Per-lock fs wrapper passed to proper-lockfile:
    // 1. Tracks heartbeat mtime updates so verifyOwnership() stays exact.
    // 2. Strictly REFUSES path-based rmdir/rmdirSync before acquisition (!acquired)
    //    so proper-lockfile's stale reclaim can NEVER delete a concurrent live lock
    //    under the shared Pi CLI directory lock protocol (returns ELOCKSTALE).
    // 3. Guards rmdir/rmdirSync AFTER acquisition so unlock only deletes our own
    //    verified live lock directory.
    const trackedFs: typeof fs = {
      ...fsImpl,
      utimes: ((
        targetPath: fs.PathLike,
        atime: fs.TimeLike,
        mtime: fs.TimeLike,
        cb: fs.NoParamCallback
      ) => {
        const isOurLockDir =
          acquired &&
          getFileQueueKey(path.resolve(String(targetPath))) === lockDirKey;
        const nextMtimeMs =
          mtime instanceof Date ? mtime.getTime() : Number(mtime) * 1000;
        if (isOurLockDir && Number.isFinite(nextMtimeMs)) {
          pendingUtimesMtimeMs = nextMtimeMs;
        }
        fsImpl.utimes(targetPath, atime, mtime, (err) => {
          if (isOurLockDir) {
            if (!err && pendingUtimesMtimeMs !== null) {
              expectedMtimeMs = pendingUtimesMtimeMs;
            }
            pendingUtimesMtimeMs = null;
          }
          cb(err);
        });
      }) as typeof fs.utimes,
      rmdir: ((
        targetPath: fs.PathLike,
        cbOrOpts: unknown,
        maybeCb?: unknown
      ) => {
        const cb = (
          typeof cbOrOpts === "function" ? cbOrOpts : maybeCb
        ) as fs.NoParamCallback;
        const opts =
          typeof cbOrOpts === "function"
            ? undefined
            : (cbOrOpts as fs.RmDirOptions);
        const isOurLockDir =
          getFileQueueKey(path.resolve(String(targetPath))) === lockDirKey;

        if (isOurLockDir) {
          if (!acquired) {
            cb(createStaleLockError(lockDirPath));
            return;
          }
          const check = checkOwnershipSync();
          if (!check.ok) {
            lockCompromised = true;
            const err = createCompromisedError(
              lockDirPath,
              `refused to delete foreign lock on release (${check.reason})`,
              check.cause
            );
            cb(err);
            return;
          }
        }
        if (opts !== undefined) {
          fsImpl.rmdir(targetPath, opts, cb);
        } else {
          fsImpl.rmdir(targetPath, cb);
        }
      }) as typeof fs.rmdir,
      rmdirSync: ((targetPath: fs.PathLike, opts?: fs.RmDirOptions) => {
        const isOurLockDir =
          getFileQueueKey(path.resolve(String(targetPath))) === lockDirKey;
        if (isOurLockDir) {
          if (!acquired) {
            throw createStaleLockError(lockDirPath);
          }
          const check = checkOwnershipSync();
          if (!check.ok) {
            lockCompromised = true;
            return;
          }
        }
        fsImpl.rmdirSync(targetPath, opts);
      }) as typeof fs.rmdirSync,
    };

    let rawRelease: (() => Promise<void>) | undefined;
    try {
      rawRelease = await lockfile.lock(realPath, {
        retries: 0,
        stale: effectiveStaleMs,
        update: effectiveUpdateMs,
        realpath: true,
        fs: trackedFs,
        onCompromised: (err: Error) => {
          lockCompromised = true;
          lockCompromisedError = err;
        },
      });
    } catch (err) {
      options.signal?.throwIfAborted();
      if (isErrno(err, "ELOCKSTALE")) {
        throw err;
      }
      const retryCode = getRetryableLockErrorCode(err);
      const remainingMs = deadline - Date.now();
      if (!retryCode || remainingMs <= 0) {
        if (retryCode === "ELOCKED") {
          throw new Error(
            `Timed out waiting for auth.json lock (${lockDirPath}) after ${options.lockTimeoutMs}ms`,
            { cause: err }
          );
        }
        throw new Error(
          `Failed to acquire auth.json lock (${lockDirPath}): ${
            err instanceof Error ? err.message : String(err)
          }`,
          { cause: err }
        );
      }
      if (retryCode === "EPERM" && ++epermRetries > MAX_EPERM_RETRIES) {
        throw new Error(
          `Failed to acquire auth.json lock (${lockDirPath}): Windows EPERM persisted after ${MAX_EPERM_RETRIES} retries`,
          { cause: err }
        );
      }

      const baseDelayMs = Math.min(
        options.retryBaseMs * Math.pow(2, retry),
        MAX_RETRY_DELAY_MS / 2
      );
      retry += 1;
      const delayMs = Math.min(
        Math.round(baseDelayMs * (1 + Math.random())),
        remainingMs
      );
      await sleepAbortable(Math.max(1, delayMs), options.signal);
      continue;
    }

    // Initialize ownership fingerprint immediately after acquiring
    try {
      const st = fsImpl.statSync(lockDirPath);
      const stBig = fsImpl.statSync(lockDirPath, { bigint: true });
      if (!st.isDirectory()) {
        throw createCompromisedError(
          lockDirPath,
          "lock path is not a directory immediately after acquisition"
        );
      }
      expectedMtimeMs = st.mtime.getTime();
      expectedIno = stBig.ino;
      acquired = true;
    } catch (err) {
      lockCompromised = true;
      acquired = true; // Ensure release() cannot rmdir foreign lock
      try {
        await rawRelease();
      } catch {
        // ignore unlock errors when compromised
      }
      throw err instanceof Error
        ? err
        : createCompromisedError(lockDirPath, String(err));
    }

    const safeRelease = async (): Promise<void> => {
      try {
        await rawRelease!();
      } catch (err) {
        // Ignore unlock errors when lock was already released or compromised
        if (
          lockCompromised ||
          isErrno(err, "ERELEASED") ||
          isErrno(err, "ENOTACQUIRED") ||
          isErrno(err, "ECOMPROMISED")
        ) {
          return;
        }
        throw err;
      }
    };

    if (options.signal?.aborted) {
      await safeRelease();
      options.signal.throwIfAborted();
    }

    return {
      lockDirPath,
      verifyOwnership,
      release: safeRelease,
    };
  }
}

export function writeBufferFullSync(
  fd: number,
  buf: Buffer,
  fsImpl: typeof fs,
  signal?: AbortSignal
): void {
  let offset = 0;
  while (offset < buf.length) {
    signal?.throwIfAborted();
    const written = fsImpl.writeSync(
      fd,
      buf,
      offset,
      buf.length - offset,
      offset
    );
    if (written <= 0) {
      throw new Error("Short write to auth.json");
    }
    offset += written;
  }
}

function fsyncParentDirBestEffort(dirPath: string, fsImpl: typeof fs): void {
  let dirFd: number | undefined;
  try {
    dirFd = fsImpl.openSync(dirPath, "r");
    fsImpl.fsyncSync(dirFd);
  } catch (err) {
    if (
      !isErrno(err, "EINVAL") &&
      !isErrno(err, "EBADF") &&
      !isErrno(err, "EISDIR") &&
      !isErrno(err, "EPERM") &&
      !isErrno(err, "ENOSYS") &&
      !isErrno(err, "ENOTSUP")
    ) {
      throw err;
    }
  } finally {
    if (dirFd !== undefined) {
      try {
        fsImpl.closeSync(dirFd);
      } catch {
        // ignore close failure
      }
    }
  }
}

function detectPosixExtendedAclDefault(filePath: string): boolean {
  const res = spawnSync("ls", ["-ld", "--", filePath], {
    encoding: "utf-8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (res.error || res.status !== 0) {
    throw new Error(
      `Unable to verify absence of POSIX extended ACL on auth.json (${filePath}): ${
        res.error ? res.error.message : (res.stderr || "").trim() || `exit=${res.status}`
      }`
    );
  }
  const firstToken = (res.stdout || "").trim().split(/\s+/)[0] ?? "";
  // POSIX ls -l appends '+' when an extended ACL is present on the file
  return firstToken.includes("+");
}

const WINDOWS_ATOMIC_REPLACE_PS_SCRIPT = `
$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
$target = $env:ONEDOC_AUTH_TARGET
$tmp = $env:ONEDOC_AUTH_TMP
$mode = $env:ONEDOC_AUTH_MODE
$simStageErr = $env:ONEDOC_AUTH_SIM_STAGE_ERR
$simReplaceErr = $env:ONEDOC_AUTH_SIM_REPLACE_ERR
$committed = $false

function Read-ExactBytes([System.IO.Stream]$stream, [int]$count) {
  $buf = New-Object byte[] $count
  $offset = 0
  while ($offset -lt $count) {
    $n = $stream.Read($buf, $offset, $count - $offset)
    if ($n -le 0) { throw "Unexpected EOF reading stdin payload" }
    $offset += $n
  }
  return $buf
}

function Expand-FileRights([int64]$raw) {
  $expanded = $raw -band 0x001FFFFF
  if (($raw -band 0x10000000) -ne 0) { $expanded = $expanded -bor 0x001F01FF }
  if (($raw -band 0x80000000) -ne 0) { $expanded = $expanded -bor 0x00120089 }
  if (($raw -band 0x40000000) -ne 0) { $expanded = $expanded -bor 0x00120116 }
  if (($raw -band 0x20000000) -ne 0) { $expanded = $expanded -bor 0x001200A9 }
  return $expanded
}

try {
  $stdin = [Console]::OpenStandardInput()
  $lenBuf = Read-ExactBytes $stdin 4
  $payloadLen = ([int]$lenBuf[0] -shl 24) -bor ([int]$lenBuf[1] -shl 16) -bor ([int]$lenBuf[2] -shl 8) -bor [int]$lenBuf[3]
  if ($payloadLen -lt 0) { throw "Invalid negative payload length" }
  $payload = if ($payloadLen -gt 0) { Read-ExactBytes $stdin $payloadLen } else { New-Object byte[] 0 }

  $tmpAcl = New-Object System.Security.AccessControl.FileSecurity
  $tmpAcl.SetAccessRuleProtection($true, $false)
  $origAllowBySid = @{}
  $origDenyBySid = @{}

  if ($mode -eq "existing") {
    $origAcl = [System.IO.File]::GetAccessControl(
      $target,
      [System.Security.AccessControl.AccessControlSections]::Access -bor
      [System.Security.AccessControl.AccessControlSections]::Owner
    )
    $origOwner = $origAcl.GetOwner([System.Security.Principal.SecurityIdentifier])
    if ($null -eq $origOwner) { throw "Unable to read original file owner SID" }
    $origRules = $origAcl.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier])
    if ($origRules.Count -eq 0) { throw "Original file DACL has no verifiable access rules" }
    foreach ($rule in $origRules) {
      $sid = $rule.IdentityReference.Value
      $rights = Expand-FileRights ([int64]$rule.FileSystemRights)
      if ($rule.AccessControlType -eq [System.Security.AccessControl.AccessControlType]::Allow) {
        if (-not $origAllowBySid.ContainsKey($sid)) { $origAllowBySid[$sid] = [int64]0 }
        $origAllowBySid[$sid] = $origAllowBySid[$sid] -bor $rights
      } else {
        if (-not $origDenyBySid.ContainsKey($sid)) { $origDenyBySid[$sid] = [int64]0 }
        $origDenyBySid[$sid] = $origDenyBySid[$sid] -bor $rights
      }
      $copy = New-Object System.Security.AccessControl.FileSystemAccessRule(
        $rule.IdentityReference,
        $rule.FileSystemRights,
        $rule.InheritanceFlags,
        $rule.PropagationFlags,
        $rule.AccessControlType
      )
      $tmpAcl.AddAccessRule($copy)
    }
  } else {
    $meSid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
    if ($null -eq $meSid) { throw "Unable to resolve current Windows user SID" }
    $origAllowBySid[$meSid.Value] = Expand-FileRights ([int64][System.Security.AccessControl.FileSystemRights]::FullControl)
    $meRule = New-Object System.Security.AccessControl.FileSystemAccessRule(
      $meSid,
      [System.Security.AccessControl.FileSystemRights]::FullControl,
      [System.Security.AccessControl.AccessControlType]::Allow
    )
    $tmpAcl.AddAccessRule($meRule)
  }

  # Create temp file with protected DACL atomically inside CreateFileW (zero wide-ACL window)
  $fs = New-Object System.IO.FileStream(
    $tmp,
    [System.IO.FileMode]::CreateNew,
    [System.Security.AccessControl.FileSystemRights]::WriteData,
    [System.IO.FileShare]::None,
    4096,
    [System.IO.FileOptions]::WriteThrough,
    $tmpAcl
  )
  try {
    # Verify actual DACL on temp file is protected and strictly no wider than original BEFORE writing secret bytes
    $actualAcl = [System.IO.File]::GetAccessControl(
      $tmp,
      [System.Security.AccessControl.AccessControlSections]::Access
    )
    if (-not $actualAcl.AreAccessRulesProtected) {
      throw "Temp file DACL is not protected against inheritance"
    }
    $actualDenyBySid = @{}
    foreach ($rule in $actualAcl.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier])) {
      if ($rule.IsInherited) {
        throw "Temp file contains unexpected inherited ACE"
      }
      $sid = $rule.IdentityReference.Value
      $rights = Expand-FileRights ([int64]$rule.FileSystemRights)
      if ($rule.AccessControlType -eq [System.Security.AccessControl.AccessControlType]::Allow) {
        if (-not $origAllowBySid.ContainsKey($sid)) {
          throw "Temp file grants access to unexpected SID $sid"
        }
        $allowedMask = $origAllowBySid[$sid] -bor [int64][System.Security.AccessControl.FileSystemRights]::Synchronize
        if (($rights -band (-bnot $allowedMask)) -ne 0) {
          throw "Temp file grants wider rights than original for SID $sid"
        }
      } else {
        if (-not $actualDenyBySid.ContainsKey($sid)) { $actualDenyBySid[$sid] = [int64]0 }
        $actualDenyBySid[$sid] = $actualDenyBySid[$sid] -bor $rights
      }
    }
    foreach ($sid in $origDenyBySid.Keys) {
      $actualDeny = if ($actualDenyBySid.ContainsKey($sid)) { $actualDenyBySid[$sid] } else { [int64]0 }
      if (($origDenyBySid[$sid] -band (-bnot $actualDeny)) -ne 0) {
        throw "Temp file missing required Deny ACE for SID $sid"
      }
    }

    if ($simStageErr) {
      throw $simStageErr
    }

    if ($payload.Length -gt 0) {
      $fs.Write($payload, 0, $payload.Length)
    }
    $fs.Flush($true)
  } finally {
    $fs.Dispose()
  }

  [Console]::Out.WriteLine("PREPARED")
  [Console]::Out.Flush()

  $decision = $stdin.ReadByte()
  if ($decision -ne 1) {
    throw "Commit aborted before atomic publish"
  }

  if ($simReplaceErr) {
    throw $simReplaceErr
  }

  if ($mode -eq "existing") {
    $attempts = 0
    while ($true) {
      try {
        [System.IO.File]::Replace($tmp, $target, [NullString]::Value)
        break
      } catch {
        $attempts++
        $inner = if ($null -ne $_.Exception.InnerException) { $_.Exception.InnerException } else { $_.Exception }
        $hresult = $inner.HResult
        # Retry briefly ONLY on transient Win32 sharing / unable-to-remove-replaced IOException
        # (0x80070020, 0x80070497, 0x80070498 — e.g. Defender scanning newly created temp/target)
        # without ever mutating $target.
        if (
          $attempts -lt 6 -and
          ($inner -is [System.IO.IOException]) -and
          ($hresult -eq -2147024864 -or $hresult -eq -2147023721 -or $hresult -eq -2147023720)
        ) {
          Start-Sleep -Milliseconds (30 * $attempts)
          continue
        }
        throw
      }
    }
  } else {
    [System.IO.File]::Move($tmp, $target)
  }

  $committed = $true
  [Console]::Out.WriteLine("COMMITTED")
  [Console]::Out.Flush()
} finally {
  if (-not $committed -and $tmp -and [System.IO.File]::Exists($tmp)) {
    try { [System.IO.File]::Delete($tmp) } catch {}
  }
}
`;

const WINDOWS_ATOMIC_REPLACE_ENCODED = Buffer.from(
  WINDOWS_ATOMIC_REPLACE_PS_SCRIPT,
  "utf16le"
).toString("base64");

export async function atomicReplaceWindows(
  ctx: AtomicReplaceContext,
  hooks?: WindowsAtomicReplaceHooks
): Promise<void> {
  ctx.verifyOwnership();
  ctx.signal?.throwIfAborted();

  const dir = path.dirname(ctx.realPath);
  ctx.fsImpl.mkdirSync(dir, { recursive: true, mode: 0o700 });

  const tmpPath = `${ctx.realPath}.tmp.${process.pid}.${Date.now()}.${crypto
    .randomBytes(4)
    .toString("hex")}`;
  const mode = ctx.existingStat !== null ? "existing" : "new";

  let committed = false;
  try {
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      let decided = false;
      let stdoutBuf = "";
      let stderrBuf = "";
      let commitGateError: Error | null = null;

      const child = spawn(
        "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-EncodedCommand",
          WINDOWS_ATOMIC_REPLACE_ENCODED,
        ],
        {
          stdio: ["pipe", "pipe", "pipe"],
          windowsHide: true,
          env: {
            ...process.env,
            ONEDOC_AUTH_TARGET: ctx.realPath,
            ONEDOC_AUTH_TMP: tmpPath,
            ONEDOC_AUTH_MODE: mode,
            ...(hooks?.simulateStageError
              ? { ONEDOC_AUTH_SIM_STAGE_ERR: hooks.simulateStageError }
              : {}),
            ...(hooks?.simulateReplaceError
              ? { ONEDOC_AUTH_SIM_REPLACE_ERR: hooks.simulateReplaceError }
              : {}),
          },
        }
      );

      let abortCloseTimer: ReturnType<typeof setTimeout> | null = null;
      const finish = (err?: Error) => {
        if (settled) return;
        settled = true;
        if (abortCloseTimer !== null) {
          clearTimeout(abortCloseTimer);
          abortCloseTimer = null;
        }
        ctx.signal?.removeEventListener("abort", onAbort);
        if (err) {
          reject(err);
        } else {
          resolve();
        }
      };

      const onAbort = () => {
        const abortErr =
          ctx.signal?.reason instanceof Error
            ? ctx.signal.reason
            : new Error("Operation aborted");
        commitGateError = abortErr;
        try {
          if (!decided) {
            decided = true;
            child.stdin.write(Buffer.from([0]));
            child.stdin.end();
          }
        } catch {
          // ignore broken pipe on abort
        }
        try {
          child.kill();
        } catch {
          // ignore kill failure
        }
        if (child.exitCode !== null || child.signalCode !== null) {
          finish(abortErr);
          return;
        }
        if (abortCloseTimer === null) {
          abortCloseTimer = setTimeout(() => {
            finish(abortErr);
          }, 1500);
          abortCloseTimer.unref?.();
        }
      };

      child.on("error", (err) => {
        finish(
          new Error(
            `Failed to invoke Windows atomic replace helper: ${err.message}`,
            { cause: err }
          )
        );
      });

      child.stdin.on("error", () => {
        // EPIPE is expected when PowerShell rejects during Stage 1 before reading commit byte
      });

      child.stderr.on("data", (chunk: Buffer) => {
        stderrBuf += chunk.toString("utf-8");
      });

      child.stdout.on("data", (chunk: Buffer) => {
        stdoutBuf += chunk.toString("utf-8");
        if (!decided && /\bPREPARED\b/.test(stdoutBuf)) {
          decided = true;
          void (async () => {
            try {
              if (hooks?.beforeCommit) {
                await hooks.beforeCommit(tmpPath);
              }
              ctx.verifyOwnership();
              ctx.signal?.throwIfAborted();
              child.stdin.write(Buffer.from([1]));
              child.stdin.end();
            } catch (gateErr) {
              commitGateError =
                gateErr instanceof Error ? gateErr : new Error(String(gateErr));
              try {
                child.stdin.write(Buffer.from([0]));
                child.stdin.end();
              } catch {
                // ignore broken pipe
              }
            }
          })();
        }
      });

      child.on("close", (code) => {
        if (commitGateError) {
          finish(commitGateError);
          return;
        }
        if (code === 0 && /\bCOMMITTED\b/.test(stdoutBuf)) {
          committed = true;
          finish();
          return;
        }
        const detail = stderrBuf.trim() || `helper exited with code ${code}`;
        finish(new Error(`Windows atomic credential replace failed: ${detail}`));
      });

      if (ctx.signal?.aborted) {
        onAbort();
        return;
      }
      ctx.signal?.addEventListener("abort", onAbort, { once: true });

      // Stream payload bytes strictly over stdin (never command-line arguments)
      const header = Buffer.alloc(4);
      header.writeUInt32BE(ctx.payload.length, 0);
      child.stdin.write(header);
      if (ctx.payload.length > 0) {
        child.stdin.write(ctx.payload);
      }
    });

    ctx.verifyOwnership();
  } finally {
    if (!committed) {
      try {
        ctx.fsImpl.unlinkSync(tmpPath);
      } catch {
        // ignore cleanup failure if helper already deleted tmpPath
      }
    }
  }
}

export async function atomicReplacePosix(
  ctx: AtomicReplaceContext,
  hooks?: PosixAtomicReplaceHooks
): Promise<void> {
  const { realPath, payload, verifyOwnership, signal, fsImpl } = ctx;
  verifyOwnership();
  signal?.throwIfAborted();

  const dir = path.dirname(realPath);
  fsImpl.mkdirSync(dir, { recursive: true, mode: 0o700 });

  let origStat: fs.Stats | null = null;
  try {
    origStat = fsImpl.lstatSync(realPath);
  } catch (err) {
    if (!isErrno(err, "ENOENT")) {
      throw err;
    }
  }

  if (origStat !== null) {
    if (origStat.isSymbolicLink()) {
      throw new Error(
        `Refusing to atomically replace symlink directly (${realPath})`
      );
    }
    if (origStat.isDirectory()) {
      throw new Error(
        `Failed to write auth.json (${realPath}): target path is a directory`
      );
    }
  }

  const procUid =
    hooks?.geteuid !== undefined
      ? hooks.geteuid()
      : typeof process.geteuid === "function"
      ? process.geteuid()
      : undefined;

  const tmpPath = `${realPath}.tmp.${process.pid}.${Date.now()}.${crypto
    .randomBytes(4)
    .toString("hex")}`;
  let fd: number | undefined;
  let renamed = false;

  try {
    if (origStat !== null) {
      const origMode = origStat.mode & 0o7777;
      if ((origMode & 0o200) === 0 && procUid !== 0) {
        const eacces = new Error(
          `EACCES: refusing to replace read-only auth.json (${realPath}, mode=0o${origMode.toString(
            8
          )})`
        ) as NodeJS.ErrnoException;
        eacces.code = "EACCES";
        throw eacces;
      }

      const hasExtendedAcl = hooks?.detectExtendedAcl
        ? hooks.detectExtendedAcl(realPath)
        : fsImpl === fs && process.platform !== "win32"
        ? detectPosixExtendedAclDefault(realPath)
        : false;
      if (hasExtendedAcl) {
        throw new Error(
          `Refusing to replace auth.json (${realPath}): target has POSIX extended ACLs that cannot be guaranteed equivalent across atomic rename`
        );
      }

      // Create temp file with O_CREAT|O_EXCL and permissions no wider than origMode & 0o600
      const createMode = origMode & 0o600;
      fd = fsImpl.openSync(tmpPath, "wx", createMode);

      // Immediately inspect ACTUAL uid & gid of the created temp file (catches setgid parent dirs)
      let tmpStat = fsImpl.fstatSync(fd);
      if (tmpStat.uid !== origStat.uid || tmpStat.gid !== origStat.gid) {
        try {
          fsImpl.fchownSync(fd, origStat.uid, origStat.gid);
        } catch (chownErr) {
          throw new Error(
            `Refusing to replace auth.json (${realPath}): cannot match original owner/group (expected ${origStat.uid}:${origStat.gid}, temp got ${tmpStat.uid}:${tmpStat.gid})`,
            { cause: chownErr }
          );
        }
        tmpStat = fsImpl.fstatSync(fd);
        if (tmpStat.uid !== origStat.uid || tmpStat.gid !== origStat.gid) {
          throw new Error(
            `Refusing to replace auth.json (${realPath}): temp owner/group mismatch persisted after fchown (expected ${origStat.uid}:${origStat.gid}, got ${tmpStat.uid}:${tmpStat.gid})`
          );
        }
      }

      writeBufferFullSync(fd, payload, fsImpl, signal);
      fsImpl.fsyncSync(fd);
      fsImpl.fchmodSync(fd, origMode);

      // Re-verify mode, uid, and gid ALL match original right before publishing
      const finalStat = fsImpl.fstatSync(fd);
      const appliedMode = finalStat.mode & 0o7777;
      if (
        appliedMode !== origMode ||
        finalStat.uid !== origStat.uid ||
        finalStat.gid !== origStat.gid
      ) {
        throw new Error(
          `Refusing to replace auth.json (${realPath}): final security metadata mismatch (expected mode=0o${origMode.toString(
            8
          )} ${origStat.uid}:${origStat.gid}, got mode=0o${appliedMode.toString(
            8
          )} ${finalStat.uid}:${finalStat.gid})`
        );
      }

      fsImpl.closeSync(fd);
      fd = undefined;

      verifyOwnership();
      signal?.throwIfAborted();
      fsImpl.renameSync(tmpPath, realPath);
      renamed = true;
      fsyncParentDirBestEffort(dir, fsImpl);
      verifyOwnership();
      return;
    }

    // POSIX brand-new file: atomic temp file strictly 0o600
    fd = fsImpl.openSync(tmpPath, "wx", 0o600);
    writeBufferFullSync(fd, payload, fsImpl, signal);
    fsImpl.fsyncSync(fd);
    fsImpl.fchmodSync(fd, 0o600);

    const finalStat = fsImpl.fstatSync(fd);
    const appliedMode = finalStat.mode & 0o7777;
    if (appliedMode !== 0o600) {
      throw new Error(
        `Refusing to publish brand-new auth.json (${realPath}): expected mode 0o600, got 0o${appliedMode.toString(
          8
        )}`
      );
    }
    if (procUid !== undefined && finalStat.uid !== procUid) {
      throw new Error(
        `Refusing to publish brand-new auth.json (${realPath}): unexpected temp uid ${finalStat.uid} (expected ${procUid})`
      );
    }

    fsImpl.closeSync(fd);
    fd = undefined;

    verifyOwnership();
    signal?.throwIfAborted();
    fsImpl.renameSync(tmpPath, realPath);
    renamed = true;
    fsyncParentDirBestEffort(dir, fsImpl);
    verifyOwnership();
  } finally {
    if (fd !== undefined) {
      try {
        fsImpl.closeSync(fd);
      } catch {
        // ignore close failure
      }
    }
    if (!renamed) {
      try {
        fsImpl.unlinkSync(tmpPath);
      } catch {
        // ignore temp cleanup failure
      }
    }
  }
}

async function writeAuthMapAtomic(
  realPath: string,
  data: Record<string, Credential>,
  verifyOwnership: () => void,
  signal?: AbortSignal,
  fsImpl: typeof fs = fs,
  atomicReplace?: AtomicReplaceImpl
): Promise<void> {
  // Validate every entry before writing a single byte
  for (const [providerId, cred] of Object.entries(data)) {
    validateCredentialEntry(providerId, cred);
  }

  verifyOwnership();
  signal?.throwIfAborted();

  const payload = `${JSON.stringify(data, null, 2)}\n`;
  const buf = Buffer.from(payload, "utf-8");

  let existingStat: fs.Stats | null = null;
  try {
    existingStat = fsImpl.lstatSync(realPath);
    if (existingStat.isDirectory()) {
      throw new Error(
        `Failed to write auth.json (${realPath}): target path is a directory`
      );
    }
  } catch (err) {
    if (!isErrno(err, "ENOENT")) {
      throw new Error(
        `Failed to stat auth.json (${realPath}): ${
          err instanceof Error ? err.message : String(err)
        }`,
        { cause: err }
      );
    }
  }

  const ctx: AtomicReplaceContext = {
    realPath,
    payload: buf,
    existingStat,
    verifyOwnership,
    signal,
    fsImpl,
  };

  try {
    if (atomicReplace) {
      await atomicReplace(ctx);
      return;
    }
    if (process.platform === "win32") {
      await atomicReplaceWindows(ctx);
      return;
    }
    await atomicReplacePosix(ctx);
  } catch (err) {
    if (isErrno(err, "ECOMPROMISED")) {
      throw err;
    }
    throw new Error(
      `Failed to write auth.json (${realPath}): ${
        err instanceof Error ? err.message : String(err)
      }`,
      { cause: err }
    );
  }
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
