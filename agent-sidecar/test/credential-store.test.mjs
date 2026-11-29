import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { PiAuthManager } from "../dist/authManager.js";
import { FileCredentialStore, readAuthMapSync } from "../dist/credentialStore.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const credentialStoreDistUrl = new URL(
  "../dist/credentialStore.js",
  import.meta.url
).href;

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

test("P0-02: concurrent modifications to different providers both persist without clobbering", async () => {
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

    // Start provider-b write while provider-a holds the transaction
    const modB = store.modify("provider-b", async () => ({
      type: "api_key",
      key: "sk-b",
    }));

    releaseA.resolve();
    await Promise.all([modA, modB]);

    const list = await store.list();
    const ids = list.map((item) => item.providerId).sort();
    assert.deepEqual(ids, ["provider-a", "provider-b"]);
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

test("P0-02: cross-process writes serialize via auth.json.lock and preserve every provider", async () => {
  const dir = makeTempDir("onedoc-cred-multiproc-");
  const authPath = path.join(dir, "auth.json");
  try {
    const workerCode = `
      import { FileCredentialStore } from ${JSON.stringify(credentialStoreDistUrl)};
      const [filePath, providerId, key] = process.argv.slice(1);
      const store = new FileCredentialStore({ filePath, retryBaseMs: 10 });
      await store.modify(providerId, async () => {
        await new Promise((r) => setTimeout(r, 40));
        return { type: "api_key", key };
      });
    `;

    const runChild = (providerId, key) =>
      new Promise((resolve, reject) => {
        const child = spawn(
          process.execPath,
          ["--input-type=module", "-e", workerCode, authPath, providerId, key],
          { stdio: ["ignore", "pipe", "pipe"] }
        );
        let stderr = "";
        child.stderr.on("data", (d) => {
          stderr += d.toString();
        });
        child.on("error", reject);
        child.on("close", (code) => {
          if (code === 0) resolve();
          else reject(new Error(`Child ${providerId} exited ${code}: ${stderr}`));
        });
      });

    const store = new FileCredentialStore({ filePath: authPath, retryBaseMs: 10 });
    await Promise.all([
      store.modify("proc-parent", async () => {
        await new Promise((r) => setTimeout(r, 40));
        return { type: "api_key", key: "sk-parent" };
      }),
      runChild("proc-child-1", "sk-child-1"),
      runChild("proc-child-2", "sk-child-2"),
      runChild("proc-child-3", "sk-child-3"),
    ]);

    const finalMap = readAuthMapSync(authPath);
    assert.deepEqual(Object.keys(finalMap).sort(), [
      "proc-child-1",
      "proc-child-2",
      "proc-child-3",
      "proc-parent",
    ]);
    assert.equal(finalMap["proc-parent"].key, "sk-parent");
    assert.equal(finalMap["proc-child-1"].key, "sk-child-1");
    assert.equal(finalMap["proc-child-2"].key, "sk-child-2");
    assert.equal(finalMap["proc-child-3"].key, "sk-child-3");
    assert.equal(fs.existsSync(`${authPath}.lock`), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("P0-02: recovers stale lock file left behind by a crashed process", async () => {
  const dir = makeTempDir("onedoc-cred-stale-lock-");
  const authPath = path.join(dir, "auth.json");
  const lockPath = `${authPath}.lock`;
  try {
    fs.writeFileSync(
      lockPath,
      JSON.stringify({ pid: 99999999, createdAt: Date.now() - 60_000, nonce: "dead" }),
      "utf-8"
    );
    const past = new Date(Date.now() - 60_000);
    fs.utimesSync(lockPath, past, past);

    const store = new FileCredentialStore({
      filePath: authPath,
      staleLockMs: 50,
      lockTimeoutMs: 2000,
      retryBaseMs: 10,
    });
    await store.modify("deepseek", async () => ({
      type: "api_key",
      key: "sk-recovered",
    }));

    assert.deepEqual(await store.read("deepseek"), {
      type: "api_key",
      key: "sk-recovered",
    });
    assert.equal(fs.existsSync(lockPath), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("P0-02: preserves external Pi CLI writes to other providers during in-flight modify", async () => {
  const dir = makeTempDir("onedoc-cred-external-");
  const authPath = path.join(dir, "auth.json");
  try {
    fs.writeFileSync(
      authPath,
      JSON.stringify({ existing: { type: "api_key", key: "sk-existing" } }, null, 2),
      "utf-8"
    );

    const store = new FileCredentialStore({ filePath: authPath });
    await store.modify("provider-a", async () => {
      // Simulate external Pi CLI writing provider-cli directly to auth.json
      const externalSnapshot = JSON.parse(fs.readFileSync(authPath, "utf-8"));
      externalSnapshot["provider-cli"] = {
        type: "oauth",
        access: "cli-access",
        refresh: "cli-refresh",
        expires: Date.now() + 3600_000,
      };
      fs.writeFileSync(authPath, JSON.stringify(externalSnapshot, null, 2), "utf-8");

      return { type: "api_key", key: "sk-a-new" };
    });

    const finalMap = readAuthMapSync(authPath);
    assert.deepEqual(Object.keys(finalMap).sort(), [
      "existing",
      "provider-a",
      "provider-cli",
    ]);
    assert.equal(finalMap["existing"].key, "sk-existing");
    assert.equal(finalMap["provider-a"].key, "sk-a-new");
    assert.equal(finalMap["provider-cli"].type, "oauth");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("P0-02: corrupted, empty, non-object, or unreadable auth.json throws and NEVER overwrites bytes", async () => {
  const dir = makeTempDir("onedoc-cred-corrupt-");
  try {
    const cases = [
      { name: "invalid-json", content: "{ \"anthropic\": broken" },
      { name: "empty-file", content: "" },
      { name: "array-root", content: "[\"not-an-object\"]" },
      { name: "null-root", content: "null" },
    ];

    for (const tc of cases) {
      const authPath = path.join(dir, `${tc.name}.json`);
      const originalBytes = Buffer.from(tc.content, "utf-8");
      fs.writeFileSync(authPath, originalBytes);

      const store = new FileCredentialStore({ filePath: authPath });

      await assert.rejects(() => store.read("anthropic"), /Corrupted|Invalid/);
      await assert.rejects(() => store.list(), /Corrupted|Invalid/);
      await assert.rejects(
        () =>
          store.modify("anthropic", async () => ({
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

      // Verify exact byte-for-byte preservation of the original file
      const afterBytes = fs.readFileSync(authPath);
      assert.deepEqual(
        afterBytes,
        originalBytes,
        `Original bytes must stay untouched for ${tc.name}`
      );
    }

    // Non-ENOENT filesystem error (EISDIR) must throw, never return {}
    const dirAsFile = path.join(dir, "directory-not-file");
    fs.mkdirSync(dirAsFile);
    const dirStore = new FileCredentialStore({ filePath: dirAsFile });
    await assert.rejects(() => dirStore.read("anthropic"), /Failed to read auth\.json/);

    // Only ENOENT returns empty map / undefined
    const missingPath = path.join(dir, "missing", "auth.json");
    const missingStore = new FileCredentialStore({ filePath: missingPath });
    assert.equal(await missingStore.read("anthropic"), undefined);
    assert.deepEqual(await missingStore.list(), []);
    assert.equal(fs.existsSync(path.dirname(missingPath)), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("P1-07: atomic deleteIfType & interleaved logout(api_key) vs concurrent OAuth login never deletes new credential", async () => {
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

    // Basic conditional delete outcomes
    assert.deepEqual(await store.deleteIfType("missing-provider", "api_key"), {
      removed: false,
      reason: "not_found",
    });
    assert.deepEqual(await store.deleteIfType("anthropic", "oauth"), {
      removed: false,
      reason: "type_mismatch",
    });
    assert.equal((await store.read("anthropic"))?.type, "api_key");

    // Interleaved race: OAuth login commits while scoped logout("api_key") is issued concurrently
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

    // Issue stale api_key logout concurrently while OAuth login is in flight
    const staleLogoutPromise = authManager.logout("anthropic", "api_key");

    allowLoginCommit.resolve();
    const [, logoutResult] = await Promise.all([
      oauthLoginWrite,
      staleLogoutPromise,
    ]);

    assert.deepEqual(logoutResult, {
      removed: false,
      reason: "type_mismatch",
    });
    // The new OAuth credential MUST survive intact!
    const surviving = await store.read("anthropic");
    assert.equal(surviving?.type, "oauth");
    assert.equal(surviving?.access, "oauth-fresh-access");
    // Unrelated provider untouched
    assert.equal((await store.read("deepseek"))?.key, "sk-ds");

    // Now matching scoped logout("oauth") removes it cleanly
    const oauthLogoutRes = await authManager.logout("anthropic", "oauth");
    assert.deepEqual(oauthLogoutRes, { removed: true, reason: "deleted" });
    assert.equal(await store.read("anthropic"), undefined);
    assert.equal((await store.read("deepseek"))?.key, "sk-ds");

    // Interleaved race 2: stale api_key logout followed immediately by new api_key write
    await store.modify("anthropic", async () => ({
      type: "api_key",
      key: "sk-before-logout",
    }));
    const [logoutOldKey, writeNewKey] = await Promise.all([
      authManager.logout("anthropic", "api_key"),
      store.modify("anthropic", async () => ({
        type: "api_key",
        key: "sk-after-rekey",
      })),
    ]);
    assert.deepEqual(logoutOldKey, { removed: true, reason: "deleted" });
    assert.equal(writeNewKey?.key, "sk-after-rekey");
    assert.deepEqual(await store.read("anthropic"), {
      type: "api_key",
      key: "sk-after-rekey",
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
