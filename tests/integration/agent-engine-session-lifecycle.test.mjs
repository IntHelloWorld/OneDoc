import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { FileCredentialStore } from "../../agent-sidecar/dist/credentials/index.js";
import { createSidecarRuntime } from "../../agent-sidecar/dist/server.js";
import {
  appendSessionMessages,
  loadSession,
  saveSessionMeta,
} from "../../agent-sidecar/dist/sessionStore.js";
import { createChannelRegistries } from "../../agent-sidecar/dist/channelRegistries.js";
import {
  deferred,
  loadRealAgentEngineHarness,
  makeConfigureAckData,
  makeGetStateAckData,
} from "./helpers/agentEngineHarness.mjs";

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
