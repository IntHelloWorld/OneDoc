import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { PiAuthManager } from "../../dist/authManager.js";
import { FileCredentialStore } from "../../dist/credentials/index.js";
import {
  deferred,
  withIsolatedAuthDir,
} from "../helpers/credentialStoreHelper.mjs";

test("B02: corrupted JSON, non-object roots, and malformed credential entries reject and NEVER overwrite bytes", async () => {
  await withIsolatedAuthDir("onedoc-cred-corrupt-", async ({ dir }) => {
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
  });
});

test("P1-07 + M06: atomic deleteIfType race protection & commit vs catalog refresh separation", async () => {
  await withIsolatedAuthDir("onedoc-cred-logout-race-", async ({ authPath }) => {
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
  });
});

test("P1-11: single-lock clearApiKey preserves env-only config written concurrently during clear window", async () => {
  await withIsolatedAuthDir("onedoc-p111-clear-key-env-race-", async ({ authPath }) => {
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
  });
});
