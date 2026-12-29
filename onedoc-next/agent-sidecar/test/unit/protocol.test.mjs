import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { parsePiCommand, parsePiEvent } from "../../dist/protocol.js";
import { MAX_FRAME, parseJson, receive } from "../../dist/transport.js";

const instanceId = "faf0".repeat(8);
const request = { instanceId, requestId: randomUUID() };
const binding = { ...request, revision: 1 };
const configure = { type: "configure", ...binding };
const run = { runId: randomUUID(), ...binding };

test("command envelopes require exact fields, safe revisions and lowercase v4 UUIDs", () => {
  for (const value of [configure, { ...run, type: "check" }, { ...run, type: "abort" }]) {
    assert.deepEqual(parsePiCommand(value), value);
    for (const patch of [
      { instanceId: instanceId.toUpperCase() }, { instanceId: "1".repeat(31) }, { revision: 0 },
      { revision: "1" }, { revision: -1 }, { revision: 1.1 }, { revision: Number.MAX_SAFE_INTEGER + 1 },
      { requestId: "00000000-0000-0000-0000-000000000000" }, { requestId: null }, { apiKey: "blocked" },
      { runId: "not-a-uuid" }, { url: "https://other.invalid/v1" }, { type: "shutdown" },
    ]) assert.throws(() => parsePiCommand({ ...value, ...patch }), /PROTOCOL/);
  }
  assert.throws(() => parsePiCommand({ ...configure, runId: run.runId }), /PROTOCOL/);
  for (const raw of [null, [], "configure", { type: "check", ...binding }]) {
    assert.throws(() => parsePiCommand(raw), /PROTOCOL/);
  }
});

test("only correlated acknowledgements, closed error codes and valid terminal states pass", () => {
  const started = { ...run, type: "ack", command: "check" };
  const error = { ...request, type: "error", code: "NO_KEY" };
  const end = { instanceId, type: "agent_end", revision: 1, runId: run.runId, stopReason: "stop", hadToolError: false };
  for (const value of [
    { ...binding, type: "ack", command: "configure" }, started, { ...started, command: "abort" }, error, end,
    { ...end, stopReason: "error", code: "PROVIDER", hadToolError: true },
    { ...end, stopReason: "length", code: "LIMIT" }, { ...end, stopReason: "aborted" },
  ]) {
    assert.deepEqual(parsePiEvent(value), value);
    assert.throws(() => parsePiEvent({ ...value, content: "private" }), /PROTOCOL/);
  }
  for (const value of [
    { ...started, command: "configure" }, { ...started, runId: undefined }, { ...started, revision: "1" },
    { ...started, requestId: "bad" }, { ...started, command: "steer" }, { ...error, code: "internal text" },
    { ...end, stopReason: "pending" }, { ...end, hadToolError: 0 }, { ...end, hadToolError: true },
    { ...end, code: "NETWORK" }, { ...end, code: undefined }, { ...end, stopReason: "error", code: null },
    { ...end, stopReason: "error", code: "raw" }, { ...end, requestId: request.requestId },
  ]) assert.throws(() => parsePiEvent(value), /PROTOCOL/);
});

test("duplicate member aliases and unbounded nesting fail without body diagnostics", () => {
  assert.deepEqual(parseJson('{"a": [{"b": 1, "c":"x:y"}]}'), { a: [{ b: 1, c: "x:y" }] });
  for (const text of [
    String.raw`{"a":1,"\u0061":2}`, '{"x":[{"a":1,"a":2}]}', '{"n":1e999}',
    "[".repeat(65) + "]".repeat(65), "raw text", "",
  ]) assert.throws(() => parseJson(text), /^Error: PROTOCOL$/);
});

test("binary framing counts UTF-8 bytes, handles split characters and refuses partial frames", async () => {
  const values = [];
  const bytes = Buffer.from('"🍎"\n{}\n');
  await receive([bytes.subarray(0, 2), bytes.subarray(2)], value => values.push(value));
  assert.deepEqual(values, ["🍎", {}]);
  const exact = Buffer.from('"' + "x".repeat(MAX_FRAME - 2) + '"\n');
  await receive([exact], value => assert.equal(value.length, MAX_FRAME - 2));
  for (const chunks of [
    [Buffer.from("{}")], [Buffer.from([34, 255, 34, 10])], [Buffer.from("\n")],
    [Buffer.alloc(MAX_FRAME, 32), Buffer.from("{}\n")],
    [Buffer.from(" "), exact], [Buffer.from("\uFEFF{}\n")],
  ]) {
    let count = 0;
    await assert.rejects(receive(chunks, () => count++));
    assert.equal(count, 0);
  }
});
