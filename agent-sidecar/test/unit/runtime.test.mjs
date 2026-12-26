import assert from "node:assert/strict";
import test from "node:test";
import { ONEDOC_TOOL_NAMES } from "../../dist/protocol/index.js";
import { createSidecarRuntime } from "../../dist/runtime.js";

test("od_edit sends only valid, uncoerced model arguments to the host", async () => {
  const summary = "Remove draft";
  const oldText = " draft";
  const edits = [{ oldText, newText: "" }];
  const args = [
    { summary, oldText },
    { summary, oldText, newText: "" },
    { summary, edits: [] },
    { summary, edits: edits[0] },
    { edits },
    { summary: false, edits },
    { summary, edits: [{ oldText }] },
    { summary, edits: [{ oldText, newText: null }] },
    { summary, edits: [{ oldText, newText: 0 }] },
    { summary, edits: [{ startLine: "3", newText: "" }], expectedRevision: "revision" },
    { summary, edits: [{ action:"appendRow",blockId:"form",values:[{ fieldKey:"key",newText:42 }] }] },
    { summary, edits: [{ action:"newTable",afterBlockId:"body",layoutId:"table",headers:["Name"],rows:[[null]] }] },
    { summary, edits },
  ];
  const requests = [];
  const errors = [];
  let firstTurn = true;
  const runtime = createSidecarRuntime({
    streamFnFactory: () => () => {
      const message = {
        role: "assistant",
        content: firstTurn ? args.map((value, i) => ({
          type: "toolCall", id: `call-${i}`, name: "od_edit", arguments: value,
        })) : [{ type: "text", text: "Done" }],
        stopReason: firstTurn ? "toolUse" : "stop",
        timestamp: Date.now(),
      };
      firstTurn = false;
      return {
        async result() { return message; },
        async *[Symbol.asyncIterator]() { yield { type: "done", message }; },
      };
    },
    emit(ev) {
      if (ev.type === "tool_call_request") {
        requests.push(ev.args);
        void runtime.dispatchRaw({ type: "tool_call_result", callId: ev.callId, result: "{}" });
      } else if (ev.event?.type === "tool_execution_end") {
        errors.push(ev.event.isError);
      }
    },
  });

  await runtime.agent.prompt("Edit the draft");
  assert.deepEqual(requests, [{ summary, edits }]);
  assert.deepEqual(errors, args.map((_, i) => i !== args.length - 1));
});

test("SidecarRuntime: injectable emit decouples ready, get_state, reset, and invalid JSON handling from stdio", async () => {
  const events = [];
  const runtime = createSidecarRuntime({
    emit: (ev) => events.push(ev),
    catalogLoader: async () => ({ providers: [], authFilePath: "/mock/auth.json" }),
  });

  // 1. Initial ready announces all 13 tools and catalog loads cleanly
  runtime.emitInitialReadyAndCatalog();
  await Promise.resolve();
  const readyEv = events.find((e) => e.type === "ready");
  assert.ok(readyEv, "must emit ready event");
  assert.deepEqual(readyEv.tools, [...ONEDOC_TOOL_NAMES]);
  const catalogEv = events.find((e) => e.type === "providers_catalog");
  assert.ok(catalogEv, "must emit providers_catalog event");
  assert.equal(catalogEv.authFilePath, "/mock/auth.json");

  // 2. Invalid JSON line emits structured error without throwing
  await runtime.dispatchLine("{broken-json");
  const parseErr = events.find(
    (e) => e.type === "error" && e.error.includes("无效 RPC 指令 JSON")
  );
  assert.ok(parseErr, "malformed JSON must emit error event");

  // 3. Unknown command with requestId emits command_result ok:false
  await runtime.dispatchRaw({ type: "nonexistent_cmd", requestId: "req-bad-1" });
  const badAck = events.find(
    (e) => e.type === "command_result" && e.requestId === "req-bad-1"
  );
  assert.equal(badAck?.ok, false);
  assert.match(badAck?.error ?? "", /未知或无效的 RPC 指令类型/);

  // 4. get_state returns accurate snapshot
  await runtime.dispatchRaw({ type: "get_state", requestId: "req-state-1" });
  const stateAck = events.find(
    (e) => e.type === "command_result" && e.requestId === "req-state-1"
  );
  assert.equal(stateAck?.ok, true);
  assert.equal(stateAck?.data?.isStreaming, false);
  assert.equal(stateAck?.data?.tools?.length, 13);
  assert.equal(stateAck?.data?.configRevision, 0);

  // 5. reset updates sessionId and docKey cleanly
  await runtime.dispatchRaw({
    type: "reset",
    requestId: "req-reset-1",
    sessionId: "sess-unit-reset",
    docKey: "docs/report.od",
  });
  const resetAck = events.find(
    (e) => e.type === "command_result" && e.requestId === "req-reset-1"
  );
  assert.equal(resetAck?.ok, true);
  assert.equal(resetAck?.data?.sessionId, "sess-unit-reset");
  assert.equal(resetAck?.data?.docKey, "docs/report.od");
  assert.equal(runtime.getCurrentSessionId(), "sess-unit-reset");
  assert.equal(runtime.getConfig().docKey, "docs/report.od");
});

test("SidecarRuntime: routes tool_call_result directly into agent HostToolBridge preserving real boolean isError", async () => {
  const events = [];
  const runtime = createSidecarRuntime({
    emit: (ev) => events.push(ev),
    catalogLoader: async () => ({ providers: [], authFilePath: "/mock/auth.json" }),
  });

  const searchTool = runtime.agent.state.tools.find((t) => t.name === "od_search");
  assert.ok(searchTool, "od_search must be attached to runtime agent");

  // Case A: normal success containing literal `"error"`
  const okPromise = searchTool.execute("rt-call-ok", { query: "error" });
  const reqA = events.find(
    (e) => e.type === "tool_call_request" && e.callId === "rt-call-ok"
  );
  assert.ok(reqA);
  await runtime.dispatchRaw({
    type: "tool_call_result",
    callId: "rt-call-ok",
    result: '{"query":"error","hits":[]}',
    isError: false,
  });
  const resA = await okPromise;
  assert.equal(resA.isError, false);
  assert.equal(resA.content[0].text, '{"query":"error","hits":[]}');

  // Case B: explicit error
  const errPromise = searchTool.execute("rt-call-err", { query: "" });
  await runtime.dispatchRaw({
    type: "tool_call_result",
    callId: "rt-call-err",
    result: '{"error":"query 不能为空"}',
    isError: true,
  });
  const resB = await errPromise;
  assert.equal(resB.isError, true);
  assert.equal(resB.content[0].text, '{"error":"query 不能为空"}');
});
