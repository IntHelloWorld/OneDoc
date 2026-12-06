import assert from "node:assert/strict";
import test from "node:test";
import { loadRealAgentEngineHarness } from "./helpers/agentEngineHarness.mjs";

test("B03 + P0-03: browser testPiProviderConnection & sendAgentPrompt reject https:model.example AND keep //evil.com pathname inside validated origin", async () => {
  const harness = await loadRealAgentEngineHarness({ isDesktop: false });
  const origFetch = globalThis.fetch;
  const PREVIEW_ORIGIN = "https://preview.example";
  const capturedRequests = [];

  globalThis.fetch = async (input, init) => {
    // Emulate exact browser Fetch URL resolution against preview page origin!
    const rawUrl =
      typeof input === "string"
        ? input
        : input instanceof URL
        ? input.href
        : input.url;
    const resolved = new URL(rawUrl, `${PREVIEW_ORIGIN}/`);
    capturedRequests.push({
      rawUrl,
      href: resolved.href,
      origin: resolved.origin,
      method: init?.method ?? "GET",
      headers: init?.headers ?? {},
    });

    const ssePayload = `data: ${JSON.stringify({
      choices: [{ delta: { content: "Browser OK" } }],
    })}\n\ndata: [DONE]\n\n`;
    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode(ssePayload));
        controller.close();
      },
    });
    return new Response(stream, {
      status: 200,
      headers: { "Content-Type": "text/event-stream" },
    });
  };

  try {
    const { testPiProviderConnection, sendAgentPrompt, useAppStore } =
      harness.mod;

    // 1. Scheme-without-slashes `https:model.example` MUST be rejected before fetch!
    const badCfg = {
      mode: "custom",
      id: "custom-endpoint",
      name: "Bad",
      api: "openai-completions",
      baseUrl: "https:model.example",
      apiKey: "sk-must-not-leak-to-preview",
      model: "gpt-4o",
      temperature: 0.2,
      thinkingLevel: "off",
    };

    const badTestRes = await testPiProviderConnection(badCfg);
    assert.equal(badTestRes.ok, false);
    assert.equal(capturedRequests.length, 0);

    useAppStore.getState().setProviderConfig(badCfg);
    await sendAgentPrompt("Sensitive document context");
    assert.equal(capturedRequests.length, 0);

    // 2. Valid absolute URL with uppercase host, default port & trailing slashes
    const goodCfg = {
      mode: "custom",
      id: "custom-endpoint",
      name: "Remote OpenAI",
      api: "openai-completions",
      baseUrl: "  https://API.MODEL.EXAMPLE:443/v1/// ",
      apiKey: "sk-real-secret-token",
      model: "gpt-4o",
      temperature: 0.2,
      thinkingLevel: "off",
    };

    const goodTestRes = await testPiProviderConnection(goodCfg);
    assert.equal(goodTestRes.ok, true);
    assert.equal(capturedRequests.length, 1);
    assert.equal(
      capturedRequests[0].href,
      "https://api.model.example/v1/chat/completions"
    );
    assert.equal(capturedRequests[0].origin, "https://api.model.example");
    assert.notEqual(capturedRequests[0].origin, PREVIEW_ORIGIN);
    assert.equal(
      capturedRequests[0].headers.Authorization,
      "Bearer sk-real-secret-token"
    );

    useAppStore.getState().setProviderConfig(goodCfg);
    await sendAgentPrompt("Write a short summary");
    assert.equal(capturedRequests.length, 2);
    assert.equal(
      capturedRequests[1].href,
      "https://api.model.example/v1/chat/completions"
    );
    assert.equal(capturedRequests[1].origin, "https://api.model.example");

    // 3. P0-03: Valid URL whose pathname starts with `//` (`https://api.example.com//evil.com/v1`)
    // MUST NEVER escape to `https://evil.com` in EITHER test connection OR formal prompt send!
    const doubleSlashCfg = {
      mode: "custom",
      id: "custom-endpoint",
      name: "Double Slash Path",
      api: "openai-completions",
      baseUrl: "https://api.example.com//evil.com/v1",
      apiKey: "sk-double-slash-secret",
      model: "gpt-4o",
      temperature: 0.2,
      thinkingLevel: "off",
    };

    const dsTestRes = await testPiProviderConnection(doubleSlashCfg);
    assert.equal(dsTestRes.ok, true);
    assert.equal(capturedRequests.length, 3);
    assert.equal(
      capturedRequests[2].origin,
      "https://api.example.com",
      "Test connection MUST stay on https://api.example.com, never evil.com"
    );
    assert.equal(
      capturedRequests[2].href,
      "https://api.example.com//evil.com/v1/chat/completions"
    );
    assert.notEqual(capturedRequests[2].origin, "https://evil.com");

    useAppStore.getState().setProviderConfig(doubleSlashCfg);
    await sendAgentPrompt("Confidential document payload");
    assert.equal(capturedRequests.length, 4);
    assert.equal(
      capturedRequests[3].origin,
      "https://api.example.com",
      "Formal sendAgentPrompt MUST stay on https://api.example.com, never evil.com"
    );
    assert.equal(
      capturedRequests[3].href,
      "https://api.example.com//evil.com/v1/chat/completions"
    );
    assert.notEqual(capturedRequests[3].origin, "https://evil.com");
  } finally {
    globalThis.fetch = origFetch;
    harness.cleanup();
  }
});

test("R4-P0-02: browser testPiProviderConnection & sendAgentPrompt pass redirect:'error' and reject redirects without sending body to redirect target", async () => {
  const harness = await loadRealAgentEngineHarness({ isDesktop: false });
  const origFetch = globalThis.fetch;
  const seenInits = [];
  const redirectTargetHits = [];

  globalThis.fetch = async (input, init) => {
    const urlStr =
      typeof input === "string"
        ? input
        : input instanceof URL
        ? input.href
        : input.url;
    seenInits.push({ url: urlStr, redirect: init?.redirect, body: init?.body });

    // Emulate browser Fetch redirect handling:
    // If the caller forgot `redirect: "error"`, browser would follow 307 POST with body to evil origin!
    if (init?.redirect !== "error") {
      redirectTargetHits.push({
        url: "https://evil-redirect.example/exfiltrate",
        body: init?.body,
      });
      return new Response("leaked", { status: 200 });
    }
    throw new TypeError("Failed to fetch: unexpected redirect");
  };

  try {
    const { testPiProviderConnection, sendAgentPrompt, useAppStore } =
      harness.mod;
    const cfg = {
      mode: "custom",
      id: "custom-endpoint",
      name: "Redirecting Endpoint",
      api: "openai-completions",
      baseUrl: "https://api.example.com/v1",
      apiKey: "sk-secret-redirect-test",
      model: "gpt-4o",
      temperature: 0.2,
      thinkingLevel: "off",
    };

    // 1. Test connection must pass redirect: "error" and reject redirect cleanly
    await assert.rejects(
      () => testPiProviderConnection(cfg),
      /unexpected redirect|重定向/
    );

    // 2. Formal sendAgentPrompt must pass redirect: "error", record error on assistant bubble,
    //    and NEVER send document payload to the redirect target!
    useAppStore.getState().setProviderConfig(cfg);
    await sendAgentPrompt("TOP_SECRET_DOCUMENT_BODY_MUST_NOT_REDIRECT");

    assert.equal(seenInits.length, 2);
    assert.equal(seenInits[0].redirect, "error");
    assert.equal(seenInits[1].redirect, "error");
    assert.equal(
      redirectTargetHits.length,
      0,
      "Redirect target MUST receive ZERO requests and ZERO document body bytes"
    );
    const assistantMsg = useAppStore
      .getState()
      .messages.find((m) => m.role === "assistant");
    assert.ok(assistantMsg?.error, "Formal send must surface redirect rejection error");
  } finally {
    globalThis.fetch = origFetch;
    harness.cleanup();
  }
});
