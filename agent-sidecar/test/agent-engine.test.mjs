import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as esbuild from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..", "..");

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/**
 * Loads the REAL production `src/lib/agentEngine.ts` + `src/store/useAppStore.ts`
 * + `src/lib/providerUtils.ts` via esbuild, replacing ONLY `@tauri-apps/*` and
 * `./tauriBridge` with controllable test doubles that capture the exact event
 * listeners registered by `ensurePiSidecarWired()`.
 */
async function loadRealAgentEngineHarness({ isDesktop }) {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "onedoc-engine-test-"));
  const bridgeState = {
    isDesktop,
    instanceCounter: 0,
    sentCommands: [],
    agentEventHandlers: [],
    toolRequestHandlers: [],
    sidecarExitHandlers: [],
    startCalls: 0,
    onSendCommand: null,
  };

  globalThis.__ONEDOC_TEST_BRIDGE__ = bridgeState;

  const memoryStorage = new Map();
  globalThis.localStorage = {
    getItem(k) {
      return memoryStorage.has(k) ? memoryStorage.get(k) : null;
    },
    setItem(k, v) {
      memoryStorage.set(k, String(v));
    },
    removeItem(k) {
      memoryStorage.delete(k);
    },
    clear() {
      memoryStorage.clear();
    },
  };
  globalThis.window = {
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    location: new URL("https://preview.example/"),
  };

  const realBridgeText = fs.readFileSync(
    path.join(repoRoot, "src/lib/tauriBridge.ts"),
    "utf-8"
  );
  const overriddenNames = new Set([
    "isTauriRuntime",
    "piStartSidecar",
    "piSidecarStatus",
    "piSendCommand",
    "piStopSidecar",
    "subscribePiAgentEvent",
    "subscribePiToolRequest",
    "subscribePiSidecarExit",
    "subscribeLlmStream",
    "subscribeWorkspaceChanged",
    "subscribeWorkspaceWatchError",
  ]);
  const extraStubs = [];
  for (const match of realBridgeText.matchAll(
    /export\s+(?:async\s+)?function\s+([A-Za-z0-9_]+)/g
  )) {
    const fnName = match[1];
    if (!overriddenNames.has(fnName)) {
      extraStubs.push(`export async function ${fnName}() { return null; }`);
    }
  }

  const stubBridgeSource = `
    const st = globalThis.__ONEDOC_TEST_BRIDGE__;
    export function isTauriRuntime() { return st.isDesktop; }
    export async function piStartSidecar() {
      st.startCalls += 1;
      const instanceId = ++st.instanceCounter;
      return { running: true, instanceId, entryPath: "/mock/server.js", lastError: null };
    }
    export async function piSidecarStatus() {
      return { running: st.instanceCounter > 0, instanceId: st.instanceCounter, entryPath: "/mock/server.js", lastError: null };
    }
    export async function piSendCommand(cmd) {
      st.sentCommands.push(cmd);
      if (st.onSendCommand) {
        return await st.onSendCommand(cmd);
      }
    }
    export async function piStopSidecar() {}
    export async function subscribePiAgentEvent(handler) {
      st.agentEventHandlers.push(handler);
      return () => {};
    }
    export async function subscribePiToolRequest(handler) {
      st.toolRequestHandlers.push(handler);
      return () => {};
    }
    export async function subscribePiSidecarExit(handler) {
      st.sidecarExitHandlers.push(handler);
      return () => {};
    }
    export async function subscribeLlmStream() { return () => {}; }
    export async function subscribeWorkspaceChanged() { return () => {}; }
    export async function subscribeWorkspaceWatchError() { return () => {}; }
    ${extraStubs.join("\n")}
  `;

  const entrySource = `
    export * from ${JSON.stringify(path.join(repoRoot, "src/lib/agentEngine.ts"))};
    export { useAppStore } from ${JSON.stringify(path.join(repoRoot, "src/store/useAppStore.ts"))};
  `;

  const entryPath = path.join(tempDir, "entry.ts");
  const outPath = path.join(tempDir, "bundle.mjs");
  fs.writeFileSync(entryPath, entrySource, "utf-8");

  await esbuild.build({
    entryPoints: [entryPath],
    outfile: outPath,
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node22",
    plugins: [
      {
        name: "stub-tauri-bridge",
        setup(build) {
          build.onResolve({ filter: /tauriBridge$/ }, () => ({
            path: "virtual:tauriBridge",
            namespace: "stub",
          }));
          build.onResolve({ filter: /^@tauri-apps\// }, (args) => ({
            path: args.path,
            namespace: "stub-tauri-pkg",
          }));
          build.onLoad({ filter: /.*/, namespace: "stub" }, () => ({
            contents: stubBridgeSource,
            loader: "js",
          }));
          build.onLoad({ filter: /.*/, namespace: "stub-tauri-pkg" }, () => ({
            contents: "export async function invoke() {} export async function listen() { return () => {}; } export async function open() { return null; } export async function save() { return null; }",
            loader: "js",
          }));
        },
      },
    ],
  });

  const mod = await import(`${pathToFileURL(outPath).href}?t=${Date.now()}`);

  return {
    mod,
    bridgeState,
    emitRpcEvent(ev) {
      for (const fn of bridgeState.agentEventHandlers) fn(ev);
    },
    emitSidecarExit(ev) {
      for (const fn of bridgeState.sidecarExitHandlers) fn(ev);
    },
    cleanup() {
      delete globalThis.__ONEDOC_TEST_BRIDGE__;
      fs.rmSync(tempDir, { recursive: true, force: true });
    },
  };
}

test("B03: real browser testPiProviderConnection & sendAgentPrompt reject https:model.example and assert captured Request URL/origin", async () => {
  const harness = await loadRealAgentEngineHarness({ isDesktop: false });
  const origFetch = globalThis.fetch;
  const PREVIEW_ORIGIN = "https://preview.example";
  const capturedRequests = [];

  globalThis.fetch = async (input, init) => {
    // Emulate exact browser Fetch URL resolution against preview page origin!
    const rawUrl = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const resolved = new URL(rawUrl, `${PREVIEW_ORIGIN}/`);
    capturedRequests.push({
      rawUrl,
      href: resolved.href,
      origin: resolved.origin,
      method: init?.method ?? "GET",
      headers: init?.headers ?? {},
    });

    const ssePayload =
      `data: ${JSON.stringify({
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
    const { testPiProviderConnection, sendAgentPrompt, useAppStore } = harness.mod;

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
    assert.equal(
      capturedRequests.length,
      0,
      "Browser test connection must NEVER call fetch for https:model.example"
    );

    useAppStore.getState().setProviderConfig(badCfg);
    await sendAgentPrompt("Sensitive document context");
    assert.equal(
      capturedRequests.length,
      0,
      "Browser sendAgentPrompt must NEVER call fetch for https:model.example"
    );

    // 2. Valid absolute URL with uppercase host, default port & trailing slashes
    // MUST send to canonical normalized absolute URL with target origin (NEVER preview origin!)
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
    assert.notEqual(capturedRequests[1].origin, PREVIEW_ORIGIN);
    assert.equal(
      capturedRequests[1].headers.Authorization,
      "Bearer sk-real-secret-token"
    );
  } finally {
    globalThis.fetch = origFetch;
    harness.cleanup();
  }
});

test("M06: sidecar disconnect rejects pending RPC with unknown_disconnected, reconciles real state, and deleteAgentSession waits for ACK", async () => {
  const harness = await loadRealAgentEngineHarness({ isDesktop: true });
  try {
    const {
      ensurePiSidecarWired,
      setPiProviderApiKey,
      deleteAgentSession,
      RpcCommandError,
      useAppStore,
    } = harness.mod;

    // Auto-ACK initial configure during wiring
    harness.bridgeState.onSendCommand = (cmd) => {
      if (cmd.type === "configure" && cmd.requestId) {
        queueMicrotask(() => {
          harness.emitRpcEvent({
            type: "command_result",
            requestId: cmd.requestId,
            command: "configure",
            ok: true,
          });
        });
      }
    };

    await ensurePiSidecarWired();
    assert.equal(harness.bridgeState.instanceCounter, 1);

    // 1. Sidecar disconnects while set_api_key is in-flight -> immediate unknown_disconnected + state re-query
    harness.bridgeState.sentCommands.length = 0;
    harness.bridgeState.onSendCommand = () => {}; // Hold ACK
    const setKeyPromise = setPiProviderApiKey("deepseek", "sk-in-flight");

    // Wait a tick for command to be dispatched
    await new Promise((r) => setTimeout(r, 15));
    assert.ok(
      harness.bridgeState.sentCommands.some(
        (c) => c.type === "set_api_key" && typeof c.requestId === "string"
      )
    );

    const startedAt = Date.now();
    harness.emitSidecarExit({
      instanceId: 1,
      reason: "Sidecar stdout EOF（连接已断开）",
      lastError: "simulated crash",
    });

    await assert.rejects(
      () => setKeyPromise,
      (err) => {
        assert.ok(err instanceof RpcCommandError);
        assert.equal(err.outcome, "unknown_disconnected");
        assert.equal(err.command, "set_api_key");
        assert.equal(err.instanceId, 1);
        return true;
      }
    );
    assert.ok(
      Date.now() - startedAt < 2000,
      "Pending RPC must reject immediately on sidecar exit, not wait for 15s timeout"
    );

    // Reconciliation must restart sidecar (instance #2) and re-query real providers_catalog
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(harness.bridgeState.instanceCounter, 2);
    assert.ok(
      harness.bridgeState.sentCommands.some((c) => c.type === "list_providers"),
      "Must re-query real provider catalog after unknown disconnect outcome"
    );

    // 2. Commit vs catalog refresh failure: committed=true, catalogRefreshed=false resolves & triggers refresh
    harness.bridgeState.sentCommands.length = 0;
    harness.bridgeState.onSendCommand = (cmd) => {
      if (cmd.type === "set_api_key" && cmd.requestId) {
        queueMicrotask(() => {
          harness.emitRpcEvent({
            type: "command_result",
            requestId: cmd.requestId,
            command: "set_api_key",
            ok: true,
            data: {
              providerId: "deepseek",
              cleared: false,
              committed: true,
              catalogRefreshed: false,
              catalogError: "catalog probe timeout",
            },
          });
        });
      } else if (cmd.type === "list_providers" && cmd.requestId) {
        queueMicrotask(() => {
          harness.emitRpcEvent({
            type: "command_result",
            requestId: cmd.requestId,
            command: "list_providers",
            ok: true,
          });
        });
      }
    };
    const committedPartial = await setPiProviderApiKey("deepseek", "sk-ok");
    assert.equal(committedPartial.committed, true);
    assert.equal(committedPartial.catalogRefreshed, false);
    await new Promise((r) => setTimeout(r, 20));
    assert.ok(
      harness.bridgeState.sentCommands.some((c) => c.type === "list_providers")
    );

    // 3. Malformed ACK (non-boolean ok) must reject waiter
    harness.bridgeState.onSendCommand = (cmd) => {
      if (cmd.type === "set_api_key" && cmd.requestId) {
        queueMicrotask(() => {
          harness.emitRpcEvent({
            type: "command_result",
            requestId: cmd.requestId,
            command: "set_api_key",
            ok: "not-a-boolean",
          });
        });
      }
    };
    await assert.rejects(
      () => setPiProviderApiKey("deepseek", "sk-bad-ack"),
      /无效的 command_result ACK/
    );

    // 4. deleteAgentSession: failed backend ACK MUST preserve active session & UI messages!
    const store = useAppStore.getState();
    store.setActiveSessionId("sess-active-1");
    store.setMessages([
      {
        id: "m1",
        role: "user",
        content: "Important unsaved conversation",
        timestamp: new Date().toISOString(),
      },
    ]);

    harness.bridgeState.onSendCommand = (cmd) => {
      if (cmd.type === "delete_session" && cmd.requestId) {
        queueMicrotask(() => {
          harness.emitRpcEvent({
            type: "command_result",
            requestId: cmd.requestId,
            command: "delete_session",
            ok: false,
            error: "EACCES: cannot remove session file",
          });
        });
      }
    };

    const failDeleted = await deleteAgentSession("sess-active-1");
    assert.equal(failDeleted, false);
    assert.equal(useAppStore.getState().activeSessionId, "sess-active-1");
    assert.equal(useAppStore.getState().messages.length, 1);

    // 5. deleteAgentSession: ONLY after backend ACK ok: true does UI clear active session!
    const ackGate = deferred();
    let deleteReqId = null;
    harness.bridgeState.onSendCommand = (cmd) => {
      if (cmd.type === "delete_session" && cmd.requestId) {
        deleteReqId = cmd.requestId;
        void ackGate.promise.then(() => {
          harness.emitRpcEvent({
            type: "command_result",
            requestId: cmd.requestId,
            command: "delete_session",
            ok: true,
            data: { sessionId: "sess-active-1", deleted: true },
          });
        });
      }
    };

    const deletePromise = deleteAgentSession("sess-active-1");
    await new Promise((r) => setTimeout(r, 15));
    assert.ok(deleteReqId, "delete_session must carry requestId");
    // While ACK is still pending, UI MUST STILL preserve session & messages!
    assert.equal(useAppStore.getState().activeSessionId, "sess-active-1");
    assert.equal(useAppStore.getState().messages.length, 1);

    ackGate.resolve();
    const okDeleted = await deletePromise;
    assert.equal(okDeleted, true);
    assert.equal(useAppStore.getState().activeSessionId, null);
    assert.equal(useAppStore.getState().messages.length, 0);

    // 6. Timeout distinguishes `unknown_timeout` and triggers real state reconciliation
    const realSetTimeout = globalThis.setTimeout;
    harness.bridgeState.sentCommands.length = 0;
    harness.bridgeState.onSendCommand = () => {}; // Never ACK -> timeout
    globalThis.setTimeout = (fn, ms, ...rest) =>
      realSetTimeout(fn, ms === 15000 ? 20 : ms, ...rest);
    try {
      await assert.rejects(
        () => setPiProviderApiKey("deepseek", "sk-slow"),
        (err) => {
          assert.ok(err instanceof RpcCommandError);
          assert.equal(err.outcome, "unknown_timeout");
          assert.equal(err.command, "set_api_key");
          return true;
        }
      );
      await new Promise((r) => realSetTimeout(r, 30));
      assert.ok(
        harness.bridgeState.sentCommands.some((c) => c.type === "list_providers"),
        "Timeout on set_api_key must reconcile real provider catalog"
      );
    } finally {
      globalThis.setTimeout = realSetTimeout;
    }
  } finally {
    harness.cleanup();
  }
});

test("M07 + M08: stale OAuth completion never overwrites cancelled/superseded/manual config AND env-only config is never auto-adopted", async () => {
  const harness = await loadRealAgentEngineHarness({ isDesktop: true });
  try {
    const {
      ensurePiSidecarWired,
      startPiLogin,
      cancelPiLogin,
      syncPiProviderConfig,
      useAppStore,
    } = harness.mod;

    const autoAckConfigure = (cmd) => {
      if (cmd.type === "configure" && cmd.requestId) {
        queueMicrotask(() => {
          harness.emitRpcEvent({
            type: "command_result",
            requestId: cmd.requestId,
            command: "configure",
            ok: true,
          });
        });
      }
    };
    harness.bridgeState.onSendCommand = autoAckConfigure;

    await ensurePiSidecarWired();

    const catalog = [
      {
        id: "anthropic",
        name: "Anthropic",
        hasOAuth: true,
        oauthName: "Anthropic (Claude Pro/Max)",
        hasApiKey: true,
        oauthAuthenticated: false,
        hasStoredApiKey: false,
        hasStoredConfig: false,
        apiKeyAuthenticated: false,
        oauthModels: [
          {
            id: "claude-sonnet-4-5",
            name: "Claude Sonnet 4.5",
            api: "anthropic-messages",
            reasoning: true,
            contextWindow: 200000,
            maxTokens: 8192,
          },
        ],
        apiKeyModels: [],
      },
      {
        id: "openai-codex",
        name: "OpenAI Codex",
        hasOAuth: true,
        oauthName: "OpenAI (ChatGPT Plus/Pro)",
        hasApiKey: false,
        oauthAuthenticated: false,
        hasStoredApiKey: false,
        hasStoredConfig: false,
        apiKeyAuthenticated: false,
        oauthModels: [
          {
            id: "gpt-6-astra",
            name: "GPT-6 Astra",
            api: "openai-codex-responses",
            reasoning: true,
            contextWindow: 200000,
            maxTokens: 16384,
          },
        ],
        apiKeyModels: [],
      },
      {
        id: "google-vertex",
        name: "Google Vertex AI",
        hasOAuth: false,
        hasApiKey: true,
        oauthAuthenticated: false,
        hasStoredApiKey: false,
        hasStoredConfig: true,
        ambientAuthSource: "stored identity config",
        apiKeyAuthenticated: true,
        oauthModels: [],
        apiKeyModels: [
          {
            id: "gemini-2.5-pro",
            name: "Gemini 2.5 Pro",
            api: "google-vertex",
            reasoning: true,
            contextWindow: 1000000,
            maxTokens: 8192,
          },
        ],
      },
    ];

    // M08 check: first-launch catalog with ONLY env-only Vertex stored config must NOT auto-adopt Vertex!
    harness.bridgeState.sentCommands.length = 0;
    harness.emitRpcEvent({
      type: "providers_catalog",
      authFilePath: "/mock/auth.json",
      providers: catalog,
    });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(
      harness.bridgeState.sentCommands.filter((c) => c.type === "configure").length,
      0,
      "Env-only stored config (Vertex ADC without real API key) must NOT enter auto-adoption"
    );
    assert.notEqual(useAppStore.getState().providerConfig.id, "google-vertex");

    // Establish baseline active config C (custom Ollama)
    const manualCfgC = {
      mode: "custom",
      id: "custom-endpoint",
      name: "Manual C",
      api: "openai-completions",
      baseUrl: "http://127.0.0.1:11434/v1",
      apiKey: "",
      model: "qwen2.5:14b",
      temperature: 0.4,
      thinkingLevel: "off",
    };
    await syncPiProviderConfig(manualCfgC);
    useAppStore.getState().setProviderConfig(manualCfgC);

    // Case 1: Start login A -> cancel A -> late auth_complete(A) MUST NOT send configure or overwrite C
    harness.bridgeState.sentCommands.length = 0;
    await startPiLogin("anthropic", "Anthropic", "oauth");
    const loginA1 = useAppStore.getState().authFlow.loginId;
    await cancelPiLogin();
    harness.emitRpcEvent({
      type: "auth_complete",
      loginId: loginA1,
      providerId: "anthropic",
      credentialType: "oauth",
    });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(
      harness.bridgeState.sentCommands.filter((c) => c.type === "configure").length,
      0,
      "Cancelled login A completion must NOT send configure"
    );
    assert.equal(useAppStore.getState().providerConfig.id, "custom-endpoint");
    assert.equal(useAppStore.getState().providerConfig.model, "qwen2.5:14b");

    // Case 2: Start login A -> supersede with login B -> late auth_complete(A) MUST NOT overwrite C or B's flow
    harness.bridgeState.sentCommands.length = 0;
    await startPiLogin("anthropic", "Anthropic", "oauth");
    const loginA2 = useAppStore.getState().authFlow.loginId;
    await startPiLogin("openai-codex", "OpenAI Codex", "oauth");
    const loginB2 = useAppStore.getState().authFlow.loginId;

    harness.emitRpcEvent({
      type: "auth_complete",
      loginId: loginA2,
      providerId: "anthropic",
      credentialType: "oauth",
    });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(useAppStore.getState().authFlow.loginId, loginB2);
    assert.equal(
      harness.bridgeState.sentCommands.filter((c) => c.type === "configure").length,
      0,
      "Superseded login A completion must NOT send configure"
    );
    assert.equal(useAppStore.getState().providerConfig.id, "custom-endpoint");
    await cancelPiLogin();

    // Case 3: Start login A -> user manually activates D -> auth_complete(A) MUST NOT send configure or overwrite D
    const manualCfgD = {
      ...manualCfgC,
      name: "Manual D",
      model: "llama3.3:70b",
    };
    harness.bridgeState.sentCommands.length = 0;
    await startPiLogin("anthropic", "Anthropic", "oauth");
    const loginA3 = useAppStore.getState().authFlow.loginId;
    await syncPiProviderConfig(manualCfgD);
    useAppStore.getState().setProviderConfig(manualCfgD);

    harness.bridgeState.sentCommands.length = 0;
    harness.emitRpcEvent({
      type: "auth_complete",
      loginId: loginA3,
      providerId: "anthropic",
      credentialType: "oauth",
    });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(
      harness.bridgeState.sentCommands.filter((c) => c.type === "configure").length,
      0,
      "Login A completion after manual activation D must NOT send configure"
    );
    assert.equal(useAppStore.getState().providerConfig.model, "llama3.3:70b");
    assert.equal(useAppStore.getState().authFlow?.autoActivated, false);

    // Case 4 (Checkpoint 2): auth_complete(A) starts configure(A), and BEFORE configure(A) ACK returns,
    // user manually activates E -> delayed ACK(A) MUST NOT overwrite providerConfig with A!
    const ackGateA4 = deferred();
    harness.bridgeState.onSendCommand = (cmd) => {
      if (cmd.type === "configure" && cmd.provider === "anthropic" && cmd.requestId) {
        void ackGateA4.promise.then(() => {
          harness.emitRpcEvent({
            type: "command_result",
            requestId: cmd.requestId,
            command: "configure",
            ok: true,
          });
        });
      } else {
        autoAckConfigure(cmd);
      }
    };

    await startPiLogin("anthropic", "Anthropic", "oauth");
    const loginA4 = useAppStore.getState().authFlow.loginId;
    harness.emitRpcEvent({
      type: "auth_complete",
      loginId: loginA4,
      providerId: "anthropic",
      credentialType: "oauth",
    });
    await new Promise((r) => setTimeout(r, 15));

    // User manually activates E while configure(A) ACK is still in flight!
    const manualCfgE = {
      ...manualCfgC,
      name: "Manual E",
      model: "deepseek-r1:32b",
    };
    await syncPiProviderConfig(manualCfgE);
    useAppStore.getState().setProviderConfig(manualCfgE);

    // Now delayed ACK for login A arrives -> Checkpoint 2 MUST block overwriting providerConfig!
    ackGateA4.resolve();
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(useAppStore.getState().providerConfig.mode, "custom");
    assert.equal(useAppStore.getState().providerConfig.model, "deepseek-r1:32b");

    // Case 5 (Happy path): fresh login B completes without interference -> auto-activates cleanly
    harness.bridgeState.onSendCommand = autoAckConfigure;
    await startPiLogin("openai-codex", "OpenAI Codex", "oauth");
    const loginB5 = useAppStore.getState().authFlow.loginId;
    harness.emitRpcEvent({
      type: "auth_complete",
      loginId: loginB5,
      providerId: "openai-codex",
      credentialType: "oauth",
    });
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(useAppStore.getState().providerConfig.mode, "oauth");
    assert.equal(useAppStore.getState().providerConfig.id, "openai-codex");
    assert.equal(useAppStore.getState().providerConfig.model, "gpt-6-astra");
  } finally {
    harness.cleanup();
  }
});
