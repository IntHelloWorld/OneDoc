import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { FileCredentialStore } from "../../agent-sidecar/dist/credentials/index.js";
import { createSidecarRuntime } from "../../agent-sidecar/dist/server.js";
import { createChannelRegistries } from "../../agent-sidecar/dist/channelRegistries.js";
import {
  deferred,
  loadRealAgentEngineHarness,
  makeConfigureAckData,
  makeGetStateAckData,
} from "./helpers/agentEngineHarness.mjs";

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
