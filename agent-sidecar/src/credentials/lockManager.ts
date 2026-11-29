import fs from "node:fs";
import path from "node:path";
import lockfile from "proper-lockfile";
import { getFileQueueKey, isErrno, sleepAbortable } from "./pathAndSchema.js";
import type { AcquiredLockHandle } from "./types.js";

/**
 * Pi CLI's synchronous `FileAuthStorageBackend.withLock()` calls
 * `proper-lockfile.lockSync(path)` with default `stale = 10_000` ms.
 * Renewing our lock every 3_000 ms leaves >3x safety margin against both
 * sync CLI (`stale=10s`) and async CLI (`stale=30s`).
 */
const DEFAULT_UPDATE_LOCK_MS = 3_000;
const MAX_RETRY_DELAY_MS = 2_000;
const MAX_EPERM_RETRIES = 5;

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
export async function acquirePiCompatibleLock(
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
