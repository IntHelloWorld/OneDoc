import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Credential } from "@earendil-works/pi-ai";

const MAX_SYMLINK_DEPTH = 40;

export function getAuthFilePath(): string {
  const baseDir =
    process.env.PI_CODING_AGENT_DIR?.trim() ||
    path.join(os.homedir(), ".pi", "agent");
  return path.join(baseDir, "auth.json");
}

export function isErrno(err: unknown, code: string): boolean {
  return Boolean(
    err &&
      typeof err === "object" &&
      "code" in err &&
      (err as NodeJS.ErrnoException).code === code
  );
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

export function getFileQueueKey(realPath: string): string {
  return process.platform === "win32" ? realPath.toLowerCase() : realPath;
}

export function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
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

export function waitForPromiseAbortable<T>(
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
