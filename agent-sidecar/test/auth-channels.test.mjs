import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { FileCredentialStore } from "../dist/credentialStore.js";
import {
  classifyNonStoredApiAuth,
  createChannelRegistries,
  createPiStreamFn,
  listProvidersCatalog,
  resolveActiveModel,
  validateAndResolveActiveModel,
} from "../dist/streamRouter.js";

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function withEnv(overrides, fn) {
  const previous = new Map();
  for (const [k, v] of Object.entries(overrides)) {
    previous.set(k, process.env[k]);
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      for (const [k, v] of previous.entries()) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    });
}

test("P1-09: resolveActiveModel strictly rejects unsupported (mode, provider, model) and unknown mode", () => {
  const dir = makeTempDir("onedoc-channels-resolve-");
  const authPath = path.join(dir, "auth.json");
  try {
    const store = new FileCredentialStore({ filePath: authPath });
    const registries = createChannelRegistries(store, () => authPath);

    // DeepSeek has NO OAuth channel -> must reject (never fall back to piModels/custom)
    assert.throws(
      () =>
        resolveActiveModel(
          {
            mode: "oauth",
            provider: "deepseek",
            api: "openai-completions",
            baseUrl: "",
            apiKey: "",
            model: "deepseek-flash",
          },
          registries
        ),
      /不支持OAuth/
    );

    // openai-codex is OAuth-only -> must reject in apikey mode
    assert.throws(
      () =>
        resolveActiveModel(
          {
            mode: "apikey",
            provider: "openai-codex",
            api: "openai-codex-responses",
            baseUrl: "",
            apiKey: "",
            model: "gpt-6-astra",
          },
          registries
        ),
      /不支持API Key/
    );

    // Valid provider but non-existent model in target channel -> must reject
    assert.throws(
      () =>
        resolveActiveModel(
          {
            mode: "oauth",
            provider: "anthropic",
            api: "anthropic-messages",
            baseUrl: "",
            apiKey: "",
            model: "nonexistent-model-xyz",
          },
          registries
        ),
      /不支持模型/
    );

    // Unknown mode must throw explicitly (never fall into default: piModels)
    assert.throws(
      () =>
        resolveActiveModel(
          {
            mode: "unknown-channel",
            provider: "anthropic",
            api: "anthropic-messages",
            baseUrl: "",
            apiKey: "",
            model: "claude-sonnet-4-5",
          },
          registries
        ),
      /不支持的接入通道/
    );

    // Custom mode rejects non-custom wire protocol (e.g. openai-codex-responses) and invalid baseUrl
    assert.throws(
      () =>
        resolveActiveModel(
          {
            mode: "custom",
            provider: "custom-endpoint",
            api: "openai-codex-responses",
            baseUrl: "https://example.com/v1",
            apiKey: "sk-1",
            model: "m1",
          },
          registries
        ),
      /私有端点不支持协议/
    );
    assert.throws(
      () =>
        resolveActiveModel(
          {
            mode: "custom",
            provider: "custom-endpoint",
            api: "openai-completions",
            baseUrl: "",
            apiKey: "sk-1",
            model: "m1",
          },
          registries
        ),
      /Base URL/
    );

    // Valid oauth + openai-codex-responses model succeeds cleanly
    const codexModels = registries.oauthModels
      .getProvider("openai-codex")
      .getModels();
    const codexModel = resolveActiveModel(
      {
        mode: "oauth",
        provider: "openai-codex",
        api: "openai-codex-responses",
        baseUrl: "",
        apiKey: "",
        model: codexModels[0].id,
      },
      registries
    );
    assert.equal(codexModel.provider, "openai-codex");
    assert.equal(codexModel.api, "openai-codex-responses");

    // Explicit legacy builtin entry still resolves valid builtin models
    const legacyAnth = resolveActiveModel(
      {
        mode: "builtin",
        provider: "anthropic",
        api: "anthropic-messages",
        baseUrl: "",
        apiKey: "",
        model: "claude-sonnet-4-5",
      },
      registries
    );
    assert.equal(legacyAnth.provider, "anthropic");
    assert.equal(legacyAnth.id, "claude-sonnet-4-5");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("P1-09: GitHub Copilot OAuth availableModelIds filters ONLY oauthModels, never truncates apiKeyModels", async () => {
  const dir = makeTempDir("onedoc-channels-copilot-");
  const authPath = path.join(dir, "auth.json");
  try {
    const store = new FileCredentialStore({ filePath: authPath });
    const registries = createChannelRegistries(store, () => authPath);
    const allCopilotModels = registries.piModels
      .getProvider("github-copilot")
      .getModels();
    assert.ok(allCopilotModels.length >= 2, "Expected >= 2 Copilot models");

    const allowedId = allCopilotModels[0].id;
    const excludedId = allCopilotModels[1].id;

    await store.modify("github-copilot", async () => ({
      type: "oauth",
      access: "ghu-test",
      refresh: "ghr-test",
      expires: Date.now() + 3600_000,
      availableModelIds: [allowedId],
    }));

    await withEnv({ COPILOT_GITHUB_TOKEN: "ghp-env-token-test" }, async () => {
      const catalog = await listProvidersCatalog(registries);
      const copilot = catalog.providers.find((p) => p.id === "github-copilot");
      assert.ok(copilot);
      assert.equal(copilot.oauthAuthenticated, true);
      assert.equal(copilot.apiKeyAuthenticated, true);
      assert.equal(copilot.envApiKeySource, "COPILOT_GITHUB_TOKEN");

      // OAuth channel model list is filtered to availableModelIds
      assert.deepEqual(
        copilot.oauthModels.map((m) => m.id),
        [allowedId]
      );
      // API key channel model list stays FULL and independent!
      assert.equal(copilot.apiKeyModels.length, allCopilotModels.length);
      assert.ok(copilot.apiKeyModels.some((m) => m.id === excludedId));

      // Dead field apiKeySource must not exist
      assert.equal("apiKeySource" in copilot, false);

      // configure validation enforces OAuth filterModels for oauth mode, but allows excludedId in apikey mode
      await assert.rejects(
        () =>
          validateAndResolveActiveModel(
            {
              mode: "oauth",
              provider: "github-copilot",
              api: allCopilotModels[1].api,
              baseUrl: "",
              apiKey: "",
              model: excludedId,
            },
            registries
          ),
        /不在当前/
      );

      const apiResolved = await validateAndResolveActiveModel(
        {
          mode: "apikey",
          provider: "github-copilot",
          api: allCopilotModels[1].api,
          baseUrl: "",
          apiKey: "",
          model: excludedId,
        },
        registries
      );
      assert.equal(apiResolved.id, excludedId);
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("P1-09: single provider probe failure is isolated via Promise.allSettled and reports probeError", async () => {
  const dir = makeTempDir("onedoc-channels-probe-iso-");
  const authPath = path.join(dir, "auth.json");
  try {
    const baseStore = new FileCredentialStore({ filePath: authPath });
    await baseStore.modify("deepseek", async () => ({
      type: "api_key",
      key: "sk-ds-good",
    }));

    // Inject a targeted read failure ONLY for "openai"
    const flakyStore = {
      async read(providerId, options) {
        if (providerId === "openai") {
          throw new Error("Simulated EACCES on openai credential probe");
        }
        return baseStore.read(providerId, options);
      },
      list: (options) => baseStore.list(options),
      modify: (id, fn, options) => baseStore.modify(id, fn, options),
      delete: (id, options) => baseStore.delete(id, options),
    };

    const registries = createChannelRegistries(flakyStore, () => authPath);
    await withEnv(
      {
        ANTHROPIC_AUTH_TOKEN: undefined,
        ANTHROPIC_OAUTH_TOKEN: undefined,
        ANTHROPIC_API_KEY: "sk-ant-env-good",
      },
      async () => {
        const catalog = await listProvidersCatalog(registries);
        const openai = catalog.providers.find((p) => p.id === "openai");
        const deepseek = catalog.providers.find((p) => p.id === "deepseek");
        const anthropic = catalog.providers.find((p) => p.id === "anthropic");

        // Failing provider exposes explicit probe errors (not silently unauthenticated)
        assert.ok(openai.oauthProbeError?.includes("Simulated EACCES"));
        assert.ok(openai.apiKeyProbeError?.includes("Simulated EACCES"));
        assert.equal(openai.oauthAuthenticated, false);
        assert.equal(openai.apiKeyAuthenticated, false);

        // Healthy providers remain completely unaffected
        assert.equal(deepseek.hasStoredApiKey, true);
        assert.equal(deepseek.apiKeyAuthenticated, true);
        assert.equal(deepseek.apiKeyProbeError, undefined);

        assert.equal(anthropic.envApiKeySource, "ANTHROPIC_API_KEY");
        assert.equal(anthropic.apiKeyAuthenticated, true);
        assert.equal(anthropic.apiKeyProbeError, undefined);
      }
    );

    // Corrupted auth.json surfaces authStoreError + per-provider probe errors instead of silent unauthenticated
    const corruptPath = path.join(dir, "corrupt-auth.json");
    fs.writeFileSync(corruptPath, "{ not-valid-json", "utf-8");
    const corruptStore = new FileCredentialStore({ filePath: corruptPath });
    const corruptRegistries = createChannelRegistries(
      corruptStore,
      () => corruptPath
    );
    const corruptCatalog = await listProvidersCatalog(corruptRegistries);
    assert.ok(corruptCatalog.authStoreError?.includes("Corrupted auth.json"));
    const corruptAnth = corruptCatalog.providers.find(
      (p) => p.id === "anthropic"
    );
    assert.ok(corruptAnth.oauthProbeError?.includes("Corrupted auth.json"));
    assert.ok(corruptAnth.apiKeyProbeError?.includes("Corrupted auth.json"));
    assert.equal(corruptAnth.oauthAuthenticated, false);
    assert.equal(corruptAnth.apiKeyAuthenticated, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("P1-10: strictly separates real env API keys from SDK ambient auth (Vertex ADC & Bedrock ECS/profile)", async () => {
  // Unit checks on classifier
  assert.deepEqual(classifyNonStoredApiAuth("ANTHROPIC_AUTH_TOKEN"), {
    envApiKeySource: "ANTHROPIC_AUTH_TOKEN",
  });
  assert.deepEqual(classifyNonStoredApiAuth("AWS_BEARER_TOKEN_BEDROCK"), {
    envApiKeySource: "AWS_BEARER_TOKEN_BEDROCK",
  });
  assert.deepEqual(classifyNonStoredApiAuth("GOOGLE_CLOUD_API_KEY"), {
    envApiKeySource: "GOOGLE_CLOUD_API_KEY",
  });
  assert.deepEqual(
    classifyNonStoredApiAuth("gcloud application default credentials"),
    { ambientAuthSource: "gcloud application default credentials" }
  );
  assert.deepEqual(classifyNonStoredApiAuth("ECS task role"), {
    ambientAuthSource: "ECS task role",
  });
  assert.deepEqual(classifyNonStoredApiAuth("AWS_PROFILE"), {
    ambientAuthSource: "AWS_PROFILE",
  });
  assert.deepEqual(classifyNonStoredApiAuth("AWS access keys"), {
    ambientAuthSource: "AWS access keys",
  });
  assert.deepEqual(classifyNonStoredApiAuth("web identity token"), {
    ambientAuthSource: "web identity token",
  });
  assert.deepEqual(classifyNonStoredApiAuth("workload identity federation"), {
    ambientAuthSource: "workload identity federation",
  });

  // End-to-end check against real @earendil-works/pi-ai providers (Bedrock ECS + Vertex ADC)
  const dir = makeTempDir("onedoc-channels-ambient-");
  const authPath = path.join(dir, "auth.json");
  const fakeAdcPath = path.join(dir, "adc.json");
  fs.writeFileSync(fakeAdcPath, JSON.stringify({ type: "authorized_user" }), "utf-8");

  try {
    const store = new FileCredentialStore({ filePath: authPath });
    const registries = createChannelRegistries(store, () => authPath);

    await withEnv(
      {
        AWS_BEARER_TOKEN_BEDROCK: undefined,
        AWS_PROFILE: undefined,
        AWS_ACCESS_KEY_ID: undefined,
        AWS_SECRET_ACCESS_KEY: undefined,
        AWS_CONTAINER_CREDENTIALS_RELATIVE_URI: "/v2/credentials/smoke",
        GOOGLE_CLOUD_API_KEY: undefined,
        GOOGLE_APPLICATION_CREDENTIALS: fakeAdcPath,
        GOOGLE_CLOUD_PROJECT: "demo-project",
        GOOGLE_CLOUD_LOCATION: "us-central1",
        DEEPSEEK_API_KEY: "sk-real-env-deepseek",
      },
      async () => {
        const catalog = await listProvidersCatalog(registries);
        const bedrock = catalog.providers.find((p) => p.id === "amazon-bedrock");
        const vertex = catalog.providers.find((p) => p.id === "google-vertex");
        const deepseek = catalog.providers.find((p) => p.id === "deepseek");

        assert.equal(bedrock.apiKeyAuthenticated, true);
        assert.equal(bedrock.envApiKeySource, undefined);
        assert.equal(bedrock.ambientAuthSource, "ECS task role");

        assert.equal(vertex.apiKeyAuthenticated, true);
        assert.equal(vertex.envApiKeySource, undefined);
        assert.equal(
          vertex.ambientAuthSource,
          "gcloud application default credentials"
        );

        assert.equal(deepseek.apiKeyAuthenticated, true);
        assert.equal(deepseek.envApiKeySource, "DEEPSEEK_API_KEY");
        assert.equal(deepseek.ambientAuthSource, undefined);
      }
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("P1-09: stream channel auth selection strictly isolates OAuth vs API Key credentials", async () => {
  const dir = makeTempDir("onedoc-channels-stream-auth-");
  const authPath = path.join(dir, "auth.json");
  try {
    const store = new FileCredentialStore({ filePath: authPath });
    const registries = createChannelRegistries(store, () => authPath);

    await withEnv(
      {
        ANTHROPIC_AUTH_TOKEN: undefined,
        ANTHROPIC_OAUTH_TOKEN: undefined,
        ANTHROPIC_API_KEY: "sk-ant-env-only",
      },
      async () => {
        // Without OAuth login, oauth stream MUST fail auth instead of leaking ANTHROPIC_API_KEY
        const oauthCfg = {
          mode: "oauth",
          provider: "anthropic",
          api: "anthropic-messages",
          baseUrl: "",
          apiKey: "",
          model: "claude-sonnet-4-5",
          temperature: 0.2,
          thinkingLevel: "off",
        };
        const model = resolveActiveModel(oauthCfg, registries);
        const streamFn = createPiStreamFn(() => oauthCfg, registries);
        const res = await streamFn(
          model,
          {
            systemPrompt: "test",
            messages: [{ role: "user", content: "hi", timestamp: Date.now() }],
          },
          {}
        ).result();
        assert.equal(res.stopReason, "error");
        assert.match(res.errorMessage ?? "", /not configured|auth/i);

        // Meanwhile apikey channel resolves ANTHROPIC_API_KEY cleanly
        const apiKeyAuth = await registries.apiKeyModels.getAuth("anthropic");
        assert.equal(apiKeyAuth?.source, "ANTHROPIC_API_KEY");
        assert.equal(apiKeyAuth?.auth?.apiKey, "sk-ant-env-only");

        // Now store an OAuth credential: oauth channel uses OAuth, apikey channel STILL uses ANTHROPIC_API_KEY
        await store.modify("anthropic", async () => ({
          type: "oauth",
          access: "oauth-token-123",
          refresh: "oauth-refresh-123",
          expires: Date.now() + 3600_000,
        }));

        const oauthResolved = await registries.oauthModels.getAuth("anthropic");
        assert.equal(oauthResolved?.source, "OAuth");
        const apiKeyStillEnv = await registries.apiKeyModels.getAuth("anthropic");
        assert.equal(apiKeyStillEnv?.source, "ANTHROPIC_API_KEY");
        assert.equal(apiKeyStillEnv?.auth?.apiKey, "sk-ant-env-only");
      }
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
