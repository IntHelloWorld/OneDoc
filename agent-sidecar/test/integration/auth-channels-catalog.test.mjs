import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { PiAuthManager } from "../../dist/authManager.js";
import { createChannelRegistries } from "../../dist/channelRegistries.js";
import { FileCredentialStore } from "../../dist/credentials/index.js";
import {
  classifyNonStoredApiAuth,
  listProvidersCatalog,
} from "../../dist/providerCatalog.js";
import { validateAndResolveActiveModel } from "../../dist/streamRouter.js";
import {
  withEnv,
  withIsolatedAuthDir,
} from "../helpers/authChannelsHelper.mjs";

test("M08: env-only stored credential (Pi CLI Vertex ADC shape) is NOT hasStoredApiKey and preserves env on key save/clear", async () => {
  await withIsolatedAuthDir("onedoc-m08-vertex-env-", async ({ dir, authPath }) => {
    const fakeAdcPath = path.join(dir, "adc.json");
    fs.writeFileSync(
      fakeAdcPath,
      JSON.stringify({ type: "authorized_user" }),
      "utf-8"
    );

    // Exact real Pi CLI shape stored by providers/google-vertex.js:50-57 (no `key`!)
    fs.writeFileSync(
      authPath,
      JSON.stringify(
        {
          "google-vertex": {
            type: "api_key",
            env: {
              GOOGLE_CLOUD_PROJECT: "p",
              GOOGLE_CLOUD_LOCATION: "us-central1",
              GOOGLE_APPLICATION_CREDENTIALS: fakeAdcPath,
            },
          },
          deepseek: {
            type: "api_key",
            key: "   ",
          },
        },
        null,
        2
      ),
      "utf-8"
    );

    const store = new FileCredentialStore({ filePath: authPath });
    const registries = createChannelRegistries(store, () => authPath);

    // Case 1: ADC via stored env config only (NO GOOGLE_CLOUD_API_KEY env var)
    await withEnv(
      {
        GOOGLE_CLOUD_API_KEY: undefined,
        GOOGLE_CLOUD_PROJECT: undefined,
        GOOGLE_CLOUD_LOCATION: undefined,
        GOOGLE_APPLICATION_CREDENTIALS: undefined,
        DEEPSEEK_API_KEY: undefined,
      },
      async () => {
        const catalog = await listProvidersCatalog(registries);
        const vertex = catalog.providers.find((p) => p.id === "google-vertex");
        const deepseek = catalog.providers.find((p) => p.id === "deepseek");

        assert.ok(vertex);
        assert.equal(vertex.hasStoredApiKey, false);
        assert.equal(vertex.hasStoredConfig, true);
        assert.equal(vertex.envApiKeySource, undefined);
        assert.equal(vertex.apiKeyAuthenticated, true);
        assert.ok(
          vertex.ambientAuthSource && vertex.ambientAuthSource.length > 0,
          "Env-only stored identity should surface ambientAuthSource"
        );

        // Whitespace-only key is NEVER hasStoredApiKey
        assert.equal(deepseek.hasStoredApiKey, false);
        assert.equal(deepseek.hasStoredConfig, false);

        // Dead summary fields removed from ProviderSummary
        for (const deadField of [
          "apiKeySource",
          "oauthLabel",
          "isSubscription",
          "authenticated",
          "authType",
          "authSource",
        ]) {
          assert.equal(
            deadField in vertex,
            false,
            `Dead field ${deadField} must not exist on ProviderSummary`
          );
        }
      }
    );

    // Case 2: Real env API key GOOGLE_CLOUD_API_KEY present alongside stored env-only config
    await withEnv(
      {
        GOOGLE_CLOUD_API_KEY: "AIza-real-env-key",
        GOOGLE_CLOUD_PROJECT: undefined,
        GOOGLE_CLOUD_LOCATION: undefined,
      },
      async () => {
        const catalog = await listProvidersCatalog(registries);
        const vertex = catalog.providers.find((p) => p.id === "google-vertex");
        assert.equal(vertex.hasStoredApiKey, false);
        assert.equal(vertex.hasStoredConfig, true);
        assert.equal(vertex.envApiKeySource, "GOOGLE_CLOUD_API_KEY");
        assert.equal(vertex.apiKeyAuthenticated, true);
      }
    );

    // Case 3: Saving and then clearing a manual API key preserves stored `env` config
    const authManager = new PiAuthManager(
      registries.piModels,
      store,
      async () => ({ authFilePath: authPath, providers: [] })
    );
    await authManager.setApiKey("google-vertex", "AIza-manual-override");
    const withManualKey = await store.read("google-vertex");
    assert.equal(withManualKey?.key, "AIza-manual-override");
    assert.deepEqual(withManualKey?.env, {
      GOOGLE_CLOUD_PROJECT: "p",
      GOOGLE_CLOUD_LOCATION: "us-central1",
      GOOGLE_APPLICATION_CREDENTIALS: fakeAdcPath,
    });

    await authManager.setApiKey("google-vertex", "");
    const afterClearKey = await store.read("google-vertex");
    assert.equal(afterClearKey?.type, "api_key");
    assert.equal(afterClearKey?.key, undefined);
    assert.deepEqual(afterClearKey?.env, {
      GOOGLE_CLOUD_PROJECT: "p",
      GOOGLE_CLOUD_LOCATION: "us-central1",
      GOOGLE_APPLICATION_CREDENTIALS: fakeAdcPath,
    });
  });
});

test("P1-09: GitHub Copilot OAuth availableModelIds filters ONLY oauthModels, never truncates apiKeyModels", async () => {
  await withIsolatedAuthDir("onedoc-channels-copilot-", async ({ authPath }) => {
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

      assert.deepEqual(
        copilot.oauthModels.map((m) => m.id),
        [allowedId]
      );
      assert.equal(copilot.apiKeyModels.length, allCopilotModels.length);
      assert.ok(copilot.apiKeyModels.some((m) => m.id === excludedId));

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
  });
});

test("P1-09: single provider probe failure is isolated via Promise.allSettled and reports probeError", async () => {
  await withIsolatedAuthDir("onedoc-channels-probe-iso-", async ({ dir, authPath }) => {
    const baseStore = new FileCredentialStore({ filePath: authPath });
    await baseStore.modify("deepseek", async () => ({
      type: "api_key",
      key: "sk-ds-good",
    }));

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

        assert.ok(openai.oauthProbeError?.includes("Simulated EACCES"));
        assert.ok(openai.apiKeyProbeError?.includes("Simulated EACCES"));
        assert.equal(openai.oauthAuthenticated, false);
        assert.equal(openai.apiKeyAuthenticated, false);

        assert.equal(deepseek.hasStoredApiKey, true);
        assert.equal(deepseek.apiKeyAuthenticated, true);
        assert.equal(deepseek.apiKeyProbeError, undefined);

        assert.equal(anthropic.envApiKeySource, "ANTHROPIC_API_KEY");
        assert.equal(anthropic.apiKeyAuthenticated, true);
        assert.equal(anthropic.apiKeyProbeError, undefined);
      }
    );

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
  });
});

test("P1-10: strictly separates real env API keys from SDK ambient auth (Vertex ADC & Bedrock ECS/profile)", async () => {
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

  await withIsolatedAuthDir("onedoc-channels-ambient-", async ({ dir, authPath }) => {
    const fakeAdcPath = path.join(dir, "adc.json");
    fs.writeFileSync(
      fakeAdcPath,
      JSON.stringify({ type: "authorized_user" }),
      "utf-8"
    );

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
  });
});
