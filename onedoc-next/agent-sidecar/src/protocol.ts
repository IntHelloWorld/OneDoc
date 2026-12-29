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

export type PiCommand =
  | (Request & Revision & { type: "configure" })
  | (Request & Run & { type: "check" | "abort" });

export type PiEvent =
  | (Request & Revision & { type: "ack"; command: "configure" })
  | (Request & Run & { type: "ack"; command: "check" | "abort" })
  | (Request & { type: "error"; code: PiCode })
  | (Run & {
      type: "agent_end";
      instanceId: string;
      stopReason: "stop" | "length" | "aborted" | "error";
      hadToolError: boolean;
      code?: PiCode;
    });

export function isPiCode(value: unknown): value is PiCode {
  return codes.some(code => code === value);
}

export function isInstanceId(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{32}$/.test(value);
}

export function isRequestId(value: unknown): value is string {
  return typeof value === "string" &&
    /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value);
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
  if ((type === "check" || type === "abort") && isRequestId(runId)) {
    exact(value, ...configured, "runId");
    return { type, instanceId, requestId, revision, runId };
  }
  return invalid();
}

export function parsePiEvent(value: unknown): PiEvent {
  if (!isRecord(value)) invalid();
  const { type, instanceId, requestId, command, revision, runId, code, stopReason, hadToolError } = value;
  if (!isInstanceId(instanceId)) invalid();
  if (type === "error" && isRequestId(requestId) && isPiCode(code)) {
    exact(value, ...request, "code");
    return { type, instanceId, requestId, code };
  }
  if (!validRevision(revision)) invalid();
  if (type === "ack" && isRequestId(requestId)) {
    if (command === "configure") {
      exact(value, ...configured, "command");
      return { type, instanceId, requestId, command, revision };
    }
    if ((command === "check" || command === "abort") && isRequestId(runId)) {
      exact(value, ...configured, "command", "runId");
      return { type, instanceId, requestId, command, revision, runId };
    }
  }
  if (type !== "agent_end" || !isRequestId(runId) || typeof hadToolError !== "boolean") invalid();
  if (stopReason !== "stop" && stopReason !== "length" &&
    stopReason !== "aborted" && stopReason !== "error") invalid();
  const terminal = { type, instanceId, runId, revision, stopReason, hadToolError } as const;
  if (Object.hasOwn(value, "code")) {
    if (!isPiCode(code) || stopReason === "stop") invalid();
    exact(value, ...Object.keys(terminal), "code");
    return { ...terminal, code };
  }
  if (stopReason === "stop" && hadToolError) invalid();
  exact(value, ...Object.keys(terminal));
  return terminal;
}
