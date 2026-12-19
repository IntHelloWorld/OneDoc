import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import * as esbuild from "esbuild";
import { FileCredentialStore } from "../../agent-sidecar/dist/credentials/index.js";
import { createSidecarRuntime } from "../../agent-sidecar/dist/server.js";
import { createChannelRegistries } from "../../agent-sidecar/dist/channelRegistries.js";
import {
  REPO_ROOT,
  createControlledStreamFn,
  deferred,
  loadRealAgentEngineHarness,
  makeConfigureAckData,
  makeGetStateAckData,
} from "./helpers/agentEngineHarness.mjs";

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
      entryPoints: [path.join(REPO_ROOT, "src/lib/tauri/index.ts")],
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
                export async function ask() { throw new Error('Unexpected dialog'); }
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
