import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as esbuild from "esbuild";
import { FileCredentialStore } from "../dist/credentialStore.js";
import { createSidecarRuntime } from "../dist/server.js";
import {
  appendSessionMessages,
  loadSession,
  saveSessionMeta,
} from "../dist/sessionStore.js";
import {
  createChannelRegistries,
  validateAndResolveActiveModel,
} from "../dist/streamRouter.js";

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
    unlistenCounts: {
      agentEvent: 0,
      toolRequest: 0,
      sidecarExit: 0,
    },
    failNextSubscribeSidecarExit: false,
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
        const res = await st.onSendCommand(cmd);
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
            contents:
              "export async function invoke() {} export async function listen() { return () => {}; } export async function open() { return null; } export async function save() { return null; }",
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
    ...(typeof cmd.configRevision === "number"
      ? { configRevision: cmd.configRevision }
      : {}),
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
    harness.bridgeState.onSendCommand = (cmd) => {
      if (cmd.type === "configure" && cmd.requestId) {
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
      if (cmd.type === "configure" && cmd.requestId) {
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
