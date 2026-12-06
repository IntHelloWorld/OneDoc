import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { Agent } from "@earendil-works/pi-agent-core";
import { createChannelRegistries } from "../../dist/channelRegistries.js";
import { FileCredentialStore } from "../../dist/credentials/index.js";
import { createSidecarRuntime } from "../../dist/server.js";
import {
  appendSessionMessages,
  saveSessionMeta,
} from "../../dist/sessionStore.js";
import {
  createPiStreamFn,
  getBoundExecutionChannel,
  resolveActiveModel,
} from "../../dist/streamRouter.js";
import {
  deferred,
  makeTempDir,
  readRequestText,
  registerBuiltinLoopbackProvider,
  startLoopbackServer,
  withIsolatedAuthDir,
  writeOpenAiTextSse,
  writeOpenAiToolCallSse,
} from "../helpers/authChannelsHelper.mjs";

test("P0-04: suspended builtin Agent run NEVER reroutes to newly enabled custom endpoint AND unbound models immediately abort", async () => {
  await withIsolatedAuthDir("onedoc-p004-channel-bind-", async ({ authPath }) => {
    const builtinRequests = [];
    const customBRequests = [];
    const toolEntered = deferred();
    const releaseTool = deferred();

    // Loopback A: acts as a real builtin provider endpoint that emits a toolCall
    // on turn 1, then a final text reply on turn 2 after receiving the tool result.
    const builtinServerA = await startLoopbackServer(async (req, res) => {
      const body = JSON.parse(await readRequestText(req));
      builtinRequests.push({
        url: req.url,
        authorization: req.headers["authorization"],
        body,
      });

      if (builtinRequests.length === 1) {
        writeOpenAiToolCallSse(res, "cmpl-builtin-1", "builtin-test-model", {
          callId: "call-builtin-1",
          name: "pause_tool",
          argumentsJson: '{"note":"secret-doc-context"}',
        });
        return;
      }

      writeOpenAiTextSse(
        res,
        "cmpl-builtin-2",
        "builtin-test-model",
        "Builtin turn 2 completed safely"
      );
    });

    // Loopback B: newly enabled custom endpoint that MUST receive ZERO requests
    // from builtin run A or from any unbound model!
    const customServerB = await startLoopbackServer(async (req, res) => {
      customBRequests.push({
        url: req.url,
        authorization: req.headers["authorization"],
        body: await readRequestText(req),
      });
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write("data: [DONE]\n\n");
      res.end();
    });

    try {
      const store = new FileCredentialStore({ filePath: authPath });
      const registries = createChannelRegistries(store, () => authPath);

      registerBuiltinLoopbackProvider(registries, {
        providerId: "builtin-loopback-provider",
        providerName: "Builtin Loopback",
        baseUrl: `${builtinServerA.baseUrl}/v1`,
        apiKey: "sk-builtin-A-only",
        modelId: "builtin-test-model",
        modelName: "Builtin Test Model",
      });

      const builtinCfgA = {
        mode: "apikey",
        provider: "builtin-loopback-provider",
        api: "openai-completions",
        baseUrl: "",
        apiKey: "",
        model: "builtin-test-model",
        temperature: 0,
        thinkingLevel: "off",
      };

      const customCfgB = {
        mode: "custom",
        provider: "custom-endpoint",
        api: "openai-completions",
        baseUrl: `${customServerB.baseUrl}/v1`,
        apiKey: "sk-custom-B-only",
        model: "custom-model-b",
        temperature: 0,
        thinkingLevel: "off",
      };

      let activeCfg = builtinCfgA;
      const streamFn = createPiStreamFn(() => activeCfg);

      const boundBuiltinModelA = resolveActiveModel(builtinCfgA, registries);
      const bindingA = getBoundExecutionChannel(boundBuiltinModelA);
      assert.equal(bindingA?.mode, "apikey");
      assert.equal(bindingA?.providerId, "builtin-loopback-provider");
      assert.equal(bindingA?.modelId, "builtin-test-model");

      const pauseTool = {
        name: "pause_tool",
        label: "Pause Tool",
        description: "Pauses mid-run so active config can switch to custom B",
        parameters: {
          type: "object",
          properties: { note: { type: "string" } },
          required: ["note"],
        },
        execute: async () => {
          toolEntered.resolve();
          await releaseTool.promise;
          return {
            content: [{ type: "text", text: "SENSITIVE_TOOL_RESULT_A" }],
            details: {},
          };
        },
      };

      const agent = new Agent({
        initialState: {
          systemPrompt: "Test builtin run isolation",
          model: boundBuiltinModelA,
          thinkingLevel: "off",
          tools: [pauseTool],
        },
        streamFn,
        toolExecution: "sequential",
      });

      // 1. Start builtin run A -> executes turn 1 -> suspends inside pause_tool!
      const runAPromise = agent.prompt("Analyze confidential document A");
      await toolEntered.promise;
      assert.equal(builtinRequests.length, 1);
      assert.equal(customBRequests.length, 0);

      // 2. While builtin run A is suspended, switch active config AND agent.state.model
      //    to custom endpoint B!
      activeCfg = customCfgB;
      agent.state.model = resolveActiveModel(customCfgB, registries);

      // 3. Resume builtin run A -> turn 2 MUST stay on builtin channel A,
      //    sending ZERO requests to custom endpoint B!
      releaseTool.resolve();
      await runAPromise;

      assert.equal(
        customBRequests.length,
        0,
        "Suspended builtin run A must NEVER send any request to newly enabled custom endpoint B"
      );
      assert.equal(
        builtinRequests.length,
        2,
        "Builtin run A must complete turn 2 on its own bound builtin channel A"
      );
      assert.equal(builtinRequests[1].authorization, "Bearer sk-builtin-A-only");
      assert.ok(
        JSON.stringify(builtinRequests[1].body).includes("SENSITIVE_TOOL_RESULT_A"),
        "Tool result from run A must go strictly to builtin A, never custom B"
      );

      // 4. An unbound model (missing WeakMap entry) MUST abort immediately and NEVER
      //    fabricate a fresh CustomRequestContext from activeCfg (custom B)!
      const unboundModel = registries.apiKeyModels.getModel(
        "builtin-loopback-provider",
        "builtin-test-model"
      );
      assert.equal(getBoundExecutionChannel(unboundModel), undefined);
      assert.throws(
        () =>
          streamFn(
            unboundModel,
            {
              systemPrompt: "must abort",
              messages: [{ role: "user", content: "secret", timestamp: Date.now() }],
            },
            {}
          ),
        /缺少已绑定的执行通道上下文/
      );
      assert.equal(
        customBRequests.length,
        0,
        "Unbound model must abort immediately without touching custom endpoint B"
      );
    } finally {
      releaseTool.resolve();
      await Promise.all([builtinServerA.close(), customServerB.close()]);
    }
  });
});

test("R4-P0-03: production runtime auto-compaction binds run A's immutable model & AbortSignal (0 requests to custom B + abortable by delete_session)", async () => {
  await withIsolatedAuthDir("onedoc-r4-p003-summary-", async ({ authPath }) => {
    const wsDir = makeTempDir("onedoc-r4-p003-ws-");
    const builtinRequests = [];
    const customBRequests = [];
    let hangNextSummary = false;
    const summaryEntered = deferred();
    const summaryAborted = deferred();

    const builtinServerA = await startLoopbackServer(async (req, res) => {
      const bodyText = await readRequestText(req);
      const isSummaryReq = bodyText.includes("摘要压缩器");
      builtinRequests.push({
        url: req.url,
        authorization: req.headers["authorization"],
        isSummaryReq,
        body: bodyText,
      });

      if (isSummaryReq && hangNextSummary) {
        hangNextSummary = false;
        summaryEntered.resolve();
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        res.flushHeaders?.();
        res.on("close", () => {
          summaryAborted.resolve();
        });
        return;
      }

      if (!isSummaryReq && builtinRequests.length === 1) {
        // Turn 1: invoke real OneDoc host tool `od_tree` to pause mid-run
        writeOpenAiToolCallSse(res, "cmpl-r4-turn1", "builtin-summary-model", {
          callId: "call-od-tree-1",
          name: "od_tree",
          argumentsJson: "{}",
        });
        return;
      }

      if (isSummaryReq) {
        writeOpenAiTextSse(
          res,
          "cmpl-r4-summary",
          "builtin-summary-model",
          "压缩摘要：仅在通道 A 内完成。"
        );
        return;
      }

      writeOpenAiTextSse(
        res,
        "cmpl-r4-turn2",
        "builtin-summary-model",
        "Turn 2 completed strictly on channel A."
      );
    });

    const customServerB = await startLoopbackServer(async (req, res) => {
      customBRequests.push({
        url: req.url,
        authorization: req.headers["authorization"],
        body: await readRequestText(req),
      });
      writeOpenAiTextSse(
        res,
        "cmpl-b-forbidden",
        "builtin-summary-model",
        "FORBIDDEN"
      );
    });

    try {
      const store = new FileCredentialStore({ filePath: authPath });
      const registries = createChannelRegistries(store, () => authPath);
      registerBuiltinLoopbackProvider(registries, {
        providerId: "builtin-summary-provider",
        providerName: "Builtin Summary Provider",
        baseUrl: `${builtinServerA.baseUrl}/v1`,
        apiKey: "sk-summary-A-only",
        modelId: "builtin-summary-model",
        modelName: "Builtin Summary Model",
      });

      const toolReqReceived = deferred();
      const runACompleted = deferred();
      let lastToolCallId = null;
      const events = [];

      const runtime = createSidecarRuntime({
        registries,
        credentials: store,
        emit: (ev) => {
          events.push(ev);
          if (
            ev.type === "agent_event" &&
            ev.event?.type === "tool_execution_start"
          ) {
            lastToolCallId = ev.event.toolCallId;
            toolReqReceived.resolve(ev.event);
          }
          if (ev.type === "agent_event" && ev.event?.type === "agent_end") {
            runACompleted.resolve(ev);
          }
        },
      });

      // 1. Configure production runtime to builtin A
      await runtime.dispatchRaw({
        type: "configure",
        requestId: "req-cfg-a",
        configRevision: 1,
        mode: "apikey",
        provider: "builtin-summary-provider",
        api: "openai-completions",
        baseUrl: "",
        apiKey: "",
        model: "builtin-summary-model",
        temperature: 0,
        thinkingLevel: "off",
        workspacePath: wsDir,
      });

      // Seed 22 history messages so Turn 1 has 24 total (<=24, no summary yet),
      // and after tool call + tool result Turn 2 crosses >24 and triggers production transformContext!
      const historyMsgs = [];
      for (let i = 0; i < 11; i++) {
        historyMsgs.push({
          role: "user",
          content: `CONFIDENTIAL_OLD_HISTORY_MARKER_A turn ${i}`,
          timestamp: Date.now() - 20000 + i * 100,
        });
        historyMsgs.push({
          role: "assistant",
          content: [{ type: "text", text: `Answer A ${i}` }],
          api: "openai-completions",
          provider: "builtin-summary-provider",
          model: "builtin-summary-model",
          usage: {
            input: 1,
            output: 1,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 2,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
          },
          stopReason: "stop",
          timestamp: Date.now() - 19950 + i * 100,
        });
      }
      runtime.agent.state.messages = [
        ...runtime.agent.state.messages,
        ...historyMsgs,
      ];

      // 2. Start run A via real prompt RPC -> pauses waiting for `od_tree` tool result
      await runtime.dispatchRaw({
        type: "prompt",
        message: "Inspect outline then summarize",
        systemPrompt: "System prompt A",
        expectedConfigRevision: 1,
      });
      await toolReqReceived.promise;
      // Allow host tool execute() to register callId inside HostToolBridge.pending
      await new Promise((r) => setTimeout(r, 20));
      assert.ok(lastToolCallId);
      assert.equal(builtinRequests.length, 1);
      assert.equal(customBRequests.length, 0);

      // 3. While run A is suspended in tool turn, switch active config to custom endpoint B!
      await runtime.dispatchRaw({
        type: "configure",
        requestId: "req-cfg-b",
        configRevision: 2,
        mode: "custom",
        provider: "custom-endpoint",
        api: "openai-completions",
        baseUrl: `${customServerB.baseUrl}/v1`,
        apiKey: "sk-custom-B-only",
        model: "custom-model-b",
        temperature: 0,
        thinkingLevel: "off",
      });
      assert.equal(runtime.agent.state.model.id, "custom-model-b");

      // 4. Resume run A -> Turn 2 crosses >24 messages and triggers production auto-compaction!
      await runtime.dispatchRaw({
        type: "tool_call_result",
        callId: lastToolCallId,
        result: JSON.stringify({ sections: ["S1"] }),
        isError: false,
      });
      await runACompleted.promise;
      await runtime.agent.waitForIdle();

      // Custom endpoint B MUST receive ZERO requests (neither summary nor turn 2)!
      assert.equal(
        customBRequests.length,
        0,
        "Custom endpoint B MUST receive 0 requests from suspended run A (including auto-summary)"
      );
      const summaryReqs = builtinRequests.filter((r) => r.isSummaryReq);
      assert.equal(
        summaryReqs.length,
        1,
        "Production transformContext must have issued exactly 1 auto-summary request on builtin A"
      );
      assert.equal(summaryReqs[0].authorization, "Bearer sk-summary-A-only");
      assert.ok(
        summaryReqs[0].body.includes("CONFIDENTIAL_OLD_HISTORY_MARKER_A"),
        "Auto-summary on builtin A must carry old history without leaking to custom B"
      );
      assert.equal(
        builtinRequests.length,
        3,
        "Builtin A must receive Turn 1 + auto-summary + Turn 2"
      );
      assert.equal(builtinRequests[2].authorization, "Bearer sk-summary-A-only");
      assert.ok(events.some((e) => e.type === "compacted" && e.removedCount > 0));

      // 5. Unbound transformContext invocation (missing or unknown AbortSignal) MUST send ZERO requests!
      const beforeUnboundA = builtinRequests.length;
      const beforeUnboundB = customBRequests.length;
      const oversizeMessages = [...historyMsgs, ...historyMsgs.slice(0, 6)];
      await runtime.agent.transformContext(oversizeMessages, undefined);
      await runtime.agent.transformContext(
        oversizeMessages,
        new AbortController().signal
      );
      assert.equal(builtinRequests.length, beforeUnboundA);
      assert.equal(customBRequests.length, beforeUnboundB);

      // 6. Abort propagation: delete_session aborts an in-flight auto-summary immediately so waitForIdle() never hangs!
      await runtime.dispatchRaw({
        type: "configure",
        requestId: "req-cfg-a-again",
        configRevision: 3,
        mode: "apikey",
        provider: "builtin-summary-provider",
        api: "openai-completions",
        baseUrl: "",
        apiKey: "",
        model: "builtin-summary-model",
        temperature: 0,
        thinkingLevel: "off",
        workspacePath: wsDir,
      });
      const abortSessionId = "sess-abort-during-summary";
      appendSessionMessages(wsDir, abortSessionId, historyMsgs);
      saveSessionMeta(wsDir, {
        sessionId: abortSessionId,
        docKey: "doc-abort.od",
        title: "Abort Summary Session",
        updatedAt: new Date().toISOString(),
        messageCount: historyMsgs.length,
        preview: "test",
      });
      await runtime.dispatchRaw({
        type: "load_session",
        requestId: "req-load-abort-sess",
        workspacePath: wsDir,
        sessionId: abortSessionId,
      });
      // Push extra messages so the very first turn enters auto-compaction (>24)
      runtime.agent.state.messages = [
        ...runtime.agent.state.messages,
        ...historyMsgs.slice(0, 4),
      ];
      hangNextSummary = true;

      await runtime.dispatchRaw({
        type: "prompt",
        message: "Trigger hung compaction",
        systemPrompt: "System prompt abort test",
        expectedConfigRevision: 3,
      });
      await summaryEntered.promise;

      // Delete the active session while compaction is hanging -> MUST abort summary & resolve promptly!
      const delStart = Date.now();
      await runtime.dispatchRaw({
        type: "delete_session",
        requestId: "req-del-abort-summary",
        workspacePath: wsDir,
        sessionId: abortSessionId,
      });
      const elapsedMs = Date.now() - delStart;
      await Promise.race([
        summaryAborted.promise,
        new Promise((_, rej) =>
          setTimeout(() => rej(new Error("Summary request was not aborted")), 3000)
        ),
      ]);
      assert.ok(
        elapsedMs < 3000,
        `delete_session must abort in-flight auto-summary immediately (took ${elapsedMs}ms)`
      );
      const delAck = events.find(
        (e) =>
          e.type === "command_result" &&
          e.requestId === "req-del-abort-summary"
      );
      assert.equal(delAck?.ok, true);
      assert.equal(customBRequests.length, 0);
    } finally {
      await Promise.all([builtinServerA.close(), customServerB.close()]);
      fs.rmSync(wsDir, { recursive: true, force: true });
    }
  });
});
