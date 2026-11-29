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
}

const DEFAULT_LOCK_TIMEOUT_MS = 30_000;
const DEFAULT_STALE_LOCK_MS = 30_000;
const DEFAULT_RETRY_BASE_MS = 10;
const MAX_RETRY_DELAY_MS = 2_000;
const MAX_EPERM_RETRIES = 5;
const MAX_SYMLINK_DEPTH = 40;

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
export function readAuthMapSync(filePath: string): Record<string, Credential> {
  let raw: string;
  try {
    raw = fs.readFileSync(filePath, "utf-8");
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
 * Uses atomic hardlink-into-place (`linkSync` from a fully written temp file,
 * falling back to `wx` only on filesystems without hardlinks) so existing files
 * (including corrupted ones) are NEVER overwritten and racing creators never
 * observe a 0-byte newly created file.
 */
function ensureAuthFileExistsForLock(realPath: string): void {
  const dir = path.dirname(realPath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });

  try {
    const st = fs.statSync(realPath);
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

  const initTmp = `${realPath}.init.${process.pid}.${Date.now()}.${crypto
    .randomBytes(4)
    .toString("hex")}`;
  let fd: number | undefined;
  try {
    fd = fs.openSync(initTmp, "wx", 0o600);
    fs.writeFileSync(fd, "{}\n", "utf-8");
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    if (process.platform !== "win32") {
      fs.chmodSync(initTmp, 0o600);
    }

    try {
      fs.linkSync(initTmp, realPath);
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
          const directFd = fs.openSync(realPath, "wx", 0o600);
          try {
            fs.writeFileSync(directFd, "{}\n", "utf-8");
            fs.fsyncSync(directFd);
          } finally {
            fs.closeSync(directFd);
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
        fs.closeSync(fd);
      } catch {
        // ignore close failure
      }
    }
    try {
      fs.unlinkSync(initTmp);
    } catch {
      // ignore temp cleanup failure
    }
  }
}

interface AcquiredLockHandle {
  lockDirPath: string;
  verifyOwnership: () => void;
  isCompromised: () => boolean;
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

/**
 * Acquires a Pi CLI-compatible `proper-lockfile` directory lock (`<realpath>.lock`)
 * with automatic mtime heartbeat renewal, Windows EPERM retry, live ownership
 * verification before commit, and safe release that refuses to remove another
 * holder's lock if ownership was lost.
 */
async function acquirePiCompatibleLock(
  realPath: string,
  options: {
    signal?: AbortSignal;
    lockTimeoutMs: number;
    staleLockMs: number;
    updateLockMs?: number;
    retryBaseMs: number;
  }
): Promise<AcquiredLockHandle> {
  const lockDirPath = `${realPath}.lock`;
  const effectiveStaleMs = Math.max(options.staleLockMs, 2_000);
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

    const checkOwnershipSync = (): { ok: true } | { ok: false; reason: string; cause?: unknown } => {
      if (lockCompromised) {
        return {
          ok: false,
          reason: lockCompromisedError?.message || "lock compromised callback triggered",
          cause: lockCompromisedError,
        };
      }
      if (!acquired || expectedMtimeMs === null) {
        return { ok: false, reason: "lock ownership metadata not initialized" };
      }

      let st: fs.Stats;
      let stBig: fs.BigIntStats;
      try {
        st = fs.statSync(lockDirPath);
        stBig = fs.statSync(lockDirPath, { bigint: true });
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
    // 2. Guards rmdir/rmdirSync AFTER acquisition so unlock never deletes a
    //    foreign lock directory if ownership was lost between heartbeats.
    const trackedFs: typeof fs = {
      ...fs,
      utimes: ((
        targetPath: fs.PathLike,
        atime: fs.TimeLike,
        mtime: fs.TimeLike,
        cb: fs.NoParamCallback
      ) => {
        const isOurLockDir =
          acquired && getFileQueueKey(path.resolve(String(targetPath))) === lockDirKey;
        const nextMtimeMs =
          mtime instanceof Date ? mtime.getTime() : Number(mtime) * 1000;
        if (isOurLockDir && Number.isFinite(nextMtimeMs)) {
          pendingUtimesMtimeMs = nextMtimeMs;
        }
        fs.utimes(targetPath, atime, mtime, (err) => {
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
          typeof cbOrOpts === "function" ? undefined : (cbOrOpts as fs.RmDirOptions);
        if (
          acquired &&
          getFileQueueKey(path.resolve(String(targetPath))) === lockDirKey
        ) {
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
          fs.rmdir(targetPath, opts, cb);
        } else {
          fs.rmdir(targetPath, cb);
        }
      }) as typeof fs.rmdir,
      rmdirSync: ((targetPath: fs.PathLike, opts?: fs.RmDirOptions) => {
        if (
          acquired &&
          getFileQueueKey(path.resolve(String(targetPath))) === lockDirKey
        ) {
          const check = checkOwnershipSync();
          if (!check.ok) {
            lockCompromised = true;
            return;
          }
        }
        fs.rmdirSync(targetPath, opts);
      }) as typeof fs.rmdirSync,
    };

    let rawRelease: (() => Promise<void>) | undefined;
    try {
      rawRelease = await lockfile.lock(realPath, {
        retries: 0,
        stale: effectiveStaleMs,
        ...(options.updateLockMs !== undefined
          ? { update: options.updateLockMs }
          : {}),
        realpath: true,
        fs: trackedFs,
        onCompromised: (err: Error) => {
          lockCompromised = true;
          lockCompromisedError = err;
        },
      });
    } catch (err) {
      options.signal?.throwIfAborted();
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
      const st = fs.statSync(lockDirPath);
      const stBig = fs.statSync(lockDirPath, { bigint: true });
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
      isCompromised: () => lockCompromised,
      release: safeRelease,
    };
  }
}

async function writeAuthMapAtomic(
  realPath: string,
  data: Record<string, Credential>,
  verifyOwnership: () => void,
  signal?: AbortSignal
): Promise<void> {
  // Validate every entry before writing a single byte
  for (const [providerId, cred] of Object.entries(data)) {
    validateCredentialEntry(providerId, cred);
  }

  verifyOwnership();
  signal?.throwIfAborted();

  const dir = path.dirname(realPath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmpPath = `${realPath}.tmp.${process.pid}.${Date.now()}.${crypto
    .randomBytes(4)
    .toString("hex")}`;
  const payload = `${JSON.stringify(data, null, 2)}\n`;

  let fd: number | undefined;
  try {
    fd = fs.openSync(tmpPath, "wx", 0o600);
    fs.writeFileSync(fd, payload, "utf-8");
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;

    if (process.platform !== "win32") {
      fs.chmodSync(tmpPath, 0o600);
    }

    const maxRenameAttempts = process.platform === "win32" ? 5 : 1;
    let lastErr: unknown;
    for (let attempt = 0; attempt < maxRenameAttempts; attempt++) {
      // Re-verify lock ownership immediately before committing rename!
      verifyOwnership();
      signal?.throwIfAborted();
      try {
        fs.renameSync(tmpPath, realPath);
        lastErr = undefined;
        break;
      } catch (err) {
        lastErr = err;
        if (
          attempt + 1 < maxRenameAttempts &&
          (isErrno(err, "EPERM") || isErrno(err, "EBUSY"))
        ) {
          await sleepAbortable(15 * (attempt + 1), signal);
          continue;
        }
        throw err;
      }
    }
    if (lastErr) {
      throw lastErr;
    }

    verifyOwnership();
  } catch (err) {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore close failure during error cleanup
      }
    }
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // ignore temp cleanup failure
    }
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
}

/**
 * Disk-backed CredentialStore sharing ~/.pi/agent/auth.json with Pi CLI.
 * Uses the exact same `proper-lockfile` `<realpath>.lock` directory protocol as
 * Pi CLI (`FileAuthStorageBackend`) with:
 * - Realpath resolution across file & parent directory symlinks
 * - Automatic mtime heartbeat renewal and live ownership/compromise verification
 * - Lock-protected reads AND writes (preventing torn reads against Pi CLI writeFileSync)
 * - Atomic temp-file rename against the real target preserving symlinks & 0o600 mode
 * - Strict per-entry credential schema validation refusing to overwrite corrupt files
 */
export class FileCredentialStore implements AtomicCredentialStore {
  private readonly resolvePath: () => string;
  private readonly lockTimeoutMs: number;
  private readonly staleLockMs: number;
  private readonly updateLockMs?: number;
  private readonly retryBaseMs: number;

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
    options: { isWrite: boolean; createIfMissing: boolean },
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
        ensureAuthFileExistsForLock(canonicalPath);
      } else {
        let st: fs.Stats;
        try {
          st = fs.statSync(canonicalPath);
        } catch (err) {
          if (isErrno(err, "ENOENT")) {
            return task({
              realPath: canonicalPath,
              verifyOwnership: () => {},
            });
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

      const lockHandle = await acquirePiCompatibleLock(canonicalPath, {
        signal,
        lockTimeoutMs: this.lockTimeoutMs,
        staleLockMs: this.staleLockMs,
        updateLockMs: this.updateLockMs,
        retryBaseMs: this.retryBaseMs,
      });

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
        st = fs.statSync(canonicalPath);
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
        const data = readAuthMapSync(canonicalPath);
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
        const initialMap = readAuthMapSync(realPath);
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
        // ownership before atomic replacement so no concurrent corruption or
        // lost lock can ever overwrite auth.json.
        const latestMap = readAuthMapSync(realPath);
        latestMap[providerId] = updated;
        await writeAuthMapAtomic(
          realPath,
          latestMap,
          verifyOwnership,
          options?.signal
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
      { isWrite: true, createIfMissing: false },
      async ({ realPath, verifyOwnership }) => {
        options?.signal?.throwIfAborted();
        verifyOwnership();
        const map = readAuthMapSync(realPath);
        if (!Object.prototype.hasOwnProperty.call(map, providerId)) {
          return { removed: false, reason: "not_found" };
        }
        delete map[providerId];
        await writeAuthMapAtomic(
          realPath,
          map,
          verifyOwnership,
          options?.signal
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
      { isWrite: true, createIfMissing: false },
      async ({ realPath, verifyOwnership }) => {
        options?.signal?.throwIfAborted();
        verifyOwnership();
        const map = readAuthMapSync(realPath);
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
          options?.signal
        );
        return { removed: true, reason: "deleted" };
      }
    );
  }
}
