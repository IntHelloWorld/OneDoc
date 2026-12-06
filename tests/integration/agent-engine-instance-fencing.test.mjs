import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as esbuild from "esbuild";
import { FileCredentialStore } from "../../agent-sidecar/dist/credentials/index.js";
import { createSidecarRuntime } from "../../agent-sidecar/dist/server.js";
import {
  appendSessionMessages,
  listSessions,
  loadSession,
  saveSessionMeta,
} from "../../agent-sidecar/dist/sessionStore.js";
import { createChannelRegistries } from "../../agent-sidecar/dist/channelRegistries.js";
import { validateAndResolveActiveModel } from "../../agent-sidecar/dist/streamRouter.js";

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
    running: false,
    enforceExpectedInstanceId: false,
    sentCommands: [],
    sentCalls: [],
    agentEventHandlers: [],
    toolRequestHandlers: [],
    sidecarExitHandlers: [],
    unlistenCounts: {
      agentEvent: 0,
      toolRequest: 0,
      sidecarExit: 0,
    },
    failNextSubscribeSidecarExit: false,
    startCalls: 0,
    onStartSidecar: null,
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

  const tauriDir = path.join(repoRoot, "src/lib/tauri");
  const tauriApiSources = fs
    .readdirSync(tauriDir)
    .filter((f) => f.endsWith(".ts"))
    .map((f) => fs.readFileSync(path.join(tauriDir, f), "utf-8"))
    .join("\n");
  const overriddenNames = new Set([
    "isTauriRuntime",
    "piStartSidecar",
    "piSidecarStatus",
    "piSendCommand",
    "piStopSidecar",
    "subscribePiAgentEvent",
    "subscribePiToolRequest",
    "subscribePiSidecarExit",
    "subscribeWorkspaceChanged",
    "subscribeWorkspaceWatchError",
  ]);
  const extraStubs = [];
  for (const match of tauriApiSources.matchAll(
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
      if (st.onStartSidecar) {
        return await st.onStartSidecar();
      }
      const instanceId = ++st.instanceCounter;
      st.running = true;
      return { running: true, instanceId, entryPath: "/mock/server.js" };
    }
    export async function piSidecarStatus() {
      return { running: st.running && st.instanceCounter > 0, instanceId: st.instanceCounter, entryPath: "/mock/server.js" };
    }
    export async function piSendCommand(cmd, expectedInstanceId) {
      st.sentCalls.push({ cmd, expectedInstanceId: expectedInstanceId ?? null });
      if (
        st.enforceExpectedInstanceId &&
        typeof expectedInstanceId === "number" &&
        (!st.running || st.instanceCounter !== expectedInstanceId)
      ) {
        throw new Error(
          "[SIDECAR_INSTANCE_MISMATCH] 期望 Sidecar 实例 #" +
            expectedInstanceId +
            "，但当前实例为 #" +
            st.instanceCounter +
            " (running=" +
            st.running +
            ")"
        );
      }
      st.sentCommands.push(cmd);
      if (st.onSendCommand) {
        const res = await st.onSendCommand(cmd, expectedInstanceId ?? null);
        if (typeof res === "number") return res;
      }
      return st.instanceCounter;
    }
    export async function piStopSidecar() {}
    export async function subscribePiAgentEvent(handler) {
      st.agentEventHandlers.push(handler);
      return () => {
        st.unlistenCounts.agentEvent += 1;
        const idx = st.agentEventHandlers.indexOf(handler);
        if (idx !== -1) st.agentEventHandlers.splice(idx, 1);
      };
    }
    export async function subscribePiToolRequest(handler) {
      st.toolRequestHandlers.push(handler);
      return () => {
        st.unlistenCounts.toolRequest += 1;
        const idx = st.toolRequestHandlers.indexOf(handler);
        if (idx !== -1) st.toolRequestHandlers.splice(idx, 1);
      };
    }
    export async function subscribePiSidecarExit(handler) {
      if (st.failNextSubscribeSidecarExit) {
        st.failNextSubscribeSidecarExit = false;
        throw new Error("Simulated subscribePiSidecarExit failure");
      }
      st.sidecarExitHandlers.push(handler);
      return () => {
        st.unlistenCounts.sidecarExit += 1;
        const idx = st.sidecarExitHandlers.indexOf(handler);
        if (idx !== -1) st.sidecarExitHandlers.splice(idx, 1);
      };
    }
    export async function subscribeWorkspaceChanged() { return () => {}; }
    export async function subscribeWorkspaceWatchError() { return () => {}; }
    ${extraStubs.join("\n")}
  `;

  const entrySource = `
    export * from ${JSON.stringify(path.join(repoRoot, "src/lib/agent/index.ts"))};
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
          build.onResolve({ filter: /^@onedoc\/agent-protocol$/ }, () => ({
            path: path.join(repoRoot, "agent-sidecar/src/protocol/index.ts"),
          }));
          build.onResolve({ filter: /^\./ }, (args) => {
            if (!args.resolveDir) return null;
            const resolved = path.resolve(args.resolveDir, args.path);
            const relToTauri = path.relative(tauriDir, resolved);
            if (
              relToTauri === "" ||
              (!relToTauri.startsWith("..") && !path.isAbsolute(relToTauri))
            ) {
              return {
                path: "virtual:tauri",
                namespace: "stub",
              };
            }
            return null;
          });
          build.onResolve({ filter: /^@tauri-apps\// }, (args) => ({
            path: args.path,
            namespace: "stub-tauri-pkg",
          }));
          build.onLoad({ filter: /.*/, namespace: "stub" }, () => ({
            contents: stubBridgeSource,
            loader: "js",
          }));
          build.onLoad({ filter: /.*/, namespace: "stub-tauri-pkg" }, () => ({
            contents:
              "export async function invoke() {} export async function listen() { return () => {}; } export async function open() { return null; } export async function save() { return null; } export function getCurrentWindow() { return { minimize: async () => {}, toggleMaximize: async () => {}, close: async () => {}, isMaximized: async () => false, onResized: async () => () => {} }; }",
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
      for (const fn of [...bridgeState.agentEventHandlers]) fn(ev);
    },
    emitToolRequest(req) {
      return Promise.all(
        [...bridgeState.toolRequestHandlers].map((fn) => fn(req))
      );
    },
    emitSidecarExit(ev) {
      for (const fn of [...bridgeState.sidecarExitHandlers]) fn(ev);
    },
    cleanup() {
      delete globalThis.__ONEDOC_TEST_BRIDGE__;
      fs.rmSync(tempDir, { recursive: true, force: true });
    },
  };
}

function makeConfigureAckData(cmd) {
  return {
    mode: cmd.mode,
    provider: cmd.provider,
    model: cmd.model,
    api: cmd.api,
    configRevision: typeof cmd.configRevision === "number" ? cmd.configRevision : 0,
  };
}

function makeGetStateAckData(overrides = {}) {
  const rev =
    typeof overrides.configRevision === "number" ? overrides.configRevision : 0;
  return {
    sessionId: "sess-initial",
    isStreaming: false,
    messageCount: 0,
    tools: [],
    config: {
      mode: "custom",
      provider: "custom-endpoint",
      api: "openai-completions",
      baseUrl: "http://127.0.0.1:11434/v1",
      model: "qwen2.5:14b",
      temperature: 0.4,
      thinkingLevel: "off",
      hasApiKey: false,
    },
    configRevision: rev,
    maxSeenConfigRevision: rev,
    ...overrides,
  };
}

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

test("P1-06: strict instanceId isolation (stale state, stale tool request, stale exit, and listener rollback)", async () => {
  const harness = await loadRealAgentEngineHarness({ isDesktop: true });
  try {
    const {
      ensurePiSidecarWired,
      sendAgentPrompt,
      useAppStore,
    } = harness.mod;

    // 1. Partial listener wiring failure MUST roll back already-registered listeners!
    harness.bridgeState.failNextSubscribeSidecarExit = true;
    await assert.rejects(
      () => ensurePiSidecarWired(),
      /Simulated subscribePiSidecarExit failure/
    );
    assert.equal(
      harness.bridgeState.unlistenCounts.toolRequest,
      1,
      "subscribePiToolRequest listener must be rolled back on partial failure"
    );
    assert.equal(
      harness.bridgeState.unlistenCounts.agentEvent,
      1,
      "subscribePiAgentEvent listener must be rolled back on partial failure"
    );
    assert.equal(harness.bridgeState.toolRequestHandlers.length, 0);
    assert.equal(harness.bridgeState.agentEventHandlers.length, 0);
    assert.equal(harness.bridgeState.sidecarExitHandlers.length, 0);

    // Retry succeeds cleanly with exactly 1 listener per channel
    let lastConfiguredAck = { mode: "custom", model: "qwen2.5:14b" };
    harness.bridgeState.onSendCommand = (cmd) => {
      if (cmd.type === "get_state" && cmd.requestId) {
        queueMicrotask(() => {
          harness.emitRpcEvent({
            type: "command_result",
            instanceId: harness.bridgeState.instanceCounter,
            requestId: cmd.requestId,
            command: "get_state",
            ok: true,
            data: makeGetStateAckData(),
          });
        });
      } else if (cmd.type === "configure" && cmd.requestId) {
        lastConfiguredAck = { mode: cmd.mode, model: cmd.model };
        queueMicrotask(() => {
          harness.emitRpcEvent({
            type: "command_result",
            instanceId: harness.bridgeState.instanceCounter,
            requestId: cmd.requestId,
            command: "configure",
            ok: true,
            data: makeConfigureAckData(cmd),
          });
        });
      } else if (cmd.type === "prompt" && cmd.requestId) {
        queueMicrotask(() => {
          harness.emitRpcEvent({
            type: "command_result",
            instanceId: harness.bridgeState.instanceCounter,
            requestId: cmd.requestId,
            command: "prompt",
            ok: true,
            data: {
              started: true,
              configRevision:
                typeof cmd.expectedConfigRevision === "number"
                  ? cmd.expectedConfigRevision
                  : 0,
              sessionId: "sess-instance-2",
              model: lastConfiguredAck.model,
              mode: lastConfiguredAck.mode,
            },
          });
        });
      }
      return harness.bridgeState.instanceCounter;
    };

    await ensurePiSidecarWired();
    assert.equal(harness.bridgeState.instanceCounter, 1);
    assert.equal(harness.bridgeState.toolRequestHandlers.length, 1);
    assert.equal(harness.bridgeState.agentEventHandlers.length, 1);
    assert.equal(harness.bridgeState.sidecarExitHandlers.length, 1);

    // 2. Accept instance #2 state -> receive stale instance #1 state -> MUST BE IGNORED!
    harness.emitRpcEvent({
      type: "state",
      instanceId: 2,
      sidecarInstanceId: 2,
      sessionId: "sess-instance-2",
      isStreaming: false,
      messageCount: 0,
      tools: [],
      config: {
        mode: "custom",
        provider: "custom-endpoint",
        api: "openai-completions",
        baseUrl: "http://127.0.0.1:11434/v1",
        model: "qwen2.5:14b",
        temperature: 0.4,
        thinkingLevel: "off",
        hasApiKey: false,
      },
    });
    assert.equal(useAppStore.getState().piSidecarStatus.instanceId, 2);
    assert.equal(useAppStore.getState().activeSessionId, "sess-instance-2");

    harness.emitRpcEvent({
      type: "state",
      instanceId: 1,
      sidecarInstanceId: 1,
      sessionId: "sess-stale-instance-1",
      isStreaming: false,
      messageCount: 0,
      tools: [],
      config: {},
    });
    assert.equal(
      useAppStore.getState().activeSessionId,
      "sess-instance-2",
      "Stale instance #1 state must NEVER overwrite instance #2 activeSessionId"
    );

    // 3. Stale instance #1 tool_call_request MUST be ignored (no tool_call_result sent!)
    harness.bridgeState.sentCommands.length = 0;
    await harness.emitToolRequest({
      callId: "stale-call-1",
      name: "od_tree",
      args: {},
      instanceId: 1,
      sidecarInstanceId: 1,
    });
    assert.equal(
      harness.bridgeState.sentCommands.filter(
        (c) => c.type === "tool_call_result"
      ).length,
      0,
      "Stale instance #1 tool_call_request must NOT be executed or answered"
    );

    // 4. Start active assistant stream on instance #2 -> receive late exit from instance #1 ->
    //    instance #2 stream MUST remain running untouched!
    harness.bridgeState.instanceCounter = 2;
    useAppStore.getState().setProviderConfig({
      mode: "custom",
      id: "custom-endpoint",
      name: "Local",
      api: "openai-completions",
      baseUrl: "http://127.0.0.1:11434/v1",
      apiKey: "",
      model: "qwen2.5:14b",
      temperature: 0.4,
      thinkingLevel: "off",
    });

    await sendAgentPrompt("Continue streaming on instance 2");
    assert.equal(useAppStore.getState().isAgentRunning, true);
    const activeAssistant = useAppStore
      .getState()
      .messages.find((m) => m.role === "assistant" && m.isStreaming);
    assert.ok(activeAssistant);

    // Emit late exit for old instance #1
    harness.emitSidecarExit({
      instanceId: 1,
      reason: "late EOF from old instance 1",
      lastError: null,
    });

    assert.equal(
      useAppStore.getState().isAgentRunning,
      true,
      "Old instance #1 exit must NOT terminate instance #2 active stream"
    );
    assert.equal(useAppStore.getState().piSidecarStatus.running, true);
    const stillStreaming = useAppStore
      .getState()
      .messages.find((m) => m.id === activeAssistant.id);
    assert.equal(stillStreaming?.isStreaming, true);
    assert.equal(stillStreaming?.error, undefined);
  } finally {
    harness.cleanup();
  }
});

test("P1-07: real server delete_session event order (state(newId) -> sessions_list -> ACK) clears UI, prevents streaming re-create, and preserves manual 3rd session switch", async () => {
  const harness = await loadRealAgentEngineHarness({ isDesktop: true });
  const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), "onedoc-p107-ws-"));
  const authDir = fs.mkdtempSync(path.join(os.tmpdir(), "onedoc-p107-auth-"));
  const authPath = path.join(authDir, "auth.json");
  try {
    const {
      ensurePiSidecarWired,
      loadAgentSession,
      deleteAgentSession,
      sendAgentPrompt,
      useAppStore,
    } = harness.mod;

    // Seed two real persisted sessions on disk
    const seedSession = (sid, text) => {
      appendSessionMessages(wsDir, sid, [
        { role: "user", content: text, timestamp: Date.now() - 1000 },
        {
          role: "assistant",
          content: [{ type: "text", text: `Reply for ${sid}` }],
          api: "openai-completions",
          provider: "custom-endpoint",
          model: "qwen2.5:14b",
          usage: {
            input: 5,
            output: 5,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 10,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
          },
          stopReason: "stop",
          timestamp: Date.now(),
        },
      ]);
      saveSessionMeta(wsDir, {
        sessionId: sid,
        docKey: "doc-1.od",
        title: text,
        updatedAt: new Date().toISOString(),
        messageCount: 2,
        preview: `Reply for ${sid}`,
      });
    };
    seedSession("sess-live-1", "Original live session message");
    seedSession("sess-third-3", "Third session content");

    // Create a streaming stub that stays open until truly aborted via AbortSignal
    const streamStarted = deferred();
    const abortableStreamFn = (_model, _context, options) => {
      streamStarted.resolve();
      let resolveResult;
      const resultPromise = new Promise((res) => {
        resolveResult = res;
      });
      return {
        async *[Symbol.asyncIterator]() {
          yield {
            type: "start",
            partial: {
              role: "assistant",
              content: [{ type: "text", text: "" }],
              api: "openai-completions",
              provider: "custom-endpoint",
              model: "qwen2.5:14b",
              usage: {
                input: 0,
                output: 0,
                cacheRead: 0,
                cacheWrite: 0,
                totalTokens: 0,
                cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
              },
              stopReason: "stop",
              timestamp: Date.now(),
            },
          };
          // Stay streaming until server delete_session calls agent.abort()!
          await new Promise((resolve) => {
            if (options?.signal?.aborted) {
              resolve();
              return;
            }
            const timer = setTimeout(resolve, 5000);
            options?.signal?.addEventListener(
              "abort",
              () => {
                clearTimeout(timer);
                resolve();
              },
              { once: true }
            );
          });
          const abortedMsg = {
            role: "assistant",
            content: [{ type: "text", text: "partial before delete" }],
            api: "openai-completions",
            provider: "custom-endpoint",
            model: "qwen2.5:14b",
            usage: {
              input: 0,
              output: 0,
              cacheRead: 0,
              cacheWrite: 0,
              totalTokens: 0,
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
            },
            stopReason: "aborted",
            timestamp: Date.now(),
          };
          resolveResult(abortedMsg);
          yield { type: "error", reason: "aborted", error: abortedMsg };
        },
        result: () => resultPromise,
      };
    };

    const emittedOrder = [];
    const storeCred = new FileCredentialStore({ filePath: authPath });
    const registries = createChannelRegistries(storeCred, () => authPath);
    const runtime = createSidecarRuntime({
      registries,
      credentials: storeCred,
      streamFnFactory: () => abortableStreamFn,
      emit: (ev) => {
        emittedOrder.push(ev.type);
        harness.emitRpcEvent({
          ...ev,
          instanceId: harness.bridgeState.instanceCounter || 1,
          sidecarInstanceId: harness.bridgeState.instanceCounter || 1,
        });
      },
    });

    harness.bridgeState.onSendCommand = (cmd) => {
      void runtime.dispatchRaw(cmd);
      return harness.bridgeState.instanceCounter;
    };

    const store = useAppStore.getState();
    useAppStore.setState({ workspacePath: wsDir });
    store.setProviderConfig({
      mode: "custom",
      id: "custom-endpoint",
      name: "Local",
      api: "openai-completions",
      baseUrl: "http://127.0.0.1:11434/v1",
      apiKey: "",
      model: "qwen2.5:14b",
      temperature: 0.4,
      thinkingLevel: "off",
    });

    await ensurePiSidecarWired();

    // Load sess-live-1 -> UI shows 2 restored messages
    await loadAgentSession("sess-live-1");
    assert.equal(useAppStore.getState().activeSessionId, "sess-live-1");
    assert.equal(useAppStore.getState().messages.length, 2);

    // Start streaming inside sess-live-1
    await sendAgentPrompt("Keep streaming while deleted");
    await streamStarted.promise;
    assert.equal(useAppStore.getState().messages.length, 4);

    // Delete active streaming session -> real server emits:
    // agent_end (suppressed!) -> state(newId) -> sessions_list -> command_result(ACK)!
    emittedOrder.length = 0;
    const deleted = await deleteAgentSession("sess-live-1", false);
    assert.equal(deleted, true);

    // Verify exact production event ordering occurred: state BEFORE command_result!
    const stateIdx = emittedOrder.indexOf("state");
    const listIdx = emittedOrder.indexOf("sessions_list");
    const ackIdx = emittedOrder.indexOf("command_result");
    assert.ok(
      stateIdx !== -1 && listIdx > stateIdx && ackIdx > listIdx,
      `Expected real server order state -> sessions_list -> command_result, got: ${JSON.stringify(
        emittedOrder
      )}`
    );

    // UI messages MUST be completely cleared AND activeSessionId rotated to new ID!
    assert.equal(
      useAppStore.getState().messages.length,
      0,
      "Deleting active session under real server event order MUST clear old messages"
    );
    assert.notEqual(useAppStore.getState().activeSessionId, "sess-live-1");
    assert.ok(useAppStore.getState().activeSessionId);

    // Verify deleted session files were NOT recreated by aborted agent_end!
    assert.equal(
      loadSession(wsDir, "sess-live-1"),
      null,
      "Aborted agent_end during delete_session MUST NOT recreate deleted session files on disk"
    );

    // Part 2: Deleting sess-A while user manually switches to sess-third-3 mid-flight
    // MUST NOT clear sess-third-3's messages!
    seedSession("sess-race-a", "Will be deleted");
    await loadAgentSession("sess-race-a");
    assert.equal(useAppStore.getState().activeSessionId, "sess-race-a");
    assert.equal(useAppStore.getState().messages.length, 2);

    const holdDeleteAck = deferred();
    harness.bridgeState.onSendCommand = (cmd) => {
      if (cmd.type === "delete_session" && cmd.requestId) {
        void holdDeleteAck.promise.then(() => {
          harness.emitRpcEvent({
            type: "state",
            instanceId: harness.bridgeState.instanceCounter,
            sessionId: "sess-rotated-after-a",
            isStreaming: false,
            messageCount: 0,
            tools: [],
            config: {},
          });
          harness.emitRpcEvent({
            type: "command_result",
            instanceId: harness.bridgeState.instanceCounter,
            requestId: cmd.requestId,
            command: "delete_session",
            ok: true,
            data: {
              sessionId: "sess-race-a",
              deleted: true,
              deletedSessionId: "sess-race-a",
              nextActiveSessionId: "sess-rotated-after-a",
              sessions: [],
            },
          });
        });
      } else {
        void runtime.dispatchRaw(cmd);
      }
      return harness.bridgeState.instanceCounter;
    };

    const deleteRacePromise = deleteAgentSession("sess-race-a", false);
    await new Promise((r) => setTimeout(r, 15));

    // User manually switches to sess-third-3 BEFORE delete_session ACK arrives!
    await loadAgentSession("sess-third-3");
    assert.equal(useAppStore.getState().activeSessionId, "sess-third-3");
    assert.equal(useAppStore.getState().messages.length, 2);

    holdDeleteAck.resolve();
    const okRaceDel = await deleteRacePromise;
    assert.equal(okRaceDel, true);
    // sess-third-3 messages MUST remain 100% preserved!
    assert.equal(useAppStore.getState().messages.length, 2);
    assert.equal(
      useAppStore.getState().messages[0].content,
      "Third session content"
    );
  } finally {
    harness.cleanup();
    fs.rmSync(wsDir, { recursive: true, force: true });
    fs.rmSync(authDir, { recursive: true, force: true });
  }
});

test("M06 + P1-08: disconnect/timeout reconciliation drains ALL accumulated categories, consumes get_state config, and rejects invalid/missing ACK data without fabricating success", async () => {
  const harness = await loadRealAgentEngineHarness({ isDesktop: true });
  try {
    const {
      ensurePiSidecarWired,
      setPiProviderApiKey,
      clearPiProviderApiKey,
      syncPiProviderConfig,
      RpcCommandError,
      useAppStore,
    } = harness.mod;

    harness.bridgeState.onSendCommand = (cmd) => {
      if (cmd.type === "get_state" && cmd.requestId) {
        queueMicrotask(() => {
          harness.emitRpcEvent({
            type: "command_result",
            instanceId: harness.bridgeState.instanceCounter,
            requestId: cmd.requestId,
            command: "get_state",
            ok: true,
            data: makeGetStateAckData(),
          });
        });
      } else if (cmd.type === "configure" && cmd.requestId) {
        queueMicrotask(() => {
          harness.emitRpcEvent({
            type: "command_result",
            instanceId: harness.bridgeState.instanceCounter,
            requestId: cmd.requestId,
            command: "configure",
            ok: true,
            data: makeConfigureAckData(cmd),
          });
        });
      }
      return harness.bridgeState.instanceCounter;
    };

    await ensurePiSidecarWired();
    assert.equal(harness.bridgeState.instanceCounter, 1);

    // 1. P1-08: Missing `data` on ok: true ACK MUST reject with unknown_invalid_ack
    //    and NEVER synthesize `{ committed: true, catalogRefreshed: true }`!
    harness.bridgeState.sentCommands.length = 0;
    harness.bridgeState.onSendCommand = (cmd) => {
      if (
        (cmd.type === "set_api_key" || cmd.type === "clear_api_key") &&
        cmd.requestId
      ) {
        queueMicrotask(() => {
          harness.emitRpcEvent({
            type: "command_result",
            instanceId: harness.bridgeState.instanceCounter,
            requestId: cmd.requestId,
            command: cmd.type,
            ok: true,
            // Intentionally omit `data`!
          });
        });
      } else if (cmd.type === "list_providers" && cmd.requestId) {
        queueMicrotask(() => {
          harness.emitRpcEvent({
            type: "command_result",
            instanceId: harness.bridgeState.instanceCounter,
            requestId: cmd.requestId,
            command: "list_providers",
            ok: true,
            data: { authFilePath: "/mock/auth.json", providerCount: 1 },
          });
        });
      }
      return harness.bridgeState.instanceCounter;
    };

    await assert.rejects(
      () => setPiProviderApiKey("deepseek", "sk-no-data-ack"),
      (err) => {
        assert.ok(err instanceof RpcCommandError);
        assert.equal(err.outcome, "unknown_invalid_ack");
        assert.equal(err.command, "set_api_key");
        return true;
      }
    );

    await assert.rejects(
      () => clearPiProviderApiKey("deepseek"),
      (err) => {
        assert.ok(err instanceof RpcCommandError);
        assert.equal(err.outcome, "unknown_invalid_ack");
        assert.equal(err.command, "clear_api_key");
        return true;
      }
    );
    // Let the background reconcile triggered by invalid ACK drain cleanly before Part 2
    await new Promise((r) => setTimeout(r, 30));

    // 2. P1-08: Accumulating reconcile queue MUST NOT drop a second category ("state")
    //    arriving while the first reconcile ("providers") is already in-flight, AND
    //    MUST consume `get_state`'s `config` to update frontend `providerConfig`!
    const holdFirstListProviders = deferred();
    const listProvidersStarted = deferred();
    let getStateObserved = false;

    harness.bridgeState.sentCommands.length = 0;
    harness.bridgeState.onSendCommand = (cmd) => {
      if (cmd.type === "set_api_key" || cmd.type === "configure") {
        // Hold original ACKs so timeout / disconnect fires
        return harness.bridgeState.instanceCounter;
      }
      if (cmd.type === "list_providers" && cmd.requestId) {
        listProvidersStarted.resolve();
        void holdFirstListProviders.promise.then(() => {
          harness.emitRpcEvent({
            type: "command_result",
            instanceId: harness.bridgeState.instanceCounter,
            requestId: cmd.requestId,
            command: "list_providers",
            ok: true,
            data: { authFilePath: "/mock/auth.json", providerCount: 1 },
          });
        });
      } else if (cmd.type === "get_state" && cmd.requestId) {
        getStateObserved = true;
        queueMicrotask(() => {
          harness.emitRpcEvent({
            type: "command_result",
            instanceId: harness.bridgeState.instanceCounter,
            requestId: cmd.requestId,
            command: "get_state",
            ok: true,
            data: {
              sessionId: "sess-reconciled-from-backend",
              isStreaming: false,
              messageCount: 0,
              tools: [],
              config: {
                mode: "custom",
                provider: "custom-endpoint",
                api: "openai-completions",
                baseUrl: "http://127.0.0.1:11434/v1",
                model: "reconciled-backend-model",
                temperature: 0.25,
                thinkingLevel: "low",
                hasApiKey: false,
              },
              configRevision: 0,
              maxSeenConfigRevision: 0,
            },
          });
        });
      }
      return harness.bridgeState.instanceCounter;
    };

    const realSetTimeout = globalThis.setTimeout;
    globalThis.setTimeout = (fn, ms, ...rest) =>
      realSetTimeout(fn, ms === 15000 ? 25 : ms, ...rest);

    try {
      // Trigger first unknown outcome ("providers") -> starts reconcile drain and pauses inside list_providers!
      const setKeyTimeoutP = setPiProviderApiKey("deepseek", "sk-timeout-1");
      await assert.rejects(
        () => setKeyTimeoutP,
        (err) => err instanceof RpcCommandError && err.outcome === "unknown_timeout"
      );
      await listProvidersStarted.promise;

      // While reconcile drain is STILL in-flight inside list_providers, trigger a SECOND unknown outcome ("configure")!
      const cfgTimeoutP = syncPiProviderConfig({
        mode: "custom",
        id: "custom-endpoint",
        name: "Local",
        api: "openai-completions",
        baseUrl: "http://127.0.0.1:11434/v1",
        apiKey: "",
        model: "pending-unknown-model",
        temperature: 0.4,
        thinkingLevel: "off",
      });
      await assert.rejects(
        () => cfgTimeoutP,
        (err) => err instanceof RpcCommandError && err.outcome === "unknown_timeout"
      );

      // Release first list_providers -> drain loop MUST now run get_state (NOT drop it!)
      holdFirstListProviders.resolve();
      await new Promise((r) => realSetTimeout(r, 60));

      assert.equal(
        getStateObserved,
        true,
        "Accumulated 'state' reconcile category arriving during in-flight 'providers' reconcile must NOT be dropped"
      );
      assert.equal(
        useAppStore.getState().providerConfig.model,
        "reconciled-backend-model",
        "Reconcile get_state MUST consume config and converge frontend providerConfig"
      );
      assert.equal(
        useAppStore.getState().activeSessionId,
        "sess-reconciled-from-backend"
      );
    } finally {
      globalThis.setTimeout = realSetTimeout;
    }
  } finally {
    harness.cleanup();
  }
});

test("P1-09: malformed test_connection keeps correlation (no global error) AND resetAgentSession / switchDocumentSession wait for ACK", async () => {
  const harness = await loadRealAgentEngineHarness({ isDesktop: true });
  const authDir = fs.mkdtempSync(path.join(os.tmpdir(), "onedoc-p109-auth-"));
  const authPath = path.join(authDir, "auth.json");
  try {
    const {
      ensurePiSidecarWired,
      resetAgentSession,
      switchDocumentSession,
      useAppStore,
    } = harness.mod;

    const observedEvents = [];
    const storeCred = new FileCredentialStore({ filePath: authPath });
    const registries = createChannelRegistries(storeCred, () => authPath);
    const runtime = createSidecarRuntime({
      registries,
      credentials: storeCred,
      emit: (ev) => {
        observedEvents.push(ev);
        harness.emitRpcEvent({
          ...ev,
          instanceId: harness.bridgeState.instanceCounter || 1,
          sidecarInstanceId: harness.bridgeState.instanceCounter || 1,
        });
      },
    });

    harness.bridgeState.onSendCommand = (cmd) => {
      void runtime.dispatchRaw(cmd);
      return harness.bridgeState.instanceCounter;
    };

    await ensurePiSidecarWired();

    // 1. Malformed test_connection with valid requestId MUST return correlated
    //    test_connection_result and NEVER emit global `error`!
    observedEvents.length = 0;
    await runtime.dispatchRaw({
      type: "test_connection",
      requestId: "conn-bad-shape-9",
      mode: "bogus-mode",
      provider: 123,
    });
    const connEv = observedEvents.find(
      (e) =>
        e.type === "test_connection_result" &&
        e.requestId === "conn-bad-shape-9"
    );
    assert.ok(connEv, "Expected correlated test_connection_result for malformed payload");
    assert.equal(connEv.ok, false);
    assert.equal(
      observedEvents.some((e) => e.type === "error"),
      false,
      "Malformed test_connection with requestId must NOT emit global error"
    );

    // 2. resetAgentSession waits for ACK: failed ACK preserves UI messages!
    const store = useAppStore.getState();
    store.setActiveSessionId("sess-keep-on-reset-fail");
    store.setMessages([
      {
        id: "m-keep",
        role: "user",
        content: "Keep me if reset fails",
        timestamp: new Date().toISOString(),
      },
    ]);

    const holdResetAck = deferred();
    harness.bridgeState.onSendCommand = (cmd) => {
      if (cmd.type === "reset" && cmd.requestId) {
        void holdResetAck.promise.then(() => {
          harness.emitRpcEvent({
            type: "command_result",
            instanceId: harness.bridgeState.instanceCounter,
            requestId: cmd.requestId,
            command: "reset",
            ok: false,
            error: "Simulated reset rejection",
          });
        });
      }
      return harness.bridgeState.instanceCounter;
    };

    const failResetP = resetAgentSession();
    await new Promise((r) => setTimeout(r, 15));
    // Before ACK arrives, messages MUST NOT be cleared yet!
    assert.equal(useAppStore.getState().messages.length, 1);
    holdResetAck.resolve();
    const failResetOk = await failResetP;
    assert.equal(failResetOk, false);
    assert.equal(useAppStore.getState().messages.length, 1);
    assert.equal(
      useAppStore.getState().activeSessionId,
      "sess-keep-on-reset-fail"
    );

    // 3. switchDocumentSession waits for ACK and reports error instead of swallowing!
    useAppStore.getState().showToast("info", "clear");
    harness.bridgeState.onSendCommand = (cmd) => {
      if (cmd.type === "reset" && cmd.requestId) {
        queueMicrotask(() => {
          harness.emitRpcEvent({
            type: "command_result",
            instanceId: harness.bridgeState.instanceCounter,
            requestId: cmd.requestId,
            command: "reset",
            ok: false,
            error: "Reset failed during doc switch",
          });
        });
      }
      return harness.bridgeState.instanceCounter;
    };
    await switchDocumentSession("doc-b.od");
    assert.equal(
      useAppStore.getState().toast?.type,
      "error",
      "switchDocumentSession failure must report error toast, not silently swallow"
    );
    assert.equal(
      useAppStore.getState().messages.length,
      1,
      "Failed doc switch reset must not silently clear messages without ACK"
    );

    // 4. Successful real server reset ACK clears messages and binds new sessionId
    harness.bridgeState.onSendCommand = (cmd) => {
      void runtime.dispatchRaw(cmd);
      return harness.bridgeState.instanceCounter;
    };
    const okReset = await resetAgentSession();
    assert.equal(okReset, true);
    assert.equal(useAppStore.getState().messages.length, 0);
    assert.ok(useAppStore.getState().activeSessionId);
    assert.notEqual(
      useAppStore.getState().activeSessionId,
      "sess-keep-on-reset-fail"
    );
  } finally {
    harness.cleanup();
    fs.rmSync(authDir, { recursive: true, force: true });
  }
});

test("M07 + M08 + P1-10: real backend slow configure(A) validation NEVER overwrites manual configure(B) in backend OR UI, AND autoActivated flips true ONLY after ACK", async () => {
  const harness = await loadRealAgentEngineHarness({ isDesktop: true });
  const authDir = fs.mkdtempSync(path.join(os.tmpdir(), "onedoc-p110-auth-"));
  const authPath = path.join(authDir, "auth.json");
  try {
    const {
      ensurePiSidecarWired,
      startPiLogin,
      cancelPiLogin,
      syncPiProviderConfig,
      useAppStore,
    } = harness.mod;

    const storeCred = new FileCredentialStore({ filePath: authPath });
    const registries = createChannelRegistries(storeCred, () => authPath);

    // Real backend validation barrier: delays ONLY real backend validation of
    // provider A (`anthropic` oauth) so manual configure(B) arrives mid-validation!
    let delayAnthropicValidation = null;
    let anthropicValidationEntered = null;

    const runtime = createSidecarRuntime({
      registries,
      credentials: storeCred,
      validateModel: async (candidateCfg) => {
        if (
          candidateCfg.mode === "oauth" &&
          candidateCfg.provider === "anthropic" &&
          delayAnthropicValidation
        ) {
          anthropicValidationEntered?.resolve();
          await delayAnthropicValidation.promise;
        }
        return validateAndResolveActiveModel(candidateCfg, registries);
      },
      emit: (ev) => {
        harness.emitRpcEvent({
          ...ev,
          instanceId: harness.bridgeState.instanceCounter || 1,
          sidecarInstanceId: harness.bridgeState.instanceCounter || 1,
        });
      },
    });

    harness.bridgeState.onSendCommand = (cmd) => {
      void runtime.dispatchRaw(cmd);
      return harness.bridgeState.instanceCounter;
    };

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
            id: registries.oauthModels.getProvider("openai-codex").getModels()[0]
              .id,
            name: "Codex Model",
            api: registries.oauthModels.getProvider("openai-codex").getModels()[0]
              .api,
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

    // M08 check: env-only Vertex stored config must NOT enter first-launch auto-adoption
    harness.bridgeState.sentCommands.length = 0;
    harness.emitRpcEvent({
      type: "providers_catalog",
      instanceId: harness.bridgeState.instanceCounter,
      authFilePath: authPath,
      providers: catalog,
    });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(
      harness.bridgeState.sentCommands.filter((c) => c.type === "configure")
        .length,
      0
    );

    // Baseline config C
    const cfgC = {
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
    await syncPiProviderConfig(cfgC);
    useAppStore.getState().setProviderConfig(cfgC);

    // P1-10 CORE INTERLEAVING TEST (delaying REAL backend validation, NOT just mock ACK!):
    // 1. Start OAuth login A (`anthropic`)
    // 2. Emit `auth_complete(A)` -> frontend sends real `configure(A)` -> backend enters slow validation!
    // 3. Verify `authFlow.autoActivated === false` BEFORE ACK!
    // 4. User manually activates custom model B (`syncPiProviderConfig(B)` + `setProviderConfig(B)`)!
    // 5. Release backend validation of A -> BOTH real backend model AND frontend UI providerConfig MUST be B!
    delayAnthropicValidation = deferred();
    anthropicValidationEntered = deferred();

    await startPiLogin("anthropic", "Anthropic", "oauth");
    const loginA = useAppStore.getState().authFlow.loginId;

    harness.emitRpcEvent({
      type: "auth_complete",
      instanceId: harness.bridgeState.instanceCounter,
      loginId: loginA,
      providerId: "anthropic",
      credentialType: "oauth",
    });

    await anthropicValidationEntered.promise;
    assert.equal(
      useAppStore.getState().authFlow?.autoActivated,
      false,
      "autoActivated MUST NOT be true before configure ACK succeeds"
    );

    const manualCfgB = {
      ...cfgC,
      name: "Manual B",
      model: "deepseek-r1:32b",
    };
    const manualBP = syncPiProviderConfig(manualCfgB).then(() => {
      useAppStore.getState().setProviderConfig(manualCfgB);
    });

    // Give manual configure(B) a tick to reach server.ts dispatchRaw while A is still validating!
    await new Promise((r) => setTimeout(r, 20));

    // Now release A's slow backend validation!
    delayAnthropicValidation.resolve();
    await manualBP;
    await new Promise((r) => setTimeout(r, 30));

    // Assert BOTH real backend state AND frontend UI state are B!
    assert.equal(
      runtime.agent.state.model.id,
      "deepseek-r1:32b",
      "Real backend agent.state.model MUST be B, never overwritten by slower configure(A)"
    );
    assert.equal(runtime.getConfig().mode, "custom");
    assert.equal(runtime.getConfig().model, "deepseek-r1:32b");
    assert.equal(useAppStore.getState().providerConfig.mode, "custom");
    assert.equal(
      useAppStore.getState().providerConfig.model,
      "deepseek-r1:32b",
      "Frontend UI providerConfig MUST be B"
    );
    assert.equal(useAppStore.getState().authFlow?.autoActivated, false);

    // Happy path: fresh login completes without interference -> autoActivated is false before ACK, true AFTER ACK!
    delayAnthropicValidation = deferred();
    anthropicValidationEntered = deferred();

    await startPiLogin("anthropic", "Anthropic", "oauth");
    const loginHappy = useAppStore.getState().authFlow.loginId;
    harness.emitRpcEvent({
      type: "auth_complete",
      instanceId: harness.bridgeState.instanceCounter,
      loginId: loginHappy,
      providerId: "anthropic",
      credentialType: "oauth",
    });
    await anthropicValidationEntered.promise;
    assert.equal(
      useAppStore.getState().authFlow?.autoActivated,
      false,
      "autoActivated must remain false while configure ACK is pending"
    );
    delayAnthropicValidation.resolve();
    await new Promise((r) => setTimeout(r, 30));

    assert.equal(
      useAppStore.getState().authFlow?.autoActivated,
      true,
      "autoActivated must flip to true AFTER configure ACK succeeds"
    );
    assert.equal(runtime.agent.state.model.id, "claude-sonnet-4-5");
    assert.equal(useAppStore.getState().providerConfig.id, "anthropic");
    assert.equal(
      useAppStore.getState().providerConfig.model,
      "claude-sonnet-4-5"
    );

    // Cancelled login check still holds
    delayAnthropicValidation = null;
    await startPiLogin("openai-codex", "OpenAI Codex", "oauth");
    const loginCancel = useAppStore.getState().authFlow.loginId;
    await cancelPiLogin();
    harness.emitRpcEvent({
      type: "auth_complete",
      instanceId: harness.bridgeState.instanceCounter,
      loginId: loginCancel,
      providerId: "openai-codex",
      credentialType: "oauth",
    });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(runtime.agent.state.model.id, "claude-sonnet-4-5");
    assert.equal(useAppStore.getState().providerConfig.id, "anthropic");
  } finally {
    harness.cleanup();
    fs.rmSync(authDir, { recursive: true, force: true });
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

test("R4-P0-04: instance A exit between configure ACK and prompt rejects prompt BEFORE stdin write (never sends to default-configured restarted instance B)", async () => {
  const harness = await loadRealAgentEngineHarness({ isDesktop: true });
  const authDir = fs.mkdtempSync(path.join(os.tmpdir(), "onedoc-r4-p004-auth-"));
  const authPath = path.join(authDir, "auth.json");
  try {
    const { ensurePiSidecarWired, sendAgentPrompt, useAppStore } = harness.mod;
    harness.bridgeState.enforceExpectedInstanceId = true;

    const deliveredPromptsToInstanceB = [];
    let crashAfterConfigureAck = false;

    harness.bridgeState.onSendCommand = (cmd, expectedInstanceId) => {
      if (cmd.type === "get_state" && cmd.requestId) {
        queueMicrotask(() => {
          harness.emitRpcEvent({
            type: "command_result",
            instanceId: harness.bridgeState.instanceCounter,
            requestId: cmd.requestId,
            command: "get_state",
            ok: true,
            data: makeGetStateAckData(),
          });
        });
      } else if (cmd.type === "configure" && cmd.requestId) {
        queueMicrotask(() => {
          harness.emitRpcEvent({
            type: "command_result",
            instanceId: harness.bridgeState.instanceCounter,
            requestId: cmd.requestId,
            command: "configure",
            ok: true,
            data: makeConfigureAckData(cmd),
          });
          if (crashAfterConfigureAck) {
            crashAfterConfigureAck = false;
            // Instance A exits IMMEDIATELY after configure ACK, BEFORE prompt is written!
            harness.bridgeState.running = false;
          }
        });
      } else if (cmd.type === "prompt") {
        if (harness.bridgeState.instanceCounter !== 1) {
          deliveredPromptsToInstanceB.push({ cmd, expectedInstanceId });
        }
      }
      return harness.bridgeState.instanceCounter;
    };

    const customCfg = {
      mode: "custom",
      id: "custom-endpoint",
      name: "User Custom A",
      api: "openai-completions",
      baseUrl: "http://127.0.0.1:11434/v1",
      apiKey: "",
      model: "qwen2.5:14b",
      temperature: 0.3,
      thinkingLevel: "off",
    };
    useAppStore.getState().setProviderConfig(customCfg);
    await ensurePiSidecarWired();
    assert.equal(harness.bridgeState.instanceCounter, 1);

    // Arm crash between configure ACK and prompt write (before JS even receives pi-sidecar-exit!)
    harness.bridgeState.sentCalls.length = 0;
    harness.bridgeState.sentCommands.length = 0;
    crashAfterConfigureAck = true;

    await sendAgentPrompt("Sensitive doc prompt must NOT go to restarted B");

    const promptAttempt = harness.bridgeState.sentCalls.find(
      (c) => c.cmd.type === "prompt"
    );
    assert.ok(promptAttempt, "Expected prompt send attempt bound to instance #1");
    assert.equal(
      promptAttempt.expectedInstanceId,
      1,
      "prompt MUST carry expectedInstanceId of the instance that ACKed configure"
    );
    assert.equal(
      typeof promptAttempt.cmd.expectedConfigRevision,
      "number",
      "prompt MUST bind confirmed expectedConfigRevision"
    );
    assert.equal(
      harness.bridgeState.sentCommands.filter((c) => c.type === "prompt").length,
      0,
      "prompt MUST be rejected BEFORE writing stdin when instance #1 has exited"
    );
    assert.equal(
      deliveredPromptsToInstanceB.length,
      0,
      "Restarted default-configured instance B MUST receive 0 prompts"
    );
    assert.equal(harness.bridgeState.startCalls, 1, "No automatic restart on prompt mismatch");
    const errMsg = useAppStore
      .getState()
      .messages.find((m) => m.role === "assistant")?.error;
    assert.match(errMsg ?? "", /SIDECAR_INSTANCE_MISMATCH/);

    // Also verify real SidecarRuntime rejects prompt when expectedConfigRevision disagrees
    const credStore = new FileCredentialStore({ filePath: authPath });
    const registries = createChannelRegistries(credStore, () => authPath);
    const rtEvents = [];
    const runtime = createSidecarRuntime({
      registries,
      credentials: credStore,
      emit: (ev) => rtEvents.push(ev),
    });
    await runtime.dispatchRaw({
      type: "configure",
      requestId: "req-r4-p004-cfg",
      configRevision: 3,
      mode: "custom",
      provider: "custom-endpoint",
      api: "openai-completions",
      baseUrl: "http://127.0.0.1:11434/v1",
      apiKey: "",
      model: "qwen2.5:14b",
      temperature: 0.3,
      thinkingLevel: "off",
    });
    assert.equal(runtime.getCommittedConfigRevision(), 3);
    await runtime.dispatchRaw({
      type: "prompt",
      requestId: "req-r4-p004-bad-prompt",
      message: "must not start",
      systemPrompt: "sys",
      expectedConfigRevision: 2,
    });
    const badPromptAck = rtEvents.find(
      (e) =>
        e.type === "command_result" &&
        e.requestId === "req-r4-p004-bad-prompt"
    );
    assert.equal(badPromptAck?.ok, false);
    assert.match(badPromptAck?.error ?? "", /CONFIG_REVISION_MISMATCH/);
    assert.equal(runtime.agent.state.isStreaming, false);
  } finally {
    harness.cleanup();
    fs.rmSync(authDir, { recursive: true, force: true });
  }
});

test("R4-P1-03: rejects late same-ID events after exit, missing-ID events, slow tool replies after restart, and bounds exit tracking", async () => {
  const harness = await loadRealAgentEngineHarness({ isDesktop: true });
  try {
    const { ensurePiSidecarWired, useAppStore } = harness.mod;
    harness.bridgeState.enforceExpectedInstanceId = true;
    harness.bridgeState.onSendCommand = (cmd) => {
      if (cmd.type === "get_state" && cmd.requestId) {
        queueMicrotask(() => {
          harness.emitRpcEvent({
            type: "command_result",
            instanceId: harness.bridgeState.instanceCounter,
            requestId: cmd.requestId,
            command: "get_state",
            ok: true,
            data: makeGetStateAckData(),
          });
        });
      } else if (cmd.type === "configure" && cmd.requestId) {
        queueMicrotask(() => {
          harness.emitRpcEvent({
            type: "command_result",
            instanceId: harness.bridgeState.instanceCounter,
            requestId: cmd.requestId,
            command: "configure",
            ok: true,
            data: makeConfigureAckData(cmd),
          });
        });
      }
      return harness.bridgeState.instanceCounter;
    };

    await ensurePiSidecarWired();
    assert.equal(harness.bridgeState.instanceCounter, 1);

    // 1. exit(1) -> late state(1) MUST NOT flip Store back to running or adopt old session!
    useAppStore.getState().setActiveSessionId("sess-before-exit");
    harness.bridgeState.running = false;
    harness.emitSidecarExit({
      instanceId: 1,
      reason: "instance 1 crashed",
      lastError: "crash",
    });
    assert.equal(useAppStore.getState().piSidecarStatus.running, false);

    harness.emitRpcEvent({
      type: "state",
      instanceId: 1,
      sidecarInstanceId: 1,
      sessionId: "sess-zombie-from-exited-1",
      isStreaming: false,
      messageCount: 0,
      tools: [],
      config: {},
    });
    assert.equal(
      useAppStore.getState().piSidecarStatus.running,
      false,
      "Late state(1) after exit(1) MUST NEVER flip Store back to running"
    );
    assert.equal(
      useAppStore.getState().activeSessionId,
      "sess-before-exit",
      "Late state(1) after exit(1) MUST NEVER overwrite activeSessionId"
    );

    // 2. Missing instanceId on state or tool_call_request MUST be rejected completely!
    harness.bridgeState.sentCommands.length = 0;
    harness.emitRpcEvent({
      type: "state",
      sessionId: "sess-missing-id",
      isStreaming: false,
      messageCount: 0,
      tools: [],
      config: {},
    });
    assert.equal(useAppStore.getState().piSidecarStatus.running, false);
    assert.equal(useAppStore.getState().activeSessionId, "sess-before-exit");

    await harness.emitToolRequest({
      callId: "call-no-id",
      name: "od_tree",
      args: {},
    });
    assert.equal(
      harness.bridgeState.sentCommands.filter(
        (c) => c.type === "tool_call_result"
      ).length,
      0,
      "Missing instanceId tool_call_request MUST be dropped"
    );

    // 3. Restart instance #2 -> slow tool request from #2 completes AFTER #2 exits and #3 starts ->
    //    tool_call_result MUST carry expectedInstanceId=2 and NEVER be delivered to instance #3!
    await ensurePiSidecarWired();
    assert.equal(harness.bridgeState.instanceCounter, 2);
    harness.bridgeState.sentCommands.length = 0;
    harness.bridgeState.sentCalls.length = 0;

    // Trigger tool request on instance #2; immediately exit #2 and start #3 before tool finishes
    const toolReqP = harness.emitToolRequest({
      callId: "slow-call-2",
      name: "od_tree",
      args: {},
      instanceId: 2,
      sidecarInstanceId: 2,
    });
    harness.bridgeState.running = false;
    harness.emitSidecarExit({ instanceId: 2, reason: "restarting to #3", lastError: null });
    await ensurePiSidecarWired();
    assert.equal(harness.bridgeState.instanceCounter, 3);
    await toolReqP;

    const toolRepliesTo3 = harness.bridgeState.sentCommands.filter(
      (c) => c.type === "tool_call_result" && c.callId === "slow-call-2"
    );
    assert.equal(
      toolRepliesTo3.length,
      0,
      "Slow tool completion from exited instance #2 MUST NEVER be delivered to restarted instance #3"
    );

    // 4. Bounded exit tracking across >64 exits: evicted #4 AND recent #80 are BOTH rejected, #81 accepted!
    for (let id = 3; id <= 80; id++) {
      harness.emitSidecarExit({ instanceId: id, reason: `exit ${id}`, lastError: null });
    }
    harness.emitRpcEvent({
      type: "state",
      instanceId: 4,
      sessionId: "sess-evicted-4",
      isStreaming: false,
      messageCount: 0,
      tools: [],
      config: {},
    });
    harness.emitRpcEvent({
      type: "state",
      instanceId: 80,
      sessionId: "sess-recent-80",
      isStreaming: false,
      messageCount: 0,
      tools: [],
      config: {},
    });
    assert.equal(useAppStore.getState().piSidecarStatus.running, false);

    harness.emitRpcEvent({
      type: "state",
      instanceId: 81,
      sessionId: "sess-live-81",
      isStreaming: false,
      messageCount: 0,
      tools: [],
      config: {},
    });
    assert.equal(useAppStore.getState().piSidecarStatus.running, true);
    assert.equal(useAppStore.getState().activeSessionId, "sess-live-81");
  } finally {
    harness.cleanup();
  }
});

test("R4-P1-04: production runtime slow configure NEVER rolls back an ACKed reset session identity", async () => {
  const authDir = fs.mkdtempSync(path.join(os.tmpdir(), "onedoc-r4-p104-auth-"));
  const authPath = path.join(authDir, "auth.json");
  try {
    const credStore = new FileCredentialStore({ filePath: authPath });
    const registries = createChannelRegistries(credStore, () => authPath);
    const validateEntered = deferred();
    const releaseValidate = deferred();
    const events = [];

    const runtime = createSidecarRuntime({
      registries,
      credentials: credStore,
      validateModel: async (cfg) => {
        if (cfg.model === "slow-model-r4") {
          validateEntered.resolve();
          await releaseValidate.promise;
        }
        return validateAndResolveActiveModel(cfg, registries);
      },
      emit: (ev) => events.push(ev),
    });

    const initialSid = runtime.getCurrentSessionId();
    assert.ok(initialSid);

    // 1. Start slow configure (even carrying stale sessionId/docKey fields!)
    const slowCfgP = runtime.dispatchRaw({
      type: "configure",
      requestId: "req-slow-cfg",
      configRevision: 1,
      mode: "custom",
      provider: "custom-endpoint",
      api: "openai-completions",
      baseUrl: "http://127.0.0.1:11434/v1",
      apiKey: "",
      model: "slow-model-r4",
      temperature: 0.3,
      thinkingLevel: "off",
      sessionId: initialSid,
      docKey: "stale-doc.od",
    });
    await validateEntered.promise;

    // 2. While configure is suspended in validation, execute reset -> new session ID succeeds!
    await runtime.dispatchRaw({
      type: "reset",
      requestId: "req-reset-new",
      sessionId: "sess-new-after-reset",
      docKey: "new-doc.od",
    });
    const resetAck = events.find(
      (e) => e.type === "command_result" && e.requestId === "req-reset-new"
    );
    assert.equal(resetAck?.ok, true);
    assert.equal(runtime.getCurrentSessionId(), "sess-new-after-reset");

    // 3. Release suspended configure -> active session ID & docKey MUST remain "sess-new-after-reset" / "new-doc.od"!
    releaseValidate.resolve();
    await slowCfgP;

    assert.equal(
      runtime.getCurrentSessionId(),
      "sess-new-after-reset",
      "configure MUST NEVER revert an already-ACKed reset sessionId"
    );
    assert.equal(runtime.agent.sessionId, "sess-new-after-reset");
    assert.equal(runtime.getConfig().sessionId, "sess-new-after-reset");
    assert.equal(runtime.getConfig().docKey, "new-doc.od");
    assert.equal(runtime.getConfig().model, "slow-model-r4");
  } finally {
    fs.rmSync(authDir, { recursive: true, force: true });
  }
});

test("R4-P1-05: double-success interleaving load(old) -> reset() returns true, binds reset sessionId, and leaves messages=[] (no old history)", async () => {
  const harness = await loadRealAgentEngineHarness({ isDesktop: true });
  try {
    const {
      ensurePiSidecarWired,
      loadAgentSession,
      resetAgentSession,
      useAppStore,
    } = harness.mod;

    const holdLoad = deferred();
    const holdReset = deferred();
    const loadDispatched = deferred();
    const resetDispatched = deferred();

    harness.bridgeState.onSendCommand = (cmd) => {
      const inst = harness.bridgeState.instanceCounter;
      if (cmd.type === "get_state" && cmd.requestId) {
        queueMicrotask(() => {
          harness.emitRpcEvent({
            type: "command_result",
            instanceId: inst,
            requestId: cmd.requestId,
            command: "get_state",
            ok: true,
            data: makeGetStateAckData(),
          });
        });
      } else if (cmd.type === "configure" && cmd.requestId) {
        queueMicrotask(() => {
          harness.emitRpcEvent({
            type: "command_result",
            instanceId: inst,
            requestId: cmd.requestId,
            command: "configure",
            ok: true,
            data: makeConfigureAckData(cmd),
          });
        });
      } else if (cmd.type === "load_session" && cmd.requestId) {
        loadDispatched.resolve(cmd);
        void holdLoad.promise.then(() => {
          harness.emitRpcEvent({
            type: "session_loaded",
            instanceId: inst,
            requestId: cmd.requestId,
            sessionId: cmd.sessionId,
            docKey: "doc-old.od",
            messages: [
              {
                id: "old-1",
                role: "user",
                content: "old history",
                timestamp: new Date().toISOString(),
              },
            ],
          });
          harness.emitRpcEvent({
            type: "state",
            instanceId: inst,
            sessionId: cmd.sessionId,
            isStreaming: false,
            messageCount: 1,
            tools: [],
            config: makeGetStateAckData().config,
            configRevision: 1,
          });
          harness.emitRpcEvent({
            type: "command_result",
            instanceId: inst,
            requestId: cmd.requestId,
            command: "load_session",
            ok: true,
            data: { sessionId: cmd.sessionId, docKey: "doc-old.od" },
          });
        });
      } else if (cmd.type === "reset" && cmd.requestId) {
        resetDispatched.resolve(cmd);
        void holdReset.promise.then(() => {
          harness.emitRpcEvent({
            type: "state",
            instanceId: inst,
            sessionId: "sess-reset-new-id",
            isStreaming: false,
            messageCount: 0,
            tools: [],
            config: makeGetStateAckData().config,
            configRevision: 1,
          });
          harness.emitRpcEvent({
            type: "command_result",
            instanceId: inst,
            requestId: cmd.requestId,
            command: "reset",
            ok: true,
            data: { sessionId: "sess-reset-new-id", docKey: cmd.docKey ?? null },
          });
        });
      }
      return inst;
    };

    useAppStore.setState({ workspacePath: "/mock/ws" });
    await ensurePiSidecarWired();

    // 1. User initiates load(old) (gen 1)
    const loadP = loadAgentSession("sess-old");
    await loadDispatched.promise;

    // 2. Before load completes, user initiates reset() (gen 2)
    const resetP = resetAgentSession();
    await resetDispatched.promise;

    // 3. Backend completes load(old) FIRST (both session_loaded + ok ACK)
    holdLoad.resolve();
    await loadP;

    // 4. Backend completes reset() SECOND (ok ACK)
    holdReset.resolve();
    const resetOk = await resetP;

    assert.equal(resetOk, true, "resetAgentSession() must return true");
    assert.equal(
      useAppStore.getState().activeSessionId,
      "sess-reset-new-id",
      "Active session ID must be the reset's new ID"
    );
    assert.deepEqual(
      useAppStore.getState().messages,
      [],
      "Messages must be empty [] and MUST NOT retain 'old history' from superseded load_session"
    );
  } finally {
    harness.cleanup();
  }
});

test("R4-P1-06: listSessions throws on readdirSync error, refreshAgentSessions awaits execution, and lost delete ACK reconciles cleanly with unfiltered list", async () => {
  // 1. listSessions MUST throw on non-ENOENT readdirSync errors (never return [])
  const badWsDir = fs.mkdtempSync(path.join(os.tmpdir(), "onedoc-r4-p106-badws-"));
  try {
    fs.mkdirSync(path.join(badWsDir, ".onedoc"), { recursive: true });
    // Put a regular file where `.onedoc/sessions` directory should be -> ENOTDIR!
    fs.writeFileSync(path.join(badWsDir, ".onedoc", "sessions"), "not-a-dir", "utf-8");
    assert.throws(
      () => listSessions(badWsDir),
      /读取会话目录失败/,
      "Non-ENOENT readdirSync error (ENOTDIR) must throw instead of returning []"
    );

    const eaccesFs = {
      ...fs,
      readdirSync: () => {
        const err = new Error("EACCES: permission denied");
        err.code = "EACCES";
        throw err;
      },
    };
    assert.throws(
      () => listSessions(badWsDir, null, eaccesFs),
      /读取会话目录失败/,
      "EACCES readdirSync error must throw instead of returning []"
    );

    // ENOENT (non-existent sessions directory) still returns [] cleanly
    const cleanWsDir = fs.mkdtempSync(path.join(os.tmpdir(), "onedoc-r4-p106-emptyws-"));
    try {
      assert.deepEqual(listSessions(cleanWsDir), []);
    } finally {
      fs.rmSync(cleanWsDir, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(badWsDir, { recursive: true, force: true });
  }

  // 2. refreshAgentSessions awaits real execution ACK, and lost delete ACK reconciles
  //    ONLY via successful unfiltered list_sessions (preserving pending delete on read error!)
  const harness = await loadRealAgentEngineHarness({ isDesktop: true });
  try {
    const {
      ensurePiSidecarWired,
      refreshAgentSessions,
      deleteAgentSession,
      useAppStore,
    } = harness.mod;

    let refreshAckGate = null;
    let failReconcileListOnce = false;
    const listRequests = [];

    harness.bridgeState.onSendCommand = (cmd) => {
      const inst = harness.bridgeState.instanceCounter;
      if (cmd.type === "get_state" && cmd.requestId) {
        queueMicrotask(() => {
          harness.emitRpcEvent({
            type: "command_result",
            instanceId: inst,
            requestId: cmd.requestId,
            command: "get_state",
            ok: true,
            data: makeGetStateAckData({ sessionId: "sess-rotated-after-lost-ack" }),
          });
        });
      } else if (cmd.type === "configure" && cmd.requestId) {
        queueMicrotask(() => {
          harness.emitRpcEvent({
            type: "command_result",
            instanceId: inst,
            requestId: cmd.requestId,
            command: "configure",
            ok: true,
            data: makeConfigureAckData(cmd),
          });
        });
      } else if (cmd.type === "list_sessions" && cmd.requestId) {
        listRequests.push(cmd);
        const respond = () => {
          if (failReconcileListOnce) {
            failReconcileListOnce = false;
            harness.emitRpcEvent({
              type: "command_result",
              instanceId: inst,
              requestId: cmd.requestId,
              command: "list_sessions",
              ok: false,
              error: "读取会话目录失败: EACCES",
            });
            return;
          }
          harness.emitRpcEvent({
            type: "command_result",
            instanceId: inst,
            requestId: cmd.requestId,
            command: "list_sessions",
            ok: true,
            data: {
              sessions: [
                {
                  sessionId: "sess-other-still-exists",
                  docKey: "other.od",
                  title: "Other",
                  updatedAt: new Date().toISOString(),
                  messageCount: 1,
                  preview: "other",
                },
              ],
              unfiltered: Boolean(cmd.unfiltered),
            },
          });
        };
        if (refreshAckGate) {
          const gate = refreshAckGate;
          refreshAckGate = null;
          void gate.promise.then(respond);
        } else {
          queueMicrotask(respond);
        }
      } else if (cmd.type === "delete_session" && cmd.requestId) {
        // Simulate server committing delete + emitting state(newId), then losing ACK!
        queueMicrotask(() => {
          harness.emitRpcEvent({
            type: "state",
            instanceId: inst,
            sessionId: "sess-rotated-after-lost-ack",
            isStreaming: false,
            messageCount: 0,
            tools: [],
            config: makeGetStateAckData().config,
            configRevision: 1,
          });
        });
      }
      return inst;
    };

    useAppStore.setState({ workspacePath: "/mock/ws-r4-p106" });
    await ensurePiSidecarWired();

    // 2a. refreshAgentSessions MUST wait for real execution ACK!
    const myRefreshGate = deferred();
    refreshAckGate = myRefreshGate;
    let refreshSettled = false;
    const refreshP = refreshAgentSessions(false).then(() => {
      refreshSettled = true;
    });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(
      refreshSettled,
      false,
      "refreshAgentSessions must NOT resolve before list_sessions execution ACK"
    );
    myRefreshGate.resolve();
    await refreshP;
    assert.equal(refreshSettled, true);

    // 2b. Lost delete_session ACK after state(newId) already updated activeSessionId:
    const store = useAppStore.getState();
    store.setActiveSessionId("sess-to-delete-lost-ack");
    store.setMessages([
      {
        id: "stale-msg-1",
        role: "user",
        content: "Stale message from deleted session",
        timestamp: new Date().toISOString(),
      },
    ]);

    const realSetTimeout = globalThis.setTimeout;
    globalThis.setTimeout = (fn, ms, ...rest) =>
      realSetTimeout(fn, ms === 15000 ? 30 : ms, ...rest);

    try {
      // First reconcile attempt fails with readdirSync EACCES -> MUST preserve pending delete (do NOT clear yet!)
      failReconcileListOnce = true;
      listRequests.length = 0;
      const delRes = await deleteAgentSession("sess-to-delete-lost-ack", true);
      assert.equal(delRes, false);
      await new Promise((r) => realSetTimeout(r, 60));

      assert.ok(
        listRequests.some((c) => c.unfiltered === true && c.docKey === null),
        "Delete reconciliation MUST query authoritative unfiltered list_sessions"
      );
      assert.equal(
        useAppStore.getState().messages.length,
        1,
        "Failed list_sessions read error MUST NOT falsely clear messages or drop pending delete"
      );

      // Next reconcile attempt succeeds with authoritative unfiltered list -> MUST clear stale messages even though activeSessionId already rotated!
      // Trigger another unknown outcome (e.g. second delete timeout or disconnect) or re-run reconcile via disconnect:
      harness.emitSidecarExit({
        instanceId: harness.bridgeState.instanceCounter,
        reason: "reconnect to re-verify pending delete",
        lastError: null,
      });
      // Kick reconcile for sessions via a fresh timeout on list_sessions or reset:
      const prevOnSend = harness.bridgeState.onSendCommand;
      let dropNextRefreshOnce = true;
      harness.bridgeState.onSendCommand = (cmd) => {
        if (cmd.type === "list_sessions" && cmd.requestId && dropNextRefreshOnce) {
          dropNextRefreshOnce = false;
          return harness.bridgeState.instanceCounter; // drop ACK to trigger reconcile drain!
        }
        return prevOnSend(cmd);
      };
      await assert.rejects(() => refreshAgentSessions(true));
      await new Promise((r) => realSetTimeout(r, 80));

      assert.equal(
        useAppStore.getState().messages.length,
        0,
        "Authoritative unfiltered reconcile MUST clear stale messages even when state(newId) already rotated activeSessionId"
      );
      assert.equal(
        useAppStore.getState().activeSessionId,
        "sess-rotated-after-lost-ack"
      );
    } finally {
      globalThis.setTimeout = realSetTimeout;
    }
  } finally {
    harness.cleanup();
  }
});

test("R4-P1-07: strict ACK identity/element validation AND persistent bad list_providers ACK terminates cleanly without infinite reconcile loop", async () => {
  const harness = await loadRealAgentEngineHarness({ isDesktop: true });
  try {
    const {
      ensurePiSidecarWired,
      syncPiProviderConfig,
      resetAgentSession,
      refreshAgentSessions,
      refreshPiProviders,
      RpcCommandError,
      useAppStore,
    } = harness.mod;

    let mode = "normal";
    let badProvidersAckCount = 0;

    harness.bridgeState.onSendCommand = (cmd) => {
      const inst = harness.bridgeState.instanceCounter;
      if (cmd.type === "get_state" && cmd.requestId) {
        queueMicrotask(() => {
          harness.emitRpcEvent({
            type: "command_result",
            instanceId: inst,
            requestId: cmd.requestId,
            command: "get_state",
            ok: true,
            data: makeGetStateAckData(),
          });
        });
      } else if (cmd.type === "configure" && cmd.requestId) {
        queueMicrotask(() => {
          if (mode === "missing-command") {
            harness.emitRpcEvent({
              type: "command_result",
              instanceId: inst,
              requestId: cmd.requestId,
              // Intentionally omit `command`!
              ok: true,
              data: makeConfigureAckData(cmd),
            });
          } else if (mode === "wrong-configure-rev") {
            harness.emitRpcEvent({
              type: "command_result",
              instanceId: inst,
              requestId: cmd.requestId,
              command: "configure",
              ok: true,
              data: { ...makeConfigureAckData(cmd), configRevision: 9999 },
            });
          } else if (mode === "wrong-configure-model") {
            harness.emitRpcEvent({
              type: "command_result",
              instanceId: inst,
              requestId: cmd.requestId,
              command: "configure",
              ok: true,
              data: { ...makeConfigureAckData(cmd), model: "wrong-model" },
            });
          } else {
            harness.emitRpcEvent({
              type: "command_result",
              instanceId: inst,
              requestId: cmd.requestId,
              command: "configure",
              ok: true,
              data: makeConfigureAckData(cmd),
            });
          }
        });
      } else if (cmd.type === "reset" && cmd.requestId) {
        queueMicrotask(() => {
          harness.emitRpcEvent({
            type: "command_result",
            instanceId: inst,
            requestId: cmd.requestId,
            command: "reset",
            ok: true,
            data: { sessionId: "sess-x", docKey: "wrong-doc-key.od" },
          });
        });
      } else if (cmd.type === "list_sessions" && cmd.requestId) {
        queueMicrotask(() => {
          harness.emitRpcEvent({
            type: "command_result",
            instanceId: inst,
            requestId: cmd.requestId,
            command: "list_sessions",
            ok: true,
            // Malformed SessionSummary element!
            data: { sessions: [{ sessionId: 42, bad: true }] },
          });
        });
      } else if (cmd.type === "list_providers" && cmd.requestId) {
        badProvidersAckCount += 1;
        queueMicrotask(() => {
          harness.emitRpcEvent({
            type: "command_result",
            instanceId: inst,
            requestId: cmd.requestId,
            command: "list_providers",
            ok: true,
            // Persistently malformed payload!
            data: { bad: "always-corrupt" },
          });
        });
      }
      return inst;
    };

    useAppStore.setState({ workspacePath: "/mock/ws-p107" });
    await ensurePiSidecarWired();

    const cfg = {
      mode: "custom",
      id: "custom-endpoint",
      name: "Test",
      api: "openai-completions",
      baseUrl: "http://127.0.0.1:11434/v1",
      apiKey: "",
      model: "expected-model",
      temperature: 0.4,
      thinkingLevel: "off",
    };

    // 1. Missing `command` field rejected
    mode = "missing-command";
    await assert.rejects(
      () => syncPiProviderConfig(cfg),
      (err) => err instanceof RpcCommandError && err.outcome === "unknown_invalid_ack"
    );
    await new Promise((r) => setTimeout(r, 20));

    // 2. Mismatched configure revision rejected
    mode = "wrong-configure-rev";
    await assert.rejects(
      () => syncPiProviderConfig(cfg),
      (err) => err instanceof RpcCommandError && err.outcome === "unknown_invalid_ack"
    );
    await new Promise((r) => setTimeout(r, 20));

    // 3. Mismatched configure model rejected
    mode = "wrong-configure-model";
    await assert.rejects(
      () => syncPiProviderConfig(cfg),
      (err) => err instanceof RpcCommandError && err.outcome === "unknown_invalid_ack"
    );
    await new Promise((r) => setTimeout(r, 20));

    // 4. Mismatched reset docKey rejected (reset returns false and does not clear!)
    useAppStore.getState().setMessages([
      { id: "m1", role: "user", content: "keep", timestamp: new Date().toISOString() },
    ]);
    const resetRes = await resetAgentSession();
    assert.equal(resetRes, false);
    assert.equal(useAppStore.getState().messages.length, 1);
    await new Promise((r) => setTimeout(r, 20));

    // 5. Malformed sessions element rejected
    await assert.rejects(
      () => refreshAgentSessions(false),
      (err) => err instanceof RpcCommandError && err.outcome === "unknown_invalid_ack"
    );
    await new Promise((r) => setTimeout(r, 20));

    // 6. Persistent bad list_providers ACK MUST terminate in bounded count (1 caller + 1 reconcile = 2, NEVER infinite loop!)
    badProvidersAckCount = 0;
    await assert.rejects(
      () => refreshPiProviders(),
      (err) => err instanceof RpcCommandError && err.outcome === "unknown_invalid_ack"
    );
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(
      badProvidersAckCount,
      2,
      `Expected bounded 1 caller + 1 reconcile attempt (2 total), got ${badProvidersAckCount}`
    );
  } finally {
    harness.cleanup();
  }
});

test("R4-P1-08: cold-start manual activation beats startup old config AND frontend reload aligns local configRevision with running Sidecar (rev=5 -> rev=6)", async () => {
  // Part A: Cold-start manual activation (both racing with initPiSidecar AND as very first call)
  const authDir = fs.mkdtempSync(path.join(os.tmpdir(), "onedoc-r4-p108-auth-"));
  const authPath = path.join(authDir, "auth.json");
  const harnessA = await loadRealAgentEngineHarness({ isDesktop: true });
  try {
    const { initPiSidecar, syncPiProviderConfig, useAppStore } = harnessA.mod;
    const credStore = new FileCredentialStore({ filePath: authPath });
    const registries = createChannelRegistries(credStore, () => authPath);
    const runtimeA = createSidecarRuntime({
      registries,
      credentials: credStore,
      emit: (ev) => {
        harnessA.emitRpcEvent({
          ...ev,
          instanceId: harnessA.bridgeState.instanceCounter || 1,
          sidecarInstanceId: harnessA.bridgeState.instanceCounter || 1,
        });
      },
    });

    const releaseStart = deferred();
    const startEntered = deferred();
    harnessA.bridgeState.onStartSidecar = async () => {
      startEntered.resolve();
      await releaseStart.promise;
      const instanceId = ++harnessA.bridgeState.instanceCounter;
      harnessA.bridgeState.running = true;
      return { running: true, instanceId, entryPath: "/mock/server.js", lastError: null };
    };
    harnessA.bridgeState.onSendCommand = (cmd) => {
      void runtimeA.dispatchRaw(cmd);
      return harnessA.bridgeState.instanceCounter;
    };

    // Initial old config sitting in Store before startup
    useAppStore.getState().setProviderConfig({
      mode: "custom",
      id: "custom-endpoint",
      name: "Old Startup Model",
      api: "openai-completions",
      baseUrl: "http://127.0.0.1:11434/v1",
      apiKey: "",
      model: "old-startup-model",
      temperature: 0.4,
      thinkingLevel: "off",
    });

    // Trigger cold-start initPiSidecar(), wait until it is inside piStartSidecar()
    const initP = initPiSidecar();
    await startEntered.promise;

    // Immediately trigger user's manual activation BEFORE cold start finishes!
    const manualNewCfg = {
      mode: "custom",
      id: "custom-endpoint",
      name: "Manual New Model",
      api: "openai-completions",
      baseUrl: "http://127.0.0.1:11434/v1",
      apiKey: "",
      model: "manual-new-model-b",
      temperature: 0.2,
      thinkingLevel: "low",
    };
    const manualP = syncPiProviderConfig(manualNewCfg);

    // Now release startup!
    releaseStart.resolve();
    await Promise.all([initP, manualP]);

    const sentConfigures = harnessA.bridgeState.sentCommands.filter(
      (c) => c.type === "configure"
    );
    assert.equal(
      sentConfigures.length,
      1,
      "Startup recovery MUST skip old config when a manual user activation already exists"
    );
    assert.equal(sentConfigures[0].model, "manual-new-model-b");
    assert.equal(runtimeA.getConfig().model, "manual-new-model-b");
    assert.equal(runtimeA.agent.state.model.id, "manual-new-model-b");

    // Part B: Frontend reload reconnecting to an ALREADY RUNNING Sidecar at configRevision=5!
    // Advance runtimeA to committedConfigRevision = 5!
    await runtimeA.dispatchRaw({
      type: "configure",
      requestId: "req-bump-5",
      configRevision: 5,
      mode: "custom",
      provider: "custom-endpoint",
      api: "openai-completions",
      baseUrl: "http://127.0.0.1:11434/v1",
      apiKey: "",
      model: "pre-reload-model-rev5",
      temperature: 0.4,
      thinkingLevel: "off",
    });
    assert.equal(runtimeA.getCommittedConfigRevision(), 5);

    // Load a BRAND-NEW frontend module (simulating page reload where local configRevisionCounter resets to 0!)
    const harnessB = await loadRealAgentEngineHarness({ isDesktop: true });
    try {
      // Simulate Rust returning the EXISTING running sidecar instance #1 (no restart!)
      harnessB.bridgeState.instanceCounter = 1;
      harnessB.bridgeState.running = true;
      harnessB.bridgeState.onStartSidecar = async () => ({
        running: true,
        instanceId: 1,
        entryPath: "/mock/server.js",
        lastError: null,
      });

      // Re-wire runtimeA's emit to harnessB!
      const runtimeB = createSidecarRuntime({
        registries,
        credentials: credStore,
        emit: (ev) => {
          harnessB.emitRpcEvent({
            ...ev,
            instanceId: 1,
            sidecarInstanceId: 1,
          });
        },
      });
      await runtimeB.dispatchRaw({
        type: "configure",
        requestId: "req-seed-rev5",
        configRevision: 5,
        mode: "custom",
        provider: "custom-endpoint",
        api: "openai-completions",
        baseUrl: "http://127.0.0.1:11434/v1",
        apiKey: "",
        model: "pre-reload-model-rev5",
        temperature: 0.4,
        thinkingLevel: "off",
      });
      assert.equal(runtimeB.getCommittedConfigRevision(), 5);

      harnessB.bridgeState.onSendCommand = (cmd) => {
        void runtimeB.dispatchRaw(cmd);
        return 1;
      };

      // First manual configure right after frontend reload MUST align local revision to 5 via get_state
      // and send rev=6 -> succeeds on the VERY FIRST attempt!
      const postReloadCfg = {
        mode: "custom",
        id: "custom-endpoint",
        name: "Post Reload Model",
        api: "openai-completions",
        baseUrl: "http://127.0.0.1:11434/v1",
        apiKey: "",
        model: "post-reload-model-rev6",
        temperature: 0.5,
        thinkingLevel: "medium",
      };
      await harnessB.mod.syncPiProviderConfig(postReloadCfg);

      assert.equal(runtimeB.getCommittedConfigRevision(), 6);
      assert.equal(runtimeB.getConfig().model, "post-reload-model-rev6");
      const sentCfg = harnessB.bridgeState.sentCommands.find(
        (c) => c.type === "configure"
      );
      assert.equal(sentCfg?.configRevision, 6);
    } finally {
      harnessB.cleanup();
    }
  } finally {
    harnessA.cleanup();
    fs.rmSync(authDir, { recursive: true, force: true });
  }
});

function createControlledStreamFn(onCall) {
  return (model, context, options) => {
    const ctrl = onCall(model, context, options);
    let resolveResult;
    const resultPromise = new Promise((res) => {
      resolveResult = res;
    });
    const zeroUsage = {
      input: 1,
      output: 1,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 2,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    };
    return {
      async *[Symbol.asyncIterator]() {
        const partial = {
          role: "assistant",
          content: [{ type: "text", text: "" }],
          api: model.api,
          provider: model.provider,
          model: model.id,
          usage: zeroUsage,
          stopReason: "stop",
          timestamp: Date.now(),
        };
        yield { type: "start", partial };
        if (ctrl?.gate) {
          await ctrl.gate.promise;
        }
        const text = ctrl?.replyText ?? `Reply from ${model.id}`;
        const finalMsg = {
          ...partial,
          content: [{ type: "text", text }],
          stopReason: ctrl?.stopReason ?? "stop",
        };
        resolveResult(finalMsg);
        yield { type: "done", reason: finalMsg.stopReason, message: finalMsg };
      },
      result: () => resultPromise,
    };
  };
}

test("CB-P0-02: busy prompt rejects with [AGENT_BUSY] (0 steers to old model B), same-rev different-config rejected, prompt ACK validated, and tauriBridge rejects invalid expectedInstanceId", async () => {
  const authDir = fs.mkdtempSync(path.join(os.tmpdir(), "onedoc-cb-p002-auth-"));
  const authPath = path.join(authDir, "auth.json");
  const bridgeTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "onedoc-cb-p002-bridge-"));
  const harness = await loadRealAgentEngineHarness({ isDesktop: true });

  try {
    const {
      ensurePiSidecarWired,
      sendAgentPrompt,
      stopAgentExecution,
      useAppStore,
    } = harness.mod;

    // (a) Hang old model B run -> stop (while backend B still winding down!) ->
    //     switch to model C -> sendAgentPrompt MUST reject with [AGENT_BUSY],
    //     deliver 0 steers to old run B, record explicit error, and NOT set isAgentRunning=true!
    const credStore = new FileCredentialStore({ filePath: authPath });
    const registries = createChannelRegistries(credStore, () => authPath);
    const streamCalls = [];
    const runBStarted = deferred();
    const releaseRunB = deferred();

    const runtimeA = createSidecarRuntime({
      registries,
      credentials: credStore,
      streamFnFactory: () =>
        createControlledStreamFn((model, context) => {
          streamCalls.push({
            modelId: model.id,
            userTexts: context.messages
              .filter((m) => m.role === "user")
              .map((m) =>
                typeof m.content === "string"
                  ? m.content
                  : m.content.map((p) => p.text ?? "").join("")
              ),
          });
          if (model.id === "model-b") {
            runBStarted.resolve();
            return { gate: releaseRunB, replyText: "Model B done" };
          }
          return { replyText: `Reply from ${model.id}` };
        }),
      emit: (ev) => {
        harness.emitRpcEvent({
          ...ev,
          instanceId: harness.bridgeState.instanceCounter || 1,
          sidecarInstanceId: harness.bridgeState.instanceCounter || 1,
        });
      },
    });

    harness.bridgeState.onSendCommand = (cmd) => {
      void runtimeA.dispatchRaw(cmd);
      return harness.bridgeState.instanceCounter;
    };

    const cfgB = {
      mode: "custom",
      id: "custom-endpoint",
      name: "Model B",
      api: "openai-completions",
      baseUrl: "http://127.0.0.1:11434/v1",
      apiKey: "",
      model: "model-b",
      temperature: 0.3,
      thinkingLevel: "off",
    };
    const cfgC = {
      ...cfgB,
      name: "Model C",
      model: "model-c",
    };

    useAppStore.getState().setProviderConfig(cfgB);
    await ensurePiSidecarWired();

    // Start run on Model B -> stays hung in streamFn
    await sendAgentPrompt("First prompt for B");
    await runBStarted.promise;
    assert.equal(runtimeA.agent.state.isStreaming, true);
    assert.equal(useAppStore.getState().isAgentRunning, true);

    // User clicks Stop -> frontend flips isAgentRunning=false while old run B is still winding down!
    await stopAgentExecution();
    assert.equal(useAppStore.getState().isAgentRunning, false);
    assert.equal(runtimeA.agent.state.isStreaming, true);

    // Switch frontend to Model C and send new prompt -> configure(C) succeeds,
    // prompt MUST be rejected with [AGENT_BUSY] and NEVER steer into old run B!
    useAppStore.getState().setProviderConfig(cfgC);
    await sendAgentPrompt("New prompt strictly for C");

    assert.equal(
      runtimeA.getConfig().model,
      "model-c",
      "configure(C) should have committed model C"
    );
    assert.equal(
      runtimeA.agent.hasQueuedMessages(),
      false,
      "Old run B MUST receive 0 steered messages when prompt is rejected as busy"
    );
    assert.equal(
      useAppStore.getState().isAgentRunning,
      false,
      "Rejected busy prompt MUST NOT falsely set isAgentRunning=true"
    );
    const msgs = useAppStore.getState().messages;
    const rejectedAssistant = msgs[msgs.length - 1];
    assert.equal(rejectedAssistant.role, "assistant");
    assert.equal(rejectedAssistant.isStreaming, false);
    assert.match(
      rejectedAssistant.error ?? "",
      /AGENT_BUSY/,
      "Rejected prompt must surface explicit [AGENT_BUSY] error"
    );

    // Release old run B -> verify it finishes cleanly with ZERO extra turns/steers!
    releaseRunB.resolve();
    await runtimeA.agent.waitForIdle();
    assert.equal(
      streamCalls.filter((c) => c.modelId === "model-b").length,
      1,
      "Old model B must only have been invoked once with 0 steered prompts"
    );
    assert.ok(
      !streamCalls.some((c) =>
        c.userTexts.some((t) => t.includes("New prompt strictly for C"))
      ),
      "Prompt for C must NEVER be delivered to model B"
    );

    // Once idle, a fresh prompt for C succeeds with started=true ACK and reaches model C!
    await sendAgentPrompt("Clean prompt for C after idle");
    await runtimeA.agent.waitForIdle();
    assert.ok(
      streamCalls.some(
        (c) =>
          c.modelId === "model-c" &&
          c.userTexts.some((t) => t.includes("Clean prompt for C after idle"))
      ),
      "After idle, prompt for C must reach model C cleanly"
    );

    // (b) Same revision with DIFFERENT model/config MUST be rejected; prompt goes ONLY to Model A!
    const rtBEvents = [];
    const rtBCalls = [];
    const runtimeB = createSidecarRuntime({
      registries,
      credentials: credStore,
      streamFnFactory: () =>
        createControlledStreamFn((model) => {
          rtBCalls.push(model.id);
          return { replyText: `From ${model.id}` };
        }),
      emit: (ev) => rtBEvents.push(ev),
    });

    await runtimeB.dispatchRaw({
      type: "configure",
      requestId: "req-same-rev-a",
      configRevision: 1,
      mode: "custom",
      provider: "custom-endpoint",
      api: "openai-completions",
      baseUrl: "http://127.0.0.1:11434/v1",
      apiKey: "",
      model: "model-a",
      temperature: 0.3,
      thinkingLevel: "off",
    });
    const ackA = rtBEvents.find(
      (e) => e.type === "command_result" && e.requestId === "req-same-rev-a"
    );
    assert.equal(ackA?.ok, true);
    assert.equal(runtimeB.getCommittedConfigRevision(), 1);

    // Exact idempotent replay with SAME rev=1 & SAME config MUST succeed
    await runtimeB.dispatchRaw({
      type: "configure",
      requestId: "req-same-rev-a-replay",
      configRevision: 1,
      mode: "custom",
      provider: "custom-endpoint",
      api: "openai-completions",
      baseUrl: "http://127.0.0.1:11434/v1",
      apiKey: "",
      model: "model-a",
      temperature: 0.3,
      thinkingLevel: "off",
    });
    const ackReplay = rtBEvents.find(
      (e) =>
        e.type === "command_result" && e.requestId === "req-same-rev-a-replay"
    );
    assert.equal(ackReplay?.ok, true);

    // SAME rev=1 with DIFFERENT model B MUST be rejected!
    await runtimeB.dispatchRaw({
      type: "configure",
      requestId: "req-same-rev-b-conflict",
      configRevision: 1,
      mode: "custom",
      provider: "custom-endpoint",
      api: "openai-completions",
      baseUrl: "http://127.0.0.1:11434/v1",
      apiKey: "",
      model: "model-b",
      temperature: 0.3,
      thinkingLevel: "off",
    });
    const ackConflict = rtBEvents.find(
      (e) =>
        e.type === "command_result" &&
        e.requestId === "req-same-rev-b-conflict"
    );
    assert.equal(ackConflict?.ok, false);
    assert.match(ackConflict?.error ?? "", /CONFIG_REVISION_CONFLICT/);

    // SAME rev=1 with DIFFERENT temperature MUST also be rejected!
    await runtimeB.dispatchRaw({
      type: "configure",
      requestId: "req-same-rev-temp-conflict",
      configRevision: 1,
      mode: "custom",
      provider: "custom-endpoint",
      api: "openai-completions",
      baseUrl: "http://127.0.0.1:11434/v1",
      apiKey: "",
      model: "model-a",
      temperature: 0.9,
      thinkingLevel: "off",
    });
    const ackTempConflict = rtBEvents.find(
      (e) =>
        e.type === "command_result" &&
        e.requestId === "req-same-rev-temp-conflict"
    );
    assert.equal(ackTempConflict?.ok, false);
    assert.match(ackTempConflict?.error ?? "", /CONFIG_REVISION_CONFLICT/);

    // Prompt expecting rev=1 MUST execute strictly on model-a (0 calls to model-b)!
    await runtimeB.dispatchRaw({
      type: "prompt",
      requestId: "req-prompt-rev1",
      message: "Must hit model A only",
      systemPrompt: "sys",
      expectedConfigRevision: 1,
    });
    const promptAck = rtBEvents.find(
      (e) => e.type === "command_result" && e.requestId === "req-prompt-rev1"
    );
    assert.equal(promptAck?.ok, true);
    assert.equal(promptAck?.data?.started, true);
    assert.equal(promptAck?.data?.configRevision, 1);
    assert.equal(promptAck?.data?.model, "model-a");
    assert.equal(promptAck?.data?.mode, "custom");
    await runtimeB.agent.waitForIdle();
    assert.deepEqual(rtBCalls, ["model-a"]);

    // (c) Real src/lib/tauri/sidecarApi.ts piSendCommand MUST throw immediately on invalid non-null expectedInstanceId!
    const invokeCalls = [];
    globalThis.__ONEDOC_BRIDGE_INVOKE_LOG__ = invokeCalls;
    const bridgeOut = path.join(bridgeTmpDir, "tauriSidecarApi.mjs");
    await esbuild.build({
      entryPoints: [path.join(repoRoot, "src/lib/tauri/index.ts")],
      outfile: bridgeOut,
      bundle: true,
      format: "esm",
      platform: "node",
      target: "node22",
      plugins: [
        {
          name: "stub-tauri-pkgs",
          setup(build) {
            build.onResolve({ filter: /^@tauri-apps\// }, (args) => ({
              path: args.path,
              namespace: "tauri-stub",
            }));
            build.onLoad({ filter: /.*/, namespace: "tauri-stub" }, () => ({
              contents: `
                export async function invoke(cmd, args) {
                  globalThis.__ONEDOC_BRIDGE_INVOKE_LOG__.push({ cmd, args });
                  return args?.expectedInstanceId ?? 1;
                }
                export async function listen() { return () => {}; }
                export async function open() { return null; }
                export async function save() { return null; }
                export function getCurrentWindow() {
                  return {
                    minimize: async () => {},
                    toggleMaximize: async () => {},
                    close: async () => {},
                    isMaximized: async () => false,
                    onResized: async () => () => {},
                  };
                }
              `,
              loader: "js",
            }));
          },
        },
      ],
    });
    const realBridge = await import(
      `${pathToFileURL(bridgeOut).href}?t=${Date.now()}`
    );

    for (const badId of [0, -1, Number.NaN, 1.5, Number.POSITIVE_INFINITY, "1"]) {
      await assert.rejects(
        () => realBridge.piSendCommand({ type: "prompt" }, badId),
        /INVALID_EXPECTED_INSTANCE_ID/,
        `Expected piSendCommand to reject invalid expectedInstanceId=${String(badId)}`
      );
    }
    assert.equal(
      invokeCalls.length,
      0,
      "Invalid expectedInstanceId MUST reject before invoking Tauri IPC"
    );

    // Valid null / undefined / positive integer still work cleanly
    await realBridge.piSendCommand({ type: "get_state" }, null);
    await realBridge.piSendCommand({ type: "get_state" }, undefined);
    await realBridge.piSendCommand({ type: "get_state" }, 7);
    assert.equal(invokeCalls.length, 3);
    assert.equal(invokeCalls[0].args.expectedInstanceId, null);
    assert.equal(invokeCalls[1].args.expectedInstanceId, null);
    assert.equal(invokeCalls[2].args.expectedInstanceId, 7);
  } finally {
    delete globalThis.__ONEDOC_BRIDGE_INVOKE_LOG__;
    harness.cleanup();
    fs.rmSync(authDir, { recursive: true, force: true });
    fs.rmSync(bridgeTmpDir, { recursive: true, force: true });
  }
});

test("CB-P1-01: failed configure attempts raise maxSeenConfigRevision -> reconnect aligns to rev 5 AND missing revision in get_state rejects without marking aligned", async () => {
  const authDir = fs.mkdtempSync(path.join(os.tmpdir(), "onedoc-cb-p101-auth-"));
  const authPath = path.join(authDir, "auth.json");
  try {
    const credStore = new FileCredentialStore({ filePath: authPath });
    const registries = createChannelRegistries(credStore, () => authPath);

    // Part A: Failed configures raise latestRequestedConfigRevision=4 (committed=1)
    let activeHarness = null;
    const runtime = createSidecarRuntime({
      registries,
      credentials: credStore,
      emit: (ev) => {
        activeHarness?.emitRpcEvent({
          ...ev,
          instanceId: 1,
          sidecarInstanceId: 1,
        });
      },
    });

    // Commit rev=1 cleanly
    await runtime.dispatchRaw({
      type: "configure",
      requestId: "req-ok-1",
      configRevision: 1,
      mode: "custom",
      provider: "custom-endpoint",
      api: "openai-completions",
      baseUrl: "http://127.0.0.1:11434/v1",
      apiKey: "",
      model: "committed-model-1",
      temperature: 0.4,
      thinkingLevel: "off",
    });
    assert.equal(runtime.getCommittedConfigRevision(), 1);

    // Trigger 3 validation failures (rev=2, 3, 4) -> committed stays 1, latestRequested becomes 4!
    for (const badRev of [2, 3, 4]) {
      await runtime.dispatchRaw({
        type: "configure",
        requestId: `req-fail-${badRev}`,
        configRevision: badRev,
        mode: "custom",
        provider: "custom-endpoint",
        api: "openai-completions",
        baseUrl: "not-a-valid-url",
        apiKey: "",
        model: `bad-model-${badRev}`,
        temperature: 0.4,
        thinkingLevel: "off",
      });
    }
    assert.equal(runtime.getCommittedConfigRevision(), 1);

    // Brand-new frontend reconnects to running Sidecar instance #1 (local counter starts at 0)
    const harnessA = await loadRealAgentEngineHarness({ isDesktop: true });
    activeHarness = harnessA;
    try {
      harnessA.bridgeState.instanceCounter = 1;
      harnessA.bridgeState.running = true;
      harnessA.bridgeState.onStartSidecar = async () => ({
        running: true,
        instanceId: 1,
        entryPath: "/mock/server.js",
        lastError: null,
      });
      harnessA.bridgeState.onSendCommand = (cmd) => {
        void runtime.dispatchRaw(cmd);
        return 1;
      };

      const nextCfg = {
        mode: "custom",
        id: "custom-endpoint",
        name: "Recovered Model Rev 5",
        api: "openai-completions",
        baseUrl: "http://127.0.0.1:11434/v1",
        apiKey: "",
        model: "recovered-model-rev5",
        temperature: 0.4,
        thinkingLevel: "off",
      };
      await harnessA.mod.syncPiProviderConfig(nextCfg);

      const sentCfg = harnessA.bridgeState.sentCommands.find(
        (c) => c.type === "configure"
      );
      assert.equal(
        sentCfg?.configRevision,
        5,
        "Reconnect handshake MUST align counter to maxSeenConfigRevision=4 and issue rev=5"
      );
      assert.equal(runtime.getCommittedConfigRevision(), 5);
      assert.equal(runtime.getConfig().model, "recovered-model-rev5");
    } finally {
      activeHarness = null;
      harnessA.cleanup();
    }

    // Part B: get_state missing configRevision or maxSeenConfigRevision MUST reject AND NOT mark wiredRevisionAlignedInstanceId!
    const harnessB = await loadRealAgentEngineHarness({ isDesktop: true });
    try {
      let getStateCalls = 0;
      let getStateMode = "missing-max-seen";
      harnessB.bridgeState.onSendCommand = (cmd) => {
        const inst = harnessB.bridgeState.instanceCounter;
        if (cmd.type === "get_state" && cmd.requestId) {
          getStateCalls += 1;
          queueMicrotask(() => {
            if (getStateMode === "missing-max-seen") {
              const bad = makeGetStateAckData({ configRevision: 2 });
              delete bad.maxSeenConfigRevision;
              harnessB.emitRpcEvent({
                type: "command_result",
                instanceId: inst,
                requestId: cmd.requestId,
                command: "get_state",
                ok: true,
                data: bad,
              });
            } else if (getStateMode === "missing-config-rev") {
              const bad = makeGetStateAckData({ configRevision: 2 });
              delete bad.configRevision;
              harnessB.emitRpcEvent({
                type: "command_result",
                instanceId: inst,
                requestId: cmd.requestId,
                command: "get_state",
                ok: true,
                data: bad,
              });
            } else {
              harnessB.emitRpcEvent({
                type: "command_result",
                instanceId: inst,
                requestId: cmd.requestId,
                command: "get_state",
                ok: true,
                data: makeGetStateAckData({
                  configRevision: 2,
                  maxSeenConfigRevision: 7,
                }),
              });
            }
          });
        } else if (cmd.type === "configure" && cmd.requestId) {
          queueMicrotask(() => {
            harnessB.emitRpcEvent({
              type: "command_result",
              instanceId: inst,
              requestId: cmd.requestId,
              command: "configure",
              ok: true,
              data: makeConfigureAckData(cmd),
            });
          });
        }
        return inst;
      };

      // Missing maxSeenConfigRevision MUST reject
      await assert.rejects(
        () => harnessB.mod.ensurePiSidecarWired({ skipInitialConfigure: true }),
        /get_state ACK 缺少合法的状态快照或配置代次字段/
      );
      assert.equal(getStateCalls, 1);

      // Even if status flips running=true (e.g. passive ready event), fast-path MUST NOT think instance is aligned!
      harnessB.mod.useAppStore.getState().setPiSidecarStatus({
        running: true,
        instanceId: harnessB.bridgeState.instanceCounter,
        lastError: null,
      });
      getStateMode = "missing-config-rev";
      await assert.rejects(
        () => harnessB.mod.ensurePiSidecarWired({ skipInitialConfigure: true }),
        /get_state ACK 缺少合法的状态快照或配置代次字段/
      );
      assert.equal(
        getStateCalls,
        2,
        "Unaligned instance MUST re-run get_state handshake instead of short-circuiting"
      );

      // Once valid snapshot arrives, handshake succeeds and aligns counter to maxSeenConfigRevision=7 -> next configure uses rev=8!
      getStateMode = "valid";
      await harnessB.mod.ensurePiSidecarWired({ skipInitialConfigure: true });
      assert.equal(getStateCalls, 3);

      await harnessB.mod.syncPiProviderConfig({
        mode: "custom",
        id: "custom-endpoint",
        name: "After Valid Align",
        api: "openai-completions",
        baseUrl: "http://127.0.0.1:11434/v1",
        apiKey: "",
        model: "aligned-rev8",
        temperature: 0.4,
        thinkingLevel: "off",
      });
      const cfgCmd = harnessB.bridgeState.sentCommands.find(
        (c) => c.type === "configure"
      );
      assert.equal(cfgCmd?.configRevision, 8);
    } finally {
      harnessB.cleanup();
    }
  } finally {
    fs.rmSync(authDir, { recursive: true, force: true });
  }
});

test("CB-P1-02: slow configure(wsA) NEVER overwrites load_session(wsB) workspacePath AND passive state(old) NEVER overwrites activeSessionId while reset is in-flight", async () => {
  // Part A: slow configure(wsA) -> load_session(wsB) -> release configure(wsA) -> agent_end persists strictly to wsB (wsA has 0 writes)!
  const authDir = fs.mkdtempSync(path.join(os.tmpdir(), "onedoc-cb-p102-auth-"));
  const authPath = path.join(authDir, "auth.json");
  const wsA = fs.mkdtempSync(path.join(os.tmpdir(), "onedoc-cb-p102-wsa-"));
  const wsB = fs.mkdtempSync(path.join(os.tmpdir(), "onedoc-cb-p102-wsb-"));

  try {
    appendSessionMessages(wsB, "sess-wsb", [
      { role: "user", content: "Existing wsB prompt", timestamp: Date.now() - 500 },
    ]);
    saveSessionMeta(wsB, {
      sessionId: "sess-wsb",
      docKey: "doc-b.od",
      title: "Existing wsB prompt",
      updatedAt: new Date().toISOString(),
      messageCount: 1,
      preview: "Existing wsB prompt",
    });

    const credStore = new FileCredentialStore({ filePath: authPath });
    const registries = createChannelRegistries(credStore, () => authPath);
    const validateEntered = deferred();
    const releaseValidate = deferred();

    const runtime = createSidecarRuntime({
      registries,
      credentials: credStore,
      validateModel: async (cfg) => {
        if (cfg.model === "slow-wsa-model") {
          validateEntered.resolve();
          await releaseValidate.promise;
        }
        return validateAndResolveActiveModel(cfg, registries);
      },
      streamFnFactory: () =>
        createControlledStreamFn(() => ({ replyText: "Persisted to wsB only" })),
      emit: () => {},
    });

    const slowCfgP = runtime.dispatchRaw({
      type: "configure",
      requestId: "req-slow-wsa",
      configRevision: 1,
      mode: "custom",
      provider: "custom-endpoint",
      api: "openai-completions",
      baseUrl: "http://127.0.0.1:11434/v1",
      apiKey: "",
      model: "slow-wsa-model",
      temperature: 0.3,
      thinkingLevel: "off",
      workspacePath: wsA,
    });
    await validateEntered.promise;

    await runtime.dispatchRaw({
      type: "load_session",
      requestId: "req-load-wsb",
      workspacePath: wsB,
      sessionId: "sess-wsb",
    });
    assert.equal(runtime.getConfig().workspacePath, wsB);
    assert.equal(runtime.getCurrentSessionId(), "sess-wsb");

    releaseValidate.resolve();
    await slowCfgP;

    assert.equal(
      runtime.getConfig().workspacePath,
      wsB,
      "Slow configure(wsA) MUST NOT revert workspacePath back to wsA after load_session(wsB)"
    );
    assert.equal(runtime.getConfig().model, "slow-wsa-model");

    await runtime.dispatchRaw({
      type: "prompt",
      requestId: "req-prompt-wsb",
      message: "Follow-up stored in wsB",
      systemPrompt: "sys",
      expectedConfigRevision: 1,
    });
    await runtime.agent.waitForIdle();

    const wsBLoaded = loadSession(wsB, "sess-wsb");
    assert.ok(
      wsBLoaded?.uiMessages.some((m) =>
        m.content.includes("Persisted to wsB only")
      ),
      "agent_end MUST persist messages to wsB"
    );
    assert.equal(
      fs.existsSync(path.join(wsA, ".onedoc")),
      false,
      "wsA MUST receive 0 writes after workspace switched to wsB"
    );

    // Part B: Passive state(old) from superseded load_session MUST NOT overwrite activeSessionId
    //         while reset is in-flight — assert BOTH intermediate state AND failure state stay consistent!
    const harness = await loadRealAgentEngineHarness({ isDesktop: true });
    try {
      const {
        ensurePiSidecarWired,
        loadAgentSession,
        resetAgentSession,
        useAppStore,
      } = harness.mod;

      const holdLoad = deferred();
      const holdReset = deferred();
      const loadDispatched = deferred();
      const resetDispatched = deferred();

      harness.bridgeState.onSendCommand = (cmd) => {
        const inst = harness.bridgeState.instanceCounter;
        if (cmd.type === "get_state" && cmd.requestId) {
          queueMicrotask(() => {
            harness.emitRpcEvent({
              type: "command_result",
              instanceId: inst,
              requestId: cmd.requestId,
              command: "get_state",
              ok: true,
              data: makeGetStateAckData({ sessionId: "sess-stay-current" }),
            });
          });
        } else if (cmd.type === "configure" && cmd.requestId) {
          queueMicrotask(() => {
            harness.emitRpcEvent({
              type: "command_result",
              instanceId: inst,
              requestId: cmd.requestId,
              command: "configure",
              ok: true,
              data: makeConfigureAckData(cmd),
            });
          });
        } else if (cmd.type === "load_session" && cmd.requestId) {
          loadDispatched.resolve();
          void holdLoad.promise.then(() => {
            harness.emitRpcEvent({
              type: "session_loaded",
              instanceId: inst,
              requestId: cmd.requestId,
              sessionId: cmd.sessionId,
              docKey: "old.od",
              messages: [
                {
                  id: "old-m1",
                  role: "user",
                  content: "stale old history",
                  timestamp: new Date().toISOString(),
                },
              ],
            });
            harness.emitRpcEvent({
              type: "state",
              instanceId: inst,
              sessionId: cmd.sessionId,
              isStreaming: false,
              messageCount: 1,
              tools: [],
              config: makeGetStateAckData().config,
              configRevision: 1,
              maxSeenConfigRevision: 1,
            });
            harness.emitRpcEvent({
              type: "command_result",
              instanceId: inst,
              requestId: cmd.requestId,
              command: "load_session",
              ok: true,
              data: { sessionId: cmd.sessionId, docKey: "old.od" },
            });
          });
        } else if (cmd.type === "reset" && cmd.requestId) {
          resetDispatched.resolve();
          void holdReset.promise.then(() => {
            harness.emitRpcEvent({
              type: "command_result",
              instanceId: inst,
              requestId: cmd.requestId,
              command: "reset",
              ok: false,
              error: "Simulated reset failure",
            });
          });
        }
        return inst;
      };

      useAppStore.setState({
        workspacePath: wsB,
        activeSessionId: "sess-stay-current",
        messages: [
          {
            id: "cur-1",
            role: "user",
            content: "Current active conversation",
            timestamp: new Date().toISOString(),
          },
        ],
      });
      await ensurePiSidecarWired();

      // 1. Start load(sess-old) (gen 1)
      const loadP = loadAgentSession("sess-old");
      await loadDispatched.promise;

      // 2. While load is in-flight, start reset() (gen 2)
      const resetP = resetAgentSession();
      await resetDispatched.promise;

      // 3. Old load completes FIRST (emitting session_loaded + passive state("sess-old") + ACK)
      holdLoad.resolve();
      await loadP;

      // Intermediate state assertion: passive state("sess-old") MUST NOT overwrite activeSessionId!
      assert.equal(
        useAppStore.getState().activeSessionId,
        "sess-stay-current",
        "Intermediate state: passive state from old load_session MUST NOT overwrite activeSessionId while reset is in-flight"
      );
      assert.equal(useAppStore.getState().messages.length, 1);
      assert.equal(
        useAppStore.getState().messages[0].content,
        "Current active conversation"
      );

      // 4. Reset FAILS -> failure state MUST remain identical to intermediate state!
      holdReset.resolve();
      const resetOk = await resetP;
      assert.equal(resetOk, false);
      assert.equal(
        useAppStore.getState().activeSessionId,
        "sess-stay-current",
        "Failure state: activeSessionId MUST stay consistent with intermediate state"
      );
      assert.equal(useAppStore.getState().messages.length, 1);
      assert.equal(
        useAppStore.getState().messages[0].content,
        "Current active conversation"
      );
    } finally {
      harness.cleanup();
    }
  } finally {
    fs.rmSync(authDir, { recursive: true, force: true });
    fs.rmSync(wsA, { recursive: true, force: true });
    fs.rmSync(wsB, { recursive: true, force: true });
  }
});

test("CB-P1-03: single-file EACCES throws (no silent empty list), delete_session post-delete list failure reports deleted=true, and unknown-delete reconcile requires BOTH get_state and unfiltered list", async () => {
  const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), "onedoc-cb-p103-ws-"));
  const authDir = fs.mkdtempSync(path.join(os.tmpdir(), "onedoc-cb-p103-auth-"));
  const authPath = path.join(authDir, "auth.json");

  try {
    // Seed two real sessions: one with meta+jsonl, one jsonl-only legacy
    appendSessionMessages(wsDir, "sess-meta-eacces", [
      { role: "user", content: "Protected meta session", timestamp: Date.now() },
    ]);
    saveSessionMeta(wsDir, {
      sessionId: "sess-meta-eacces",
      docKey: "doc-1.od",
      title: "Protected meta session",
      updatedAt: new Date().toISOString(),
      messageCount: 1,
      preview: "Protected meta session",
    });
    appendSessionMessages(wsDir, "sess-jsonl-eacces", [
      { role: "user", content: "Protected jsonl session", timestamp: Date.now() },
    ]);

    // (a) Single-file EACCES on .meta.json and .jsonl MUST throw (NEVER silently omit!)
    const eaccesMetaFs = {
      ...fs,
      readFileSync: (filePath, encoding) => {
        if (String(filePath).endsWith("sess-meta-eacces.meta.json")) {
          const err = new Error("EACCES: permission denied on meta file");
          err.code = "EACCES";
          throw err;
        }
        return fs.readFileSync(filePath, encoding);
      },
    };
    assert.throws(
      () => listSessions(wsDir, null, eaccesMetaFs, { strict: true }),
      /读取会话元数据文件失败/,
      "Single-file EACCES on .meta.json MUST throw in strict mode"
    );
    assert.throws(
      () => listSessions(wsDir, null, eaccesMetaFs, { strict: false }),
      /读取会话元数据文件失败/,
      "Single-file EACCES on .meta.json MUST throw even in display mode"
    );

    const eaccesJsonlFs = {
      ...fs,
      readFileSync: (filePath, encoding) => {
        if (String(filePath).endsWith("sess-jsonl-eacces.jsonl")) {
          const err = new Error("EBUSY: resource busy on jsonl file");
          err.code = "EBUSY";
          throw err;
        }
        return fs.readFileSync(filePath, encoding);
      },
    };
    assert.throws(
      () => listSessions(wsDir, null, eaccesJsonlFs, { strict: true }),
      /读取会话消息文件失败/,
      "Single-file EBUSY on .jsonl MUST throw in strict mode"
    );

    // Single-file JSON syntax corruption: tolerated in display mode, throws in strict authoritative mode!
    const corruptWs = fs.mkdtempSync(path.join(os.tmpdir(), "onedoc-cb-p103-corrupt-"));
    try {
      const corruptDir = path.join(corruptWs, ".onedoc", "sessions");
      fs.mkdirSync(corruptDir, { recursive: true });
      fs.writeFileSync(
        path.join(corruptDir, "sess-corrupt.meta.json"),
        "{not-valid-json",
        "utf-8"
      );
      assert.deepEqual(
        listSessions(corruptWs, null, fs, { strict: false }),
        [],
        "Display mode may tolerate single corrupt JSON meta file"
      );
      assert.throws(
        () => listSessions(corruptWs, null, fs, { strict: true }),
        /解析会话元数据文件失败/,
        "Strict authoritative mode MUST throw on corrupt JSON meta file"
      );
    } finally {
      fs.rmSync(corruptWs, { recursive: true, force: true });
    }

    // (b) delete_session deletes file & rotates active session, then listSessionsFn throws ->
    //     Sidecar STILL returns ok:true { deleted: true, deletedSessionId, nextActiveSessionId, listRefreshError }
    //     AND frontend clears deleted session + triggers refreshAgentSessions retry!
    const credStore = new FileCredentialStore({ filePath: authPath });
    const registries = createChannelRegistries(credStore, () => authPath);
    const harnessB = await loadRealAgentEngineHarness({ isDesktop: true });
    try {
      let failListOnce = false;
      let listSessionsCalls = 0;
      const runtime = createSidecarRuntime({
        registries,
        credentials: credStore,
        listSessionsImpl: (ws, docKey, fsArg, opts) => {
          listSessionsCalls += 1;
          if (failListOnce) {
            failListOnce = false;
            const err = new Error("EACCES: transient list refresh denied");
            err.code = "EACCES";
            throw err;
          }
          return listSessions(ws, docKey, fsArg, opts);
        },
        emit: (ev) => {
          harnessB.emitRpcEvent({
            ...ev,
            instanceId: harnessB.bridgeState.instanceCounter || 1,
            sidecarInstanceId: harnessB.bridgeState.instanceCounter || 1,
          });
        },
      });

      harnessB.bridgeState.onSendCommand = (cmd) => {
        void runtime.dispatchRaw(cmd);
        return harnessB.bridgeState.instanceCounter;
      };

      const {
        ensurePiSidecarWired,
        loadAgentSession,
        deleteAgentSession,
        useAppStore,
      } = harnessB.mod;
      useAppStore.setState({ workspacePath: wsDir });
      await ensurePiSidecarWired({ skipInitialConfigure: true });
      await loadAgentSession("sess-meta-eacces");
      assert.equal(useAppStore.getState().activeSessionId, "sess-meta-eacces");
      assert.equal(useAppStore.getState().messages.length, 1);

      // Fail ONLY the post-delete listSessions refresh!
      listSessionsCalls = 0;
      failListOnce = true;
      const delOk = await deleteAgentSession("sess-meta-eacces", false);
      assert.equal(
        delOk,
        true,
        "deleteAgentSession MUST return true when deletion committed even if post-delete list refresh failed"
      );
      assert.equal(
        loadSession(wsDir, "sess-meta-eacces"),
        null,
        "Session file must be deleted on disk"
      );
      assert.equal(
        useAppStore.getState().messages.length,
        0,
        "Active deleted session messages MUST be cleared"
      );
      assert.notEqual(
        useAppStore.getState().activeSessionId,
        "sess-meta-eacces",
        "activeSessionId must rotate to nextActiveSessionId"
      );
      // Wait briefly for the async refreshAgentSessions retry triggered by listRefreshError
      await new Promise((r) => setTimeout(r, 40));
      assert.ok(
        listSessionsCalls >= 2,
        `Expected failed post-delete list + retry refreshAgentSessions (>=2 calls), got ${listSessionsCalls}`
      );
    } finally {
      harnessB.cleanup();
    }

    // (c) Unknown-delete reconcile MUST preserve pendingUnknownDeleteSessions when get_state fails
    //     (even if unfiltered list_sessions succeeds!), and ONLY consume when BOTH get_state AND unfiltered list succeed!
    const harnessC = await loadRealAgentEngineHarness({ isDesktop: true });
    try {
      const {
        ensurePiSidecarWired,
        deleteAgentSession,
        refreshAgentSessions,
        useAppStore,
      } = harnessC.mod;

      let failReconcileGetState = false;
      let dropNextListAck = false;
      let listReconcileCount = 0;

      harnessC.bridgeState.onSendCommand = (cmd) => {
        const inst = harnessC.bridgeState.instanceCounter;
        if (cmd.type === "get_state" && cmd.requestId) {
          queueMicrotask(() => {
            if (failReconcileGetState) {
              harnessC.emitRpcEvent({
                type: "command_result",
                instanceId: inst,
                requestId: cmd.requestId,
                command: "get_state",
                ok: false,
                error: "Simulated transient get_state failure",
              });
              return;
            }
            harnessC.emitRpcEvent({
              type: "command_result",
              instanceId: inst,
              requestId: cmd.requestId,
              command: "get_state",
              ok: true,
              data: makeGetStateAckData({ sessionId: "sess-rotated-dual-ok" }),
            });
          });
        } else if (cmd.type === "list_sessions" && cmd.requestId) {
          if (dropNextListAck) {
            dropNextListAck = false;
            return inst; // timeout to trigger second reconcile pass
          }
          if (cmd.unfiltered) {
            listReconcileCount += 1;
          }
          queueMicrotask(() => {
            harnessC.emitRpcEvent({
              type: "command_result",
              instanceId: inst,
              requestId: cmd.requestId,
              command: "list_sessions",
              ok: true,
              data: {
                sessions: [],
                unfiltered: Boolean(cmd.unfiltered),
              },
            });
          });
        } else if (cmd.type === "delete_session" && cmd.requestId) {
          // Drop ACK -> unknown timeout!
          return inst;
        }
        return inst;
      };

      useAppStore.setState({
        workspacePath: wsDir,
        activeSessionId: "sess-pending-dual",
        messages: [
          {
            id: "dual-msg-1",
            role: "user",
            content: "Must not be cleared while get_state fails",
            timestamp: new Date().toISOString(),
          },
        ],
      });
      await ensurePiSidecarWired({ skipInitialConfigure: true });

      const realSetTimeout = globalThis.setTimeout;
      globalThis.setTimeout = (fn, ms, ...rest) =>
        realSetTimeout(fn, ms === 15000 ? 25 : ms, ...rest);

      try {
        // Reconcile pass 1: get_state FAILS, unfiltered list_sessions SUCCEEDS ->
        // MUST preserve pending delete and MUST NOT clear messages!
        failReconcileGetState = true;
        const delRes = await deleteAgentSession("sess-pending-dual", false);
        assert.equal(delRes, false);
        await new Promise((r) => realSetTimeout(r, 70));

        assert.equal(
          listReconcileCount,
          1,
          "First reconcile pass should have queried unfiltered list_sessions"
        );
        assert.equal(
          useAppStore.getState().messages.length,
          1,
          "When get_state fails, reconcile MUST preserve pendingUnknownDeleteSessions and NOT clear messages"
        );
        assert.equal(
          useAppStore.getState().activeSessionId,
          "sess-pending-dual"
        );

        // Reconcile pass 2: BOTH get_state AND unfiltered list_sessions SUCCEED ->
        // pending delete is now consumed, messages cleared, activeSessionId rotated!
        failReconcileGetState = false;
        dropNextListAck = true;
        await assert.rejects(() => refreshAgentSessions(false));
        await new Promise((r) => realSetTimeout(r, 80));

        assert.ok(
          listReconcileCount >= 2,
          "Preserved pending delete MUST trigger unfiltered query again on second reconcile pass"
        );
        assert.equal(
          useAppStore.getState().messages.length,
          0,
          "Once BOTH get_state and unfiltered list succeed, stale messages MUST be cleared"
        );
        assert.equal(
          useAppStore.getState().activeSessionId,
          "sess-rotated-dual-ok"
        );
      } finally {
        globalThis.setTimeout = realSetTimeout;
      }
    } finally {
      harnessC.cleanup();
    }
  } finally {
    fs.rmSync(wsDir, { recursive: true, force: true });
    fs.rmSync(authDir, { recursive: true, force: true });
  }
});
