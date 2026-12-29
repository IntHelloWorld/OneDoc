import { Agent } from "@earendil-works/pi-agent-core";
import {
  isInstanceId, isRecord, isRequestId, parsePiCommand,
  type PiCode, type PiCommand, type PiEvent,
} from "./protocol.js";
import { bindProvider, CHECK_PROMPT, CHECK_SYSTEM, CHECK_TIMEOUT, readProfile } from "./provider.js";

type Options = {
  env: NodeJS.ProcessEnv;
  emit: (event: PiEvent) => void;
  fetch?: typeof globalThis.fetch;
};

type RunCommand = Extract<PiCommand, { runId: string }>;
type Active = { runId: string; cancel: (timeout?: boolean) => void };
type Stop = Extract<PiEvent, { type: "agent_end" }>["stopReason"];

export function createSidecarRuntime({ env, emit, fetch = globalThis.fetch }: Options) {
  const instance = env.ONEDOC_NEXT_PI_INSTANCE;
  if (!isInstanceId(instance)) throw new Error("PROTOCOL");
  const instanceId = instance;
  const profile = readProfile(env);
  const requests = new Set<string>();
  const runs = new Set<string>();
  let revision = 0;
  let active: Active | undefined;
  let closed = false;

  function start(command: RunCommand) {
    if (typeof profile === "string") throw new Error("PROTOCOL");
    const { runId, revision } = command;
    const route = bindProvider(profile, fetch);
    const agent = new Agent({
      initialState: { model: route.model, systemPrompt: CHECK_SYSTEM, thinkingLevel: "off", tools: [] },
      streamFn: route.streamFn,
      toolExecution: "sequential",
    });
    let hadToolError = false;
    let ends = 0;
    let result: Stop = "error";
    agent.subscribe(event => {
      if (event.type === "tool_execution_end" && event.isError) hadToolError = true;
      if (event.type !== "agent_end") return;
      ends++;
      const last = event.messages.at(-1);
      if (last?.role !== "assistant") return;
      if (last.stopReason === "length") result = "length";
      if (last.stopReason === "stop" && last.rawStopReason === "stop") {
        const reply = last.content.filter(part => part.type === "text").map(part => part.text).join("");
        if (reply.trim() === "OK") result = "stop";
      }
    });

    function finish(stopReason: Stop, code?: PiCode) {
      if (active !== run) return;
      clearTimeout(timer);
      active = undefined;
      if (closed) return;
      emit({
        type: "agent_end", instanceId, revision, runId, stopReason, hadToolError,
        ...(code === undefined ? {} : { code }),
      });
    }

    const run: Active = {
      runId,
      cancel(timeout = false) {
        agent.abort();
        if (timeout) finish("error", "TIMEOUT");
        else finish("aborted");
      },
    };
    active = run;
    const timer = setTimeout(() => run.cancel(true), CHECK_TIMEOUT);
    // Listeners finish before prompt settles. A canceled or replaced instance
    // may still settle later, but only the owner of this run can emit its end.
    void agent.prompt(CHECK_PROMPT).then(() => {
      const failure = route.failure();
      if (failure?.tool) hadToolError = true;
      if (failure) finish("error", failure.code);
      else if (ends !== 1 || hadToolError || result === "error") finish("error", "PROVIDER");
      else if (result === "length") finish("length", "LIMIT");
      else finish("stop");
    }, () => finish("error", "PROVIDER"));
  }

  function dispatch(raw: unknown) {
    if (closed || !isRecord(raw) || !isRequestId(raw.requestId)) throw new Error("PROTOCOL");
    const requestId = raw.requestId;
    const reject = (code: PiCode) => emit({ type: "error", instanceId, requestId, code });
    if (requests.has(requestId)) return reject("STALE");
    // Keep replay protection bounded for the entire process lifetime.
    if (requests.size >= 65_536) throw new Error("LIMIT");
    requests.add(requestId);
    let command: PiCommand;
    try {
      command = parsePiCommand(raw);
    } catch {
      return reject("PROTOCOL");
    }
    if (command.instanceId !== instanceId) return reject("STALE");
    const { type } = command;
    const ack = { type: "ack", instanceId, requestId } as const;
    if (type === "configure") {
      if (active) return reject("BUSY");
      if (command.revision <= revision) return reject("STALE");
      if (typeof profile === "string") return reject(profile);
      // Local binding validation and adoption are synchronous. There is no
      // pending network validation that could commit an earlier revision later.
      revision = command.revision;
      return emit({ ...ack, command: type, revision });
    }
    if (command.revision !== revision) return reject("STALE");
    const { runId } = command;
    if (type === "abort") {
      if (active?.runId !== runId) return reject("STALE");
      const target = active;
      emit({ ...ack, command: type, runId, revision });
      target.cancel();
      return;
    }
    if (active) return reject("BUSY");
    if (runs.has(runId)) return reject("STALE");
    runs.add(runId);
    start(command);
    emit({ ...ack, command: type, runId, revision });
  }

  function shutdown() {
    closed = true;
    active?.cancel();
  }
  return { dispatch, shutdown };
}
