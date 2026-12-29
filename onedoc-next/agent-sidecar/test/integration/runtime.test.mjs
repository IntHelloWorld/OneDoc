import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { EventEmitter, once } from "node:events";
import test from "node:test";
import { createSidecarRuntime } from "../../dist/runtime.js";
import { parsePiEvent } from "../../dist/protocol.js";

const instanceId = "abc0".repeat(8);
const base = "https://fixture.invalid/team/v1";
const model = "deepseek-v4.1-flash";
const key = "synthetic-credential";
const settings = {
  ONEDOC_NEXT_PI_INSTANCE: instanceId,
  ONEDOC_NEXT_PI_BASE_URL: base,
  ONEDOC_NEXT_PI_MODEL: model,
  OPENAI_API_KEY: key,
};
const configure = (revision = 1) => ({ type: "configure", instanceId, requestId: randomUUID(), revision });
const check = (revision = 1) => ({ ...configure(revision), type: "check", runId: randomUUID() });
const abort = run => ({ ...run, type: "abort", requestId: randomUUID() });
const chunk = value => "data: " + JSON.stringify(value) + "\n\n";
const delta = (value, reason = null) =>
  chunk({ model, choices: [{ index: 0, delta: value, finish_reason: reason }] });
const done = "data: [DONE]\n\n";
const ok = delta({ content: "OK" }, "stop") + done;
const terminal = run => ({
  type: "agent_end", instanceId, runId: run.runId, revision: run.revision, stopReason: "stop", hadToolError: false,
});
const ack = ({ type, ...rest }) => ({ ...rest, type: "ack", command: type });
const rejected = ({ requestId }, code) => ({ type: "error", requestId, instanceId, code });

function harness(send, env = settings) {
  const events = [];
  const endpoint = new EventEmitter();
  let count = 0;
  const runtime = createSidecarRuntime({
    env,
    emit(event) {
      events.push(parsePiEvent(event));
      if (event.type === "agent_end") endpoint.emit("end", event);
    },
    fetch: async (...args) => {
      count++;
      return send(...args);
    },
  });
  const dispatch = command => {
    runtime.dispatch(command);
    return events.at(-1);
  };
  const complete = async (run = check()) => {
    const end = once(endpoint, "end", { signal: AbortSignal.timeout(3000) });
    assert.deepEqual(dispatch(run), ack(run));
    const [last] = await end;
    return last;
  };
  return { dispatch, complete, events, shutdown:runtime.shutdown, requests: () => count };
}

function open(send, env) {
  const host = harness(send, env);
  const command = configure();
  assert.deepEqual(host.dispatch(command), ack(command));
  return host;
}

function stream(parts) {
  return new Response(new ReadableStream({
    start(controller) {
      for (const part of parts) controller.enqueue(Buffer.from(part));
      controller.close();
    },
  }));
}

test("real Pi check sends only the fixed synthetic prompt, reads SSE fragments and returns no text", async () => {
  let observed;
  const env = { ...settings };
  const host = open(async (url, init) => {
    observed = { url, ...init };
    const text = delta({ role: "assistant", reasoning_content: "private" }) + delta({ content: "O" }) +
      delta({ content: "K" }) + delta({}, "stop") +
      chunk({ model, choices: [], usage: { prompt_tokens: 10, completion_tokens: 5 } }) + done;
    return stream([text.slice(0, 3), text.slice(3, -4), text.slice(-4)]);
  }, env);
  env.ONEDOC_NEXT_PI_BASE_URL = "https://different.invalid/v1";
  env.OPENAI_API_KEY = "changed";
  assert.equal(host.requests(), 0);
  const run = check();
  assert.deepEqual(await host.complete(run), terminal(run));
  assert.equal(observed.url, base + "/chat/completions");
  assert.equal(observed.method, "POST");
  assert.equal(observed.redirect, "manual");
  assert.equal(observed.credentials, "omit");
  assert.deepEqual(observed.headers, {
    authorization: "Bearer " + key, "content-type": "application/json", accept: "text/event-stream",
  });
  assert.deepEqual(JSON.parse(observed.body), {
    model, stream: true, store: false, temperature: 0, max_completion_tokens: 2048,
    messages: [
      { role: "system", content: "You are a connectivity check assistant. Reply only with OK." },
      { role: "user", content: [{ type: "text", text: "Reply with OK" }] },
    ],
    stream_options: { include_usage: true },
  });
  assert.equal(host.requests(), 1);
  assert.doesNotMatch(JSON.stringify(host.events), /private|fixture|synthetic|OK/);
});

test("unapproved destinations, malformed keys and unsafe transport settings cannot send", () => {
  const invalid = [
    "http://fixture.invalid/v1", "https://fixture.invalid", base + "/", base + "/../v1",
    "https://u:p@fixture.invalid/v1", "https://x@fixture.invalid/v1", base + "?q=1", base + "#a",
    base + "?", base + "#", base + "/%2e", "https://fixture.invalid//v1", "https://fixture.INVALID/v1",
    "https://fixture.invalid:0/v1", "https://fixture.invalid:443/v1", "https://fixture.invalid:055/v1",
    "https://fixture.invalid:65536/v1", "https://fixture.invalid./v1", "https://127.0.0.1/v1",
    "https://[::1]/v1", "https://localhost/v1", "https://bad-.invalid/v1", "https://a.2host/v1",
    "https://a_b.invalid/v1", "https://fixture.invalid/a b", base + "x".repeat(2048),
  ];
  for (const [patch, code] of [
    ...invalid.map(url => [{ ONEDOC_NEXT_PI_BASE_URL: url }, "PROFILE"]),
    [{ ONEDOC_NEXT_PI_MODEL: "other" }, "PROFILE"],
    ...[undefined, "", " ", "ollama", "x\ny", "z".repeat(4097)].map(value => [{ OPENAI_API_KEY: value }, "NO_KEY"]),
    [{ OPENAI_API_KEY: "fixture" }, "ECHO"], [{ OPENAI_API_KEY: "flash" }, "ECHO"],
    ...["NODE_TLS_REJECT_UNAUTHORIZED", "NODE_EXTRA_CA_CERTS", "NODE_OPTIONS", "OPENAI_BASE_URL",
      "HTTPS_PROXY", "http_proxy", "SSL_CERT_FILE"].map(name => [{ [name]: "0" }, "PROFILE"]),
  ]) {
    const host = harness(() => assert.fail("request"), { ...settings, ...patch });
    const command = configure();
    assert.deepEqual(host.dispatch(command), rejected(command, code));
    assert.equal(host.requests(), 0);
  }
});

test("a stale or malformed command cannot replace a binding, duplicate a check or abort another run", async () => {
  const host = harness(() => new Response(ok));
  const first = configure();
  for (const patch of [{ baseUrl: base }, { apiKey: key }, { model }, { type: "prompt" }]) {
    const command = { ...configure(), ...patch };
    assert.deepEqual(host.dispatch(command), rejected(command, "PROTOCOL"));
  }
  assert.throws(() => host.dispatch({ type: "configure" }), /PROTOCOL/);
  const old = check();
  const alien = { ...configure(), instanceId: "f".repeat(32) };
  assert.deepEqual(host.dispatch(old), rejected(old, "STALE"));
  assert.deepEqual(host.dispatch(alien), rejected(alien, "STALE"));
  assert.deepEqual(host.dispatch(first), ack(first));
  assert.deepEqual(host.dispatch(first), rejected(first, "STALE"));
  const latest = configure(7);
  assert.deepEqual(host.dispatch(latest), ack(latest));
  for (const command of [configure(2), configure(7), check(1), check(8), abort(old)]) {
    assert.deepEqual(host.dispatch(command), rejected(command, "STALE"));
  }
  assert.equal(host.requests(), 0);
  const run = check(7);
  const pending = host.complete(run);
  for (const other of [configure(8), check(7)]) assert.deepEqual(host.dispatch(other), rejected(other, "BUSY"));
  const wrong = abort(check(7));
  assert.deepEqual(host.dispatch(wrong), rejected(wrong, "STALE"));
  assert.deepEqual(await pending, terminal(run));
  const replay = { ...run, requestId: randomUUID() };
  assert.deepEqual(host.dispatch(replay), rejected(replay, "STALE"));
  assert.equal(host.requests(), 1);
});

test("abort is acknowledged first, late completion is ignored and a new run has a fresh transcript", async () => {
  const entered = Promise.withResolvers();
  const pending = Promise.withResolvers();
  let signal;
  let first = true;
  const host = open(async (_url, init) => {
    if (!first) return new Response(ok);
    first = false;
    signal = init.signal;
    entered.resolve();
    return pending.promise;
  });
  const run = check();
  const cancel = abort(run);
  const completed = host.complete(run);
  await entered.promise;
  host.dispatch(cancel);
  assert.equal(signal.aborted, true);
  assert.deepEqual(host.events.at(-2), ack(cancel));
  assert.deepEqual(await completed, { ...terminal(run), stopReason: "aborted" });
  const second = check();
  assert.deepEqual(await host.complete(second), terminal(second));
  pending.resolve(new Response(ok));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(host.events.filter(e => e.type === "agent_end").length, 2);
  assert.equal(host.requests(), 2);
  host.shutdown();
  assert.throws(() => host.dispatch(check()), /PROTOCOL/);
});

test("shutdown and immediate cancel stop pending Pi calls before transport", async () => {
  for (const close of [true, false]) {
    const host = open(() => assert.fail("request"));
    const run = check();
    host.dispatch(run);
    if (close) host.shutdown();
    else host.dispatch(abort(run));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(host.requests(), 0);
    assert.equal(host.events.at(-1).type, close ? "ack" : "agent_end");
  }
});

test("parallel instances bind their own provider, model, credential and signal", async () => {
  const urls = ["https://a.invalid:8443/api/v1", "https://b.invalid/v1"];
  const calls = [];
  await Promise.all(urls.map(async (url, i) => {
    const host = open((input, init) => {
      calls.push([input, init.headers.authorization, init.signal]);
      return new Response(ok);
    }, { ...settings, OPENAI_API_KEY: key + i, ONEDOC_NEXT_PI_BASE_URL: url });
    const run = check();
    assert.deepEqual(await host.complete(run), terminal(run));
  }));
  assert.notEqual(calls[0][2], calls[1][2]);
  assert.deepEqual(calls.map(row => row.slice(0, 2)).sort(), urls.map((url, i) =>
    [url + "/chat/completions", "Bearer " + key + i]));
});

test("denial, network loss, redirects and oversized streams fail once without diagnostics", async () => {
  for (const [send, code] of [
    [() => new Response(null, { status: 401 }), "DENIED"],
    [() => new Response("private", { status: 403 }), "DENIED"],
    [() => new Response("private", { status: 500 }), "PROVIDER"],
    [() => new Response("private", { status: 429 }), "PROVIDER"],
    [() => { throw new Error("private" + key); }, "NETWORK"],
    [() => new Response("private", { status: 307, headers: { location: "https://other.invalid" } }), "PROFILE"],
    [() => new Response(null, { status: 302, headers: { location: "https://another.invalid" } }), "PROFILE"],
    [() => new Response(ok, { headers: { "content-length": "1048577" } }), "LIMIT"],
    [() => new Response(new ReadableStream({ start(c) { c.error(new Error("private")); } })), "NETWORK"],
    [() => stream([Buffer.alloc(1048576), "x"]), "LIMIT"],
  ]) {
    const host = open(send);
    const run = check();
    assert.deepEqual(await host.complete(run), { ...terminal(run), stopReason: "error", code });
    assert.equal(host.requests(), 1);
    assert.doesNotMatch(JSON.stringify(host.events), /private|fixture|synthetic/);
  }
});

test("SSE requires matching identity, valid framing, one native stop and an exact answer", async () => {
  const malformed = [
    "<html>", "{}", done, delta({ content: "OK" }, "stop"), delta({ content: "OK" }) + done,
    ok.replace("stop", "end"), ok.replace("stop", "tool"), ok.replace("OK", "other"),
    delta({ content: "O" }).replace('{"model":', '{"id":"a","model":') +
      delta({ content: "K" }, "stop").replace('{"model":', '{"id":"b","model":') + done,
    ok.replace(model, "other"), ok.replace('"index":0', '"index":1'),
    ok.replace('"index":0', '"index":1,"index":0'), ok.replace('"OK"', '1'),
    delta({ role: "tool", content: "OK" }, "stop") + done, ok + done,
    delta({ content: "OK" }, "stop") + delta({}, "stop") + done,
    chunk({ model, choices: [], usage: {} }) + ok, chunk({ error: { message: "private" } }) + ok,
    chunk({ choices: [{ index: 0 }, { index: 1 }] }) + done, Buffer.from([0xff, 0xfe]),
  ];
  for (const body of malformed) {
    const host = open(() => new Response(body));
    const run = check();
    assert.deepEqual(await host.complete(run), { ...terminal(run), stopReason: "error", code: "PROVIDER" });
    assert.equal(host.requests(), 1);
  }
});

test("truncation, unauthorized calls and split key echoes cannot pass as successful checks", async () => {
  const one = key.slice(0, 5);
  const two = key.slice(5);
  for (const [body, expected] of [
    [delta({ content: "OK" }, "length") + done, { stopReason: "length", code: "LIMIT" }],
    [delta({ tool_calls: [{ index: 0 }] }, "tool_calls") + done, { code: "PROVIDER", hadToolError: true }],
    [delta({ function_call: {} }, "stop") + done, { code: "PROVIDER", hadToolError: true }],
    [delta({ content: key }, "stop") + done, { code: "ECHO" }],
    [delta({ content: one }) + delta({ content: two }, "stop") + done, { code: "ECHO" }],
    [delta({ reasoning_content: one }) + delta({ reasoning: two }) + ok, { code: "ECHO" }],
    [delta({ reasoning_content: one, reasoning: "extra" }) + delta({ reasoning_content: two }) + ok, { code: "ECHO" }],
    [delta({ reasoning_content: "", reasoning: one, reasoning_text: "extra" }) + delta({ content: two }) + ok,
      { code: "ECHO" }],
    [delta({ reasoning_content: one }) + delta({ content: two }, "stop") + done, { code: "ECHO" }],
  ]) {
    const host = open(() => stream([body.slice(0, 64), body.slice(64)]));
    const run = check();
    assert.deepEqual(await host.complete(run), { ...terminal(run), stopReason: "error", ...expected });
    assert.equal(host.requests(), 1);
    assert.doesNotMatch(JSON.stringify(host.events), /synthetic|private/);
  }
});

test("a stalled response body is canceled on abort, shutdown or absolute timeout", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const action of ["abort", "shutdown", "timeout"]) {
    const entered = Promise.withResolvers();
    const canceled = Promise.withResolvers();
    const host = open(() => new Response(new ReadableStream({
      pull() { entered.resolve(); },
      cancel() { canceled.resolve(); },
    })));
    const run = check();
    assert.deepEqual(host.dispatch(run), ack(run));
    await entered.promise;
    await new Promise(resolve => setImmediate(resolve));
    if (action === "shutdown") host.shutdown();
    else if (action === "abort") host.dispatch(abort(run));
    else t.mock.timers.tick(45_000);
    await canceled.promise;
    await new Promise(resolve => setImmediate(resolve));
    const ends = host.events.filter(event => event.type === "agent_end");
    if (action === "shutdown") assert.deepEqual(ends, []);
    else if (action === "abort") assert.deepEqual(ends, [{ ...terminal(run), stopReason: "aborted" }]);
    else assert.deepEqual(ends, [{ ...terminal(run), stopReason: "error", code: "TIMEOUT" }]);
    assert.equal(host.requests(), 1);
  }
});
