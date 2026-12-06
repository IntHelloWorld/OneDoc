import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const credentialStoreDistUrl = new URL(
  "../../dist/credentials/index.js",
  import.meta.url
).href;

/**
 * Dynamically discovers the locally installed Pi CLI (`@earendil-works/pi-coding-agent`)
 * via PATH or `npm root -g` — zero hardcoded machine paths and zero fake substitutes.
 */
export function resolveLocalPiCliAuthStoragePath() {
  const candidates = [];
  if (process.env.PI_CLI_AUTH_STORAGE_PATH) {
    candidates.push(process.env.PI_CLI_AUTH_STORAGE_PATH);
  }

  const pathEnv = process.env.PATH || process.env.Path || "";
  const binNames =
    process.platform === "win32" ? ["pi.cmd", "pi.ps1", "pi"] : ["pi"];
  for (const dir of pathEnv.split(path.delimiter)) {
    if (!dir) continue;
    for (const bin of binNames) {
      const binPath = path.join(dir, bin);
      if (!fs.existsSync(binPath)) continue;
      let resolvedBin = binPath;
      try {
        resolvedBin = fs.realpathSync(binPath);
      } catch {
        // keep original path
      }
      const binDir = path.dirname(resolvedBin);
      candidates.push(
        path.join(
          binDir,
          "node_modules",
          "@earendil-works",
          "pi-coding-agent",
          "dist",
          "core",
          "auth-storage.js"
        ),
        path.join(
          binDir,
          "..",
          "lib",
          "node_modules",
          "@earendil-works",
          "pi-coding-agent",
          "dist",
          "core",
          "auth-storage.js"
        ),
        path.join(
          binDir,
          "..",
          "node_modules",
          "@earendil-works",
          "pi-coding-agent",
          "dist",
          "core",
          "auth-storage.js"
        ),
        path.join(binDir, "..", "dist", "core", "auth-storage.js")
      );
    }
  }

  try {
    const res =
      process.platform === "win32"
        ? spawnSync("cmd.exe", ["/d", "/s", "/c", "npm root -g"], {
            encoding: "utf-8",
            timeout: 5_000,
          })
        : spawnSync("npm", ["root", "-g"], {
            encoding: "utf-8",
            timeout: 5_000,
          });
    const globalRoot = res.stdout?.trim();
    if (res.status === 0 && globalRoot) {
      candidates.push(
        path.join(
          globalRoot,
          "@earendil-works",
          "pi-coding-agent",
          "dist",
          "core",
          "auth-storage.js"
        )
      );
    }
  } catch {
    // ignore npm lookup failure
  }

  for (const c of candidates) {
    if (c && fs.existsSync(c)) {
      return fs.realpathSync(c);
    }
  }
  return null;
}

export const PI_CLI_AUTH_STORAGE_PATH = resolveLocalPiCliAuthStoragePath();

export function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

/**
 * Creates a disposable temporary directory, binds `PI_CODING_AGENT_DIR` to it
 * for complete isolation across parallel `node --test` suites, and removes it on exit.
 */
export async function withIsolatedAuthDir(prefix, fn) {
  const dir = makeTempDir(prefix);
  const authPath = path.join(dir, "auth.json");
  const prevDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  try {
    return await fn({ dir, authPath });
  } finally {
    if (prevDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prevDir;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

export function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

export function runNodeScript(code, args = [], extraEnv = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ["--input-type=module", "-e", code, ...args],
      {
        stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env, ...extraEnv },
      }
    );
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => {
      stdout += d.toString();
    });
    child.stderr.on("data", (d) => {
      stderr += d.toString();
    });
    child.on("error", reject);
    child.on("close", (exitCode) => {
      if (exitCode === 0) resolve({ stdout, stderr });
      else
        reject(
          new Error(
            `Child exited with code ${exitCode}.\nstdout=${stdout}\nstderr=${stderr}`
          )
        );
    });
  });
}

export function createRmdirTrackingFs() {
  let rmdirCalls = 0;
  let rmdirSyncCalls = 0;
  const trackedFs = {
    ...fs,
    rmdir: (p, cbOrOpts, maybeCb) => {
      rmdirCalls += 1;
      if (typeof cbOrOpts === "function") {
        fs.rmdir(p, cbOrOpts);
      } else {
        fs.rmdir(p, cbOrOpts, maybeCb);
      }
    },
    rmdirSync: (p, opts) => {
      rmdirSyncCalls += 1;
      fs.rmdirSync(p, opts);
    },
  };
  return {
    fs: trackedFs,
    getRmdirCalls: () => rmdirCalls,
    getRmdirSyncCalls: () => rmdirSyncCalls,
    getTotalCalls: () => rmdirCalls + rmdirSyncCalls,
  };
}

/**
 * Deterministic in-memory POSIX filesystem harness verifying exact syscall
 * sequence & failure invariants for `atomicReplacePosix`.
 */
export function createMockPosixFs({
  initialContent,
  initialMode = 0o100640,
  origUid = 1000,
  origGid = 1000,
  createdTmpUid = 1000,
  createdTmpGid = 1000,
  maxWriteChunk = 7,
  zeroWriteAtOffset = null,
  failFchown = false,
  fchownIgnored = false,
  failFsync = false,
  failRename = false,
}) {
  const files = new Map();
  const targetKey = "/mock/auth.json";
  files.set(targetKey, {
    buf: Buffer.from(initialContent, "utf-8"),
    mode: initialMode,
    uid: origUid,
    gid: origGid,
    isDir: false,
    isSymlink: false,
  });
  const openFds = new Map();
  let nextFd = 10;
  const ops = [];

  const makeStat = (entry) => ({
    mode: entry.mode,
    uid: entry.uid,
    gid: entry.gid,
    size: entry.buf.length,
    isDirectory: () => entry.isDir,
    isSymbolicLink: () => entry.isSymlink,
    isFile: () => !entry.isDir && !entry.isSymlink,
  });

  const mockFs = {
    mkdirSync: () => {},
    lstatSync: (p) => {
      const entry = files.get(String(p));
      if (!entry) {
        const e = new Error(`ENOENT: ${p}`);
        e.code = "ENOENT";
        throw e;
      }
      return makeStat(entry);
    },
    openSync: (p, flags, mode) => {
      const key = String(p);
      ops.push({ op: "openSync", path: key, flags, mode });
      if (flags === "r+") {
        throw new Error(
          "FORBIDDEN: non-atomic in-place openSync('r+') must NEVER be called!"
        );
      }
      if (flags === "r") {
        const fd = nextFd++;
        openFds.set(fd, { path: key, isDirFd: true });
        return fd;
      }
      if (flags === "wx") {
        if (files.has(key)) {
          const e = new Error(`EEXIST: ${key}`);
          e.code = "EEXIST";
          throw e;
        }
        files.set(key, {
          buf: Buffer.alloc(0),
          mode: 0o100000 | (mode ?? 0o600),
          uid: createdTmpUid,
          gid: createdTmpGid,
          isDir: false,
          isSymlink: false,
        });
        const fd = nextFd++;
        openFds.set(fd, { path: key, isDirFd: false });
        return fd;
      }
      throw new Error(`Unexpected openSync flags: ${flags}`);
    },
    fstatSync: (fd) => {
      const h = openFds.get(fd);
      assert.ok(h && !h.isDirFd);
      return makeStat(files.get(h.path));
    },
    fchownSync: (fd, uid, gid) => {
      ops.push({ op: "fchownSync", uid, gid });
      if (failFchown) {
        const e = new Error("EPERM: operation not permitted");
        e.code = "EPERM";
        throw e;
      }
      if (!fchownIgnored) {
        const h = openFds.get(fd);
        const entry = files.get(h.path);
        entry.uid = uid;
        entry.gid = gid;
      }
    },
    writeSync: (fd, buf, offset, length, position) => {
      if (zeroWriteAtOffset !== null && offset >= zeroWriteAtOffset) {
        return 0;
      }
      const h = openFds.get(fd);
      const entry = files.get(h.path);
      const n = Math.min(length, maxWriteChunk);
      const slice = buf.subarray(offset, offset + n);
      const pos = position ?? entry.buf.length;
      const needed = pos + n;
      if (entry.buf.length < needed) {
        const grown = Buffer.alloc(needed);
        entry.buf.copy(grown);
        entry.buf = grown;
      }
      slice.copy(entry.buf, pos);
      ops.push({ op: "writeSync", offset, written: n });
      return n;
    },
    fsyncSync: (fd) => {
      const h = openFds.get(fd);
      ops.push({ op: "fsyncSync", path: h?.path, isDirFd: h?.isDirFd });
      if (failFsync && !h?.isDirFd) {
        throw new Error("EIO: injected fsync failure");
      }
    },
    fchmodSync: (fd, mode) => {
      ops.push({ op: "fchmodSync", mode });
      const h = openFds.get(fd);
      const entry = files.get(h.path);
      entry.mode = 0o100000 | (mode & 0o7777);
    },
    closeSync: (fd) => {
      openFds.delete(fd);
    },
    renameSync: (src, dst) => {
      ops.push({ op: "renameSync", src: String(src), dst: String(dst) });
      if (failRename) {
        throw new Error("EIO: injected rename failure");
      }
      const entry = files.get(String(src));
      assert.ok(entry);
      files.set(String(dst), entry);
      files.delete(String(src));
    },
    unlinkSync: (p) => {
      ops.push({ op: "unlinkSync", path: String(p) });
      files.delete(String(p));
    },
  };

  return { files, targetKey, ops, mockFs };
}
