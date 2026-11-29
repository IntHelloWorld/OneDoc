import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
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
  /** Max time to wait for cross-process auth.json.lock in ms (default: 15000). */
  lockTimeoutMs?: number;
  /** Age threshold after which an orphaned lock is treated as stale in ms (default: 30000). */
  staleLockMs?: number;
  /** Initial retry delay for lock contention in ms (default: 15). */
  retryBaseMs?: number;
}

const DEFAULT_LOCK_TIMEOUT_MS = 15_000;
const DEFAULT_STALE_LOCK_MS = 30_000;
const DEFAULT_RETRY_BASE_MS = 15;
const MAX_RETRY_DELAY_MS = 100;
const DEAD_PID_GRACE_MS = 200;

/**
 * Shared in-process queue keyed by canonical auth.json path.
 * Ensures all providers and store instances targeting the same file serialize
 * reads/writes strictly against the shared auth.json file.
 */
const fileQueues = new Map<string, Promise<void>>();

export function getAuthFilePath(): string {
  const baseDir =
    process.env.PI_CODING_AGENT_DIR?.trim() ||
    path.join(os.homedir(), ".pi", "agent");
  return path.join(baseDir, "auth.json");
}

function getFileQueueKey(filePath: string): string {
  const resolved = path.resolve(filePath);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function isErrno(err: unknown, code: string): boolean {
  return Boolean(
    err &&
      typeof err === "object" &&
      "code" in err &&
      (err as NodeJS.ErrnoException).code === code
  );
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return isErrno(err, "EPERM");
  }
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

function waitForPromiseAbortable(
  promise: Promise<void>,
  signal?: AbortSignal
): Promise<void> {
  if (!signal) return promise;
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      reject(signal.reason ?? new Error("Operation aborted"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    void promise.then(
      () => {
        signal.removeEventListener("abort", onAbort);
        resolve();
      },
      (err) => {
        signal.removeEventListener("abort", onAbort);
        reject(err);
      }
    );
  });
}

/**
 * Strictly reads auth.json.
 * ONLY returns `{}` when the file does not exist (`ENOENT`).
 * Permission errors, I/O failures, invalid JSON, empty/truncated files, or
 * non-object JSON roots MUST throw and MUST NEVER silently return `{}`.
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
    parsed = JSON.parse(raw);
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

  return parsed as Record<string, Credential>;
}

async function writeAuthMap(
  filePath: string,
  data: Record<string, Credential>
): Promise<void> {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}.${crypto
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

    const maxRenameAttempts = process.platform === "win32" ? 5 : 1;
    let lastErr: unknown;
    for (let attempt = 0; attempt < maxRenameAttempts; attempt++) {
      try {
        fs.renameSync(tmpPath, filePath);
        lastErr = undefined;
        break;
      } catch (err) {
        lastErr = err;
        if (
          attempt + 1 < maxRenameAttempts &&
          (isErrno(err, "EPERM") || isErrno(err, "EBUSY"))
        ) {
          await sleepAbortable(15 * (attempt + 1));
          continue;
        }
        throw err;
      }
    }
    if (lastErr) {
      throw lastErr;
    }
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
    throw new Error(
      `Failed to write auth.json (${filePath}): ${
        err instanceof Error ? err.message : String(err)
      }`,
      { cause: err }
    );
  }
}

interface LockMetadata {
  pid?: number;
  createdAt?: number;
  nonce?: string;
}

function tryRecoverStaleLock(lockPath: string, staleLockMs: number): boolean {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(lockPath);
  } catch (err) {
    if (isErrno(err, "ENOENT")) return true;
    return false;
  }

  const ageMs = Date.now() - stat.mtimeMs;
  let meta: LockMetadata | null = null;
  try {
    const raw = fs.readFileSync(lockPath, "utf-8");
    if (raw.trim()) {
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        meta = parsed as LockMetadata;
      }
    }
  } catch (err) {
    if (isErrno(err, "ENOENT")) return true;
    // Partial/unreadable lock file: only treat as stale once staleLockMs elapses
  }

  const ownerDead =
    typeof meta?.pid === "number" &&
    meta.pid !== process.pid &&
    ageMs >= DEAD_PID_GRACE_MS &&
    !isProcessAlive(meta.pid);

  if (ageMs < staleLockMs && !ownerDead) {
    return false;
  }

  // Atomically move the stale lock aside so concurrent breakers cannot unlink a fresh lock
  const reclaimPath = `${lockPath}.stale.${process.pid}.${crypto
    .randomBytes(4)
    .toString("hex")}`;
  try {
    fs.renameSync(lockPath, reclaimPath);
  } catch (err) {
    if (isErrno(err, "ENOENT")) return true;
    return false;
  }
  try {
    fs.unlinkSync(reclaimPath);
  } catch {
    // ignore cleanup failure on already-moved stale file
  }
  return true;
}

function releaseFileLock(lockPath: string, expectedNonce: string): void {
  try {
    const raw = fs.readFileSync(lockPath, "utf-8");
    const parsed = JSON.parse(raw) as LockMetadata;
    if (parsed?.nonce && parsed.nonce !== expectedNonce) {
      return;
    }
  } catch (err) {
    if (isErrno(err, "ENOENT")) return;
  }

  try {
    fs.unlinkSync(lockPath);
  } catch (err) {
    if (!isErrno(err, "ENOENT")) {
      throw err;
    }
  }
}

async function acquireFileLock(
  filePath: string,
  options: {
    signal?: AbortSignal;
    lockTimeoutMs: number;
    staleLockMs: number;
    retryBaseMs: number;
  }
): Promise<() => void> {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });

  const lockPath = `${filePath}.lock`;
  const nonce = `${process.pid}-${Date.now()}-${crypto
    .randomBytes(6)
    .toString("hex")}`;
  const deadline = Date.now() + options.lockTimeoutMs;
  let attempt = 0;

  while (true) {
    options.signal?.throwIfAborted();
    try {
      const fd = fs.openSync(lockPath, "wx", 0o600);
      try {
        const meta = JSON.stringify({
          pid: process.pid,
          createdAt: Date.now(),
          nonce,
        });
        fs.writeFileSync(fd, meta, "utf-8");
      } finally {
        fs.closeSync(fd);
      }
      return () => releaseFileLock(lockPath, nonce);
    } catch (err) {
      if (!isErrno(err, "EEXIST")) {
        throw new Error(
          `Failed to acquire auth.json lock (${lockPath}): ${
            err instanceof Error ? err.message : String(err)
          }`,
          { cause: err }
        );
      }

      if (tryRecoverStaleLock(lockPath, options.staleLockMs)) {
        continue;
      }

      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        throw new Error(
          `Timed out waiting for auth.json lock (${lockPath}) after ${options.lockTimeoutMs}ms`
        );
      }

      const backoff = Math.min(
        MAX_RETRY_DELAY_MS,
        Math.round(options.retryBaseMs * Math.pow(1.5, attempt))
      );
      const jitter = Math.floor(Math.random() * 10);
      attempt += 1;
      await sleepAbortable(Math.min(remaining, backoff + jitter), options.signal);
    }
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
 * Uses a global per-file transaction queue + cross-process exclusive lock file
 * (`auth.json.lock`) and atomic temp-file rename writes so concurrent writes
 * across different providers or processes never clobber one another, and
 * corrupted/unreadable files are never silently overwritten.
 */
export class FileCredentialStore implements AtomicCredentialStore {
  private readonly resolvePath: () => string;
  private readonly lockTimeoutMs: number;
  private readonly staleLockMs: number;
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
    this.retryBaseMs = options?.retryBaseMs ?? DEFAULT_RETRY_BASE_MS;
  }

  getFilePath(): string {
    return this.resolvePath();
  }

  private async runFileTransaction<T>(
    signal: AbortSignal | undefined,
    task: (filePath: string) => Promise<T>
  ): Promise<T> {
    signal?.throwIfAborted();
    const filePath = this.resolvePath();
    const queueKey = getFileQueueKey(filePath);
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

    try {
      await waitForPromiseAbortable(prev, signal);
    } catch (err) {
      releaseQueue();
      throw err;
    }

    try {
      signal?.throwIfAborted();
      const releaseLock = await acquireFileLock(filePath, {
        signal,
        lockTimeoutMs: this.lockTimeoutMs,
        staleLockMs: this.staleLockMs,
        retryBaseMs: this.retryBaseMs,
      });
      try {
        return await task(filePath);
      } finally {
        releaseLock();
      }
    } finally {
      releaseQueue();
    }
  }

  private async waitPendingWrites(
    filePath: string,
    signal?: AbortSignal
  ): Promise<void> {
    const pending = fileQueues.get(getFileQueueKey(filePath));
    if (pending) {
      await waitForPromiseAbortable(pending, signal);
    }
    signal?.throwIfAborted();
  }

  async read(
    providerId: string,
    options?: AuthOperationOptions
  ): Promise<Credential | undefined> {
    options?.signal?.throwIfAborted();
    const filePath = this.resolvePath();
    await this.waitPendingWrites(filePath, options?.signal);
    const map = readAuthMapSync(filePath);
    return map[providerId];
  }

  async list(
    options?: AuthOperationOptions
  ): Promise<readonly CredentialInfo[]> {
    options?.signal?.throwIfAborted();
    const filePath = this.resolvePath();
    await this.waitPendingWrites(filePath, options?.signal);
    const map = readAuthMapSync(filePath);
    return Object.entries(map)
      .filter(
        ([, cred]) => cred && (cred.type === "oauth" || cred.type === "api_key")
      )
      .map(([providerId, cred]) => ({
        providerId,
        type: cred.type,
      }));
  }

  async modify(
    providerId: string,
    fn: (current: Credential | undefined) => Promise<Credential | undefined>,
    options?: AuthOperationOptions
  ): Promise<Credential | undefined> {
    return this.runFileTransaction(options?.signal, async (filePath) => {
      options?.signal?.throwIfAborted();
      const initialMap = readAuthMapSync(filePath);
      const current = initialMap[providerId];
      const updated = await fn(current);
      if (updated === undefined) {
        return current;
      }
      // Re-read the latest auth.json right before committing so any external
      // writes to other providers (e.g. from Pi CLI) are always preserved, and
      // any concurrent corruption refuses to overwrite.
      const latestMap = readAuthMapSync(filePath);
      latestMap[providerId] = updated;
      await writeAuthMap(filePath, latestMap);
      return updated;
    });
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
    return this.runFileTransaction(options?.signal, async (filePath) => {
      options?.signal?.throwIfAborted();
      const map = readAuthMapSync(filePath);
      if (!Object.prototype.hasOwnProperty.call(map, providerId)) {
        return { removed: false, reason: "not_found" };
      }
      delete map[providerId];
      await writeAuthMap(filePath, map);
      return { removed: true, reason: "deleted" };
    });
  }

  async deleteIfType(
    providerId: string,
    authType: "oauth" | "api_key",
    options?: AuthOperationOptions
  ): Promise<ConditionalDeleteResult> {
    return this.runFileTransaction(options?.signal, async (filePath) => {
      options?.signal?.throwIfAborted();
      const map = readAuthMapSync(filePath);
      const current = map[providerId];
      if (!current) {
        return { removed: false, reason: "not_found" };
      }
      if (current.type !== authType) {
        return { removed: false, reason: "type_mismatch" };
      }
      delete map[providerId];
      await writeAuthMap(filePath, map);
      return { removed: true, reason: "deleted" };
    });
  }
}
