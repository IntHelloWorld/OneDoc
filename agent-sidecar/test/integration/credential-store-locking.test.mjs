import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { pathToFileURL } from "node:url";
import lockfile from "proper-lockfile";
import {
  computeEffectiveUpdateLockMs,
  FileCredentialStore,
  readAuthMapSync,
  resolveRealAuthFilePath,
} from "../../dist/credentials/index.js";
import {
  credentialStoreDistUrl,
  deferred,
  PI_CLI_AUTH_STORAGE_PATH,
  runNodeScript,
  withIsolatedAuthDir,
} from "../helpers/credentialStoreHelper.mjs";

test("B02: concurrent in-process modifications to different providers persist without clobbering", async () => {
  await withIsolatedAuthDir("onedoc-cred-concurrent-", async ({ authPath }) => {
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
  });
});

test("B02 + P1-01: cross-process interop with real Pi CLI FileAuthStorageBackend (BOTH sync withLock & async withLockAsync) + concurrent locked reads", async (t) => {
  if (!PI_CLI_AUTH_STORAGE_PATH) {
    t.skip("Pi CLI not installed");
    return;
  }

  await withIsolatedAuthDir("onedoc-cred-cli-interop-", async ({ authPath }) => {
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
  });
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

  await withIsolatedAuthDir("onedoc-cred-sync-cli-heartbeat-", async ({ authPath }) => {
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
  });
});

test("B02: long transaction renews lock via heartbeat so contending process cannot steal live lock", async () => {
  await withIsolatedAuthDir("onedoc-cred-heartbeat-", async ({ authPath }) => {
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
  });
});
