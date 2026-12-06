import assert from "node:assert/strict";
import test from "node:test";
import { createChannelRegistries } from "../../dist/channelRegistries.js";
import { FileCredentialStore } from "../../dist/credentials/index.js";
import {
  createPiStreamFn,
  resolveActiveModel,
  testPiConnection,
} from "../../dist/streamRouter.js";
import {
  deferred,
  readRequestText,
  startLoopbackServer,
  withEnv,
  withIsolatedAuthDir,
  writeAnthropicTextSse,
  writeOpenAiTextSse,
} from "../helpers/authChannelsHelper.mjs";

test("P1-09: resolveActiveModel strictly rejects unsupported (mode, provider, model), bad URLs, and unknown mode", async () => {
  await withIsolatedAuthDir("onedoc-channels-resolve-", ({ authPath }) => {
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
  });
});

test("B04: concurrent interleaved custom streams & connection tests NEVER mix URLs, wire protocols, or API keys", async () => {
  await withIsolatedAuthDir("onedoc-b04-custom-iso-", async ({ authPath }) => {
    const receivedA = [];
    const receivedB = [];
    const firstAReceived = deferred();
    const firstBReceived = deferred();
    const releaseResponses = deferred();

    // Loopback Server A: OpenAI Completions wire protocol (/v1/chat/completions + Bearer KEY_A)
    const serverA = await startLoopbackServer(async (req, res) => {
      const body = await readRequestText(req);
      receivedA.push({
        method: req.method,
        url: req.url,
        authorization: req.headers["authorization"],
        xApiKey: req.headers["x-api-key"],
        body: JSON.parse(body),
      });
      if (receivedA.length === 1) firstAReceived.resolve();
      await releaseResponses.promise;
      writeOpenAiTextSse(res, "cmpl-a", "model-a", "OK-A");
    });

    // Loopback Server B: Anthropic Messages wire protocol (/v1/messages + x-api-key KEY_B)
    const serverB = await startLoopbackServer(async (req, res) => {
      const body = await readRequestText(req);
      receivedB.push({
        method: req.method,
        url: req.url,
        authorization: req.headers["authorization"],
        xApiKey: req.headers["x-api-key"],
        body: JSON.parse(body),
      });
      if (receivedB.length === 1) firstBReceived.resolve();
      await releaseResponses.promise;
      writeAnthropicTextSse(res, "msg-b", "model-b", "OK-B");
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

      assert.equal(
        streamARes.stopReason,
        "stop",
        `streamA failed: ${streamARes.errorMessage}`
      );
      assert.equal(
        streamBRes.stopReason,
        "stop",
        `streamB failed: ${streamBRes.errorMessage}`
      );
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
    }
  });
});

test("P1-09: stream channel auth selection strictly isolates OAuth vs API Key credentials", async () => {
  await withIsolatedAuthDir("onedoc-channels-stream-auth-", async ({ authPath }) => {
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
  });
});
