import assert from "node:assert/strict";
import test from "node:test";
import { inspectResponse } from "../../dist/response.js";
import {
  base, model, key, prompt, reply, delta, done, answer, call, calls, success, failed, open, usage,
} from "./scriptedProvider.mjs";

const detail = { type: "reasoning.encrypted", index: 0, data: "Opaque+Token/-_.~:!" };
const metadata = (data = detail.data, index = 0) => ({ reasoning_details: [{ ...detail, data, index }] });
const inspect = raw => inspectResponse(
  new Response(raw), base + "/chat/completions", model, key, new AbortController().signal, true,
);
const forbidden = /reasoning|Opaque|hidden|private|signature/i;
const partial = '{ "start" : "\\u0062';
const tail = '1", "count" : 1 }';
const raw = partial + tail;
const read = delta({
  role: "assistant", ...metadata(), reasoning_content: "hidden", reasoning: "private", reasoning_text: "signature",
  tool_calls: [{ index: 0, ...call("read_blocks", partial) }],
}) + delta({
  ...metadata("Opaque-2", 1), tool_calls: [{ index: 0, function: { arguments: tail } }],
}, "tool_calls") + usage(10, 5) + done;

test("validated SSE strips all replay fields before Pi while retaining original argument strings", async () => {
  const result = await inspect(read.replaceAll("\n", "\r\n"));
  assert.deepEqual(result.calls, [{
    name: "read_blocks", id: "call-1", argumentsJson: raw, args: { start: "b1", count: 1 },
  }]);
  assert.deepEqual(result.usage, { inputTokens: 10, outputTokens: 5 });
  const body = await result.stream.text();
  assert.doesNotMatch(body, forbidden);
  assert.ok(body.endsWith(done));
  const events = body.slice(0, -done.length).trim().split("\n\n").map(e => JSON.parse(e.slice(5)));
  assert.deepEqual(events.slice(0, 2).map(e => e.choices[0].delta.tool_calls[0].function.arguments), [partial, tail]);
  assert.deepEqual(events.at(-1).usage, { prompt_tokens: 10, completion_tokens: 5 });
});

test("an empty encrypted marker neither adds a tool nor substitutes for a complete response", async () => {
  const marker = delta(metadata(""));
  const output = await inspect(marker + read);
  assert.deepEqual(output.calls.map(c => c.argumentsJson), [raw]);
  assert.doesNotMatch(await output.stream.text(), forbidden);
  await assert.rejects(inspect(marker + done), { message: "PROVIDER" });
  await assert.rejects(inspect(marker + answer().replace(done, "")), { message: "PROVIDER" });
});

test("real Pi cannot replay structured or raw reasoning in later write turns", async t => {
  const edit = { ref: "b1@1", field: "text", oldText: "40", newText: "43" };
  const editResponse = delta({ reasoning_content: "hidden" }) +
    calls(call("edit_text", edit, "call-2")).replace(done, usage(20, 4) + done);
  const final = delta({ ...metadata(""), content: "Answer" }, "stop") + usage(30, 1) + done;
  const host = open(t, read, editResponse, final);
  const run = host.ack(prompt({ scope: "edit_selection" }));
  const first = await host.tool();
  assert.equal(first.argumentsJson, raw);
  const blocks = [{ type: "paragraph", handle: "b1", ref: "b1@1", text: "Passed 40" }];
  host.ack(reply(first, { blocks }));
  const second = await host.tool();
  assert.deepEqual(JSON.parse(second.argumentsJson), edit);
  host.ack(reply(second, { ref: "b1@2", value: "Passed 43" }));
  await host.end(run, 3, { ...success, inputTokens: 60, outputTokens: 10 });
  assert.doesNotMatch(JSON.stringify(host.events), forbidden);
  assert.equal(host.sent.length, 3);
  for (const { body } of host.sent) assert.doesNotMatch(body, forbidden);
  const transcript = JSON.parse(host.sent[2].body).messages;
  assert.deepEqual(transcript.map(m => m.role), ["system", "user", "assistant", "tool", "assistant", "tool"]);
  assert.deepEqual(JSON.parse(transcript[3].content), { blocks });
  assert.deepEqual(JSON.parse(transcript[5].content), { ref: "b1@2", value: "Passed 43" });
});

test("invalid details, refusal, malformed tool arguments or incomplete streams fail before a tool runs", async t => {
  const invalid = [
    [], {}, [null], [detail, detail], [{ ...detail, type: "reasoning.summary" }],
    [{ ...detail, type: "reasoning.text", text: "private" }], [{ ...detail, type: "unknown" }],
    [{ ...detail, extra: true }], [{ ...detail, id: null }], [{ ...detail, format: "unknown" }],
    ...[undefined, 0, null, " ", "private text", "\n", "α", "\u007f"].map(data => [{ ...detail, data }]),
    ...[undefined, -1, 0.5, "0", true, null, 256].map(index => [{ ...detail, index }]),
  ];
  const tool = calls(call("get_outline", {}));
  for (const data of [
    ...invalid.map(reasoning_details => delta({ reasoning_details }) + tool),
    delta({ ...metadata(), refusal: "private" }) + tool,
    delta(metadata()).replace('"index":0,"data"', '"index":7,"index":0,"data"') + tool,
    delta(metadata()) + tool.replace(done, ""),
  ]) {
    const host = open(t, data);
    const run = host.ack(prompt());
    await host.end(run, 1, failed("PROVIDER", false));
    assert.equal(host.sent.length, 1);
    assert.doesNotMatch(JSON.stringify(host.events), forbidden);
  }
  const invalidCall = open(t, delta(metadata()) + calls(call("read_blocks", '{"count":1,"count":2}')));
  const run = invalidCall.ack(prompt());
  await invalidCall.end(run, 1, failed());
  assert.equal(invalidCall.sent.length, 1);
});

test("metadata byte limits and direct, escaped or split echoes fail before any forwarding", async () => {
  const one = key.slice(0, 7), two = key.slice(7);
  const remaining = 128 * 1024 - 1;
  const max = delta(metadata("A".repeat(remaining))) + delta(metadata("B", 255));
  const accepted = await inspect(max + answer());
  assert.doesNotMatch(await accepted.stream.text(), forbidden);
  await assert.rejects(inspect(max + delta(metadata("C")) + answer()), { message: "LIMIT" });
  for (const prefix of [
    delta(metadata(key)), delta(metadata(key)).replace(key, "\\u0073" + key.slice(1)),
    delta(metadata(one)) + delta({ content: "mask" }) + delta(metadata(two)),
    delta(metadata(one)) + delta({ reasoning_content: two }),
    delta({ content: one }) + delta(metadata(two)),
    delta({ reasoning_content: one }) + delta(metadata()) + delta({ content: two }),
  ]) await assert.rejects(inspect(prefix + answer()), { message: "ECHO" });
});
