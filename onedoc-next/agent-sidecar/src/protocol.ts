import { parseToolObject, UUID, wireText } from "./json.js";
import { isToolName, parseToolArgs, type ToolName } from "./tools.js";

// Shared by the WebView and Node. The operator binding never travels on these pipes.
export const MODEL = "deepseek-v4.1-flash";
const label = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const path = /^[a-zA-Z0-9._~-]+$/;
export function approvedBase(base: string): boolean {
  if (base.length > 2048) return false;
  let url: URL;
  try {
    url = new URL(base);
  } catch {
    return false;
  }
  const labels = url.hostname.split(".");
  return url.protocol === "https:" && base === url.origin + url.pathname &&
    url.port !== "0" && url.hostname.length <= 253 && labels.length >= 2 &&
    labels.every(item => label.test(item)) && /^[a-z]/.test(labels[labels.length - 1]) &&
    url.pathname.slice(1).split("/").every(part => path.test(part) && part !== "." && part !== "..");
}

const codes = [
  "NO_KEY", "PROFILE", "NODE", "ENTRY", "EXIT", "PROTOCOL", "BUSY",
  "STALE", "TIMEOUT", "NETWORK", "DENIED", "LIMIT", "ECHO", "PROVIDER",
] as const;
export type PiCode = (typeof codes)[number];

type Request = { instanceId: string; requestId: string };
type Revision = { revision: number };
type Run = Revision & { runId: string };

type Call = { callId: string; name: ToolName };
type Identity = Run & { instanceId: string };

export type PiCommand =
  | (Request & Revision & { type: "configure" })
  | (Request & Run & { type: "check" | "abort" })
  | (Request & Run & { type: "prompt"; instruction: string; material: string; scope: "selection" | "document" })
  | (Request & Run & Call & { type: "tool_result"; isError: boolean; resultJson: string });

export type PiEvent =
  | (Request & Revision & { type: "ack"; command: "configure" })
  | (Request & Run & { type: "ack"; command: "check" | "abort" | "prompt" })
  | (Request & Run & Call & { type: "ack"; command: "tool_result" })
  | (Request & { type: "error"; code: PiCode })
  | (Identity & Call & { type: "tool_request"; argumentsJson: string })
  | (Identity & { type: "turn_end"; turn: number })
  | (Identity & {
      type: "agent_end";
      stopReason: "stop" | "length" | "aborted" | "error";
      hadToolError: boolean;
      code?: PiCode;
      turns?: number;
      answer?: string;
      inputTokens?: number;
      outputTokens?: number;
    });

export function isPiCode(value: unknown): value is PiCode {
  return codes.some(code => code === value);
}

export function isInstanceId(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{32}$/.test(value);
}

export function isRequestId(value: unknown): value is string {
  return typeof value === "string" && UUID.test(value);
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function invalid(): never {
  throw new Error("PROTOCOL");
}

function exact(value: Record<string, unknown>, ...keys: string[]) {
  if (Object.keys(value).length !== keys.length || keys.some(key => !Object.hasOwn(value, key))) invalid();
}

function validRevision(n: unknown): n is number {
  return typeof n === "number" && Number.isSafeInteger(n) && n > 0;
}

const request = ["type", "instanceId", "requestId"];
const configured = [...request, "revision"];

export function parsePiCommand(value: unknown): PiCommand {
  if (!isRecord(value)) invalid();
  const { type, instanceId, requestId, revision, runId } = value;
  if (!isInstanceId(instanceId) || !isRequestId(requestId) || !validRevision(revision)) invalid();
  if (type === "configure") {
    exact(value, ...configured);
    return { type, instanceId, requestId, revision };
  }
  if (!isRequestId(runId)) invalid();
  const ids = { instanceId, requestId, revision, runId };
  if (type === "check" || type === "abort") {
    exact(value, ...configured, "runId");
    return { type, ...ids };
  }
  if (type === "prompt") {
    exact(value, ...configured, "runId", "instruction", "material", "scope");
    const { instruction, material, scope } = value;
    if ((scope !== "selection" && scope !== "document") ||
      !wireText(instruction, 8192) || !instruction.trim() || !wireText(material, 8192)) invalid();
    return { type, ...ids, instruction, material, scope };
  }
  if (type === "tool_result") {
    exact(value, ...configured, "runId", "callId", "name", "isError", "resultJson");
    const { callId, name, isError, resultJson } = value;
    if (!isRequestId(callId) || !isToolName(name) || typeof isError !== "boolean" ||
      typeof resultJson !== "string") invalid();
    parseToolObject(resultJson);
    return { type, ...ids, callId, name, isError, resultJson };
  }
  return invalid();
}

function count(n: unknown, max: number): n is number {
  return typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= max;
}

export function parsePiEvent(value: unknown): PiEvent {
  if (!isRecord(value)) invalid();
  const { type, instanceId, requestId, command, revision, runId, code, stopReason, hadToolError } = value;
  const { callId, name, argumentsJson, turn, turns, answer, inputTokens, outputTokens } = value;
  if (!isInstanceId(instanceId)) invalid();
  if (type === "error" && isRequestId(requestId) && isPiCode(code)) {
    exact(value, ...request, "code");
    return { type, instanceId, requestId, code };
  }
  if (!validRevision(revision)) invalid();
  if (type === "ack" && isRequestId(requestId) && command === "configure") {
    exact(value, ...configured, "command");
    return { type, instanceId, requestId, command, revision };
  }
  if (!isRequestId(runId)) invalid();
  const ids = { instanceId, revision, runId };
  if (type === "ack" && isRequestId(requestId)) {
    if (command === "check" || command === "abort" || command === "prompt") {
      exact(value, ...configured, "command", "runId");
      return { type, ...ids, requestId, command };
    }
    if (command === "tool_result" && isRequestId(callId) && isToolName(name)) {
      exact(value, ...configured, "command", "runId", "callId", "name");
      return { type, ...ids, requestId, command, callId, name };
    }
  }
  if (type === "tool_request" && isRequestId(callId) && isToolName(name) && typeof argumentsJson === "string") {
    exact(value, "type", ...Object.keys(ids), "callId", "name", "argumentsJson");
    parseToolArgs(name, argumentsJson);
    return { type, ...ids, callId, name, argumentsJson };
  }
  if (type === "turn_end" && count(turn, 8) && turn > 0) {
    exact(value, "type", ...Object.keys(ids), "turn");
    return { type, ...ids, turn };
  }
  if (type !== "agent_end" || typeof hadToolError !== "boolean") invalid();
  if (stopReason !== "stop" && stopReason !== "length" &&
    stopReason !== "aborted" && stopReason !== "error") invalid();
  const terminal: Extract<PiEvent, { type: "agent_end" }> = { type, ...ids, stopReason, hadToolError };
  if (Object.hasOwn(value, "code")) {
    if (!isPiCode(code) || stopReason === "stop") invalid();
    terminal.code = code;
  }
  if (stopReason === "stop" && hadToolError) invalid();
  if (Object.hasOwn(value, "turns")) {
    if (!count(turns, 8)) invalid();
    terminal.turns = turns;
    if (stopReason === "stop") {
      if (!turns || !wireText(answer, 32_768) || !answer || answer !== answer.trim()) invalid();
      terminal.answer = answer;
    }
    if (Object.hasOwn(value, "inputTokens")) {
      if (!count(inputTokens, 2_147_483_647)) invalid();
      terminal.inputTokens = inputTokens;
    }
    if (Object.hasOwn(value, "outputTokens")) {
      if (!count(outputTokens, 2_147_483_647)) invalid();
      terminal.outputTokens = outputTokens;
    }
  }
  exact(value, ...Object.keys(terminal));
  return terminal;
}
