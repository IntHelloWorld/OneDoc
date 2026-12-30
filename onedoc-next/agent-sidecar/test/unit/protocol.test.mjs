import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { parsePiCommand, parsePiEvent } from "../../dist/protocol.js";
import { parseJson } from "../../dist/json.js";
import { parseToolArgs, TOOL_DEFINITIONS, toolsForScope } from "../../dist/tools.js";
import { MAX_FRAME, receive } from "../../dist/transport.js";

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

test("read-only declarations match strict arguments without defaults, repairs or type coercion", () => {
  const cursor = randomUUID();
  for (const scope of ["document", "selection"]) {
    assert.deepEqual(toolsForScope(scope).map(def => def.name), ["get_outline", "read_blocks", "search"]);
  }
  for (const { parameters } of TOOL_DEFINITIONS) assert.equal(parameters.additionalProperties, false);
  for (const [name, args] of [
    ["get_outline", {}], ["get_outline", { cursor }],
    ["read_blocks", {}], ["read_blocks", { cursor }], ["read_blocks", { count: 80, start: "b10000" }],
    ["read_blocks", { rowStart: 1 }], ["read_blocks", { start: "b1", count: 1, rowCount: 1000 }],
    ["read_blocks", { rowStart: 1000, rowCount: 1 }], ["search", { query: "0" }],
    ["search", { query: "🍎".repeat(256), cursor }],
  ]) assert.deepEqual(parseToolArgs(name, JSON.stringify(args)), args);
  for (const [name, args] of [
    ...["read_file", "edit_text", "insert_blocks", "READ_BLOCKS", "constructor"].map(name => [name, {}]),
    ["get_outline", { cursor: "" }], ["get_outline", { cursor: null }], ["get_outline", { start: "b1" }],
    ["read_blocks", { count: 0 }], ["read_blocks", { count: "1" }], ["read_blocks", { count: 81 }],
    ["read_blocks", { count: 1.5 }], ["read_blocks", { count: 2, rowStart: 1 }],
    ["read_blocks", { count: 2, rowCount: 1 }], ["read_blocks", { rowCount: 0 }],
    ["read_blocks", { rowStart: null }], ["read_blocks", { rowStart: 1001 }],
    ["read_blocks", { cursor, count: 1 }], ["read_blocks", { cursor, rowStart: 1 }],
    ["read_blocks", { cursor, start: "b1" }], ["read_blocks", { cursor: "x" }],
    ...["b0", "b01", "B1", "b1@1", "b11281", 1, null].map(start => ["read_blocks", { start }]),
    ["search", { cursor }], ["search", { query: " " }], ["search", { query: "\u0000" }],
    ["search", { query: "\udc00" }], ["search", { query: "🍎".repeat(257) }],
    ["search", { query: "a", regexp: false }], ["search", { query: "a", cursor: "b2" }],
  ]) assert.throws(() => parseToolArgs(name, JSON.stringify(args)), /^Error: PROTOCOL$/);
  for (const raw of ["[]", "null", "1", "{", '{"\\u0071uery":"x","query":"y"}', '{"__proto__":"x"}']) {
    assert.throws(() => parseToolArgs("search", raw), /^Error: PROTOCOL$/);
  }
  const padded = "{}" + " ".repeat(131070);
  assert.deepEqual(parseToolArgs("get_outline", padded), {});
  assert.throws(() => parseToolArgs("get_outline", padded + " "), /PROTOCOL/);
});

test("prompt and tool receipts require bounded literal text, exact IDs and boolean errors", () => {
  const prompt = { ...run, type: "prompt", instruction: " Why? ", material: "", scope: "selection" };
  const receipt = {
    ...run, type: "tool_result", callId: randomUUID(), name: "search", isError: false, resultJson: '{"matches":[]}',
  };
  const max = "🍎".repeat(2048);
  for (const value of [
    prompt, { ...prompt, instruction: max, material: max, scope: "document" },
    receipt, { ...receipt, isError: true, resultJson: '{"error":"UNKNOWN"}' },
  ]) assert.deepEqual(parsePiCommand(value), value);
  for (const patch of [
    { scope: "append_all" }, { instruction: "" }, { instruction: " \n" }, { instruction: max + "a" },
    { material: max + "x" }, { instruction: "\ud800" }, { material: "\0" }, { material: null },
    { instruction: { text: "why?" } }, { documentId: "private" }, { messages: [] },
  ]) assert.throws(() => parsePiCommand({ ...prompt, ...patch }), /PROTOCOL/);
  for (const patch of [
    { isError: 1 }, { isError: "false" }, { name: "read_file" }, { resultJson: "{} " + " ".repeat(131070) },
    { resultJson: '{"b":1,"b":2}' }, { resultJson: "null" }, { callId: "native" },
  ]) assert.throws(() => parsePiCommand({ ...receipt, ...patch }), /PROTOCOL/);
});

test("prompt events distinguish delivery, bounded turns and clean answers from failure", () => {
  const ids = { instanceId, revision: 1, runId: run.runId };
  const fields = { callId: randomUUID(), name: "read_blocks" };
  const ack = { ...run, type: "ack", command: "tool_result", ...fields };
  const tool = { ...ids, type: "tool_request", ...fields, argumentsJson: "{}" };
  const turn = { ...ids, type: "turn_end", turn: 1 };
  const good = { ...ids, type: "agent_end", stopReason: "stop", hadToolError: false, turns: 1, answer: "yes" };
  const bad = { ...ids, type: "agent_end", stopReason: "error", hadToolError: true, turns: 0, code: "PROTOCOL" };
  const max = "🍎".repeat(8192);
  for (const value of [
    { ...run, type: "ack", command: "prompt" }, ack, tool, turn, { ...turn, turn: 8 }, good, bad,
    { ...good, answer: max, turns: 8, inputTokens: 2_147_483_647, outputTokens: 0 },
    { ...bad, stopReason: "aborted", turns: 7 }, { ...bad, stopReason: "length", outputTokens: 42 },
  ]) {
    assert.deepEqual(parsePiEvent(value), value);
    assert.throws(() => parsePiEvent({ ...value, reasoning: "private" }), /PROTOCOL/);
  }
  for (const value of [
    { ...ack, name: null }, { ...ack, callId: "bad" }, { ...tool, name: "unknown" },
    { ...tool, argumentsJson: '{"count":"1"}' }, { ...tool, argumentsJson: "{" }, { ...tool, requestId: randomUUID() },
    { ...turn, turn: 0 }, { ...turn, turn: 9 }, { ...turn, turn: 1.5 }, { ...turn, turn: "1" },
    { ...good, turns: 0 }, { ...good, turns: 9 }, { ...good, hadToolError: true }, { ...good, code: "PROVIDER" },
    { ...good, answer: "" }, { ...good, answer: " yes" }, { ...good, answer: "yes\n" }, { ...good, answer: "\0" },
    { ...good, answer: max + "x" }, { ...bad, answer: "no" }, { ...bad, inputTokens: 2_147_483_648 },
    { ...bad, outputTokens: -1 }, { ...bad, inputTokens: null }, { ...bad, turns: undefined },
  ]) assert.throws(() => parsePiEvent(value), /PROTOCOL/);
});
