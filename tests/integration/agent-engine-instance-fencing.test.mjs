import assert from "node:assert/strict";
import test from "node:test";
import {
  loadRealAgentEngineHarness,
  makeConfigureAckData,
  makeGetStateAckData,
} from "./helpers/agentEngineHarness.mjs";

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
