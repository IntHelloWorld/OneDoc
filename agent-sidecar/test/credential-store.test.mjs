import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import lockfile from "proper-lockfile";
import { PiAuthManager } from "../dist/authManager.js";
import {
  FileCredentialStore,
  readAuthMapSync,
  resolveRealAuthFilePath,
} from "../dist/credentialStore.js";

const credentialStoreDistUrl = new URL(
  "../dist/credentialStore.js",
  import.meta.url
).href;

const PI_CLI_AUTH_STORAGE_PATH =
  "D:/environment/nodejs/node_global/node_modules/@earendil-works/pi-coding-agent/dist/core/auth-storage.js";
const HAS_LOCAL_PI_CLI = fs.existsSync(PI_CLI_AUTH_STORAGE_PATH);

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

test("B02: cross-process interop with real Pi CLI FileAuthStorageBackend + concurrent lock-protected reads", async () => {
  const dir = makeTempDir("onedoc-cred-cli-interop-");
  const authPath = path.join(dir, "auth.json");
  try {
    fs.writeFileSync(
      authPath,
      JSON.stringify({ initial: { type: "api_key", key: "sk-initial" } }, null, 2),
      "utf-8"
    );

    const cliWorkerCode = HAS_LOCAL_PI_CLI
      ? `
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
      `
      : `
        import fs from "node:fs";
        import lockfile from "proper-lockfile";
        const [filePath, providerId, token] = process.argv.slice(1);
        for (let i = 0; i < 3; i++) {
          let release;
          for (let attempt = 0; attempt < 120; attempt++) {
            try {
              release = await lockfile.lock(filePath, { retries: 0, stale: 30000 });
              break;
            } catch (err) {
              if (err.code !== "ELOCKED" && err.code !== "EPERM") throw err;
              await new Promise((r) => setTimeout(r, 20));
            }
          }
          try {
            const parsed = JSON.parse(fs.readFileSync(filePath, "utf-8"));
            await new Promise((r) => setTimeout(r, 35));
            parsed[providerId + "-" + i] = {
              type: "oauth",
              access: token + "-" + i,
              refresh: "refresh-" + i,
              expires: Date.now() + 3600_000,
            };
            fs.writeFileSync(filePath, JSON.stringify(parsed, null, 2), "utf-8");
          } finally {
            await release();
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

    // Concurrent lock-protected readers while CLI and Sidecar subprocesses contend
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
        runNodeScript(cliWorkerCode, [authPath, "cli-a", "cli-tok-a"]),
        runNodeScript(cliWorkerCode, [authPath, "cli-b", "cli-tok-b"]),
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
      "cli-a-0",
      "cli-a-1",
      "cli-a-2",
      "cli-b-0",
      "cli-b-1",
      "cli-b-2",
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

test("B02: recovers stale proper-lockfile directory left by crashed process and handles concurrent double-reclaimers", async () => {
  const dir = makeTempDir("onedoc-cred-stale-dir-");
  const authPath = path.join(dir, "auth.json");
  try {
    fs.writeFileSync(authPath, "{}\n", "utf-8");
    const realAuthPath = resolveRealAuthFilePath(authPath);
    const lockDirPath = `${realAuthPath}.lock`;

    // Simulate orphaned proper-lockfile directory aged 60s in the past
    fs.mkdirSync(lockDirPath);
    const past = new Date(Date.now() - 60_000);
    fs.utimesSync(lockDirPath, past, past);

    // Spawn two competing reclaimers simultaneously (plus parent) to verify safe
    // recovery under Windows/POSIX lock contention with zero corruption
    const reclaimerCode = `
      import { FileCredentialStore } from ${JSON.stringify(credentialStoreDistUrl)};
      const [filePath, providerId, key] = process.argv.slice(1);
      const store = new FileCredentialStore({
        filePath,
        staleLockMs: 2_000,
        lockTimeoutMs: 10_000,
        retryBaseMs: 10,
      });
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          await store.modify(providerId, async () => {
            await new Promise((r) => setTimeout(r, 25));
            return { type: "api_key", key };
          });
          break;
        } catch (err) {
          if (err.code === "ECOMPROMISED" && attempt < 2) continue;
          throw err;
        }
      }
    `;

    const store = new FileCredentialStore({
      filePath: authPath,
      staleLockMs: 2_000,
      lockTimeoutMs: 10_000,
      retryBaseMs: 10,
    });

    await Promise.all([
      (async () => {
        for (let attempt = 0; attempt < 3; attempt++) {
          try {
            await store.modify("reclaimer-parent", async () => {
              await new Promise((r) => setTimeout(r, 25));
              return { type: "api_key", key: "sk-parent-recovered" };
            });
            break;
          } catch (err) {
            if (err.code === "ECOMPROMISED" && attempt < 2) continue;
            throw err;
          }
        }
      })(),
      runNodeScript(reclaimerCode, [authPath, "reclaimer-child-1", "sk-child-1"]),
      runNodeScript(reclaimerCode, [authPath, "reclaimer-child-2", "sk-child-2"]),
    ]);

    const finalMap = readAuthMapSync(authPath);
    assert.deepEqual(Object.keys(finalMap).sort(), [
      "reclaimer-child-1",
      "reclaimer-child-2",
      "reclaimer-parent",
    ]);
    assert.equal(finalMap["reclaimer-parent"].key, "sk-parent-recovered");
    assert.equal(finalMap["reclaimer-child-1"].key, "sk-child-1");
    assert.equal(finalMap["reclaimer-child-2"].key, "sk-child-2");
    assert.equal(fs.existsSync(lockDirPath), false);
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
    "utf-8"
  );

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
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
