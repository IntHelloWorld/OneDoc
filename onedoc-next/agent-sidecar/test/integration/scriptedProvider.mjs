import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { parsePiEvent } from "../../dist/protocol.js";
import { createSidecarRuntime } from "../../dist/runtime.js";

const instanceId = "e33c".repeat(8);
const base = "https://fixture.invalid/team/v1";
const model = "deepseek-v4.1-flash";
const key = "synthetic-credential";
const env = {
  ONEDOC_NEXT_PI_INSTANCE: instanceId, ONEDOC_NEXT_PI_BASE_URL: base,
  ONEDOC_NEXT_PI_MODEL: model, OPENAI_API_KEY: key,
};
const request = (type, runId = randomUUID()) => ({ type, instanceId, requestId: randomUUID(), revision: 1, runId });
const prompt = (patch = {}) => ({
  ...request("prompt"), instruction: "Which section reports 40?", material: "", scope: "selection", ...patch,
});
const reply = (event, result, isError = false) => ({
  ...request("tool_result", event.runId), name: event.name, callId: event.callId, isError,
  resultJson: JSON.stringify(result),
});
const chunk = value => "data: " + JSON.stringify(value) + "\n\n";
const delta = (value, reason = null) =>
  chunk({ model, choices: [{ index: 0, delta: value, finish_reason: reason }] });
const done = "data: [DONE]\n\n";
const usage = (input, output) =>
  chunk({ model, choices: [], usage: { prompt_tokens: input, completion_tokens: output } });
const answer = (value = "Answer", reason = "stop") => delta({ content: value }, reason) + done;
const call = (name, args, id = "call-1") => ({
  id, type: "function", function: { name, arguments: typeof args === "string" ? args : JSON.stringify(args) },
});
const calls = (...items) => delta({
  tool_calls: items.map((item, index) => ({ index, ...item })),
}, "tool_calls") + done;
const success = { stopReason: "stop", hadToolError: false, answer: "Answer" };
const failed = (code = "PROVIDER", hadToolError = true) => ({ stopReason: "error", code, hadToolError });

function open(t, ...steps) {
  const events = [];
  const sent = [];
  const inbox = [];
  let ready = Promise.withResolvers();
  const runtime = createSidecarRuntime({
    env,
    emit(raw) {
      const event = parsePiEvent(raw);
      events.push(event);
      if (event.type === "tool_request" || event.type === "agent_end") {
        inbox.push(event);
        ready.resolve();
      }
    },
    fetch: async (url, init) => {
      sent.push({ url, ...init });
      const step = steps.shift();
      if (typeof step === "function") return step(init);
      if (!step) throw new Error("Unexpected provider request");
      return new Response(step, { headers: { "content-type": "text/event-stream" } });
    },
  });
  t.after(() => runtime.shutdown());
  const dispatch = command => {
    runtime.dispatch(command);
    return events.at(-1);
  };
  const ack = command => {
    const { type, instanceId, revision, requestId, runId, callId, name } = command;
    const event = dispatch(command);
    const expected = { type: "ack", instanceId, requestId, revision, command: type };
    if (runId) expected.runId = runId;
    if (callId) Object.assign(expected, { callId, name });
    assert.deepEqual(type === "abort" ? events.at(-2) : event, expected);
    return command;
  };
  const reject = (command, code) => {
    assert.deepEqual(dispatch(command), { type: "error", requestId: command.requestId, instanceId, code });
  };
  async function next(type) {
    if (!inbox.length) await ready.promise;
    ready = Promise.withResolvers();
    const event = inbox.shift();
    assert.equal(event.type, type, JSON.stringify(event));
    return event;
  }
  const tool = () => next("tool_request");
  const end = async (run, turns, expected) => {
    const event = await next("agent_end");
    assert.deepEqual(event, { type: "agent_end", instanceId, runId: run.runId, revision: 1, turns, ...expected });
  };
  ack({ type: "configure", instanceId, revision: 1, requestId: randomUUID() });
  return { ack, tool, end, reject, events, sent, shutdown: runtime.shutdown };
}

export {
  instanceId, base, model, key, request, prompt, reply, delta, done, usage, answer, call, calls, success, failed, open,
};
