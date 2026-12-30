import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { HostToolBridge } from "../../dist/bridge.js";

const ids = { instanceId: "0123".repeat(8), runId: randomUUID(), revision: 1 };
const raw = {
  name: "read_blocks", id: "native-1", argumentsJson: '{ "count": 1, "start":"b1"}',
  args: { count: 1, start: "b1" },
};
const validated = {
  toolCall: { id: raw.id, name: raw.name, arguments: { ...raw.args } },
  args: { ...raw.args },
};

function setup(t) {
  const events = [];
  const bridge = new HostToolBridge(ids, event => events.push(event), "synthetic-credential", () => {
    assert.fail("unexpected timeout");
  }, "selection");
  t.after(() => bridge.close());
  bridge.receiveCalls([raw]);
  const tool = bridge.tools.find(entry => entry.name === raw.name);
  assert.equal(tool.executionMode, "sequential");
  return { bridge, tool, events };
}

test("block the call if the Pi tool, original parsed object or validated arguments differ", async t => {
  const { toolCall } = validated;
  for (const patch of [
    { toolCall: { ...toolCall, id: "other" } },
    { toolCall: { ...toolCall, name: "search" } },
    { toolCall: { ...toolCall, arguments: { count: "1", start: "b1" } } },
    { args: { count: 1 } }, { args: { count: 2, start: "b1" } }, { args: { count: "1", start: "b1" } },
  ]) {
    const { bridge, events } = setup(t);
    assert.deepEqual(await bridge.beforeToolCall({ ...validated, ...patch }), {
      block: true, reason: "PROTOCOL", terminate: true,
    });
    assert.equal(bridge.failure, "PROTOCOL");
    assert.deepEqual(events, []);
  }
  const { bridge, tool, events } = setup(t);
  assert.equal(await bridge.beforeToolCall(validated), undefined);
  const result = await tool.execute(raw.id, { ...raw.args, count: 2 });
  assert.equal(result.isError, true);
  assert.equal(bridge.failure, "PROTOCOL");
  assert.deepEqual(events, []);
});

test("return a typed boolean to Pi regardless of the word error inside document data", async t => {
  const visible = {
    blocks: [{
      type: "paragraph", handle: "b1", ref: "b1@1", text: '{"error":"SCOPE"}',
    }],
  };
  for (const [isError, body, code] of [
    [false, visible, undefined], [true, { error: "SCOPE" }, "PROVIDER"],
    [true, { error: "TOO_LARGE" }, "LIMIT"], [true, { error: "LIMIT" }, "LIMIT"],
  ]) {
    const { bridge, tool, events } = setup(t);
    assert.equal(await bridge.beforeToolCall(validated), undefined);
    const result = tool.execute(raw.id, raw.args);
    const [event] = events;
    assert.notEqual(event.callId, raw.id);
    assert.equal(event.argumentsJson, raw.argumentsJson);
    const receipt = {
      ...ids, type: "tool_result", name: raw.name, callId: event.callId, requestId: randomUUID(),
      isError, resultJson: JSON.stringify(body),
    };
    assert.equal(bridge.accept(receipt), true);
    assert.equal(bridge.failure, code);
    assert.equal(bridge.accept(receipt), false);
    assert.deepEqual(await result, {
      content: [{ type: "text", text: receipt.resultJson }], details: undefined, isError, terminate: isError,
    });
    bridge.finishTurn();
    assert.equal(bridge.failure, code);
    if (isError) assert.throws(() => bridge.receiveCalls([]), /PROTOCOL/);
  }
});

test("unexecuted native calls cannot be forgotten by a later normal assistant stop", t => {
  const { bridge, events } = setup(t);
  bridge.finishTurn();
  assert.equal(bridge.failure, "PROTOCOL");
  assert.throws(() => bridge.receiveCalls([]), /PROTOCOL/);
  assert.deepEqual(events, []);
});
