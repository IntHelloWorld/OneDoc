import assert from "node:assert/strict";
import test from "node:test";
import {
  deferred,
  loadRealAgentEngineHarness,
  makeConfigureAckData,
  makeGetStateAckData,
} from "./helpers/agentEngineHarness.mjs";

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
