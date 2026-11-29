import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Credential } from "@earendil-works/pi-ai";
import { atomicReplaceWindows } from "./atomicReplaceWindows.js";
import { isErrno, validateCredentialEntry } from "./pathAndSchema.js";
import type {
  AtomicReplaceContext,
  AtomicReplaceImpl,
  PosixAtomicReplaceHooks,
} from "./types.js";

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
        res.error
          ? res.error.message
          : (res.stderr || "").trim() || `exit=${res.status}`
      }`
    );
  }
  const firstToken = (res.stdout || "").trim().split(/\s+/)[0] ?? "";
  // POSIX ls -l appends '+' when an extended ACL is present on the file
  return firstToken.includes("+");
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
export async function ensureAuthFileExistsForLock(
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

export async function writeAuthMapAtomic(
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
