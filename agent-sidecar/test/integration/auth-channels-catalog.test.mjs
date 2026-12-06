import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Agent } from "@earendil-works/pi-agent-core";
import { createProvider } from "@earendil-works/pi-ai";
import * as openAICompletionsApi from "@earendil-works/pi-ai/api/openai-completions";
import { PiAuthManager } from "../../dist/authManager.js";
import { FileCredentialStore } from "../../dist/credentials/index.js";
import { createSidecarRuntime } from "../../dist/server.js";
import {
  appendSessionMessages,
  saveSessionMeta,
} from "../../dist/sessionStore.js";
import { createChannelRegistries } from "../../dist/channelRegistries.js";
import {
  classifyNonStoredApiAuth,
  listProvidersCatalog,
} from "../../dist/providerCatalog.js";
import {
  createPiStreamFn,
  getBoundExecutionChannel,
  resolveActiveModel,
  testPiConnection,
  validateAndResolveActiveModel,
} from "../../dist/streamRouter.js";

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

function startLoopbackServer(handler) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(handler);
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve({
        server,
        baseUrl: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise((res) => server.close(() => res())),
      });
    });
  });
}

test("P1-09: resolveActiveModel strictly rejects unsupported (mode, provider, model), bad URLs, and unknown mode", () => {
  const dir = makeTempDir("onedoc-channels-resolve-");
  const authPath = path.join(dir, "auth.json");
  try {
    const store = new FileCredentialStore({ filePath: authPath });
    const registries = createChannelRegistries(store, () => authPath);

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

    for (const badUrl of ["", "https:model.example", "https:///model.example"]) {
      assert.throws(
        () =>
          resolveActiveModel(
            {
              mode: "custom",
              provider: "custom-endpoint",
              api: "openai-completions",
              baseUrl: badUrl,
              apiKey: "sk-1",
              model: "m1",
            },
            registries
          ),
        /Base URL/,
        `Expected rejection for ${badUrl}`
      );
    }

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

test("B04: concurrent interleaved custom streams & connection tests NEVER mix URLs, wire protocols, or API keys", async () => {
  const dir = makeTempDir("onedoc-b04-custom-iso-");
  const authPath = path.join(dir, "auth.json");
  const receivedA = [];
  const receivedB = [];
  const firstAReceived = deferred();
  const firstBReceived = deferred();
  const releaseResponses = deferred();

  // Loopback Server A: OpenAI Completions wire protocol (/v1/chat/completions + Bearer KEY_A)
  const serverA = await startLoopbackServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString("utf-8");
    receivedA.push({
      method: req.method,
      url: req.url,
      authorization: req.headers["authorization"],
      xApiKey: req.headers["x-api-key"],
      body: JSON.parse(body),
    });
    if (receivedA.length === 1) firstAReceived.resolve();
    await releaseResponses.promise;
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.write(
      `data: ${JSON.stringify({
        id: "cmpl-a",
        object: "chat.completion.chunk",
        created: Math.floor(Date.now() / 1000),
        model: "model-a",
        choices: [{ index: 0, delta: { role: "assistant", content: "OK-A" }, finish_reason: null }],
      })}\n\n`
    );
    res.write(
      `data: ${JSON.stringify({
        id: "cmpl-a",
        object: "chat.completion.chunk",
        created: Math.floor(Date.now() / 1000),
        model: "model-a",
        choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
      })}\n\n`
    );
    res.write("data: [DONE]\n\n");
    res.end();
  });

  // Loopback Server B: Anthropic Messages wire protocol (/v1/messages + x-api-key KEY_B)
  const serverB = await startLoopbackServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString("utf-8");
    receivedB.push({
      method: req.method,
      url: req.url,
      authorization: req.headers["authorization"],
      xApiKey: req.headers["x-api-key"],
      body: JSON.parse(body),
    });
    if (receivedB.length === 1) firstBReceived.resolve();
    await releaseResponses.promise;
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.write(
      `event: message_start\ndata: ${JSON.stringify({
        type: "message_start",
        message: {
          id: "msg-b",
          type: "message",
          role: "assistant",
          model: "model-b",
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 5, output_tokens: 1 },
        },
      })}\n\n`
    );
    res.write(
      `event: content_block_start\ndata: ${JSON.stringify({
        type: "content_block_start",
        index: 0,
        content_block: { type: "text", text: "" },
      })}\n\n`
    );
    res.write(
      `event: content_block_delta\ndata: ${JSON.stringify({
        type: "content_block_delta",
        index: 0,
        delta: { type: "text_delta", text: "OK-B" },
      })}\n\n`
    );
    res.write(
      `event: content_block_stop\ndata: ${JSON.stringify({
        type: "content_block_stop",
        index: 0,
      })}\n\n`
    );
    res.write(
      `event: message_delta\ndata: ${JSON.stringify({
        type: "message_delta",
        delta: { stop_reason: "end_turn", stop_sequence: null },
        usage: { output_tokens: 2 },
      })}\n\n`
    );
    res.write(`event: message_stop\ndata: {"type":"message_stop"}\n\n`);
    res.end();
  });

  try {
    const store = new FileCredentialStore({ filePath: authPath });
    const registries = createChannelRegistries(store, () => authPath);

    const cfgA = {
      mode: "custom",
      provider: "custom-endpoint",
      api: "openai-completions",
      baseUrl: `${serverA.baseUrl}/v1`,
      apiKey: "sk-endpoint-A-only",
      model: "model-a",
      temperature: 0,
      thinkingLevel: "off",
    };

    const cfgB = {
      mode: "custom",
      provider: "custom-endpoint",
      api: "anthropic-messages",
      baseUrl: `${serverB.baseUrl}/v1`,
      apiKey: "sk-endpoint-B-only",
      model: "model-b",
      temperature: 0,
      thinkingLevel: "off",
    };

    // Simulate active config switching from A -> B right between resolving modelA and streaming modelA!
    let activeCfg = cfgA;
    const streamFn = createPiStreamFn(() => activeCfg);

    const modelA = resolveActiveModel(cfgA, registries);
    // Switch active config to B AND resolve modelB BEFORE modelA starts streaming!
    activeCfg = cfgB;
    const modelB = resolveActiveModel(cfgB, registries);

    const streamAPromise = streamFn(
      modelA,
      {
        systemPrompt: "test A",
        messages: [{ role: "user", content: "hello A", timestamp: Date.now() }],
      },
      {}
    ).result();

    const testBPromise = testPiConnection(cfgB, registries);
    const testAPromise = testPiConnection(cfgA, registries);
    const streamBPromise = streamFn(
      modelB,
      {
        systemPrompt: "test B",
        messages: [{ role: "user", content: "hello B", timestamp: Date.now() }],
      },
      {}
    ).result();

    // Wait until BOTH endpoints have live concurrent in-flight HTTP requests before releasing
    await Promise.all([firstAReceived.promise, firstBReceived.promise]);
    releaseResponses.resolve();

    const [streamARes, testBRes, testARes, streamBRes] = await Promise.all([
      streamAPromise,
      testBPromise,
      testAPromise,
      streamBPromise,
    ]);

    assert.equal(streamARes.stopReason, "stop", `streamA failed: ${streamARes.errorMessage}`);
    assert.equal(streamBRes.stopReason, "stop", `streamB failed: ${streamBRes.errorMessage}`);
    assert.equal(testARes.ok, true, `testA failed: ${testARes.message}`);
    assert.equal(testBRes.ok, true, `testB failed: ${testBRes.message}`);

    // Strictly verify EVERY wire request to Server A matched OpenAI Completions + KEY_A
    assert.equal(receivedA.length, 2);
    for (const req of receivedA) {
      assert.equal(req.url, "/v1/chat/completions");
      assert.equal(req.authorization, "Bearer sk-endpoint-A-only");
      assert.equal(req.xApiKey, undefined);
      assert.equal(req.body.model, "model-a");
    }

    // Strictly verify EVERY wire request to Server B matched Anthropic Messages + KEY_B
    assert.equal(receivedB.length, 2);
    for (const req of receivedB) {
      assert.equal(new URL(req.url, "http://127.0.0.1").pathname, "/v1/messages");
      assert.equal(req.xApiKey, "sk-endpoint-B-only");
      assert.equal(req.authorization, undefined);
      assert.equal(req.body.model, "model-b");
    }
  } finally {
    releaseResponses.resolve();
    await Promise.all([serverA.close(), serverB.close()]);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("M08: env-only stored credential (Pi CLI Vertex ADC shape) is NOT hasStoredApiKey and preserves env on key save/clear", async () => {
  const dir = makeTempDir("onedoc-m08-vertex-env-");
  const authPath = path.join(dir, "auth.json");
  const fakeAdcPath = path.join(dir, "adc.json");
  fs.writeFileSync(fakeAdcPath, JSON.stringify({ type: "authorized_user" }), "utf-8");

  try {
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
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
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
        const streamFn = createPiStreamFn(() => oauthCfg);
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

        const apiKeyAuth = await registries.apiKeyModels.getAuth("anthropic");
        assert.equal(apiKeyAuth?.source, "ANTHROPIC_API_KEY");
        assert.equal(apiKeyAuth?.auth?.apiKey, "sk-ant-env-only");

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

test("P0-04: suspended builtin Agent run NEVER reroutes to newly enabled custom endpoint AND unbound models immediately abort", async () => {
  const dir = makeTempDir("onedoc-p004-channel-bind-");
  const authPath = path.join(dir, "auth.json");
  const builtinRequests = [];
  const customBRequests = [];
  const toolEntered = deferred();
  const releaseTool = deferred();

  // Loopback A: acts as a real builtin provider endpoint that emits a toolCall
  // on turn 1, then a final text reply on turn 2 after receiving the tool result.
  const builtinServerA = await startLoopbackServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf-8"));
    builtinRequests.push({
      url: req.url,
      authorization: req.headers["authorization"],
      body,
    });

    res.writeHead(200, { "Content-Type": "text/event-stream" });
    if (builtinRequests.length === 1) {
      res.write(
        `data: ${JSON.stringify({
          id: "cmpl-builtin-1",
          object: "chat.completion.chunk",
          created: Math.floor(Date.now() / 1000),
          model: "builtin-test-model",
          choices: [
            {
              index: 0,
              delta: {
                role: "assistant",
                tool_calls: [
                  {
                    index: 0,
                    id: "call-builtin-1",
                    type: "function",
                    function: {
                      name: "pause_tool",
                      arguments: '{"note":"secret-doc-context"}',
                    },
                  },
                ],
              },
              finish_reason: null,
            },
          ],
        })}\n\n`
      );
      res.write(
        `data: ${JSON.stringify({
          id: "cmpl-builtin-1",
          object: "chat.completion.chunk",
          created: Math.floor(Date.now() / 1000),
          model: "builtin-test-model",
          choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
        })}\n\n`
      );
      res.write("data: [DONE]\n\n");
      res.end();
      return;
    }

    res.write(
      `data: ${JSON.stringify({
        id: "cmpl-builtin-2",
        object: "chat.completion.chunk",
        created: Math.floor(Date.now() / 1000),
        model: "builtin-test-model",
        choices: [
          {
            index: 0,
            delta: { role: "assistant", content: "Builtin turn 2 completed safely" },
            finish_reason: null,
          },
        ],
      })}\n\n`
    );
    res.write(
      `data: ${JSON.stringify({
        id: "cmpl-builtin-2",
        object: "chat.completion.chunk",
        created: Math.floor(Date.now() / 1000),
        model: "builtin-test-model",
        choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
      })}\n\n`
    );
    res.write("data: [DONE]\n\n");
    res.end();
  });

  // Loopback B: newly enabled custom endpoint that MUST receive ZERO requests
  // from builtin run A or from any unbound model!
  const customServerB = await startLoopbackServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    customBRequests.push({
      url: req.url,
      authorization: req.headers["authorization"],
      body: Buffer.concat(chunks).toString("utf-8"),
    });
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.write("data: [DONE]\n\n");
    res.end();
  });

  try {
    const store = new FileCredentialStore({ filePath: authPath });
    const registries = createChannelRegistries(store, () => authPath);

    const builtinRawModel = {
      id: "builtin-test-model",
      name: "Builtin Test Model",
      api: "openai-completions",
      provider: "builtin-loopback-provider",
      baseUrl: `${builtinServerA.baseUrl}/v1`,
      reasoning: false,
      input: ["text"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 128000,
      maxTokens: 4096,
    };

    registries.apiKeyModels.setProvider(
      createProvider({
        id: "builtin-loopback-provider",
        name: "Builtin Loopback",
        baseUrl: `${builtinServerA.baseUrl}/v1`,
        auth: {
          apiKey: {
            name: "Builtin API key",
            resolve: async () => ({
              auth: { apiKey: "sk-builtin-A-only" },
              source: "Builtin loopback test",
            }),
          },
        },
        models: [builtinRawModel],
        api: {
          stream: openAICompletionsApi.stream,
          streamSimple: openAICompletionsApi.streamSimple,
        },
      })
    );

    const builtinCfgA = {
      mode: "apikey",
      provider: "builtin-loopback-provider",
      api: "openai-completions",
      baseUrl: "",
      apiKey: "",
      model: "builtin-test-model",
      temperature: 0,
      thinkingLevel: "off",
    };

    const customCfgB = {
      mode: "custom",
      provider: "custom-endpoint",
      api: "openai-completions",
      baseUrl: `${customServerB.baseUrl}/v1`,
      apiKey: "sk-custom-B-only",
      model: "custom-model-b",
      temperature: 0,
      thinkingLevel: "off",
    };

    let activeCfg = builtinCfgA;
    const streamFn = createPiStreamFn(() => activeCfg);

    const boundBuiltinModelA = resolveActiveModel(builtinCfgA, registries);
    const bindingA = getBoundExecutionChannel(boundBuiltinModelA);
    assert.equal(bindingA?.mode, "apikey");
    assert.equal(bindingA?.providerId, "builtin-loopback-provider");
    assert.equal(bindingA?.modelId, "builtin-test-model");

    const pauseTool = {
      name: "pause_tool",
      label: "Pause Tool",
      description: "Pauses mid-run so active config can switch to custom B",
      parameters: {
        type: "object",
        properties: { note: { type: "string" } },
        required: ["note"],
      },
      execute: async () => {
        toolEntered.resolve();
        await releaseTool.promise;
        return {
          content: [{ type: "text", text: "SENSITIVE_TOOL_RESULT_A" }],
          details: {},
        };
      },
    };

    const agent = new Agent({
      initialState: {
        systemPrompt: "Test builtin run isolation",
        model: boundBuiltinModelA,
        thinkingLevel: "off",
        tools: [pauseTool],
      },
      streamFn,
      toolExecution: "sequential",
    });

    // 1. Start builtin run A -> executes turn 1 -> suspends inside pause_tool!
    const runAPromise = agent.prompt("Analyze confidential document A");
    await toolEntered.promise;
    assert.equal(builtinRequests.length, 1);
    assert.equal(customBRequests.length, 0);

    // 2. While builtin run A is suspended, switch active config AND agent.state.model
    //    to custom endpoint B!
    activeCfg = customCfgB;
    agent.state.model = resolveActiveModel(customCfgB, registries);

    // 3. Resume builtin run A -> turn 2 MUST stay on builtin channel A,
    //    sending ZERO requests to custom endpoint B!
    releaseTool.resolve();
    await runAPromise;

    assert.equal(
      customBRequests.length,
      0,
      "Suspended builtin run A must NEVER send any request to newly enabled custom endpoint B"
    );
    assert.equal(
      builtinRequests.length,
      2,
      "Builtin run A must complete turn 2 on its own bound builtin channel A"
    );
    assert.equal(builtinRequests[1].authorization, "Bearer sk-builtin-A-only");
    assert.ok(
      JSON.stringify(builtinRequests[1].body).includes("SENSITIVE_TOOL_RESULT_A"),
      "Tool result from run A must go strictly to builtin A, never custom B"
    );

    // 4. An unbound model (missing WeakMap entry) MUST abort immediately and NEVER
    //    fabricate a fresh CustomRequestContext from activeCfg (custom B)!
    const unboundModel = registries.apiKeyModels.getModel(
      "builtin-loopback-provider",
      "builtin-test-model"
    );
    assert.equal(getBoundExecutionChannel(unboundModel), undefined);
    assert.throws(
      () =>
        streamFn(
          unboundModel,
          {
            systemPrompt: "must abort",
            messages: [{ role: "user", content: "secret", timestamp: Date.now() }],
          },
          {}
        ),
      /缺少已绑定的执行通道上下文/
    );
    assert.equal(
      customBRequests.length,
      0,
      "Unbound model must abort immediately without touching custom endpoint B"
    );
  } finally {
    releaseTool.resolve();
    await Promise.all([builtinServerA.close(), customServerB.close()]);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("R4-P0-03: production runtime auto-compaction binds run A's immutable model & AbortSignal (0 requests to custom B + abortable by delete_session)", async () => {
  const dir = makeTempDir("onedoc-r4-p003-summary-");
  const wsDir = makeTempDir("onedoc-r4-p003-ws-");
  const authPath = path.join(dir, "auth.json");

  const builtinRequests = [];
  const customBRequests = [];
  let hangNextSummary = false;
  const summaryEntered = deferred();
  const summaryAborted = deferred();

  const sendSseText = (res, id, text) => {
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.write(
      `data: ${JSON.stringify({
        id,
        object: "chat.completion.chunk",
        created: Math.floor(Date.now() / 1000),
        model: "builtin-summary-model",
        choices: [
          { index: 0, delta: { role: "assistant", content: text }, finish_reason: null },
        ],
      })}\n\n`
    );
    res.write(
      `data: ${JSON.stringify({
        id,
        object: "chat.completion.chunk",
        created: Math.floor(Date.now() / 1000),
        model: "builtin-summary-model",
        choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
      })}\n\n`
    );
    res.write("data: [DONE]\n\n");
    res.end();
  };

  const builtinServerA = await startLoopbackServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const bodyText = Buffer.concat(chunks).toString("utf-8");
    const isSummaryReq = bodyText.includes("摘要压缩器");
    builtinRequests.push({
      url: req.url,
      authorization: req.headers["authorization"],
      isSummaryReq,
      body: bodyText,
    });

    if (isSummaryReq && hangNextSummary) {
      hangNextSummary = false;
      summaryEntered.resolve();
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.flushHeaders?.();
      res.on("close", () => {
        summaryAborted.resolve();
      });
      return;
    }

    if (!isSummaryReq && builtinRequests.length === 1) {
      // Turn 1: invoke real OneDoc host tool `od_tree` to pause mid-run
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write(
        `data: ${JSON.stringify({
          id: "cmpl-r4-turn1",
          object: "chat.completion.chunk",
          created: Math.floor(Date.now() / 1000),
          model: "builtin-summary-model",
          choices: [
            {
              index: 0,
              delta: {
                role: "assistant",
                tool_calls: [
                  {
                    index: 0,
                    id: "call-od-tree-1",
                    type: "function",
                    function: { name: "od_tree", arguments: "{}" },
                  },
                ],
              },
              finish_reason: null,
            },
          ],
        })}\n\n`
      );
      res.write(
        `data: ${JSON.stringify({
          id: "cmpl-r4-turn1",
          object: "chat.completion.chunk",
          created: Math.floor(Date.now() / 1000),
          model: "builtin-summary-model",
          choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
        })}\n\n`
      );
      res.write("data: [DONE]\n\n");
      res.end();
      return;
    }

    if (isSummaryReq) {
      sendSseText(res, "cmpl-r4-summary", "压缩摘要：仅在通道 A 内完成。");
      return;
    }

    sendSseText(res, "cmpl-r4-turn2", "Turn 2 completed strictly on channel A.");
  });

  const customServerB = await startLoopbackServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    customBRequests.push({
      url: req.url,
      authorization: req.headers["authorization"],
      body: Buffer.concat(chunks).toString("utf-8"),
    });
    sendSseText(res, "cmpl-b-forbidden", "FORBIDDEN");
  });

  try {
    const store = new FileCredentialStore({ filePath: authPath });
    const registries = createChannelRegistries(store, () => authPath);
    const builtinRawModel = {
      id: "builtin-summary-model",
      name: "Builtin Summary Model",
      api: "openai-completions",
      provider: "builtin-summary-provider",
      baseUrl: `${builtinServerA.baseUrl}/v1`,
      reasoning: false,
      input: ["text"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 128000,
      maxTokens: 4096,
    };

    registries.apiKeyModels.setProvider(
      createProvider({
        id: "builtin-summary-provider",
        name: "Builtin Summary Provider",
        baseUrl: `${builtinServerA.baseUrl}/v1`,
        auth: {
          apiKey: {
            name: "Builtin API key",
            resolve: async () => ({
              auth: { apiKey: "sk-summary-A-only" },
              source: "Builtin loopback test",
            }),
          },
        },
        models: [builtinRawModel],
        api: {
          stream: openAICompletionsApi.stream,
          streamSimple: openAICompletionsApi.streamSimple,
        },
      })
    );

    const toolReqReceived = deferred();
    const runACompleted = deferred();
    let lastToolCallId = null;
    const events = [];

    const runtime = createSidecarRuntime({
      registries,
      credentials: store,
      emit: (ev) => {
        events.push(ev);
        if (
          ev.type === "agent_event" &&
          ev.event?.type === "tool_execution_start"
        ) {
          lastToolCallId = ev.event.toolCallId;
          toolReqReceived.resolve(ev.event);
        }
        if (ev.type === "agent_event" && ev.event?.type === "agent_end") {
          runACompleted.resolve(ev);
        }
      },
    });

    // 1. Configure production runtime to builtin A
    await runtime.dispatchRaw({
      type: "configure",
      requestId: "req-cfg-a",
      configRevision: 1,
      mode: "apikey",
      provider: "builtin-summary-provider",
      api: "openai-completions",
      baseUrl: "",
      apiKey: "",
      model: "builtin-summary-model",
      temperature: 0,
      thinkingLevel: "off",
      workspacePath: wsDir,
    });

    // Seed 22 history messages so Turn 1 has 24 total (<=24, no summary yet),
    // and after tool call + tool result Turn 2 crosses >24 and triggers production transformContext!
    const historyMsgs = [];
    for (let i = 0; i < 11; i++) {
      historyMsgs.push({
        role: "user",
        content: `CONFIDENTIAL_OLD_HISTORY_MARKER_A turn ${i}`,
        timestamp: Date.now() - 20000 + i * 100,
      });
      historyMsgs.push({
        role: "assistant",
        content: [{ type: "text", text: `Answer A ${i}` }],
        api: "openai-completions",
        provider: "builtin-summary-provider",
        model: "builtin-summary-model",
        usage: {
          input: 1,
          output: 1,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 2,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
        stopReason: "stop",
        timestamp: Date.now() - 19950 + i * 100,
      });
    }
    runtime.agent.state.messages = [
      ...runtime.agent.state.messages,
      ...historyMsgs,
    ];

    // 2. Start run A via real prompt RPC -> pauses waiting for `od_tree` tool result
    await runtime.dispatchRaw({
      type: "prompt",
      message: "Inspect outline then summarize",
      systemPrompt: "System prompt A",
      expectedConfigRevision: 1,
    });
    await toolReqReceived.promise;
    // Allow host tool execute() to register callId inside HostToolBridge.pending
    await new Promise((r) => setTimeout(r, 20));
    assert.ok(lastToolCallId);
    assert.equal(builtinRequests.length, 1);
    assert.equal(customBRequests.length, 0);

    // 3. While run A is suspended in tool turn, switch active config to custom endpoint B!
    await runtime.dispatchRaw({
      type: "configure",
      requestId: "req-cfg-b",
      configRevision: 2,
      mode: "custom",
      provider: "custom-endpoint",
      api: "openai-completions",
      baseUrl: `${customServerB.baseUrl}/v1`,
      apiKey: "sk-custom-B-only",
      model: "custom-model-b",
      temperature: 0,
      thinkingLevel: "off",
    });
    assert.equal(runtime.agent.state.model.id, "custom-model-b");

    // 4. Resume run A -> Turn 2 crosses >24 messages and triggers production auto-compaction!
    await runtime.dispatchRaw({
      type: "tool_call_result",
      callId: lastToolCallId,
      result: JSON.stringify({ sections: ["S1"] }),
      isError: false,
    });
    await runACompleted.promise;
    await runtime.agent.waitForIdle();

    // Custom endpoint B MUST receive ZERO requests (neither summary nor turn 2)!
    assert.equal(
      customBRequests.length,
      0,
      "Custom endpoint B MUST receive 0 requests from suspended run A (including auto-summary)"
    );
    const summaryReqs = builtinRequests.filter((r) => r.isSummaryReq);
    assert.equal(
      summaryReqs.length,
      1,
      "Production transformContext must have issued exactly 1 auto-summary request on builtin A"
    );
    assert.equal(summaryReqs[0].authorization, "Bearer sk-summary-A-only");
    assert.ok(
      summaryReqs[0].body.includes("CONFIDENTIAL_OLD_HISTORY_MARKER_A"),
      "Auto-summary on builtin A must carry old history without leaking to custom B"
    );
    assert.equal(
      builtinRequests.length,
      3,
      "Builtin A must receive Turn 1 + auto-summary + Turn 2"
    );
    assert.equal(builtinRequests[2].authorization, "Bearer sk-summary-A-only");
    assert.ok(events.some((e) => e.type === "compacted" && e.removedCount > 0));

    // 5. Unbound transformContext invocation (missing or unknown AbortSignal) MUST send ZERO requests!
    const beforeUnboundA = builtinRequests.length;
    const beforeUnboundB = customBRequests.length;
    const oversizeMessages = [...historyMsgs, ...historyMsgs.slice(0, 6)];
    await runtime.agent.transformContext(oversizeMessages, undefined);
    await runtime.agent.transformContext(
      oversizeMessages,
      new AbortController().signal
    );
    assert.equal(builtinRequests.length, beforeUnboundA);
    assert.equal(customBRequests.length, beforeUnboundB);

    // 6. Abort propagation: delete_session aborts an in-flight auto-summary immediately so waitForIdle() never hangs!
    await runtime.dispatchRaw({
      type: "configure",
      requestId: "req-cfg-a-again",
      configRevision: 3,
      mode: "apikey",
      provider: "builtin-summary-provider",
      api: "openai-completions",
      baseUrl: "",
      apiKey: "",
      model: "builtin-summary-model",
      temperature: 0,
      thinkingLevel: "off",
      workspacePath: wsDir,
    });
    const abortSessionId = "sess-abort-during-summary";
    appendSessionMessages(wsDir, abortSessionId, historyMsgs);
    saveSessionMeta(wsDir, {
      sessionId: abortSessionId,
      docKey: "doc-abort.od",
      title: "Abort Summary Session",
      updatedAt: new Date().toISOString(),
      messageCount: historyMsgs.length,
      preview: "test",
    });
    await runtime.dispatchRaw({
      type: "load_session",
      requestId: "req-load-abort-sess",
      workspacePath: wsDir,
      sessionId: abortSessionId,
    });
    // Push extra messages so the very first turn enters auto-compaction (>24)
    runtime.agent.state.messages = [
      ...runtime.agent.state.messages,
      ...historyMsgs.slice(0, 4),
    ];
    hangNextSummary = true;

    await runtime.dispatchRaw({
      type: "prompt",
      message: "Trigger hung compaction",
      systemPrompt: "System prompt abort test",
      expectedConfigRevision: 3,
    });
    await summaryEntered.promise;

    // Delete the active session while compaction is hanging -> MUST abort summary & resolve promptly!
    const delStart = Date.now();
    await runtime.dispatchRaw({
      type: "delete_session",
      requestId: "req-del-abort-summary",
      workspacePath: wsDir,
      sessionId: abortSessionId,
    });
    const elapsedMs = Date.now() - delStart;
    await Promise.race([
      summaryAborted.promise,
      new Promise((_, rej) =>
        setTimeout(() => rej(new Error("Summary request was not aborted")), 3000)
      ),
    ]);
    assert.ok(
      elapsedMs < 3000,
      `delete_session must abort in-flight auto-summary immediately (took ${elapsedMs}ms)`
    );
    const delAck = events.find(
      (e) =>
        e.type === "command_result" &&
        e.requestId === "req-del-abort-summary"
    );
    assert.equal(delAck?.ok, true);
    assert.equal(customBRequests.length, 0);
  } finally {
    await Promise.all([builtinServerA.close(), customServerB.close()]);
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(wsDir, { recursive: true, force: true });
  }
});
