import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import lockfile from "proper-lockfile";
import { PiAuthManager } from "../dist/authManager.js";
import {
  atomicReplacePosix,
  atomicReplaceWindows,
  computeEffectiveUpdateLockMs,
  FileCredentialStore,
  readAuthMapSync,
  resolveRealAuthFilePath,
  writeBufferFullSync,
} from "../dist/credentialStore.js";

const credentialStoreDistUrl = new URL(
  "../dist/credentialStore.js",
  import.meta.url
).href;

/**
 * Dynamically discovers the locally installed Pi CLI (`@earendil-works/pi-coding-agent`)
 * via PATH or `npm root -g` — zero hardcoded machine paths and zero fake substitutes.
 */
function resolveLocalPiCliAuthStoragePath() {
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

const PI_CLI_AUTH_STORAGE_PATH = resolveLocalPiCliAuthStoragePath();

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function runNodeScript(code, args = []) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ["--input-type=module", "-e", code, ...args],
      { stdio: ["ignore", "pipe", "pipe"] }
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

test("B02: concurrent in-process modifications to different providers persist without clobbering", async () => {
  const dir = makeTempDir("onedoc-cred-concurrent-");
  const authPath = path.join(dir, "auth.json");
  try {
    const store = new FileCredentialStore({ filePath: authPath });
    const aEntered = deferred();
    const releaseA = deferred();

    const modA = store.modify("provider-a", async () => {
      aEntered.resolve();
      await releaseA.promise;
      return { type: "api_key", key: "sk-a" };
    });

    await aEntered.promise;

    const modB = store.modify("provider-b", async () => ({
      type: "api_key",
      key: "sk-b",
    }));

    releaseA.resolve();
    await Promise.all([modA, modB]);

    const list = await store.list();
    assert.deepEqual(
      list.map((item) => item.providerId).sort(),
      ["provider-a", "provider-b"]
    );
    assert.deepEqual(await store.read("provider-a"), {
      type: "api_key",
      key: "sk-a",
    });
    assert.deepEqual(await store.read("provider-b"), {
      type: "api_key",
      key: "sk-b",
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("B02 + P1-01: cross-process interop with real Pi CLI FileAuthStorageBackend (BOTH sync withLock & async withLockAsync) + concurrent locked reads", async (t) => {
  if (!PI_CLI_AUTH_STORAGE_PATH) {
    t.skip("Pi CLI not installed");
    return;
  }

  const dir = makeTempDir("onedoc-cred-cli-interop-");
  const authPath = path.join(dir, "auth.json");
  try {
    fs.writeFileSync(
      authPath,
      JSON.stringify({ initial: { type: "api_key", key: "sk-initial" } }, null, 2),
      "utf-8"
    );

    const cliAsyncWorkerCode = `
      import { FileAuthStorageBackend } from ${JSON.stringify(
        pathToFileURL(PI_CLI_AUTH_STORAGE_PATH).href
      )};
      const [filePath, providerId, token] = process.argv.slice(1);
      const backend = new FileAuthStorageBackend(filePath);
      for (let i = 0; i < 3; i++) {
        await backend.withLockAsync(async (current) => {
          const parsed = current ? JSON.parse(current) : {};
          await new Promise((r) => setTimeout(r, 35));
          parsed[providerId + "-" + i] = {
            type: "oauth",
            access: token + "-" + i,
            refresh: "refresh-" + i,
            expires: Date.now() + 3600_000,
          };
          return { result: undefined, next: JSON.stringify(parsed, null, 2) };
        });
      }
    `;

    // Real Pi CLI synchronous withLock() worker (uses proper-lockfile lockSync with stale=10s)
    const cliSyncWorkerCode = `
      import { FileAuthStorageBackend } from ${JSON.stringify(
        pathToFileURL(PI_CLI_AUTH_STORAGE_PATH).href
      )};
      const [filePath, providerId, key] = process.argv.slice(1);
      const backend = new FileAuthStorageBackend(filePath);
      for (let i = 0; i < 3; i++) {
        for (let attempt = 0; attempt < 150; attempt++) {
          try {
            backend.withLock((current) => {
              const parsed = current ? JSON.parse(current) : {};
              parsed[providerId + "-" + i] = {
                type: "api_key",
                key: key + "-" + i,
              };
              return { result: undefined, next: JSON.stringify(parsed, null, 2) };
            });
            break;
          } catch (err) {
            if (err && (err.code === "ELOCKED" || err.code === "EPERM") && attempt < 149) {
              await new Promise((r) => setTimeout(r, 25));
              continue;
            }
            throw err;
          }
        }
      }
    `;

    const sidecarWorkerCode = `
      import { FileCredentialStore } from ${JSON.stringify(credentialStoreDistUrl)};
      const [filePath, providerId, key] = process.argv.slice(1);
      const store = new FileCredentialStore({ filePath, retryBaseMs: 10 });
      for (let i = 0; i < 3; i++) {
        await store.modify(providerId + "-" + i, async () => {
          await new Promise((r) => setTimeout(r, 30));
          return { type: "api_key", key: key + "-" + i };
        });
      }
    `;

    const store = new FileCredentialStore({ filePath: authPath, retryBaseMs: 10 });

    // Concurrent lock-protected readers while sync CLI, async CLI, and Sidecar contend
    let stopReading = false;
    let readCount = 0;
    const readerLoop = (async () => {
      while (!stopReading) {
        const initial = await store.read("initial");
        assert.equal(initial?.type, "api_key");
        assert.equal(initial?.key, "sk-initial");
        readCount += 1;
        await new Promise((r) => setTimeout(r, 10));
      }
    })();

    try {
      await Promise.all([
        runNodeScript(cliAsyncWorkerCode, [authPath, "cli-async", "cli-tok-a"]),
        runNodeScript(cliSyncWorkerCode, [authPath, "cli-sync", "cli-sync-k"]),
        runNodeScript(sidecarWorkerCode, [authPath, "sidecar-a", "sk-side-a"]),
        runNodeScript(sidecarWorkerCode, [authPath, "sidecar-b", "sk-side-b"]),
        store.modify("parent-direct", async () => {
          await new Promise((r) => setTimeout(r, 40));
          return { type: "api_key", key: "sk-parent" };
        }),
      ]);
    } finally {
      stopReading = true;
      await readerLoop;
    }

    assert.ok(readCount > 0, "Expected concurrent locked reads during contention");

    const finalMap = readAuthMapSync(authPath);
    const expectedKeys = [
      "initial",
      "parent-direct",
      "cli-async-0",
      "cli-async-1",
      "cli-async-2",
      "cli-sync-0",
      "cli-sync-1",
      "cli-sync-2",
      "sidecar-a-0",
      "sidecar-a-1",
      "sidecar-a-2",
      "sidecar-b-0",
      "sidecar-b-1",
      "sidecar-b-2",
    ].sort();
    assert.deepEqual(Object.keys(finalMap).sort(), expectedKeys);
    assert.equal(fs.existsSync(`${resolveRealAuthFilePath(authPath)}.lock`), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("P1-01: default heartbeat (update=3000ms) keeps live lock safe from real sync Pi CLI lockSync (stale=10s) during >11s transaction", async (t) => {
  // Pure unit checks on heartbeat coupling first
  assert.equal(computeEffectiveUpdateLockMs(30_000), 3_000);
  assert.equal(computeEffectiveUpdateLockMs(6_000), 2_000);
  assert.equal(computeEffectiveUpdateLockMs(2_000), 1_000);

  if (!PI_CLI_AUTH_STORAGE_PATH) {
    t.skip("Pi CLI not installed");
    return;
  }

  const dir = makeTempDir("onedoc-cred-sync-cli-heartbeat-");
  const authPath = path.join(dir, "auth.json");
  try {
    fs.writeFileSync(authPath, "{}\n", "utf-8");
    // Use DEFAULT FileCredentialStore options (stale=30s, auto update=3s)!
    const store = new FileCredentialStore({ filePath: authPath });
    const entered = deferred();
    const releaseTx = deferred();

    const longTx = store.modify("sidecar-long-tx", async () => {
      entered.resolve();
      await releaseTx.promise;
      return { type: "api_key", key: "sk-still-owned-after-11s" };
    });

    await entered.promise;

    // Wait 11.2s — strictly longer than sync Pi CLI's 10s stale threshold!
    await new Promise((r) => setTimeout(r, 11_200));

    // Real sync Pi CLI `FileAuthStorageBackend.withLock()` (unconfigured lockSync, stale=10s)
    // MUST still observe ELOCKED and MUST NOT steal our renewed live lock!
    const syncProbeCode = `
      import { FileAuthStorageBackend } from ${JSON.stringify(
        pathToFileURL(PI_CLI_AUTH_STORAGE_PATH).href
      )};
      const [filePath] = process.argv.slice(1);
      const backend = new FileAuthStorageBackend(filePath);
      try {
        backend.withLock(() => ({ result: "STOLE_LOCK", next: undefined }));
        console.log("STOLE_LOCK");
      } catch (err) {
        console.log(err && err.code ? err.code : String(err));
      }
    `;
    const probeRes = await runNodeScript(syncProbeCode, [authPath]);
    assert.equal(
      probeRes.stdout.trim(),
      "ELOCKED",
      "Real sync Pi CLI (stale=10s) must NOT steal Sidecar's live lock renewed at update=3s"
    );

    releaseTx.resolve();
    await longTx;

    assert.deepEqual(await store.read("sidecar-long-tx"), {
      type: "api_key",
      key: "sk-still-owned-after-11s",
    });

    // After Sidecar releases, real sync Pi CLI succeeds immediately
    const afterReleaseRes = await runNodeScript(syncProbeCode, [authPath]);
    assert.equal(afterReleaseRes.stdout.trim(), "STOLE_LOCK");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("B02: long transaction renews lock via heartbeat so contending process cannot steal live lock", async () => {
  const dir = makeTempDir("onedoc-cred-heartbeat-");
  const authPath = path.join(dir, "auth.json");
  try {
    fs.writeFileSync(authPath, "{}\n", "utf-8");
    const realAuthPath = resolveRealAuthFilePath(authPath);
    const store = new FileCredentialStore({
      filePath: authPath,
      staleLockMs: 2_000,
      updateLockMs: 1_000,
      lockTimeoutMs: 10_000,
      retryBaseMs: 10,
    });

    const entered = deferred();
    const releaseLongTx = deferred();

    const longTx = store.modify("long-holder", async () => {
      entered.resolve();
      await releaseLongTx.promise;
      return { type: "api_key", key: "sk-long-holder" };
    });

    await entered.promise;

    // Wait longer than staleLockMs (2000ms) so renewal MUST have happened
    await new Promise((r) => setTimeout(r, 2_400));

    // A contender using proper-lockfile with the SAME stale=2000 MUST still see ELOCKED!
    let contenderResult;
    try {
      const rel = await lockfile.lock(realAuthPath, {
        retries: 0,
        stale: 2_000,
      });
      await rel();
      contenderResult = "STOLE_LOCK";
    } catch (err) {
      contenderResult = err.code;
    }
    assert.equal(
      contenderResult,
      "ELOCKED",
      "Live renewed lock must NOT be stolen even after exceeding staleLockMs"
    );

    releaseLongTx.resolve();
    await longTx;

    assert.deepEqual(await store.read("long-holder"), {
      type: "api_key",
      key: "sk-long-holder",
    });
    assert.equal(fs.existsSync(`${realAuthPath}.lock`), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("B02: compromised / lost lock refuses to commit AND refuses to delete foreign lock directory", async () => {
  const dir = makeTempDir("onedoc-cred-compromised-");
  const authPath = path.join(dir, "auth.json");
  try {
    const initialContent = JSON.stringify(
      { safe: { type: "api_key", key: "sk-original" } },
      null,
      2
    );
    fs.writeFileSync(authPath, initialContent, "utf-8");
    const originalBytes = fs.readFileSync(authPath);
    const realAuthPath = resolveRealAuthFilePath(authPath);
    const lockDirPath = `${realAuthPath}.lock`;

    const store = new FileCredentialStore({
      filePath: authPath,
      staleLockMs: 5_000,
    });

    await assert.rejects(
      () =>
        store.modify("attacker-write", async () => {
          assert.equal(fs.statSync(lockDirPath).isDirectory(), true);
          // Simulate external lock theft/loss while transaction is in flight:
          // remove original lock dir and create a brand-new foreign lock dir with a different mtime.
          fs.rmdirSync(lockDirPath);
          fs.mkdirSync(lockDirPath);
          const foreignTime = new Date(Date.now() + 5_000);
          fs.utimesSync(lockDirPath, foreignTime, foreignTime);

          return { type: "api_key", key: "sk-must-never-commit" };
        }),
      (err) => {
        assert.match(err.message, /compromised/i);
        assert.equal(err.code, "ECOMPROMISED");
        return true;
      }
    );

    // Original auth.json bytes MUST remain 100% untouched!
    assert.deepEqual(fs.readFileSync(authPath), originalBytes);
    // Foreign lock directory MUST NOT have been deleted by our release()!
    assert.equal(
      fs.existsSync(lockDirPath),
      true,
      "Compromised holder must never rmdir another holder's lock directory"
    );
    fs.rmdirSync(lockDirPath);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("R4-P1-01: refuses unsafe path-based automatic rmdir of stale proper-lockfile directory with ELOCKSTALE", async () => {
  const dir = makeTempDir("onedoc-cred-stale-dir-");
  const authPath = path.join(dir, "auth.json");
  try {
    const initialJson = `${JSON.stringify(
      { existing: { type: "api_key", key: "sk-keep-me" } },
      null,
      2
    )}\n`;
    fs.writeFileSync(authPath, initialJson, "utf-8");
    const realAuthPath = resolveRealAuthFilePath(authPath);
    const lockDirPath = `${realAuthPath}.lock`;

    // Simulate orphaned proper-lockfile directory aged 60s in the past
    fs.mkdirSync(lockDirPath);
    const past = new Date(Date.now() - 60_000);
    fs.utimesSync(lockDirPath, past, past);

    let rmdirCalls = 0;
    let rmdirSyncCalls = 0;
    const trapFs = {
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

    const store = new FileCredentialStore({
      filePath: authPath,
      staleLockMs: 2_000,
      lockTimeoutMs: 10_000,
      retryBaseMs: 10,
      fs: trapFs,
    });

    await assert.rejects(
      () =>
        store.modify("new-provider", async () => ({
          type: "api_key",
          key: "sk-must-not-write",
        })),
      (err) => {
        assert.equal(err?.code, "ELOCKSTALE");
        assert.ok(
          err.message.includes(lockDirPath),
          `Expected ELOCKSTALE to include lockDirPath, got: ${err.message}`
        );
        return true;
      }
    );

    // Zero unsafe path-based rmdir calls may be issued before acquisition
    assert.equal(rmdirCalls, 0);
    assert.equal(rmdirSyncCalls, 0);
    assert.equal(fs.existsSync(lockDirPath), true);
    assert.equal(fs.readFileSync(authPath, "utf-8"), initialJson);

    // Once the stale lock dir is explicitly cleared out-of-band, normal acquire -> commit -> release rmdir succeeds!
    fs.rmdirSync(lockDirPath);
    await store.modify("after-manual-clear", async () => ({
      type: "api_key",
      key: "sk-clean-commit",
    }));
    assert.equal(
      rmdirCalls + rmdirSyncCalls >= 1,
      true,
      "Normal post-acquire release with live ownership must still rmdir our own lock"
    );
    assert.equal(fs.existsSync(lockDirPath), false);
    assert.equal((await store.read("after-manual-clear"))?.key, "sk-clean-commit");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("B02: symlink / junction alias shares canonical <realpath>.lock and atomic writes preserve symlink", async () => {
  const dir = makeTempDir("onedoc-cred-symlink-");
  const realDir = path.join(dir, "real");
  const realAuthPath = path.join(realDir, "auth.json");
  fs.mkdirSync(realDir, { recursive: true });
  fs.writeFileSync(
    realAuthPath,
    JSON.stringify({ base: { type: "api_key", key: "sk-base" } }, null, 2),
    { encoding: "utf-8", mode: 0o600 }
  );
  if (process.platform !== "win32") {
    fs.chmodSync(realAuthPath, 0o600);
  }

  try {
    let aliasAuthPath;
    let isFileSymlink = false;
    const fileLinkPath = path.join(dir, "alias-auth.json");
    try {
      fs.symlinkSync(realAuthPath, fileLinkPath, "file");
      aliasAuthPath = fileLinkPath;
      isFileSymlink = true;
    } catch {
      // On Windows without elevated symlink privilege, directory junctions work unprivileged
      const dirLinkPath = path.join(dir, "alias-dir");
      fs.symlinkSync(realDir, dirLinkPath, "junction");
      aliasAuthPath = path.join(dirLinkPath, "auth.json");
    }

    assert.equal(
      resolveRealAuthFilePath(aliasAuthPath).toLowerCase(),
      resolveRealAuthFilePath(realAuthPath).toLowerCase()
    );

    const realStore = new FileCredentialStore({ filePath: realAuthPath });
    const aliasStore = new FileCredentialStore({ filePath: aliasAuthPath });

    // Concurrent writes through alias and real path must serialize cleanly and preserve both
    const aliasWorkerCode = `
      import { FileCredentialStore } from ${JSON.stringify(credentialStoreDistUrl)};
      const [filePath] = process.argv.slice(1);
      const store = new FileCredentialStore({ filePath, retryBaseMs: 10 });
      await store.modify("via-alias-proc", async () => {
        await new Promise((r) => setTimeout(r, 40));
        return { type: "api_key", key: "sk-alias-proc" };
      });
    `;

    await Promise.all([
      aliasStore.modify("via-alias", async () => {
        await new Promise((r) => setTimeout(r, 30));
        return { type: "api_key", key: "sk-alias" };
      }),
      realStore.modify("via-real", async () => {
        await new Promise((r) => setTimeout(r, 30));
        return { type: "api_key", key: "sk-real" };
      }),
      runNodeScript(aliasWorkerCode, [aliasAuthPath]),
    ]);

    // Symlink MUST still be a symlink (never replaced with a regular file by rename)
    if (isFileSymlink) {
      assert.equal(fs.lstatSync(aliasAuthPath).isSymbolicLink(), true);
    } else {
      assert.equal(fs.lstatSync(path.dirname(aliasAuthPath)).isSymbolicLink(), true);
    }

    // Real target has all entries
    const realMap = readAuthMapSync(realAuthPath);
    assert.deepEqual(Object.keys(realMap).sort(), [
      "base",
      "via-alias",
      "via-alias-proc",
      "via-real",
    ]);

    if (process.platform !== "win32") {
      assert.equal(fs.statSync(realAuthPath).mode & 0o777, 0o600);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("B02: corrupted JSON, non-object roots, and malformed credential entries reject and NEVER overwrite bytes", async () => {
  const dir = makeTempDir("onedoc-cred-corrupt-");
  try {
    const invalidCases = [
      { name: "invalid-json", content: '{ "anthropic": broken' },
      { name: "empty-file", content: "" },
      { name: "array-root", content: '["not-an-object"]' },
      { name: "null-root", content: "null" },
      { name: "entry-null", content: JSON.stringify({ anthropic: null }) },
      { name: "entry-string", content: JSON.stringify({ anthropic: "sk-raw" }) },
      { name: "entry-array", content: JSON.stringify({ anthropic: [] }) },
      {
        name: "entry-bad-type",
        content: JSON.stringify({ anthropic: { type: "cookie", token: "abc" } }),
      },
      {
        name: "apikey-nonstring-key",
        content: JSON.stringify({ anthropic: { type: "api_key", key: 12345 } }),
      },
      {
        name: "apikey-nonobject-env",
        content: JSON.stringify({
          "google-vertex": { type: "api_key", env: ["BAD"] },
        }),
      },
      {
        name: "apikey-nonstring-env-val",
        content: JSON.stringify({
          "google-vertex": {
            type: "api_key",
            env: { GOOGLE_CLOUD_PROJECT: 42 },
          },
        }),
      },
      {
        name: "oauth-missing-refresh",
        content: JSON.stringify({
          anthropic: { type: "oauth", access: "a", expires: 123456 },
        }),
      },
      {
        name: "oauth-nonfinite-expires",
        content: JSON.stringify({
          anthropic: {
            type: "oauth",
            access: "a",
            refresh: "r",
            expires: "2026-01-01",
          },
        }),
      },
    ];

    for (const tc of invalidCases) {
      const authPath = path.join(dir, `${tc.name}.json`);
      const originalBytes = Buffer.from(tc.content, "utf-8");
      fs.writeFileSync(authPath, originalBytes);

      const store = new FileCredentialStore({ filePath: authPath });

      await assert.rejects(() => store.read("anthropic"), /Corrupted|Invalid/);
      await assert.rejects(() => store.list(), /Corrupted|Invalid/);
      await assert.rejects(
        () =>
          store.modify("deepseek", async () => ({
            type: "api_key",
            key: "sk-must-not-overwrite",
          })),
        /Corrupted|Invalid/
      );
      await assert.rejects(() => store.delete("anthropic"), /Corrupted|Invalid/);
      await assert.rejects(
        () => store.deleteIfType("anthropic", "api_key"),
        /Corrupted|Invalid/
      );

      assert.deepEqual(
        fs.readFileSync(authPath),
        originalBytes,
        `Original bytes must stay untouched for ${tc.name}`
      );
    }

    // Valid Pi CLI shapes (env-only Vertex ADC, BOM-prefixed JSON, extra OAuth metadata) MUST succeed
    const validPath = path.join(dir, "valid-pi-cli.json");
    fs.writeFileSync(
      validPath,
      `\uFEFF${JSON.stringify(
        {
          "google-vertex": {
            type: "api_key",
            env: {
              GOOGLE_CLOUD_PROJECT: "p",
              GOOGLE_CLOUD_LOCATION: "us-central1",
            },
          },
          "github-copilot": {
            type: "oauth",
            access: "ghu-1",
            refresh: "ghr-1",
            expires: 1_900_000_000_000,
            availableModelIds: ["gpt-4o"],
          },
        },
        null,
        2
      )}`,
      "utf-8"
    );
    const validStore = new FileCredentialStore({ filePath: validPath });
    assert.deepEqual(await validStore.read("google-vertex"), {
      type: "api_key",
      env: {
        GOOGLE_CLOUD_PROJECT: "p",
        GOOGLE_CLOUD_LOCATION: "us-central1",
      },
    });
    assert.equal((await validStore.read("github-copilot"))?.type, "oauth");

    // Non-ENOENT filesystem error (directory as file) must throw, never return {}
    const dirAsFile = path.join(dir, "directory-not-file");
    fs.mkdirSync(dirAsFile);
    const dirStore = new FileCredentialStore({ filePath: dirAsFile });
    await assert.rejects(() => dirStore.read("anthropic"), /Failed to read auth\.json/);

    // Only ENOENT returns empty map / undefined without creating parent dir
    const missingPath = path.join(dir, "missing", "auth.json");
    const missingStore = new FileCredentialStore({ filePath: missingPath });
    assert.equal(await missingStore.read("anthropic"), undefined);
    assert.deepEqual(await missingStore.list(), []);
    assert.equal(fs.existsSync(path.dirname(missingPath)), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("P1-07 + M06: atomic deleteIfType race protection & commit vs catalog refresh separation", async () => {
  const dir = makeTempDir("onedoc-cred-logout-race-");
  const authPath = path.join(dir, "auth.json");
  try {
    const store = new FileCredentialStore({ filePath: authPath });
    await store.modify("anthropic", async () => ({
      type: "api_key",
      key: "sk-old",
    }));
    await store.modify("deepseek", async () => ({
      type: "api_key",
      key: "sk-ds",
    }));

    assert.deepEqual(await store.deleteIfType("missing-provider", "api_key"), {
      removed: false,
      reason: "not_found",
    });
    assert.deepEqual(await store.deleteIfType("anthropic", "oauth"), {
      removed: false,
      reason: "type_mismatch",
    });

    const mockModels = {
      getProvider: () => ({ auth: { apiKey: {}, oauth: {} } }),
      logout: async () => {
        throw new Error("Scoped logout must not call unconditional models.logout");
      },
    };
    const authManager = new PiAuthManager(
      mockModels,
      store,
      async () => ({ authFilePath: authPath, providers: [] })
    );

    const loginInTransaction = deferred();
    const allowLoginCommit = deferred();

    const oauthLoginWrite = store.modify("anthropic", async () => {
      loginInTransaction.resolve();
      await allowLoginCommit.promise;
      return {
        type: "oauth",
        access: "oauth-fresh-access",
        refresh: "oauth-fresh-refresh",
        expires: Date.now() + 3600_000,
      };
    });

    await loginInTransaction.promise;
    const staleLogoutPromise = authManager.logout("anthropic", "api_key");

    allowLoginCommit.resolve();
    const [, logoutResult] = await Promise.all([
      oauthLoginWrite,
      staleLogoutPromise,
    ]);

    assert.deepEqual(logoutResult, {
      removed: false,
      reason: "type_mismatch",
      committed: true,
      catalogRefreshed: true,
    });
    assert.equal((await store.read("anthropic"))?.type, "oauth");
    assert.equal((await store.read("deepseek"))?.key, "sk-ds");

    // M06: catalog refresh failure AFTER disk commit must NOT report a write failure!
    const failingCatalogAuthManager = new PiAuthManager(
      mockModels,
      store,
      async () => {
        throw new Error("Catalog probe exploded");
      }
    );

    const setRes = await failingCatalogAuthManager.setApiKey(
      "deepseek",
      "sk-committed-despite-catalog-err"
    );
    assert.deepEqual(setRes, {
      providerId: "deepseek",
      cleared: false,
      committed: true,
      catalogRefreshed: false,
      catalogError: "Catalog probe exploded",
    });
    assert.deepEqual(await store.read("deepseek"), {
      type: "api_key",
      key: "sk-committed-despite-catalog-err",
    });

    const delRes = await failingCatalogAuthManager.logout("deepseek", "api_key");
    assert.deepEqual(delRes, {
      removed: true,
      reason: "deleted",
      committed: true,
      catalogRefreshed: false,
      catalogError: "Catalog probe exploded",
    });
    assert.equal(await store.read("deepseek"), undefined);

    // P1-08: emitCatalog returning authStoreError MUST report catalogRefreshed: false
    const authStoreErrCatalogManager = new PiAuthManager(
      mockModels,
      store,
      async () => ({
        authFilePath: authPath,
        authStoreError: "Corrupted auth.json during probe",
        providers: [],
      })
    );
    const setErrRes = await authStoreErrCatalogManager.setApiKey(
      "deepseek",
      "sk-with-store-err"
    );
    assert.equal(setErrRes.committed, true);
    assert.equal(setErrRes.catalogRefreshed, false);
    assert.equal(setErrRes.catalogError, "Corrupted auth.json during probe");

    const clearErrRes = await authStoreErrCatalogManager.clearApiKey("deepseek");
    assert.equal(clearErrRes.committed, true);
    assert.equal(clearErrRes.catalogRefreshed, false);
    assert.equal(clearErrRes.catalogError, "Corrupted auth.json during probe");

    const logoutErrRes = await authStoreErrCatalogManager.logout(
      "deepseek",
      "api_key"
    );
    assert.equal(logoutErrRes.committed, true);
    assert.equal(logoutErrRes.catalogRefreshed, false);
    assert.equal(logoutErrRes.catalogError, "Corrupted auth.json during probe");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("P0-05: writing existing auth.json preserves platform security metadata (Windows explicit DACL & disabled inheritance / POSIX non-default mode)", async () => {
  const dir = makeTempDir("onedoc-p005-acl-");
  const authPath = path.join(dir, "auth.json");
  try {
    fs.writeFileSync(
      authPath,
      JSON.stringify({ initial: { type: "api_key", key: "sk-init" } }, null, 2),
      "utf-8"
    );

    const store = new FileCredentialStore({ filePath: authPath });

    if (process.platform === "win32") {
      const whoami = spawnSync("whoami", [], { encoding: "utf-8" });
      assert.equal(whoami.status, 0, `whoami failed: ${whoami.stderr}`);
      const currentUser = whoami.stdout.trim();
      assert.ok(currentUser.length > 0);

      // Remove inherited ACEs (/inheritance:r) and set a strict explicit DACL
      // granting Full Control ONLY to the current user (much narrower than parent dir).
      const setAcl = spawnSync(
        "icacls",
        [authPath, "/inheritance:r", "/grant:r", `${currentUser}:(F)`],
        { encoding: "utf-8" }
      );
      assert.equal(
        setAcl.status,
        0,
        `icacls set failed: stdout=${setAcl.stdout} stderr=${setAcl.stderr}`
      );

      const getNormalizedAcl = () => {
        const res = spawnSync("icacls", [authPath], { encoding: "utf-8" });
        assert.equal(res.status, 0, `icacls query failed: ${res.stderr}`);
        return res.stdout
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(
            (l) =>
              l.length > 0 &&
              !/Successfully processed|已成功处理/i.test(l)
          );
      };

      const aclBefore = getNormalizedAcl();
      const aclBeforeText = aclBefore.join("\n");
      assert.equal(
        aclBeforeText.includes("(I)"),
        false,
        `Expected inheritance disabled before write, got:\n${aclBeforeText}`
      );
      assert.ok(
        aclBeforeText.toLowerCase().includes(currentUser.toLowerCase()),
        `Expected explicit current user ACE before write, got:\n${aclBeforeText}`
      );

      // Perform multiple write/shrink/delete operations on auth.json
      await store.modify("anthropic", async () => ({
        type: "api_key",
        key: "sk-long-secret-payload-for-windows-dacl-test-1234567890",
      }));
      await store.modify("google-vertex", async () => ({
        type: "api_key",
        key: "sk-override",
        env: { GOOGLE_CLOUD_PROJECT: "p-win" },
      }));
      await store.clearApiKey("google-vertex");
      await store.deleteIfType("anthropic", "api_key");

      const aclAfter = getNormalizedAcl();
      const aclAfterText = aclAfter.join("\n");
      assert.deepEqual(
        aclAfter,
        aclBefore,
        `Windows explicit DACL & disabled inheritance MUST remain 100% intact after writes!\nBefore:\n${aclBeforeText}\nAfter:\n${aclAfterText}`
      );
      assert.equal(
        aclAfterText.includes("(I)"),
        false,
        `Inherited parent ACEs leaked onto auth.json:\n${aclAfterText}`
      );

      // Also verify file content was truncated and written cleanly (no trailing garbage)
      const finalMap = readAuthMapSync(authPath);
      assert.deepEqual(finalMap, {
        initial: { type: "api_key", key: "sk-init" },
        "google-vertex": {
          type: "api_key",
          env: { GOOGLE_CLOUD_PROJECT: "p-win" },
        },
      });
    } else {
      // POSIX: preserve non-default mode 0o640 across atomic temp replacement
      fs.chmodSync(authPath, 0o640);
      assert.equal(fs.statSync(authPath).mode & 0o777, 0o640);

      await store.modify("anthropic", async () => ({
        type: "api_key",
        key: "sk-posix-640-preserved",
      }));

      assert.equal(
        fs.statSync(authPath).mode & 0o777,
        0o640,
        "POSIX non-default mode 0o640 must be preserved after write"
      );
      assert.equal((await store.read("anthropic"))?.key, "sk-posix-640-preserved");
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("P1-02: ENOENT delete/clear NEVER executes lockless write if another process creates auth.json immediately after ENOENT", async () => {
  const dir = makeTempDir("onedoc-p102-enoent-barrier-");
  const authPath = path.join(dir, "auth.json");
  try {
    let createdOnEnoent = false;
    const racingFs = {
      ...fs,
      statSync: ((targetPath, opts) => {
        try {
          return opts !== undefined
            ? fs.statSync(targetPath, opts)
            : fs.statSync(targetPath);
        } catch (err) {
          // Simulate another process creating auth.json immediately after ENOENT!
          if (
            err &&
            err.code === "ENOENT" &&
            path.resolve(String(targetPath)).toLowerCase() ===
              path.resolve(authPath).toLowerCase()
          ) {
            createdOnEnoent = true;
            fs.writeFileSync(
              authPath,
              JSON.stringify(
                { anthropic: { type: "api_key", key: "sk-created-concurrently" } },
                null,
                2
              ),
              "utf-8"
            );
          }
          throw err;
        }
      }),
    };

    for (const opName of ["deleteWithResult", "deleteIfType", "clearApiKey"]) {
      if (fs.existsSync(authPath)) fs.unlinkSync(authPath);
      createdOnEnoent = false;
      const store = new FileCredentialStore({
        filePath: authPath,
        fs: racingFs,
      });

      const res =
        opName === "deleteWithResult"
          ? await store.deleteWithResult("anthropic")
          : opName === "deleteIfType"
          ? await store.deleteIfType("anthropic", "api_key")
          : await store.clearApiKey("anthropic");

      assert.equal(createdOnEnoent, true, `Expected ENOENT race trigger for ${opName}`);
      assert.equal(res.removed, false);
      assert.equal(res.reason, "not_found");
      // The file created right after ENOENT MUST NOT have been read or modified without a lock!
      assert.deepEqual(readAuthMapSync(authPath), {
        anthropic: { type: "api_key", key: "sk-created-concurrently" },
      });
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("R4-P1-01: controllable barrier directly at rmdir boundary — competing stale observers NEVER issue unsafe rmdir against a concurrent fresh lock", async () => {
  const dir = makeTempDir("onedoc-r4-p101-rmdir-barrier-");
  const authPath = path.join(dir, "auth.json");
  try {
    fs.writeFileSync(authPath, "{}\n", "utf-8");
    const realAuthPath = resolveRealAuthFilePath(authPath);
    const lockDirPath = `${realAuthPath}.lock`;

    // Plant an aged stale lock directory L0 (60s old)
    fs.mkdirSync(lockDirPath);
    const staleDate = new Date(Date.now() - 60_000);
    fs.utimesSync(lockDirPath, staleDate, staleDate);

    // Part 1: Two competing processes simultaneously observing stale L0 -> BOTH reject with ELOCKSTALE, 0 rmdir issued!
    let part1UnderlyingRmdirs = 0;
    const trappingFs1 = {
      ...fs,
      rmdir: (p, cbOrOpts, maybeCb) => {
        part1UnderlyingRmdirs += 1;
        if (typeof cbOrOpts === "function") fs.rmdir(p, cbOrOpts);
        else fs.rmdir(p, cbOrOpts, maybeCb);
      },
      rmdirSync: (p, opts) => {
        part1UnderlyingRmdirs += 1;
        fs.rmdirSync(p, opts);
      },
    };
    const contenderA = new FileCredentialStore({
      filePath: authPath,
      staleLockMs: 2_000,
      lockTimeoutMs: 5_000,
      retryBaseMs: 10,
      fs: trappingFs1,
    });
    const contenderBWorker = runNodeScript(
      `
        import assert from "node:assert/strict";
        import { FileCredentialStore } from ${JSON.stringify(credentialStoreDistUrl)};
        const [filePath] = process.argv.slice(1);
        const store = new FileCredentialStore({ filePath, staleLockMs: 2_000, lockTimeoutMs: 5_000, retryBaseMs: 10 });
        await assert.rejects(
          () => store.modify("contender-b", async () => ({ type: "api_key", key: "sk-b" })),
          (err) => err?.code === "ELOCKSTALE"
        );
      `,
      [authPath]
    );

    await Promise.all([
      assert.rejects(
        () =>
          contenderA.modify("contender-a", async () => ({
            type: "api_key",
            key: "sk-a",
          })),
        (err) => err?.code === "ELOCKSTALE"
      ),
      contenderBWorker,
    ]);
    assert.equal(
      part1UnderlyingRmdirs,
      0,
      "Neither competing stale observer may invoke underlying fs.rmdir"
    );

    // Part 2: Controllable barrier right before proper-lockfile invokes trackedFs.rmdir(lockDirPath)
    // while a separate holder clears L0 and acquires fresh live lock L1!
    const r1AtRmdirEdge = deferred();
    const releaseR1IntoRmdir = deferred();
    let r1UnderlyingRmdirCalls = 0;
    let barrierArmed = true;

    const r1BarrierFs = {
      ...fs,
      stat: (targetPath, optsOrCb, maybeCb) => {
        const cb = typeof optsOrCb === "function" ? optsOrCb : maybeCb;
        const opts = typeof optsOrCb === "function" ? undefined : optsOrCb;
        const isLock =
          path.resolve(String(targetPath)).toLowerCase() ===
          path.resolve(lockDirPath).toLowerCase();
        const wrappedCb = (err, stats) => {
          // proper-lockfile calls removeLock -> trackedFs.rmdir IMMEDIATELY after this stat callback!
          if (
            barrierArmed &&
            isLock &&
            !err &&
            stats &&
            stats.mtime.getTime() < Date.now() - 2_000
          ) {
            barrierArmed = false;
            r1AtRmdirEdge.resolve();
            void releaseR1IntoRmdir.promise.then(() => cb(err, stats));
            return;
          }
          cb(err, stats);
        };
        if (opts !== undefined) fs.stat(targetPath, opts, wrappedCb);
        else fs.stat(targetPath, wrappedCb);
      },
      rmdir: (p, cbOrOpts, maybeCb) => {
        r1UnderlyingRmdirCalls += 1;
        if (typeof cbOrOpts === "function") fs.rmdir(p, cbOrOpts);
        else fs.rmdir(p, cbOrOpts, maybeCb);
      },
      rmdirSync: (p, opts) => {
        r1UnderlyingRmdirCalls += 1;
        fs.rmdirSync(p, opts);
      },
    };

    const reclaimer1 = new FileCredentialStore({
      filePath: authPath,
      staleLockMs: 2_000,
      lockTimeoutMs: 5_000,
      retryBaseMs: 10,
      fs: r1BarrierFs,
    });

    const r1Promise = reclaimer1.modify("reclaimer-1", async () => ({
      type: "api_key",
      key: "sk-r1",
    }));

    // Pause contender 1 right at the rmdir entry boundary!
    await r1AtRmdirEdge.promise;

    // External holder removes L0 and acquires fresh live lock L1 in a separate process
    fs.rmdirSync(lockDirPath);
    const holderReadyFile = path.join(dir, "l1-ready.flag");
    const holderReleaseFile = path.join(dir, "l1-release.flag");
    const holderWorker = runNodeScript(
      `
        import fs from "node:fs";
        import { FileCredentialStore } from ${JSON.stringify(credentialStoreDistUrl)};
        const [filePath, readyFile, releaseFile] = process.argv.slice(1);
        const store = new FileCredentialStore({ filePath, staleLockMs: 5_000, lockTimeoutMs: 10_000, retryBaseMs: 10 });
        await store.modify("live-holder", async () => {
          fs.writeFileSync(readyFile, "held", "utf-8");
          while (!fs.existsSync(releaseFile)) {
            await new Promise((r) => setTimeout(r, 15));
          }
          return { type: "api_key", key: "sk-live-holder" };
        });
      `,
      [authPath, holderReadyFile, holderReleaseFile]
    );

    for (let i = 0; i < 200 && !fs.existsSync(holderReadyFile); i++) {
      await new Promise((r) => setTimeout(r, 15));
    }
    assert.equal(fs.existsSync(holderReadyFile), true, "External holder must acquire fresh lock L1");
    const l1StatBefore = fs.statSync(lockDirPath, { bigint: true });

    // Release contender 1 straight into proper-lockfile's trackedFs.rmdir(lockDirPath)!
    releaseR1IntoRmdir.resolve();
    await assert.rejects(
      () => r1Promise,
      (err) => {
        assert.equal(err?.code, "ELOCKSTALE");
        assert.ok(err.message.includes(lockDirPath));
        return true;
      }
    );

    // Contender 1 MUST have issued ZERO underlying fs.rmdir calls and L1 MUST be 100% untouched!
    assert.equal(
      r1UnderlyingRmdirCalls,
      0,
      "Contender 1 MUST NOT issue underlying fs.rmdir at the rmdir boundary"
    );
    assert.equal(fs.existsSync(lockDirPath), true);
    const l1StatAfter = fs.statSync(lockDirPath, { bigint: true });
    assert.equal(l1StatAfter.ino, l1StatBefore.ino);
    assert.equal(l1StatAfter.mtimeNs, l1StatBefore.mtimeNs);

    // Let live holder finish and commit cleanly (ZERO ECOMPROMISED!)
    fs.writeFileSync(holderReleaseFile, "go", "utf-8");
    await holderWorker;

    assert.deepEqual(readAuthMapSync(authPath), {
      "live-holder": { type: "api_key", key: "sk-live-holder" },
    });
    assert.equal(fs.existsSync(lockDirPath), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("P1-11: single-lock clearApiKey preserves env-only config written concurrently during clear window", async () => {
  const dir = makeTempDir("onedoc-p111-clear-key-env-race-");
  const authPath = path.join(dir, "auth.json");
  try {
    const store = new FileCredentialStore({ filePath: authPath });
    // Initial state: ONLY `key` stored, NO `env` yet (stale UI snapshot has hasStoredConfig=false!)
    await store.modify("google-vertex", async () => ({
      type: "api_key",
      key: "sk-manual-override",
    }));

    const mockModels = {
      getProvider: () => ({ auth: { apiKey: {}, oauth: {} } }),
    };
    const authManager = new PiAuthManager(
      mockModels,
      store,
      async () => ({ authFilePath: authPath, providers: [] })
    );

    const envWriterInLock = deferred();
    const releaseEnvWriter = deferred();

    // Concurrent CLI/process writes env config onto google-vertex BEFORE clearApiKey acquires the lock
    const concurrentEnvWrite = store.modify("google-vertex", async (cur) => {
      envWriterInLock.resolve();
      await releaseEnvWriter.promise;
      return {
        type: "api_key",
        ...(cur?.type === "api_key" && cur.key ? { key: cur.key } : {}),
        env: {
          GOOGLE_CLOUD_PROJECT: "concurrent-proj",
          GOOGLE_CLOUD_LOCATION: "us-central1",
        },
      };
    });

    await envWriterInLock.promise;

    // UI invokes single-lock atomic clearApiKey (even though its stale snapshot had hasStoredConfig=false!)
    const clearPromise = authManager.clearApiKey("google-vertex");

    releaseEnvWriter.resolve();
    const [, clearRes] = await Promise.all([concurrentEnvWrite, clearPromise]);

    assert.equal(clearRes.providerId, "google-vertex");
    assert.equal(clearRes.removed, true);
    assert.equal(clearRes.preservedEnv, true);
    assert.equal(clearRes.reason, "key_cleared_env_preserved");
    assert.equal(clearRes.committed, true);
    assert.equal(clearRes.catalogRefreshed, true);

    // Latest `env` MUST be 100% preserved and `key` removed!
    assert.deepEqual(await store.read("google-vertex"), {
      type: "api_key",
      env: {
        GOOGLE_CLOUD_PROJECT: "concurrent-proj",
        GOOGLE_CLOUD_LOCATION: "us-central1",
      },
    });

    // Clearing an api_key WITHOUT env deletes the entry cleanly
    await store.modify("deepseek", async () => ({
      type: "api_key",
      key: "sk-ds-only",
    }));
    const delDsRes = await authManager.clearApiKey("deepseek");
    assert.equal(delDsRes.removed, true);
    assert.equal(delDsRes.preservedEnv, false);
    assert.equal(delDsRes.reason, "deleted");
    assert.equal(await store.read("deepseek"), undefined);

    // Clearing an oauth entry returns type_mismatch and leaves OAuth untouched
    await store.modify("anthropic", async () => ({
      type: "oauth",
      access: "oa-1",
      refresh: "or-1",
      expires: Date.now() + 3600_000,
    }));
    const mismatchRes = await authManager.clearApiKey("anthropic");
    assert.equal(mismatchRes.removed, false);
    assert.equal(mismatchRes.preservedEnv, false);
    assert.equal(mismatchRes.reason, "type_mismatch");
    assert.equal((await store.read("anthropic"))?.type, "oauth");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("R4-P0-05: crash-atomic credential replacement preserves exact original bytes on stage/write/replace/interrupt failures and concurrent reads", async () => {
  const dir = makeTempDir("onedoc-r4-p005-faults-");
  const authPath = path.join(dir, "auth.json");
  try {
    const origContent = `${JSON.stringify(
      {
        anthropic: {
          type: "api_key",
          key: "sk-original-precious-secret-that-must-stay-byte-identical-1234567890",
        },
      },
      null,
      2
    )}\n`;
    const origBytes = Buffer.from(origContent, "utf-8");
    fs.writeFileSync(authPath, origBytes);

    if (process.platform === "win32") {
      // 1. Verify brand-new Windows auth.json is created with protected current-user-only DACL (no inherited ACEs)
      const freshPath = path.join(dir, "brand-new-auth.json");
      const freshStore = new FileCredentialStore({ filePath: freshPath });
      await freshStore.modify("deepseek", async () => ({
        type: "api_key",
        key: "sk-brand-new-win",
      }));
      const freshAcl = spawnSync("icacls", [freshPath], { encoding: "utf-8" });
      assert.equal(freshAcl.status, 0);
      assert.equal(
        freshAcl.stdout.includes("(I)"),
        false,
        `Brand-new Windows auth.json must disable inheritance, got:\n${freshAcl.stdout}`
      );

      // 2. Stage write failure -> rejects, deletes temp file, original auth.json is 100% byte-identical!
      const stageFailStore = new FileCredentialStore({
        filePath: authPath,
        atomicReplace: (ctx) =>
          atomicReplaceWindows(ctx, {
            simulateStageError: "Injected stage write crash",
          }),
      });
      await assert.rejects(
        () =>
          stageFailStore.modify("openai", async () => ({
            type: "api_key",
            key: "sk-short",
          })),
        /Injected stage write crash/
      );
      assert.deepEqual(fs.readFileSync(authPath), origBytes);
      assert.equal(
        fs.readdirSync(dir).filter((f) => f.includes(".tmp.")).length,
        0,
        "Temp file must be cleaned up on stage write failure"
      );

      // 3. Replace failure -> rejects, deletes temp file, original auth.json is 100% byte-identical!
      const replaceFailStore = new FileCredentialStore({
        filePath: authPath,
        atomicReplace: (ctx) =>
          atomicReplaceWindows(ctx, {
            simulateReplaceError: "Injected ReplaceFileW crash",
          }),
      });
      await assert.rejects(
        () =>
          replaceFailStore.modify("openai", async () => ({
            type: "api_key",
            key: "sk-never-published",
          })),
        /Injected ReplaceFileW crash/
      );
      assert.deepEqual(fs.readFileSync(authPath), origBytes);
      assert.equal(
        fs.readdirSync(dir).filter((f) => f.includes(".tmp.")).length,
        0,
        "Temp file must be cleaned up on replace failure"
      );

      // 4. Interrupt via AbortSignal right before COMMIT (after PREPARED) -> original 100% byte-identical!
      const ac = new AbortController();
      const abortStore = new FileCredentialStore({
        filePath: authPath,
        atomicReplace: (ctx) =>
          atomicReplaceWindows(ctx, {
            beforeCommit: () => {
              ac.abort(new Error("Injected pre-commit interrupt"));
            },
          }),
      });
      await assert.rejects(
        () =>
          abortStore.modify(
            "openai",
            async () => ({ type: "api_key", key: "sk-aborted" }),
            { signal: ac.signal }
          ),
        /Injected pre-commit interrupt/
      );
      assert.deepEqual(fs.readFileSync(authPath), origBytes);
      assert.equal(
        fs.readdirSync(dir).filter((f) => f.includes(".tmp.")).length,
        0,
        "Temp file must be cleaned up on pre-commit interrupt"
      );
    }

    // 5. Concurrent locked readers while writer commits -> NEVER observe partial/corrupted JSON!
    const liveStore = new FileCredentialStore({ filePath: authPath });
    const [writeRes, ...readResults] = await Promise.all([
      liveStore.modify("concurrent-writer", async () => ({
        type: "api_key",
        key: "sk-concurrent-atomic-ok",
      })),
      liveStore.read("anthropic"),
      liveStore.read("anthropic"),
      liveStore.read("concurrent-writer"),
    ]);
    assert.equal(writeRes?.key, "sk-concurrent-atomic-ok");
    assert.equal(
      readResults[0]?.key,
      "sk-original-precious-secret-that-must-stay-byte-identical-1234567890"
    );
    assert.equal(readResults[1]?.key, readResults[0]?.key);
    assert.equal(
      readResults[2] === undefined ||
        readResults[2]?.key === "sk-concurrent-atomic-ok",
      true
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("R4-P0-05: POSIX atomic replace handles short writes, preserves non-default mode 0o640, and refuses setgid/gid/uid mismatch or extended ACL without in-place fallback", async () => {
  // Deterministic in-memory POSIX filesystem harness verifying exact syscall sequence & failure invariants
  function createMockPosixFs({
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
          throw new Error("FORBIDDEN: non-atomic in-place openSync('r+') must NEVER be called!");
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

  const origPayload = '{"anthropic":{"type":"api_key","key":"sk-orig-posix"}}\n';
  const nextPayload = Buffer.from(
    '{"anthropic":{"type":"api_key","key":"sk-updated-posix-0640"}}\n',
    "utf-8"
  );

  // 1. Short-write loop + non-default 0o640 preservation + temp created with 0o600 + parent dir fsync
  {
    const env = createMockPosixFs({
      initialContent: origPayload,
      initialMode: 0o100640,
      maxWriteChunk: 7,
    });
    await atomicReplacePosix(
      {
        realPath: env.targetKey,
        payload: nextPayload,
        existingStat: env.mockFs.lstatSync(env.targetKey),
        verifyOwnership: () => {},
        fsImpl: env.mockFs,
      },
      { geteuid: () => 1000, getegid: () => 1000, detectExtendedAcl: () => false }
    );
    const openTmp = env.ops.find((o) => o.op === "openSync" && o.flags === "wx");
    assert.equal(openTmp.mode, 0o600, "Temp file MUST be created with origMode & 0o600");
    assert.ok(
      env.ops.filter((o) => o.op === "writeSync").length > 3,
      "Expected multiple short-write chunks"
    );
    assert.ok(
      env.ops.some((o) => o.op === "fsyncSync" && o.isDirFd === true),
      "Expected parent directory fsync after rename"
    );
    const finalFile = env.files.get(env.targetKey);
    assert.deepEqual(finalFile.buf, nextPayload);
    assert.equal(finalFile.mode & 0o7777, 0o640);
    assert.equal(env.files.size, 1, "No leftover temp file");
  }

  // 2. Zero-byte short write -> throws, cleans up temp, original untouched!
  {
    const env = createMockPosixFs({
      initialContent: origPayload,
      zeroWriteAtOffset: 7,
    });
    await assert.rejects(
      () =>
        atomicReplacePosix(
          {
            realPath: env.targetKey,
            payload: nextPayload,
            existingStat: env.mockFs.lstatSync(env.targetKey),
            verifyOwnership: () => {},
            fsImpl: env.mockFs,
          },
          { geteuid: () => 1000, getegid: () => 1000, detectExtendedAcl: () => false }
        ),
      /Short write/
    );
    assert.equal(env.files.get(env.targetKey).buf.toString("utf-8"), origPayload);
    assert.equal(env.files.size, 1);
  }

  // 3. Setgid parent dir gid mismatch where fchownSync fails -> REFUSES write, NO in-place fallback, original untouched!
  {
    const env = createMockPosixFs({
      initialContent: origPayload,
      initialMode: 0o100640,
      origUid: 1000,
      origGid: 100,
      createdTmpUid: 1000,
      createdTmpGid: 200, // setgid dir created temp with wrong gid 200!
      failFchown: true,
    });
    await assert.rejects(
      () =>
        atomicReplacePosix(
          {
            realPath: env.targetKey,
            payload: nextPayload,
            existingStat: env.mockFs.lstatSync(env.targetKey),
            verifyOwnership: () => {},
            fsImpl: env.mockFs,
          },
          { geteuid: () => 1000, getegid: () => 100, detectExtendedAcl: () => false }
        ),
      /cannot match original owner\/group/
    );
    assert.equal(env.files.get(env.targetKey).buf.toString("utf-8"), origPayload);
    assert.equal(env.files.size, 1);
  }

  // 4. Setgid gid mismatch where fchownSync does not take effect -> re-fstatSync catches it and refuses!
  {
    const env = createMockPosixFs({
      initialContent: origPayload,
      origUid: 1000,
      origGid: 100,
      createdTmpUid: 1000,
      createdTmpGid: 200,
      fchownIgnored: true,
    });
    await assert.rejects(
      () =>
        atomicReplacePosix(
          {
            realPath: env.targetKey,
            payload: nextPayload,
            existingStat: env.mockFs.lstatSync(env.targetKey),
            verifyOwnership: () => {},
            fsImpl: env.mockFs,
          },
          { geteuid: () => 1000, getegid: () => 100, detectExtendedAcl: () => false }
        ),
      /owner\/group mismatch persisted/
    );
    assert.equal(env.files.get(env.targetKey).buf.toString("utf-8"), origPayload);
    assert.equal(env.files.size, 1);
  }

  // 5. Extended POSIX ACL present -> refuses write without touching original!
  {
    const env = createMockPosixFs({ initialContent: origPayload });
    await assert.rejects(
      () =>
        atomicReplacePosix(
          {
            realPath: env.targetKey,
            payload: nextPayload,
            existingStat: env.mockFs.lstatSync(env.targetKey),
            verifyOwnership: () => {},
            fsImpl: env.mockFs,
          },
          { geteuid: () => 1000, getegid: () => 1000, detectExtendedAcl: () => true }
        ),
      /extended ACL/
    );
    assert.equal(env.files.get(env.targetKey).buf.toString("utf-8"), origPayload);
    assert.equal(env.files.size, 1);
  }

  // 6. fsyncSync failure & renameSync failure -> temp cleaned up, original byte-identical!
  for (const flags of [{ failFsync: true }, { failRename: true }]) {
    const env = createMockPosixFs({ initialContent: origPayload, ...flags });
    await assert.rejects(() =>
      atomicReplacePosix(
        {
          realPath: env.targetKey,
          payload: nextPayload,
          existingStat: env.mockFs.lstatSync(env.targetKey),
          verifyOwnership: () => {},
          fsImpl: env.mockFs,
        },
        { geteuid: () => 1000, getegid: () => 1000, detectExtendedAcl: () => false }
      )
    );
    assert.equal(env.files.get(env.targetKey).buf.toString("utf-8"), origPayload);
    assert.equal(env.files.size, 1);
  }

  // 7. Direct writeBufferFullSync short-write verification
  {
    const chunks = [];
    const tinyFs = {
      writeSync: (_fd, buf, off, len) => {
        const n = Math.min(len, 4);
        chunks.push(buf.subarray(off, off + n).toString("utf-8"));
        return n;
      },
    };
    writeBufferFullSync(1, Buffer.from("ABCDEFGHIJK", "utf-8"), tinyFs);
    assert.deepEqual(chunks, ["ABCD", "EFGH", "IJK"]);
  }
});
