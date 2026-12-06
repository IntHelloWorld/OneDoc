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
import { validateAndResolveActiveModel } from "../../agent-sidecar/dist/streamRouter.js";
import {
  createControlledStreamFn,
  deferred,
  loadRealAgentEngineHarness,
  makeConfigureAckData,
  makeGetStateAckData,
} from "./helpers/agentEngineHarness.mjs";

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
